// 入塾の招待メールの予約（0066_invite_bookings.sql）。2026-12-26 本人「後は送信を予約できればそれでおっけーですね」→「予約の機能も作って」
// - 予約は案内（enrollmentOffers）1 つにつき 1 つ。10 分きざみ・14 日先まで。保護者ページに登録する前の家族だけ
// - 10 分ごとの定時（index.mjs の runV2Bookings）が、時刻になったものを 1 回だけ送る
// - 宛先・受講条件が予約のときと違う・もう登録済み・時刻から 6 時間を過ぎた、のどれかなら送らず、代表にメールで知らせる
// - 手で送る・QR を作り直す・アドレスを変える・案内を取り消す／作り直すと、予約は取り消しになる（enrollment.mjs から cancelBooking）
import { fail, newId, iso, audit } from './util.mjs';
import { staffNotice } from './schedule.mjs';
import { isLive } from './accounts.mjs';

export const STEP_MIN = 10, MAX_DAYS = 14;
const LATE_MS = 6 * 3600e3, STUCK_MS = 30 * 60e3;
const jst = t => new Date(Date.parse(t) + 9 * 3600e3).toISOString();
export const bookingText = t => { const s = jst(t); return `${Number(s.slice(5, 7))}月${Number(s.slice(8, 10))}日 ${Number(s.slice(11, 13))}:${s.slice(14, 16)}`; };
// 日本時間の「YYYY-MM-DDTHH:MM」（間は空白でもよい）を確かめて UTC に
export function bookingTime(raw, now) {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(String(raw || '').trim()), ms = m ? Date.parse(m[1] + 'T' + m[2] + ':00+09:00') : NaN;
  if (!Number.isFinite(ms) || jst(iso(ms)).slice(0, 16) !== m[1] + 'T' + m[2]) fail('badTime', '送る日時を確かめてください');
  if (ms % (STEP_MIN * 60e3)) fail('badTime', `時刻は ${STEP_MIN} 分きざみで選んでください`);
  if (ms <= now) fail('badTime', '送る日時は、今より先にしてください');
  if (ms > now + MAX_DAYS * 86400e3) fail('badTime', `予約できるのは ${MAX_DAYS} 日先までです`);
  return iso(ms);
}
// 予約できるか・そのまま送ってよいか。だめなら理由を返す
async function problem(c, offerId, email, conditionId) {
  const r = await c.db.prepare('select o.status, o.kind, o.conditionId, k.status condStatus, f.email, f.passHash, f.status familyStatus from enrollmentOffers o join families f on f.id = o.familyId join conditions k on k.id = o.conditionId where o.id = ?').bind(offerId).first();
  if (!r || r.kind !== 'enroll' || r.status !== 'offered') return '案内が申し込まれたか、取り消されています';
  if (r.passHash) return '保護者ページに登録済みです';
  if (r.familyStatus === 'stopped') return '保護者ページとメールを止めている家族です';
  if (!r.email) return '保護者のメールアドレスが登録されていません';
  if (email && r.email !== email) return '保護者のメールアドレスが変わりました';
  if (r.condStatus !== 'proposed' || (conditionId && r.conditionId !== conditionId)) return '受講条件が変わりました';
  if (!await isLive(c)) return '切り替え前のため送れません';
  return '';
}
export async function cancelBooking(c, offerId, reason) {
  const r = await c.db.prepare("update inviteBookings set status = 'cancelled', reason = ?, updatedAt = ? where offerId = ? and status = 'waiting'").bind(reason, iso(c.now), offerId).run();
  return Number((r.meta && r.meta.changes) || 0) > 0;
}
export const cancelStudentBookings = (c, studentId, reason) => c.db.prepare("update inviteBookings set status = 'cancelled', reason = ?, updatedAt = ? where studentId = ? and status = 'waiting'").bind(reason, iso(c.now), studentId).run();
export const cancelFamilyBookings = (c, familyId, reason) => c.db.prepare("update inviteBookings set status = 'cancelled', reason = ?, updatedAt = ? where status = 'waiting' and offerId in (select id from enrollmentOffers where familyId = ?)").bind(reason, iso(c.now), familyId).run();
// 画面に出す予約（待っているもの。無ければ、止まった最後の 1 つ）
export async function bookingOf(db, offerId) {
  if (!offerId) return null;
  const r = await db.prepare('select * from inviteBookings where offerId = ? order by createdAt desc, rowid desc limit 1').bind(offerId).first();
  return r && ['waiting', 'sending', 'stopped'].includes(r.status) ? { id: r.id, sendAt: r.sendAt, when: bookingText(r.sendAt), status: r.status, reason: r.reason } : null;
}
// 予約する。前の予約があれば置き換える。expect は画面・会話で見せた宛先（違えば止める）
export async function bookInvite(c, offerId, sendAtRaw, expect) {
  const sendAt = bookingTime(sendAtRaw, c.now), bad = await problem(c, offerId, expect, '');
  if (bad) fail('cannotBook', bad + '（予約していません）', 409);
  const o = await c.db.prepare('select o.studentId, o.conditionId, f.email from enrollmentOffers o join families f on f.id = o.familyId where o.id = ?').bind(offerId).first(), id = newId('ib'), now = iso(c.now);
  try {
    await c.db.batch([
      c.db.prepare("update inviteBookings set status = 'cancelled', reason = '日時を変えました', updatedAt = ? where offerId = ? and status = 'waiting'").bind(now, offerId),
      c.db.prepare('insert into inviteBookings (id, offerId, studentId, email, conditionId, sendAt, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, offerId, o.studentId, o.email, o.conditionId, sendAt, c.actor ? c.actor.kind + ':' + c.actor.id : '', now, now),
    ]);
  } catch (e) { if (/UNIQUE/i.test(String(e && e.message))) fail('sending', 'いま送っているところです。画面を読み直してください', 409); throw e; }
  await audit(c, 'inviteBooked', offerId, { sendAt });
  return bookingOf(c.db, offerId);
}

// 時刻になった予約を送る。send(c, offerId) は招待を作って c.effects に積む（enrollment.mjs の sendInviteNow）。deliver は積んだものを送る
export async function runBookings(c, send, deliver) {
  const nameOf = async id => { const s = await c.db.prepare('select familyName, givenName from students where id = ?').bind(id).first(); return s ? [s.familyName, s.givenName].filter(Boolean).join(' ') + 'さん' : '生徒'; };
  const set = (id, status, reason = '') => c.db.prepare('update inviteBookings set status = ?, reason = ?, updatedAt = ? where id = ?').bind(status, reason, iso(c.now), id).run();
  const tell = async (b, reason, body) => { await staffNotice(c, `予約した招待を送れませんでした：${await nameOf(b.studentId)}`, `${bookingText(b.sendAt)} に予約した、${await nameOf(b.studentId)}の保護者への入塾の招待です。\n${body || reason + '。何も送っていません。'}\n\n生徒の画面の「概要」で内容を確かめて、送り直してください。`); };
  // 送っている途中で止まったもの: 届いたか分からないので送り直さない
  for (const b of (await c.db.prepare("select * from inviteBookings where status = 'sending' and updatedAt < ?").bind(iso(c.now - STUCK_MS)).all()).results) {
    await set(b.id, 'stopped', '送っている途中で止まりました'); await tell(b, '', '送っている途中で止まりました。届いているかもしれないので、設定の「送信の記録」で確かめてください。');
  }
  const out = { sent: 0, stopped: 0 };
  for (const b of (await c.db.prepare("select * from inviteBookings where status = 'waiting' and sendAt <= ? order by sendAt limit 20").bind(iso(c.now)).all()).results) {
    const got = await c.db.prepare("update inviteBookings set status = 'sending', updatedAt = ? where id = ? and status = 'waiting'").bind(iso(c.now), b.id).run();
    if (!got.meta || !got.meta.changes) continue; // 同時に走った・直前に取り消した
    const bad = c.now - Date.parse(b.sendAt) > LATE_MS ? '予約の時刻から 6 時間以上過ぎていました' : await problem(c, b.offerId, b.email, b.conditionId);
    if (bad) { await set(b.id, 'stopped', bad); await tell(b, bad); out.stopped++; continue; }
    await send(c, b.offerId);
    const r = await deliver(c);
    if (r && r.sent) { await set(b.id, 'sent'); out.sent++; }
    else { await set(b.id, 'stopped', 'メールを送れませんでした'); await tell(b, '', 'メールの送信がうまくいきませんでした。あとから届くこともあるので、ホームの「送信失敗」を確かめてください。'); out.stopped++; }
  }
  if (c.effects.length) await deliver(c); // 代表への知らせ
  return out;
}
