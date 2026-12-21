// 学校の行事・長期休み（2026-12-21 本人「学校ごとでよい」）。migrations-v2/0062_school_events.sql
// - 学校（空ならすべての学校）と学年（空なら全学年）に 1 回だけ登録する。生徒ごとの写しは作らず、読むときに生徒の学校名・学年と合わせる
// - 期間は期間のまま 1 件で持つ（終業式と始業式から逆算しない）。長期休み（kind='break'）の間かどうかは breakOn で分かる
// - 生徒ごとのもの（私立入試・本人の都合・定期テスト）は今までどおり sharedEvents。定期テストは結果待ちにつながるので、ここには入れない
import { fail, newId, iso, audit } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, addDays } from './schedule.mjs';

const KINDS = ['event', 'break'];
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
// すべての学校のものは、動作確認用の生徒（testOnly）には付けない（代表の予定表の人数に混ざらないように）
const matches = (e, s) => s.status !== 'left' && (e.school ? e.school === String(s.school || '').trim() : !s.testOnly) && (!e.grade || e.grade === s.grade);
const rowsIn = async (db, from, to) => (await db.prepare('select * from schoolEvents where dateTo >= ? and date <= ? order by date, dateTo, title').bind(from, to).all()).results;

// 生徒たちに当てはまる学校の行事を、生徒の予定（sharedEvents）と同じ形で返す。schoolEventId があるものは、生徒ごとには消せない
export async function schoolEventsFor(db, students, from, to) {
  if (!students.length) return [];
  return (await rowsIn(db, from, to)).flatMap(e => students.filter(s => matches(e, s)).map(s => ({
    id: `${e.id}.${s.id}`, studentId: s.id, kind: 'event', date: e.date, dateTo: e.dateTo, start: '', end: '', title: e.title, createdByKind: 'school', schoolEventId: e.id, schoolBreak: e.kind === 'break', version: e.version,
  })));
}
// その日が長期休みの間か。休みでなければ null
export async function breakOn(db, student, date) {
  const e = (await rowsIn(db, date, date)).find(x => x.kind === 'break' && matches(x, student));
  return e ? { title: e.title, date: e.date, dateTo: e.dateTo } : null;
}

const view = (e, students) => ({ id: e.id, school: e.school, grade: e.grade, kind: e.kind, title: e.title, date: e.date, dateTo: e.dateTo, version: e.version, students: students.filter(s => matches(e, s)).map(fullName) });
const activeStudents = async db => (await db.prepare("select id, familyName, givenName, grade, school, status, testOnly from students where status <> 'left' order by familyKana, familyName, givenName").all()).results;
const schoolsOf = students => { const by = new Map(); for (const s of students) { const k = String(s.school || '').trim(); if (k) by.set(k, [...(by.get(k) || []), { name: fullName(s), grade: s.grade }]); } return [...by].map(([school, list]) => ({ school, students: list })); };

export async function listSchoolEvents(c, b = {}) {
  const today = todayJst(c.now), students = await activeStudents(c.db);
  const rows = await rowsIn(c.db, b.all ? '0000-00-00' : addDays(today, -60), '9999-12-31');
  return { today, schools: schoolsOf(students), events: rows.map(e => view(e, students)), noSchool: students.filter(s => !String(s.school || '').trim() && !s.testOnly).map(fullName) };
}

function input(b, old = {}) {
  const pick = k => String((b[k] !== undefined ? b[k] : old[k]) ?? '').trim();
  const grade = pick('grade'), kind = pick('kind') || 'event', title = pick('title'), date = pick('date');
  const dateTo = b.dateTo !== undefined ? String(b.dateTo || '').trim() || date : b.date !== undefined ? (old.date && old.dateTo ? addDays(validDate(date) ? date : old.date, Math.round((Date.parse(old.dateTo) - Date.parse(old.date)) / 864e5)) : date) : pick('dateTo') || date;
  if (!KINDS.includes(kind)) fail('badKind', '種類を選んでください（行事・長期休み）');
  if (!title || title.length > 60) fail('needTitle', '内容を60文字以内で入れてください（例: 冬休み）');
  if (!validDate(date) || !validDate(dateTo) || dateTo < date || Date.parse(dateTo) - Date.parse(date) > 62 * 864e5) fail('badDate', '日付を確かめてください（期間は 2 か月まで）');
  if (grade.length > 20) fail('tooLong', '学年は20文字までです');
  return { grade, kind, title, date, dateTo };
}

// 新しく: { schools: ['〇〇中学校', …]（すべての学校は ['']）, grade, events: [{ kind, title, date, dateTo }] }。学校 × 行事の数だけ作る（1 枚の年間行事計画をまとめて入れられる）
// 直す: { id, version, 変える項目 }。dryRun で起きることだけ返す
export async function saveSchoolEvents(c, b, by) {
  const students = await activeStudents(c.db), now = iso(c.now);
  if (b.id) {
    const old = await c.db.prepare('select * from schoolEvents where id = ?').bind(String(b.id)).first();
    if (!old) fail('notFound', '学校の行事が見つかりません', 404);
    if (Number(b.version) !== Number(old.version)) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
    const n = { school: old.school, ...input(b, old) };
    if (b.dryRun) return { dryRun: true, events: [view({ ...old, ...n }, students)], mails: 0 };
    const r = await c.db.prepare('update schoolEvents set grade = ?, kind = ?, title = ?, date = ?, dateTo = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?').bind(n.grade, n.kind, n.title, n.date, n.dateTo, now, old.id, old.version).run();
    if (r.meta && r.meta.changes === 0) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
    await audit(c, 'schoolEventUpdate', old.id);
    return { events: [view(await c.db.prepare('select * from schoolEvents where id = ?').bind(old.id).first(), students)], mails: 0 };
  }
  const schools = [...new Set((Array.isArray(b.schools) ? b.schools : []).map(s => String(s ?? '').trim()))], list = Array.isArray(b.events) ? b.events : [];
  if (!schools.length) fail('needSchool', '学校を選んでください');
  if (!list.length || schools.length * list.length > 60) fail('badCount', '行事は 1 回に 60 件までです');
  const known = new Set(schoolsOf(students).map(s => s.school)), unknown = schools.filter(s => s && !known.has(s));
  // 学校名は生徒の登録と 1 文字でも違うと付かないので、どの生徒にも合わない名前は断る
  if (unknown.length) fail('unknownSchool', `「${unknown.join('」「')}」の生徒がいません。生徒の登録と同じ学校名にしてください（${[...known].join('・')}）`);
  const want = schools.flatMap(school => list.map(e => ({ school, ...input({ grade: b.grade, ...e }) })));
  const key = e => [e.school, e.grade, e.title, e.date].join('|');
  if (new Set(want.map(key)).size !== want.length) fail('duplicate', '同じ行事が 2 つ入っています');
  const have = new Set((await rowsIn(c.db, '0000-00-00', '9999-12-31')).map(key));
  const add = want.filter(e => !have.has(key(e))), skipped = want.filter(e => have.has(key(e))); // もうある行事は飛ばす（同じ計画表を読み直しても増えない）
  const rows = add.map(e => ({ id: newId('se'), version: 1, ...e }));
  const out = { events: rows.map(e => view(e, students)), skipped: skipped.map(e => ({ school: e.school, title: e.title, date: e.date })), mails: 0 };
  if (b.dryRun) return { dryRun: true, ...out, events: out.events.map(({ id, version, ...e }) => e) };
  if (rows.length) {
    await c.db.batch(rows.map(e => c.db.prepare('insert into schoolEvents (id, school, grade, kind, title, date, dateTo, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(e.id, e.school, e.grade, e.kind, e.title, e.date, e.dateTo, by, now, now)));
    await audit(c, 'schoolEventAdd', rows[0].id, { count: rows.length });
  }
  return out;
}

async function deleteSchoolEvent(c, b) {
  const e = await c.db.prepare('select id from schoolEvents where id = ?').bind(String(b.id || '')).first();
  if (!e) fail('notFound', '学校の行事が見つかりません', 404);
  await c.db.prepare('delete from schoolEvents where id = ?').bind(e.id).run();
  await audit(c, 'schoolEventDelete', e.id);
  return {};
}

export const schoolEventRoutes = {
  'schools/events/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listSchoolEvents(c, b); },
  'schools/events/save': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return saveSchoolEvents(c, b, 'staff:' + me.id); },
  'schools/events/delete': async (c, b) => { await requireStaff(c, b, 'manager'); return deleteSchoolEvent(c, b); },
  // MCP（書き込みの鍵。消すのは管理画面）
  'mcp/schools/events/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listSchoolEvents(c, b); },
  'mcp/schools/events/save': async (c, b) => { await requireStaff(c, b, 'manager'); return saveSchoolEvents(c, b, c.clerk ? 'clerk' : 'service'); },
};
