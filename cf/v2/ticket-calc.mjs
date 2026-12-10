// チケットの計算（0061_tickets.sql）。予定（schedule.mjs）・料金（plan-calc.mjs）・画面の道（tickets.mjs）から使うので、ほかの領域を import しない。
// - 1 枚＝ある生徒の、教科ごと何回・1 回いくら・いつまで。subjects が空なら各教科（どの教科でも、教科ごとに perSubject 回まで）
// - 使った回数は、そのチケットを結んだ授業（下書き・調整中・確認待ち・確定・実施済み）を教科ごとに数える。お休み・キャンセル・登録の取り消しは数えない（回数が戻る）
// - 1 回の授業料は長さで割り戻さない（1 回いくら）。そのかわり、チケットの 1 回の長さ（minutes）より長い授業には使えない
export const subjectsOf = t => { try { const v = JSON.parse(t.subjects || '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
const COUNTED = "status in ('held', 'proposed', 'decided', 'done') and voidedAt = ''";
const mdText = d => Number(d.slice(5, 7)) + '月' + Number(d.slice(8)) + '日';

// 生徒のチケット（取り消したものを除く。期限の近い順）
export async function openTickets(db, studentId) {
  return (await db.prepare("select * from tickets where studentId = ? and status = 'open' order by validUntil, createdAt, id").bind(studentId).all()).results;
}
// 生徒のチケットの使った回数 { ticketId: { 教科: 回数 } }。exceptId の授業は数えない（その授業を直す・結び直すとき）
export async function ticketUse(db, studentId, exceptId = '') {
  const rows = (await db.prepare(`select ticketId, subject, count(*) n from lessons where studentId = ? and ticketId <> '' and id <> ? and ${COUNTED} group by ticketId, subject`).bind(studentId, exceptId || '-').all()).results;
  const out = {};
  for (const r of rows) (out[r.ticketId] = out[r.ticketId] || {})[r.subject] = r.n;
  return out;
}
// その授業に使えない理由（使えるなら ''）。used は { 教科: 回数 }
export function whyNot(t, lesson, used = {}) {
  if (!t || t.status !== 'open' || t.studentId !== lesson.studentId) return 'チケットが見つかりません';
  if (String(lesson.kind || '') === '体験') return '体験の授業にはチケットを使えません';
  const subs = subjectsOf(t);
  if (subs.length && !subs.includes(lesson.subject)) return `このチケットは ${subs.join('・')} の授業に使えます`;
  if (lesson.date < t.validFrom) return `このチケットは ${mdText(t.validFrom)} から使えます`;
  if (lesson.date > t.validUntil) return `このチケットの期限（${mdText(t.validUntil)}）を過ぎています`;
  if (Number(lesson.minutes) > Number(t.minutes)) return `このチケットは 1 回 ${t.minutes} 分までの授業に使えます`;
  if (Number(used[lesson.subject] || 0) >= Number(t.perSubject)) return `${lesson.subject} のチケットは使い切っています（${t.perSubject} 回）`;
  return '';
}
// その授業に使えるチケットを 1 枚選ぶ（期限の近い順）。無ければ null と、いちばん近い理由
export function pickTicket(tickets, use, lesson) {
  let why = '';
  for (const t of tickets) { const w = whyNot(t, lesson, use[t.id] || {}); if (!w) return { ticket: t, why: '' }; why = why || w; }
  return { ticket: null, why: why || 'この生徒に使えるチケットがありません' };
}
// 残りの見せ方（代表・保護者・生徒で同じ）。各教科のチケットは、使った教科だけ行にする
export function ticketView(t, used = {}) {
  const subs = subjectsOf(t), total = Number(t.perSubject);
  const rows = (subs.length ? subs : Object.keys(used).sort()).map(s => ({ subject: s, used: Number(used[s] || 0), left: Math.max(0, total - Number(used[s] || 0)) }));
  return { id: t.id, title: t.title, any: !subs.length, perSubject: total, fee: Number(t.fee), minutes: Number(t.minutes), validFrom: t.validFrom, validUntil: t.validUntil, rows,
    left: subs.length ? rows.reduce((n, r) => n + r.left, 0) : null };
}
