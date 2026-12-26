// 入塾見送り（0067_trial_declined.sql）。入塾の手続きをせずに終わった生徒（体験を受けたかどうかは問わない）を、退会とは別の区分で一覧・人数から外す。2026-12-26 本人
// - 入塾前（trial = 1）の生徒だけ。先の授業が残っていれば止まる（授業は自動で消さない）
// - 入塾の案内・招待の予約・渡した QR／リンクを使えなくする。保護者には何も送らない。連絡先・記録は残す
// - 「入塾前に戻す」で入塾前に戻る。前の案内は戻らないので、入塾するときは作り直す
import { fail, iso, audit, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { closeFamilyInvites } from './accounts.mjs';
import { cancelStudentBookings } from './invite-booking.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope } from './mcp-writes.mjs';

const todayJst = now => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const getStudent = async (c, id) => (await c.db.prepare('select * from students where id = ?').bind(String(id || '')).first()) || fail('notFound', '生徒が見つかりません', 404);
const reasonOf = v => { const s = String(v ?? '').trim(); if (s.length > 200) fail('tooLong', '理由は200文字以内で入れてください'); return s; };

async function checkDecline(c, s) {
  if (s.declinedOn && s.status === 'left') fail('already', 'もう入塾見送りになっています', 409);
  if (!s.trial) fail('notTrial', 'この生徒は入塾しています。やめるときは「退塾の手続き」から進めてください', 409);
  if (s.status === 'left') fail('left', 'もう退会になっています', 409);
  const ahead = (await c.db.prepare("select date, start from lessons where studentId = ? and status in ('held', 'proposed', 'decided') order by date, start").bind(s.id).all()).results.filter(l => Date.parse(l.date + 'T' + l.start + ':00+09:00') > c.now);
  if (ahead.length) fail('lessonsLeft', `先の授業が残っています（${ahead.map(l => `${Number(l.date.slice(5, 7))}/${Number(l.date.slice(8))} ${l.start}`).join('・')}）。先に、行うか取りやめるかを決めてください`, 409);
}
async function decline(c, s, reason) {
  await checkDecline(c, s);
  const now = iso(c.now), on = todayJst(c.now);
  const r = await c.db.prepare("update students set status = 'left', declinedOn = ?, declineReason = ?, updatedAt = ?, version = version + 1 where id = ? and version = ? and trial = 1").bind(on, reason, now, s.id, s.version).run();
  if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。画面を更新してください', 409);
  await c.db.batch([
    c.db.prepare("update conditions set status = 'replaced', updatedAt = ? where status = 'proposed' and id in (select conditionId from enrollmentOffers where studentId = ? and status = 'offered')").bind(now, s.id),
    c.db.prepare("update enrollmentOffers set status = 'withdrawn', withdrawnAt = ?, version = version + 1 where studentId = ? and status = 'offered'").bind(now, s.id),
  ]);
  await cancelStudentBookings(c, s.id, '入塾見送りにしました');
  await closeFamilyInvites(c, s.familyId, s.id);
  await audit(c, 'trialDecline', s.id, { on });
  return { studentId: s.id, declinedOn: on };
}
const checkUndo = s => { if (!s.trial || s.status !== 'left' || !s.declinedOn) fail('notDeclined', 'この生徒は入塾見送りになっていません', 409); };
async function undo(c, s) {
  checkUndo(s);
  const r = await c.db.prepare("update students set status = 'enrolled', declinedOn = '', declineReason = '', updatedAt = ?, version = version + 1 where id = ? and version = ?").bind(iso(c.now), s.id, s.version).run();
  if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。画面を更新してください', 409);
  await audit(c, 'trialDeclineUndo', s.id, { declinedOn: s.declinedOn });
  return { studentId: s.id };
}

export const trialDeclineRoutes = {
  'admin/trials/decline': async (c, b) => { await requireStaff(c, b, 'manager'); return decline(c, await getStudent(c, b.studentId), reasonOf(b.reason)); },
  'admin/trials/undecline': async (c, b) => { await requireStaff(c, b, 'manager'); return undo(c, await getStudent(c, b.studentId)); },
  // 会話から（代表だけ。事務員の鍵では通らない）。undo = true で入塾前に戻す。どちらも何も送らない
  'mcp/trials/decline': async (c, b) => {
    if (c.clerk) fail('clerk', 'この操作は代表との会話からだけできます', 403);
    await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'trialDecline'); if (again) return again;
    const back = b.undo === true, reason = back ? '' : reasonOf(b.reason);
    if (back) checkUndo(s); else await checkDecline(c, s);
    const offer = back ? null : await c.db.prepare("select id from enrollmentOffers where studentId = ? and status = 'offered'").bind(s.id).first();
    const input = { studentId: s.id, undo: back, reason }, confirm = sha256Hex(JSON.stringify(['trialDecline', input, s.version, offer ? offer.id : ''])).slice(0, 32);
    const shown = { student: fullName(s), action: back ? '入塾前に戻す' : '入塾見送り', ...(back ? { declinedOn: s.declinedOn } : { reason, offerWithdrawn: !!offer }), mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: back ? '入塾前に戻ります。前の入塾の案内は戻りません（入塾するときは作り直す）。何も送りません'
      : '生徒の一覧と人数から外れます。' + (offer ? '入塾の案内を取り消し、渡した QR・リンクは使えなくなります。' : '') + '連絡先と記録は残り、あとで入塾前に戻せます。保護者には何も送りません' };
    if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください（何も変えていません）', 409);
    await beginRequest(c, b.requestId, 'trialDecline', input);
    await (back ? undo(c, s) : decline(c, s, reason));
    const result = { requestId: b.requestId, ...shown };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
