// ホームページの問い合わせフォーム（index.html の #contact。0056_web_inquiries.sql。docs/LINE.md 13 章）。
// 2026-12-05 本人「お問い合わせの経路も、以前は Google フォームだったが…考え直してよい」→ 主は公式 LINE の友だち追加、LINE を使わない方にこの短いフォーム。
// - 届いた相談は台帳に残し、代表の画面の「LINE の連絡」（#line）に、LINE の体験・相談の方と同じ並びで出す（line-inbox.mjs の threads に足す）
// - 送った方には何も自動で返さない（メール・LINE を出さない）。代表が連絡先へ自分で返して「済み」にする
// - 代表（教室管理者）には、届いたことをメールで 1 通知らせる（staffNotice。友だち追加の知らせと同じ）
// - 紹介のリンク（?ref=印）から届いた相談には、どの家族の紹介かを残す（referral.mjs。0059_referrals.sql）。使えない印は黙って捨てる
// - 迷惑投稿への備え：見えない欄（website）・開いてすぐの送信・同じ送り主の回数・1 日の総数。IP は残さず、日ごとに変わる印だけ
//  site/inquiry               … だれでも：相談を送る（ログインなし）
//  admin/site/inquiries/done  … 代表：済みにする
import { fail, audit, newId, iso, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { staffNotice } from './schedule.mjs';
import { familyOfCode, cleanCode, referrerNames } from './referral.mjs';

export const INQUIRY_GRADES = ['小学1年', '小学2年', '小学3年', '小学4年', '小学5年', '小学6年', '中学1年', '中学2年', '中学3年', '高校1年', '高校2年', '高校3年', 'その他'];
const PER_SENDER_HOUR = 3, PER_DAY = 30, MIN_ELAPSED_MS = 2500;
const clean = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max + 1);
const oneLine = (v, max) => clean(v, max).replace(/\s+/g, ' ');
const BUSY = 'ただいまフォームからの受け付けを止めています。お手数ですが、公式 LINE からご連絡ください';

export const inquiryText = r => `学年：${r.grade}\n連絡先：${r.contact}\n\n${r.message}`;

// 代表の画面の「LINE の連絡」に足す相手（まだ済んでいないものと、済んでから 30 日までのもの）
export async function webThreads(c) {
  const rows = (await c.db.prepare("select * from webInquiries where status = 'new' or receivedAt >= ? order by receivedAt desc limit 100").bind(iso(c.now - 30 * 86400e3)).all()).results;
  return rows.map(r => ({ id: 'web:' + r.id, who: 'web', refFamilyId: r.refFamilyId || '', name: r.name, students: [], to: r.contact, grade: r.grade,
    items: [{ dir: 'in', text: inquiryText(r), at: r.receivedAt, from: r.name, ...(r.status === 'new' ? { open: true } : {}) }],
    unread: r.status === 'new' ? 1 : 0, lastAt: r.receivedAt, done: r.status === 'new' ? [r.id] : [], blocked: false, send: null, draft: null }));
}
// 会話の AI・事務員が読む形（まだ済んでいないもの）
export async function openInquiries(c) {
  const rows = (await c.db.prepare("select id, name, grade, contact, message, receivedAt, refFamilyId from webInquiries where status = 'new' order by receivedAt").all()).results;
  const names = await referrerNames(c, [...new Set(rows.map(r => r.refFamilyId).filter(Boolean))]);
  return rows.map(({ refFamilyId, ...r }) => names.has(refFamilyId) ? { ...r, referredBy: names.get(refFamilyId) } : r); // referredBy：紹介のリンクから届いた相談の紹介元（家族）
}
export async function webInquiryWaiting(c) { return Number((await c.db.prepare("select count(*) n from webInquiries where status = 'new'").first()).n || 0); }

export const siteInquiryRoutes = {
  'site/inquiry': async (c, b) => {
    // 人には見えない欄に何か入っている・開いてすぐ送られた：機械の投稿。受け付けたように返し、何も残さない
    if (String(b.website || '').trim() || (b.elapsed !== undefined && !(Number(b.elapsed) >= MIN_ELAPSED_MS))) return { received: true };
    const name = oneLine(b.name, 40), grade = String(b.grade || ''), contact = oneLine(b.contact, 120), message = clean(b.message, 1000);
    if (!name) fail('needName', 'お名前を入れてください');
    if (name.length > 40) fail('tooLong', 'お名前は 40 字までにしてください');
    if (!INQUIRY_GRADES.includes(grade)) fail('needGrade', 'お子さまの学年を選んでください');
    if (contact.length < 5) fail('needContact', '連絡先（メールアドレスか電話番号）を入れてください');
    if (contact.length > 120) fail('tooLong', '連絡先は 120 字までにしてください');
    if (!/@|\d{4}/.test(contact)) fail('needContact', '連絡先は、メールアドレスか電話番号を入れてください');
    if (!message) fail('needMessage', 'ご相談の内容を入れてください');
    if (message.length > 1000) fail('tooLong', 'ご相談の内容は 1000 字までにしてください');
    const now = iso(c.now), day = now.slice(0, 10);
    const ipHash = c.ip ? sha256Hex('inquiry|' + day + '|' + c.ip).slice(0, 24) : '';
    // 同じ内容の二度押しは 1 件
    const same = await c.db.prepare('select id from webInquiries where contact = ? and message = ? and receivedAt >= ?').bind(contact, message, iso(c.now - 600e3)).first();
    if (same) return { received: true };
    if (ipHash && Number((await c.db.prepare('select count(*) n from webInquiries where ipHash = ? and receivedAt >= ?').bind(ipHash, iso(c.now - 3600e3)).first()).n) >= PER_SENDER_HOUR) fail('tooMany', '続けて送れるのは 1 時間に 3 件までです。お急ぎのときは公式 LINE からご連絡ください', 429);
    if (Number((await c.db.prepare('select count(*) n from webInquiries where receivedAt >= ?').bind(iso(c.now - 86400e3)).first()).n) >= PER_DAY) fail('busy', BUSY, 429);
    const id = newId('wi');
    const refFamilyId = await familyOfCode(c, b.ref), by = refFamilyId ? (await referrerNames(c, [refFamilyId])).get(refFamilyId) : null;
    await c.db.prepare('insert into webInquiries (id, name, grade, contact, message, receivedAt, ipHash, refFamilyId, refCode) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, name, grade, contact, message, now, ipHash, refFamilyId, refFamilyId ? cleanCode(b.ref) : '').run();
    await staffNotice(c, `【ホームページの問い合わせ】${name}さん（${grade}）`, `ホームページのフォームから相談が届きました。送った方には何も返していません。下の連絡先へ返事をしたら、管理画面の「LINE の連絡」で済みにしてください。\n\nお名前：${name}\n${by ? `紹介：${by.name}${by.students.length ? '（' + by.students.join('・') + '）' : ''}\n` : ''}${inquiryText({ grade, contact, message })}`);
    return { received: true };
  },
  'admin/site/inquiries/done': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const u = await c.db.prepare("update webInquiries set status = 'done', doneAt = ?, doneBy = ? where id = ? and status = 'new'").bind(iso(c.now), 'staff:' + c.actor.id, String(b.id || '')).run();
    if (!u.meta || !u.meta.changes) fail('already', 'もう済んでいます', 409);
    await audit(c, 'webInquiryDone', String(b.id || ''));
    return { done: 1 };
  },
};
