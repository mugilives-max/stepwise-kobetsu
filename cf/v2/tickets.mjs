// チケット（0061_tickets.sql。2026-12-09 本人「ステップワイズのシステムにチケットという概念を導入したい」「チケットを作り始めて」）。
// 生徒に渡す、回数と期限のある低い授業料。お礼としてお渡しする（本人「卒業後の高校生に対するチケットはお礼としてお渡しするというスタンス」）。
// 2026-12-09 に本人が決めた形:
// - 高校準備講座：数学・英語 各 3 回、1 回 1,000 円、高校の入学式まで
// - 入学後の定期テスト対策：各教科 2 回まで、1 回 1,000 円、高 1 の 1 学期の期末まで
// - 退塾の手続き・卒業生の区別は作らない。渡すのは代表（面談で、面談のない家庭には公式 LINE のお礼の文で。送るのは代表）
// - 残りと期限は、保護者・生徒のページに出すだけ。メール・LINE は増やさない
// - 期限のあと・使い切ったあとは、今の個別受講条件書の授業料のまま（新しい条件書は作らない。共通規約も変えない。第5条6項の範囲）
// 仕組み: チケットを授業に結ぶ（schedule/lessons/ticket・授業を作るときの ticket）。結んだ授業は受講計画書の回数に数えず、請求はチケットの 1 回の授業料（plan-calc.mjs・billing.mjs）
//  admin/tickets/student … 代表：その生徒のチケット（残り・期限・使った授業）
//  admin/tickets/grant   … 代表：渡す
//  admin/tickets/update  … 代表：期限・メモを直す
//  admin/tickets/void    … 代表：取り消す（使っている授業が無いときだけ）
//  family/tickets        … 保護者：お子さまごとの、使えるチケット（残りがあり、期限内のもの）
//  student/tickets       … 生徒：同じ
import { iso, fail, newId, audit } from './util.mjs';
import { requireFamily } from './family.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, studentByLink } from './schedule.mjs';
import { baseAmount } from './plan-calc.mjs';
import { openTickets, ticketUse, ticketView } from './ticket-calc.mjs';

const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');

async function staffView(c, studentId) {
  const rows = (await c.db.prepare('select * from tickets where studentId = ? order by status, validUntil, createdAt, id').bind(studentId).all()).results;
  const use = await ticketUse(c.db, studentId), today = todayJst(c.now);
  const lessons = (await c.db.prepare("select id, ticketId, date, start, subject, status, invoiceId from lessons where studentId = ? and ticketId <> '' and status in ('held', 'proposed', 'decided', 'done') and voidedAt = '' order by date, start").bind(studentId).all()).results;
  return { today, tickets: rows.map(t => ({ ...ticketView(t, use[t.id] || {}), note: t.note, status: t.status, expired: t.validUntil < today,
    lessons: lessons.filter(l => l.ticketId === t.id).map(l => ({ id: l.id, date: l.date, start: l.start, subject: l.subject, status: l.status, invoiced: !!l.invoiceId })) })) };
}
// 保護者・生徒に見せるもの: 残りがあり、期限内のチケットだけ（使い切った・期限を過ぎたものは出さない）
async function portalView(c, students) {
  const today = todayJst(c.now), out = [];
  for (const s of students) {
    const use = await ticketUse(c.db, s.id);
    const list = (await openTickets(c.db, s.id)).filter(t => t.validUntil >= today).map(t => ticketView(t, use[t.id] || {})).filter(t => t.any || t.left > 0) // 各教科のチケットは、期限まで出す
      .map(({ id, ...t }) => t);
    if (list.length) out.push({ studentId: s.id, name: fullName(s), tickets: list });
  }
  return { today, students: out };
}
async function ticketRow(c, id) { const t = await c.db.prepare('select * from tickets where id = ?').bind(String(id || '')).first(); if (!t) fail('notFound', 'チケットが見つかりません', 404); return t; }

export const ticketRoutes = {
  'admin/tickets/student': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await c.db.prepare('select id from students where id = ?').bind(String(b.studentId || '')).first(); if (!s) fail('notFound', '生徒が見つかりません', 404);
    return staffView(c, s.id);
  },
  'admin/tickets/grant': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const s = await c.db.prepare('select * from students where id = ?').bind(String(b.studentId || '')).first(); if (!s) fail('notFound', '生徒が見つかりません', 404);
    if (s.trial) fail('trial', '入塾前の生徒にはチケットを渡せません（入塾の手続きのあとに）');
    const title = String(b.title || '').trim().slice(0, 40); if (!title) fail('badTitle', 'チケットの名前を入れてください');
    const subjects = [...new Set((Array.isArray(b.subjects) ? b.subjects : String(b.subjects || '').split(/[、,・\s]+/)).map(x => String(x).trim()).filter(Boolean))];
    if (subjects.length > 12 || subjects.some(x => x.length > 30)) fail('badSubjects', '教科を確かめてください');
    const perSubject = Number(b.perSubject), fee = Number(b.fee), minutes = Number(b.minutes || 90);
    if (!Number.isInteger(perSubject) || perSubject < 1 || perSubject > 50) fail('badCount', '回数は 1〜50 回にしてください');
    if (!Number.isInteger(minutes) || minutes < 15 || minutes > 480) fail('badMinutes', '1 回の長さは 15〜480 分にしてください');
    if (!Number.isInteger(fee) || fee < 0) fail('badFee', '1 回の授業料を確かめてください');
    // 個別受講条件書の授業料を上限に、より低い授業料だけ（共通規約 第5条6項）
    const cap = baseAmount(s, minutes); if (cap > 0 && fee > cap) fail('overFee', `1 回の授業料は、個別受講条件書の授業料（${minutes} 分 ${cap.toLocaleString('ja-JP')} 円）までにしてください`);
    const today = todayJst(c.now), validFrom = String(b.validFrom || today), validUntil = String(b.validUntil || '');
    if (!validDate(validFrom) || !validDate(validUntil) || validUntil < validFrom) fail('badDates', '使える期間を確かめてください');
    if (validUntil < today) fail('badDates', '期限は今日以降にしてください');
    const id = newId('tk'), now = iso(c.now);
    await c.db.prepare('insert into tickets (id, studentId, title, subjects, perSubject, fee, minutes, validFrom, validUntil, note, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, s.id, title, JSON.stringify(subjects), perSubject, fee, minutes, validFrom, validUntil, String(b.note || '').trim().slice(0, 300), 'staff:' + me.id, now, now).run();
    await audit(c, 'ticketGrant', id, { studentId: s.id, title, subjects, perSubject, fee, validUntil });
    return staffView(c, s.id);
  },
  'admin/tickets/update': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const t = await ticketRow(c, b.id); if (t.status !== 'open') fail('void', '取り消したチケットは直せません', 409);
    const validUntil = b.validUntil === undefined ? t.validUntil : String(b.validUntil), note = b.note === undefined ? t.note : String(b.note).trim().slice(0, 300);
    if (!validDate(validUntil) || validUntil < t.validFrom) fail('badDates', '期限を確かめてください');
    // 期限を早めるときは、もう入っている授業より前にしない
    const last = await c.db.prepare("select max(date) d from lessons where ticketId = ? and status in ('held', 'proposed', 'decided', 'done') and voidedAt = ''").bind(t.id).first();
    if (last && last.d && validUntil < last.d) fail('inUse', `このチケットを使う授業が ${last.d} にあります。期限はその日以降にしてください`, 409);
    await c.db.prepare('update tickets set validUntil = ?, note = ?, updatedAt = ? where id = ?').bind(validUntil, note, iso(c.now), t.id).run();
    await audit(c, 'ticketUpdate', t.id, { validUntil, before: t.validUntil });
    return staffView(c, t.studentId);
  },
  'admin/tickets/void': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const t = await ticketRow(c, b.id);
    const n = await c.db.prepare("select count(*) n from lessons where ticketId = ? and (invoiceId <> '' or (status in ('held', 'proposed', 'decided', 'done') and voidedAt = ''))").bind(t.id).first();
    if (n.n) fail('inUse', 'このチケットを使う授業があります。先に授業からチケットを外してください（請求に入った授業があるチケットは取り消せません）', 409);
    await c.db.batch([
      c.db.prepare("update tickets set status = 'void', updatedAt = ? where id = ?").bind(iso(c.now), t.id),
      c.db.prepare("update lessons set ticketId = '' where ticketId = ?").bind(t.id), // お休み・キャンセルになった授業に残った結びつきを外す
    ]);
    await audit(c, 'ticketVoid', t.id, { studentId: t.studentId });
    return staffView(c, t.studentId);
  },
  'family/tickets': async (c, b) => {
    const f = await requireFamily(c, b);
    return portalView(c, (await c.db.prepare("select * from students where familyId = ? and status <> 'left' order by createdAt").bind(f.id).all()).results);
  },
  'student/tickets': async (c, b) => portalView(c, [await studentByLink(c, b)]),
};
