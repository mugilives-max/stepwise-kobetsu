// まだ終わっていない用件（読むだけ）。Kura（代表の「連絡」の画面と、定時の AI）が、見るたびにここから読む。
// 2026-12-29 本人「ステップワイズ管理システムは箱であって、実行機能はKura側に寄せる」：用件は Kura の 1 か所に集め、ここは台帳の今の姿だけを返す。
// 呼ぶ道は Worker どうしの内側の線（cf/worker/index.mjs の KuraEntrypoint）だけ。インターネットからは呼べない。何も書かない。
//
// - 1 件＝1 つの用件。key は、同じ用件なら何度読んでも同じ（Kura が「この用件はこの連絡の行の話」と結びつけるため）
// - 台帳で済めば、次に読んだときに消える。済みの印はここには無い
// - turn は次に動く人：owner（代表）／ family（保護者の返事・支払い・成績票を待つ）／ ai（事務の片づけ）
// - 返すのは名字と生徒の名・用件・日付・届いた文の頭だけ。金額・連絡先・成績は返さない。テスト用の家族は出さない
import { pendingTests } from './grades.mjs';
import { todayJst, addDays } from './schedule.mjs';
import { bookingViews } from './line-booked.mjs';

const EXCERPT = 200, day = v => String(v || '').length > 10 ? new Date(Date.parse(v) + 9 * 3600e3).toISOString().slice(0, 10) : String(v || '');
const cut = v => { const s = String(v || '').trim(); return s.length > EXCERPT ? s.slice(0, EXCERPT) + '…' : s; };
const REQUEST = { move: '授業の日時の変更', rest: '授業のお休み', late: '遅刻', cancel: '授業のキャンセル' };
// 事務員のメモのうち、下で台帳から直接出しているものと同じ話（二重に出さない）
const COVERED = /^(exam-pending|plan-draft|unconfirmed|inbox-stale|effect-stuck)\b/;
const md = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

export async function openItems(c) {
  const today = todayJst(c.now), all = async (sql, ...v) => (await c.db.prepare(sql).bind(...v).all()).results;
  const [families, students, lines, web, requests, outbox, lessons, plans, fees, bills, asks, files, lost] = await Promise.all([
    all('select id, guardianName from families where testOnly = 0'),
    all('select id, familyId, familyName, givenName, status from students order by createdAt, rowid'),
    all("select m.contactId, m.familyId, m.text, m.receivedAt, l.displayName, l.status contactStatus, l.familyId contactFamilyId, l.studentId from lineMessages m left join lineContacts l on l.id = m.contactId where m.status in ('new', 'drafted') order by m.receivedAt, m.rowid"),
    all("select id, name, grade, message, receivedAt from webInquiries where status = 'new' order by receivedAt"),
    all("select r.id, r.studentId, r.kind, r.note, r.receivedAt, l.date, l.start, l.subject from lessonRequests r join lessons l on l.id = r.lessonId where r.status = 'open' order by r.receivedAt"),
    all("select id, familyId, subject, draft, draftAt from lineOutbox o where status = 'draft' and (contactId = '' or exists (select 1 from lineContacts l where l.id = o.contactId and l.familyId = o.familyId and l.status = 'linked')) order by draftAt, rowid"),
    all("select studentId, date, start, subject, createdAt from lessons where status = 'proposed' and date <= ? order by date, start, rowid", addDays(today, 5)),
    all("select studentId, status, startDate, endDate, proposedAt, createdAt from planLines where status = 'proposed' or (status = 'draft' and endDate >= ?) order by startDate, rowid", today),
    all("select f.id, f.studentId, f.decision, f.createdAt, f.reliefRequestedAt, l.date, l.subject from cancellationFees f join lessons l on l.id = f.lessonId where f.decision = 'pending' or f.reliefStatus = 'pending'"),
    all("select id, familyId, month, dueDate from invoices where status = 'confirmed' and dueDate <> '' and dueDate < ? order by dueDate", today),
    all("select id, noteKey, title, recommend, studentId, createdAt from clerkNotes where kind = 'ask' and status = 'open' order by createdAt"),
    all("select count(*) n, min(createdAt) at from inboxItems where status = 'new' and createdAt < ?", new Date(c.now - 86400e3).toISOString()),
    all("select count(*) n, min(createdAt) at from effects where kind in ('mail', 'line') and status = 'failed' and createdAt >= ?", new Date(c.now - 30 * 86400e3).toISOString()),
  ]);
  // 送る予約の入った LINE は、題にいつ送るかを付ける（このままでは送らない予約には付けない。返事の用件がそのまま残る）
  const books = (await bookingViews(c)).filter(b => b.status !== 'stopped' && !b.halt), plan = b => b ? `（${b.when} に送る予約）` : '';
  const kid = new Map(students.map(s => [s.id, s])), fam = new Map(families.map(f => [f.id, f]));
  const surname = id => (students.find(s => s.familyId === id) || {}).familyName || String((fam.get(id) || {}).guardianName || '').split(/[\s　]/)[0];
  const items = [];
  const add = (kind, key, turn, who, x) => { if (who.familyId && !fam.has(who.familyId)) return; items.push({ key: `${kind}:${key}`, kind, turn, familyId: '', family: '', student: '', due: '', detail: '', count: 1, ...who, ...x, since: day(x.since) }); };
  const ofFamily = id => ({ familyId: id, family: surname(id) });
  const ofStudent = id => { const s = kid.get(id); return s ? { ...ofFamily(s.familyId), student: s.givenName } : null; };
  // 同じまとまりの行を 1 件にする（同じ家の同じ日の授業 2 コマなど）
  const group = (rows, keyOf) => { const m = new Map(); for (const r of rows) { const k = keyOf(r); if (k) (m.get(k) || m.set(k, []).get(k)).push(r); } return m; };

  for (const [id, rs] of group(lines, r => r.contactId)) {
    const f = rs[0].familyId || (rs[0].contactStatus === 'linked' ? rs[0].contactFamilyId : ''), s = rs[0].studentId ? ofStudent(rs[0].studentId) : null;
    add('line', id, 'owner', s || (f ? ofFamily(f) : { family: rs[0].displayName || '名前なし' }), { title: 'LINE の返事' + plan(books.find(b => b.kind === 'reply' && b.contactId === id)), since: rs[0].receivedAt, detail: cut(rs.map(r => r.text).join('\n')), count: rs.length });
  }
  for (const r of web) add('web', r.id, 'owner', { family: r.name }, { title: `ホームページの問い合わせ（${r.grade}）`, since: r.receivedAt, detail: cut(r.message) });
  for (const r of requests) { const w = ofStudent(r.studentId); if (w) add('request', r.id, 'owner', w, { title: `${REQUEST[r.kind] || '授業の連絡'}（${md(r.date)} ${r.start} ${r.subject}）`, since: r.receivedAt, due: r.date, detail: cut(r.note) }); }
  for (const r of outbox) add('draft', r.id, 'owner', ofFamily(r.familyId), { title: '送っていない LINE の下書き' + (r.subject ? `（${r.subject}）` : '') + plan(books.find(b => b.draftId === r.id)), since: r.draftAt, detail: cut(r.draft) });
  for (const [k, rs] of group(lessons, r => kid.has(r.studentId) ? kid.get(r.studentId).familyId + ':' + r.date : '')) {
    const names = [...new Set(rs.map(r => kid.get(r.studentId).givenName))];
    add('lesson', k, 'owner', { ...ofFamily(kid.get(rs[0].studentId).familyId), student: names.join('・') }, { title: `${md(rs[0].date)} の授業 ${rs.length} コマの確定`, since: rs.reduce((a, r) => r.createdAt < a ? r.createdAt : a, rs[0].createdAt), due: rs[0].date, detail: rs.map(r => `${r.start} ${r.subject}`).join('、'), count: rs.length });
  }
  for (const [k, rs] of group(plans, r => kid.has(r.studentId) ? `${r.studentId}:${r.startDate.slice(0, 7)}:${r.status}` : '')) {
    const sent = rs[0].status === 'proposed', month = Number(rs[0].startDate.slice(5, 7));
    add('plan', k, sent ? 'family' : 'owner', ofStudent(rs[0].studentId), { title: `${month} 月の受講計画の${sent ? '承認' : '送信'}`, since: sent ? rs[0].proposedAt || rs[0].createdAt : rs[0].createdAt, due: sent ? '' : rs[0].startDate, count: rs.length });
  }
  for (const r of fees) { const w = ofStudent(r.studentId); if (w) add('fee', r.id, 'owner', w, { title: `キャンセル料の判断（${md(r.date)} ${r.subject}）`, since: r.reliefRequestedAt || r.createdAt }); }
  for (const r of bills) add('bill', r.id, 'family', ofFamily(r.familyId), { title: `${Number(r.month.slice(5))} 月分の授業料の入金`, since: r.dueDate });
  for (const t of await pendingTests(c, students.filter(s => s.status !== 'left').map(s => s.id))) add('test', t.eventId, 'family', ofStudent(t.studentId), { title: `${t.title}の結果`, since: t.dateTo });
  for (const n of asks) if (!COVERED.test(n.noteKey)) add('ask', n.id, 'owner', (n.studentId && ofStudent(n.studentId)) || {}, { title: n.title, since: n.createdAt, detail: cut(n.recommend) });
  if (Number(files[0].n)) add('files', 'inbox', 'ai', {}, { title: '提出箱のファイルの振り分け', since: files[0].at, count: Number(files[0].n) });
  if (Number(lost[0].n)) add('lost', 'effects', 'ai', {}, { title: '届かなかったメール・LINE', since: lost[0].at, count: Number(lost[0].n) });
  return { asOf: new Date(c.now).toISOString(), today, items };
}
