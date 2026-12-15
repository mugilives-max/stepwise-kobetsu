// 紹介制度（0059_referrals.sql・0060_referral_rewards.sql）。1 段目：見せる・たどる。2 段目：結ぶ・体験の目印・紹介した家族の割引（下）。
// 2026-11-24 本人が決めた中身：紹介された家庭は無料の体験授業が 4 回（11/24 は「最初の 1 か月（4 回）無料」。12/6 に本人が体験として出すと決めた）、紹介した家庭は入会が決まったら授業料から 1 回分（4,500 円）を引く。友達どうしの 1:2 は約束しない。
// - 家族ごとに紹介の印（でたらめな 8 文字）を 1 つ。印から家族の名前・生徒は外の人に分からない（site/referral は「使える印か」だけを返す）
// - 紹介のリンクは トップページ ?ref=印#contact。フォームの問い合わせには印が付いて届き、どの家族の紹介かが台帳に残る（site-inquiry.mjs）
// - 公式 LINE で相談する方は、トークで印を伝える。結びついていない方のトークに印があれば、代表の画面で紹介元を出す（台帳には書かず、読むときに照らす）
// - 保護者・生徒に見せるのは REFERRAL_OPEN が "1" か、その日付（YYYY-MM-DD、日本時間）になってから。保護者にメール・LINE は送らない
//  family/referral  … 保護者：見せるか（open）と、この家族の印
//  student/referral … 生徒：同じ（家族の印）
//  site/referral    … だれでも：その印が使えるか（家族のことは返さない）
// 2 段目（0060_referral_rewards.sql。2026-12-06 本人「はい、進めて」）：紹介を結ぶ・体験の回数の目印・紹介した家族の割引
// - 紹介された家庭の側は請求を変えない（体験の授業はもともと請求に入らない）。体験は 4 回まで・初回から 6 週間以内を、代表の画面の目印で追う（止めはしない）
// - 紹介した家庭：紹介された家庭の最初の有料の月の請求が確定したら、その次の月から、請求の下書きに「ご紹介のお礼」−4,500 円の行を出す。
//   請求の確定は代表が押すので、行になるのは代表が見て押したときだけ。代表は「今は入れない」で外せる（hold）。請求が 4,500 円に足りない月は次の月へ
// - 保護者にメール・LINE は足さない（請求のお知らせの合計が変わるだけ）
//  admin/referrals/family … 代表：その家族の紹介元・紹介した家族・体験の回数と期限・選べる紹介元
//  admin/referrals/set    … 代表：紹介元を結ぶ・変える・外す（割引を入れたあとは変えられない）
//  admin/referrals/hold   … 代表：割引を今は入れない／入れる
import { iso, CONTRACTOR, selectIn, fail, newId, audit } from './util.mjs';
import { requireFamily } from './family.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, studentByLink } from './schedule.mjs';

// まぎらわしい字（0 O 1 I L）を使わない 31 文字。公式 LINE の結びつけの番号（数字 6 桁）とは形が違う
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', LEN = 8;
const CODE_RE = /(?<![A-Z0-9])[A-HJKMNP-Z2-9]{8}(?![A-Z0-9])/g;
const upper = v => String(v == null ? '' : v).replace(/[Ａ-Ｚａ-ｚ０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).toUpperCase();
// 文の中の印らしいもの（全角・小文字でもよい）
export const codesIn = text => [...new Set(upper(text).slice(0, 5000).match(CODE_RE) || [])];
export const cleanCode = v => { const s = upper(v).trim(); return s.length === LEN && codesIn(s)[0] === s ? s : ''; };
function newCode() {
  const max = 256 - 256 % ALPHABET.length; let s = '';
  while (s.length < LEN) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < max && s.length < LEN) s += ALPHABET[b % ALPHABET.length];
  return s;
}

export function referralOpen(env, now) {
  const v = String((env && env.REFERRAL_OPEN) || '').trim();
  return v === '1' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && v <= todayJst(now));
}
export async function codeOfFamily(c, familyId) {
  for (let i = 0; i < 5; i++) {
    const have = await c.db.prepare('select code from referralCodes where familyId = ?').bind(familyId).first();
    if (have) return have.code;
    await c.db.prepare('insert or ignore into referralCodes (familyId, code, createdAt) values (?, ?, ?)').bind(familyId, newCode(), iso(c.now)).run(); // 印がほかの家族と重なったら入らないので、もう一度
  }
  return '';
}
export async function familyOfCode(c, code) {
  const s = cleanCode(code); if (!s) return '';
  const r = await c.db.prepare('select familyId from referralCodes where code = ?').bind(s).first();
  return r ? r.familyId : '';
}
const view = async (c, familyId) => { const open = referralOpen(c.env, c.now); return { open, code: open ? await codeOfFamily(c, familyId) : '' }; };

// 代表の画面：相手の並び（line-inbox.mjs の threads）に紹介元を付ける。フォームは台帳の refFamilyId、公式 LINE は結びついていない方のトークの中の印
export async function withReferrers(c, list) {
  const want = new Map(); // thread → 印の候補
  for (const t of list) if (t.who === 'inquiry') { const codes = t.items.filter(m => m.dir === 'in').flatMap(m => codesIn(m.text)); if (codes.length) want.set(t, codes); }
  const all = [...new Set([...want.values()].flat())];
  const byCode = new Map((all.length ? await selectIn(c.db, 'select code, familyId from referralCodes where code in {in}', all) : []).map(r => [r.code, r.familyId]));
  for (const [t, codes] of want) { const hit = codes.find(x => byCode.has(x)); if (hit) t.refFamilyId = byCode.get(hit); }
  const ids = [...new Set(list.map(t => t.refFamilyId).filter(Boolean))];
  const names = await referrerNames(c, ids);
  return list.map(({ refFamilyId, ...t }) => refFamilyId && names.has(refFamilyId) ? { ...t, ref: names.get(refFamilyId) } : t);
}
export async function referrerNames(c, ids) {
  const fams = await selectIn(c.db, `select f.id, ${CONTRACTOR('f')} name from families f where f.id in {in}`, ids);
  const kids = await selectIn(c.db, "select familyId, familyName, givenName from students where status <> 'left' and familyId in {in} order by createdAt", ids);
  return new Map(fams.map(f => [f.id, { familyId: f.id, name: f.name || '', students: kids.filter(k => k.familyId === f.id).map(k => [k.familyName, k.givenName].filter(Boolean).join(' ')) }]));
}

// ---- 2 段目 ----
export const REWARD_YEN = 4500, TRIAL_LIMIT = 4, TRIAL_PLAIN = 2, TRIAL_DAYS = 42; // 1 回分・紹介の体験の回数・紹介でない体験の回数（2026-12-14 に 1 → 2）・初回からの日数（6 週間）
const plusDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7); };
// 入会の月＝紹介された家族の、最初の有料の月の請求（取消を除く）
async function joinedMonths(c, familyIds) {
  const rows = await selectIn(c.db, "select familyId, min(month) month from invoices where status <> 'void' and total > 0 and familyId in {in} group by familyId", familyIds);
  return new Map(rows.map(r => [r.familyId, r.month]));
}
// 請求の下書きに入れる「ご紹介のお礼」（billing.mjs の monthPreview から）。入会の次の月から。請求が足りない分・外した分は入れない
export async function rewardsFor(c, familyId, month, subtotal, ignoreInvoiceId = '') {
  const rows = (await c.db.prepare("select * from referrals where referrerFamilyId = ? and status = 'open' and (rewardInvoiceId = '' or rewardInvoiceId = ?) order by createdAt, id").bind(familyId, ignoreInvoiceId || '-').all()).results;
  if (!rows.length) return [];
  const joined = await joinedMonths(c, rows.map(r => r.referredFamilyId)), out = [];
  let left = subtotal;
  for (const r of rows) {
    const jm = joined.get(r.referredFamilyId); if (!jm || jm >= month) continue;
    const ok = !r.hold && left >= REWARD_YEN;
    if (ok) left -= REWARD_YEN;
    out.push({ referralId: r.id, joinedMonth: jm, amount: -REWARD_YEN, label: `${Number(jm.slice(5))}月ご入会`, applied: ok, hold: !!r.hold });
  }
  return out;
}
// 体験の回数と期限（紹介の体験生・きょうだいは 4 回、初回から 6 週間。ほかは 1 回）
async function trialMarks(c, familyId, referred) {
  const kids = (await c.db.prepare("select id, familyName, givenName, trial from students where familyId = ? order by createdAt").bind(familyId).all()).results;
  const sibling = kids.some(k => !k.trial), out = [];
  for (const k of kids.filter(k => k.trial)) {
    const r = await c.db.prepare("select count(*) n, min(date) first from lessons where studentId = ? and kind = '体験' and status in ('decided', 'done') and voidedAt = ''").bind(k.id).first();
    const wide = referred || sibling, limit = wide ? TRIAL_LIMIT : TRIAL_PLAIN;
    out.push({ studentId: k.id, count: r.n || 0, limit, first: r.first || '', until: wide && r.first ? plusDays(r.first, TRIAL_DAYS) : '', why: referred ? 'referral' : sibling ? 'sibling' : '' });
  }
  return out;
}
async function familyReferrals(c, familyId) {
  const mine = await c.db.prepare("select * from referrals where referredFamilyId = ? and status = 'open'").bind(familyId).first();
  const made = (await c.db.prepare("select * from referrals where referrerFamilyId = ? and status = 'open' order by createdAt, id").bind(familyId).all()).results;
  const names = await referrerNames(c, [...new Set([mine && mine.referrerFamilyId, ...made.map(r => r.referredFamilyId)].filter(Boolean))]);
  const joined = await joinedMonths(c, made.map(r => r.referredFamilyId));
  const invs = new Map((await selectIn(c.db, 'select id, month from invoices where id in {in}', made.map(r => r.rewardInvoiceId).filter(Boolean))).map(v => [v.id, v.month]));
  const all = (await c.db.prepare(`select f.id, ${CONTRACTOR('f')} name from families f where f.id <> ? and exists (select 1 from students s where s.familyId = f.id and s.trial = 0 and s.status <> 'left') order by name`).bind(familyId).all()).results;
  return {
    referredBy: mine ? { referralId: mine.id, ...(names.get(mine.referrerFamilyId) || { familyId: mine.referrerFamilyId, name: '', students: [] }), locked: !!mine.rewardInvoiceId } : null,
    made: made.map(r => ({ referralId: r.id, ...(names.get(r.referredFamilyId) || { familyId: r.referredFamilyId, name: '', students: [] }), joinedMonth: joined.get(r.referredFamilyId) || '', rewardMonth: invs.get(r.rewardInvoiceId) || '', hold: !!r.hold })),
    trials: await trialMarks(c, familyId, !!mine),
    candidates: all.map(f => ({ familyId: f.id, name: f.name || '' })),
  };
}
// 請求を確定した・取り消したとき（billing.mjs）
export const rewardStmts = (db, invoiceId, referralIds, now) => referralIds.map(id => db.prepare("update referrals set rewardInvoiceId = ?, updatedAt = ? where id = ? and rewardInvoiceId = ''").bind(invoiceId, now, id));
export const rewardVoidStmt = (db, invoiceId, now) => db.prepare("update referrals set rewardInvoiceId = '', updatedAt = ? where rewardInvoiceId = ?").bind(now, invoiceId);

export const referralRoutes = {
  'admin/referrals/family': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const f = await c.db.prepare('select id from families where id = ?').bind(String(b.familyId || '')).first(); if (!f) fail('notFound', '家族が見つかりません', 404);
    return familyReferrals(c, f.id);
  },
  'admin/referrals/set': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const fid = String(b.familyId || ''), rid = String(b.referrerFamilyId || ''), now = iso(c.now);
    const f = await c.db.prepare('select id from families where id = ?').bind(fid).first(); if (!f) fail('notFound', '家族が見つかりません', 404);
    const old = await c.db.prepare("select * from referrals where referredFamilyId = ? and status = 'open'").bind(fid).first();
    if (old && old.referrerFamilyId === rid) return familyReferrals(c, fid);
    if (old && old.rewardInvoiceId) fail('rewarded', 'この紹介は、もう割引を請求に入れています。先にその請求を取り消してください', 409);
    if (rid) {
      if (rid === fid) fail('same', '同じ家族は紹介元にできません（きょうだいは、体験 4 回だけです）');
      if (!(await c.db.prepare('select id from families where id = ?').bind(rid).first())) fail('notFound', '紹介元の家族が見つかりません', 404);
      if (await c.db.prepare("select 1 from referrals where referredFamilyId = ? and referrerFamilyId = ? and status = 'open'").bind(rid, fid).first()) fail('loop', 'この家族は、相手から紹介された家族です');
    }
    const stmts = [];
    if (old) stmts.push(c.db.prepare("update referrals set status = 'void', updatedAt = ? where id = ?").bind(now, old.id));
    const id = rid ? newId('rf') : '';
    if (rid) stmts.push(c.db.prepare("insert into referrals (id, referrerFamilyId, referredFamilyId, source, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?)").bind(id, rid, fid, String(b.source || 'manual').slice(0, 80), 'staff:' + me.id, now, now));
    if (stmts.length) await c.db.batch(stmts);
    await audit(c, 'referralSet', fid, { referrerFamilyId: rid, referralId: id, replaced: old ? old.id : '' });
    return familyReferrals(c, fid);
  },
  'admin/referrals/hold': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await c.db.prepare("select * from referrals where id = ? and status = 'open'").bind(String(b.id || '')).first(); if (!r) fail('notFound', '紹介が見つかりません', 404);
    if (r.rewardInvoiceId) fail('rewarded', 'もう割引を請求に入れています', 409);
    await c.db.prepare('update referrals set hold = ?, updatedAt = ? where id = ?').bind(b.hold ? 1 : 0, iso(c.now), r.id).run();
    await audit(c, 'referralHold', r.id, { hold: !!b.hold });
    return {};
  },
  'family/referral': async (c, b) => view(c, (await requireFamily(c, b)).id),
  'student/referral': async (c, b) => view(c, (await studentByLink(c, b)).familyId),
  'site/referral': async (c, b) => ({ valid: !!(await familyOfCode(c, b.code)) }),
};
