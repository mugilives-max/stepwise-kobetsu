// テストの日程（2026-11-27 本人「模試とかをまとめて登録しておくような受け皿」）。migrations-v2/0044_test_sessions.sql
// - 「北辰テスト 3年7回・12/6」を 1 回だけ登録し、受ける生徒を選ぶ。受ける生徒それぞれに生徒の予定（sharedEvents の kind='test'、題名「北辰テスト（3年7回）」）を作って sessionId でつなぐ
// - 日付・回を直すと、つながる生徒の予定もそろえて直る。生徒を外すと、その生徒の予定は消える（結果が入っている生徒は外せない）
// - 結果（exams.eventId）・結果待ち・月の予定表・保護者や生徒のページ・代表のカレンダー（1 つの予定にまとまる。tentative-calendar.mjs）は、生徒の予定のまま動く
import { fail, newId, iso, audit, selectIn } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, addDays } from './schedule.mjs';

export const SERIES = ['北辰テスト', '東部地区テスト', '英検', '漢検', '数検'];
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t));
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
export const sessionTitle = s => `${s.series}（${s.name}）`;

function sessionInput(b, old = {}) {
  const pick = k => (b[k] !== undefined ? String(b[k] ?? '').trim() : String(old[k] ?? ''));
  const series = pick('series'), name = pick('name'), date = pick('date'), start = pick('start'), end = pick('end'), grade = pick('grade'), note = pick('note');
  // 日付だけ直したときは、終わる日も同じ日数だけずらす
  const span = old.date && old.dateTo ? Math.round((Date.parse(old.dateTo) - Date.parse(old.date)) / 864e5) : 0;
  const dateTo = b.dateTo !== undefined && String(b.dateTo).trim() ? String(b.dateTo).trim() : b.date !== undefined && old.date ? addDays(date, span) : pick('dateTo') || date;
  if (!series || series.length > 20) fail('badSeries', '何の試験かを入れてください（北辰テスト・東部地区テスト・英検 など）');
  if (!name || name.length > 30) fail('badName', '回を入れてください（例: 3年7回）');
  if (!validDate(date) || !validDate(dateTo) || dateTo < date || Date.parse(dateTo) - Date.parse(date) > 31 * 864e5) fail('badDate', '日付を確かめてください');
  if ((start || end) && (!validTime(start) || !validTime(end) || end <= start)) fail('badTime', '時間帯を確かめてください（開始 < 終了）');
  if (grade.length > 20 || note.length > 300) fail('tooLong', '学年は20文字、メモは300文字までです');
  return { series, name, date, dateTo, start, end, grade, note };
}

async function membersOf(c, ids) {
  if (!ids.length) return {};
  const rows = await selectIn(c.db, `select se.id eventId, se.sessionId, se.studentId, s.familyName, s.givenName, s.grade, (select e.id from exams e where e.eventId = se.id limit 1) examId
    from sharedEvents se join students s on s.id = se.studentId where se.sessionId in {in} order by s.familyKana, s.familyName, s.givenName`, ids);
  const out = {};
  for (const r of rows) (out[r.sessionId] ||= []).push({ studentId: r.studentId, name: fullName(r), grade: r.grade, eventId: r.eventId, examId: r.examId || '', hasResult: !!r.examId });
  return out;
}
const view = (s, members = []) => ({ id: s.id, series: s.series, name: s.name, title: sessionTitle(s), date: s.date, dateTo: s.dateTo, start: s.start, end: s.end, grade: s.grade, note: s.note, version: s.version, members, results: members.filter(m => m.hasResult).length });

export async function listSessions(c, b = {}) {
  const today = todayJst(c.now), from = b.all ? '0000-00-00' : addDays(today, -60);
  const rows = (await c.db.prepare('select * from testSessions where dateTo >= ? order by date, series, name').bind(from).all()).results;
  const members = await membersOf(c, rows.map(r => r.id));
  return { today, sessions: rows.map(r => view(r, members[r.id] || [])), series: SERIES };
}

// 登録・直す。studentIds を渡したときだけ、受ける生徒をその顔ぶれにそろえる。dryRun で起きることだけ返す
export async function saveSession(c, b, by) {
  const old = b.id ? await c.db.prepare('select * from testSessions where id = ?').bind(String(b.id)).first() : null;
  if (b.id && !old) fail('notFound', 'テストの日程が見つかりません', 404);
  if (old && Number(b.version) !== Number(old.version)) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
  const n = sessionInput(b, old || {});
  // 同じ回は同じ年度に 1 つだけ（2026-11-27 本人「北辰テストは全生徒同じタイミングで受ける模試なので、複数存在することはありません」）。日付が違っても止める
  const fy = d => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); return m >= 4 ? y : y - 1; };
  const same = (await c.db.prepare('select id, date from testSessions where series = ? and name = ?').bind(n.series, n.name).all()).results.filter(x => x.id !== (old && old.id) && fy(x.date) === fy(n.date));
  if (same.length) fail('duplicate', `${sessionTitle(n)} は ${same[0].date} にもう登録されています（同じ回は 1 年度に 1 つ）`, 409, { sessionId: same[0].id });
  const current = old ? ((await membersOf(c, [old.id]))[old.id] || []) : [];
  let add = [], remove = [];
  if (Array.isArray(b.studentIds)) {
    const want = [...new Set(b.studentIds.map(String))];
    const students = want.length ? await selectIn(c.db, "select * from students where id in {in} and status <> 'left'", want) : [];
    if (students.length !== want.length) fail('notFound', '生徒が見つかりません（退塾した生徒は選べません）', 404);
    const have = new Set(current.map(m => m.studentId));
    add = students.filter(s => !have.has(s.id)).map(s => ({ studentId: s.id, name: fullName(s) }));
    remove = current.filter(m => !want.includes(m.studentId));
    const locked = remove.filter(m => m.hasResult);
    if (locked.length) fail('hasResult', `${locked.map(m => m.name).join('・')}さんは結果が入っているので外せません`, 409);
  }
  const plan = { session: { ...n, title: sessionTitle(n) }, add: add.map(a => a.name), remove: remove.map(m => m.name), keep: current.filter(m => !remove.includes(m)).map(m => m.name), mails: 0 };
  if (b.dryRun) return { dryRun: true, plan };
  const now = iso(c.now), id = old ? old.id : newId('ts'), title = sessionTitle(n);
  const stmts = [];
  if (old) stmts.push(c.db.prepare('update testSessions set series = ?, name = ?, date = ?, dateTo = ?, start = ?, end = ?, grade = ?, note = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?')
    .bind(n.series, n.name, n.date, n.dateTo, n.start, n.end, n.grade, n.note, now, id, old.version));
  else stmts.push(c.db.prepare('insert into testSessions (id, series, name, date, dateTo, start, end, grade, note, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, n.series, n.name, n.date, n.dateTo, n.start, n.end, n.grade, n.note, by, now, now));
  // つながる生徒の予定をそろえる
  if (old) stmts.push(c.db.prepare("update sharedEvents set title = ?, date = ?, dateTo = ?, start = ?, end = ?, updatedAt = ?, version = version + 1 where sessionId = ?").bind(title, n.date, n.dateTo, n.start, n.end, now, id));
  for (const a of add) stmts.push(c.db.prepare("insert into sharedEvents (id, studentId, kind, date, dateTo, start, end, title, createdByKind, createdById, sessionId, createdAt, updatedAt) values (?, ?, 'test', ?, ?, ?, ?, ?, 'staff', ?, ?, ?, ?)")
    .bind(newId('ev'), a.studentId, n.date, n.dateTo, n.start, n.end, title, by, id, now, now));
  for (const m of remove) stmts.push(c.db.prepare('delete from sharedEvents where id = ? and sessionId = ?').bind(m.eventId, id));
  await c.db.batch(stmts);
  await audit(c, old ? 'testSessionUpdate' : 'testSessionCreate', id, { add: add.length, remove: remove.length });
  const s = await c.db.prepare('select * from testSessions where id = ?').bind(id).first();
  return { session: view(s, (await membersOf(c, [id]))[id] || []), plan };
}

async function deleteSession(c, b) {
  const s = await c.db.prepare('select * from testSessions where id = ?').bind(String(b.id || '')).first();
  if (!s) fail('notFound', 'テストの日程が見つかりません', 404);
  const members = (await membersOf(c, [s.id]))[s.id] || [];
  if (members.some(m => m.hasResult)) fail('hasResult', '結果が入っている生徒がいるので消せません', 409);
  await c.db.batch([c.db.prepare('delete from sharedEvents where sessionId = ?').bind(s.id), c.db.prepare('delete from testSessions where id = ?').bind(s.id)]);
  await audit(c, 'testSessionDelete', s.id, { members: members.length });
  return {};
}

// 今までの生徒ごとのテストの予定から、日程をまとめて作る（「北辰テスト（3年7回）」の形で、同じ題名・日付のもの）。dryRun で見るだけ
async function adoptSessions(c, b, by) {
  const rows = (await c.db.prepare("select se.*, s.familyName, s.givenName from sharedEvents se join students s on s.id = se.studentId where se.kind = 'test' and se.sessionId = '' order by se.date").all()).results;
  const groups = new Map();
  for (const e of rows) {
    const m = /^(.+?)（(.+)）$/.exec(String(e.title || '').trim());
    if (!m || !SERIES.includes(m[1])) continue; // 学校ごとの定期テストはまとめない
    const k = [m[1], m[2], e.date, e.dateTo, e.start, e.end].join('|');
    if (!groups.has(k)) groups.set(k, { series: m[1], name: m[2], date: e.date, dateTo: e.dateTo, start: e.start, end: e.end, events: [] });
    groups.get(k).events.push(e);
  }
  const out = [], now = iso(c.now);
  for (const g of groups.values()) {
    const existing = await c.db.prepare('select * from testSessions where series = ? and name = ? and date = ?').bind(g.series, g.name, g.date).first();
    out.push({ title: `${g.series}（${g.name}）`, date: g.date, students: g.events.map(fullName), joins: existing ? existing.id : '' });
    if (b.dryRun) continue;
    const id = existing ? existing.id : newId('ts');
    const stmts = existing ? [] : [c.db.prepare('insert into testSessions (id, series, name, date, dateTo, start, end, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, g.series, g.name, g.date, g.dateTo, g.start, g.end, by, now, now)];
    for (const e of g.events) stmts.push(c.db.prepare("update sharedEvents set sessionId = ? where id = ? and sessionId = ''").bind(id, e.id));
    await c.db.batch(stmts);
  }
  if (!b.dryRun) await audit(c, 'testSessionAdopt', '', { sessions: out.length });
  return { dryRun: !!b.dryRun, sessions: out };
}

export const testSessionRoutes = {
  'tests/sessions/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listSessions(c, b); },
  'tests/sessions/save': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return saveSession(c, b, 'staff:' + me.id); },
  'tests/sessions/delete': async (c, b) => { await requireStaff(c, b, 'manager'); return deleteSession(c, b); },
  'tests/sessions/adopt': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return adoptSessions(c, b, 'staff:' + me.id); },
  // MCP（会話の AI は登録まで、事務員は読むだけ）
  'mcp/tests/sessions/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listSessions(c, b); },
  'mcp/tests/sessions/save': async (c, b) => { await requireStaff(c, b, 'manager'); return saveSession(c, b, c.clerk ? 'clerk' : 'service'); },
};
