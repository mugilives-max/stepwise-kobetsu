// 生徒のこと（志望校・部活・やりたいこと・その他）と面談の記録（2026-11-27 本人）。cf/migrations-v2/0042_student_profile.sql
// - 志望校は一覧（順位・学校名・ひとこと・いつから）。変わったら前の行に endedOn を入れて「前の志望」として残す
// - 部活・やりたいこと・その他は 1 つの文章（students.profileNote）
// - 見るのは教室管理者と担当の講師（students/hub）。書くのは教室管理者
// - 面談の記録は教室管理者だけ。予定の面談（meetings）につけるか、電話・立ち話など予定に無いものを日付と相手（家族）で直接足す
// 保護者・生徒のページには出さない。メールは届かない
import { fail, iso, newId, audit } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst } from './schedule.mjs';

export const RANKS = [1, 2, 3, 9];
export const rankLabel = r => (Number(r) === 9 ? '併願' : `第${Number(r)}志望`);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const goalView = g => ({ id: g.id, rank: g.rank, rankLabel: rankLabel(g.rank), school: g.school, note: g.note, since: g.since, endedOn: g.endedOn, version: g.version });

// 生徒のこと: { note, goals: 今の志望（順位の順）, past: 前の志望（新しく外れた順） }
export async function studentProfile(db, studentId) {
  const s = await db.prepare('select profileNote from students where id = ?').bind(studentId).first();
  const rows = (await db.prepare('select * from studentGoals where studentId = ? order by rank, since, createdAt').bind(studentId).all()).results;
  return {
    note: (s && s.profileNote) || '',
    goals: rows.filter(g => !g.endedOn).map(goalView),
    past: rows.filter(g => g.endedOn).sort((a, b) => b.endedOn.localeCompare(a.endedOn) || b.since.localeCompare(a.since)).map(goalView),
  };
}

// 面談の記録（家族ごと、新しい順）: 予定の面談（取りやめを除く。記録が無くても出す）と、直接足した記録
export async function meetingLog(db, familyId) {
  if (!familyId) return [];
  const meetings = (await db.prepare("select * from meetings where familyId = ? and status <> 'cancelled' order by date desc, start desc").bind(familyId).all()).results;
  const recs = (await db.prepare('select * from meetingRecords where familyId = ? or meetingId in (select id from meetings where familyId = ?)').bind(familyId, familyId).all()).results;
  const byMeeting = Object.fromEntries(recs.filter(r => r.meetingId).map(r => [r.meetingId, r]));
  const items = meetings.map(m => { const r = byMeeting[m.id]; return { kind: 'meeting', meetingId: m.id, id: r ? r.id : '', date: m.date, start: m.start, minutes: m.minutes, title: m.title || '面談', studentId: m.studentId, body: r ? r.body : '', version: r ? r.version : 0, updatedAt: r ? r.updatedAt : '' }; })
    .concat(recs.filter(r => !r.meetingId).map(r => ({ kind: 'direct', meetingId: '', id: r.id, date: r.date, start: '', minutes: 0, title: r.title, studentId: r.studentId, body: r.body, version: r.version, updatedAt: r.updatedAt })));
  return items.sort((a, b) => b.date.localeCompare(a.date) || String(b.start).localeCompare(String(a.start)) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function studentRow(c, id) {
  const s = await c.db.prepare('select id, familyId, profileNote from students where id = ?').bind(String(id || '')).first();
  if (!s) fail('notFound', '生徒が見つかりません', 404);
  return s;
}
function goalInput(b) {
  const school = String(b.school || '').trim(), note = String(b.note || '').trim(), rank = Number(b.rank || 1), since = String(b.since || '').trim();
  if (!school) fail('needSchool', '学校名を入れてください');
  if (school.length > 60) fail('tooLong', '学校名は60文字以内にしてください');
  if (note.length > 200) fail('tooLong', 'ひとことは200文字以内にしてください');
  if (!RANKS.includes(rank)) fail('badRank', '順位は第1〜第3志望か併願から選んでください');
  if (since && !validDate(since)) fail('badDate', 'いつからの日付を確かめてください');
  return { school, note, rank, since };
}

// 志望校を足す。第 n 志望（1〜3）を足すと、同じ順位の今の志望は前の志望になる（endedOn = 新しい志望のいつから）。併願は足すだけ
export async function addGoal(c, studentId, input, dry = false) {
  const g = goalInput(input), since = g.since || todayJst(c.now);
  const replaced = g.rank === 9 ? [] : (await c.db.prepare("select * from studentGoals where studentId = ? and endedOn = '' and rank = ?").bind(studentId, g.rank).all()).results;
  if (dry) return { added: { ...g, since, rankLabel: rankLabel(g.rank) }, becomesPast: replaced.map(goalView) };
  const id = newId('goal'), now = iso(c.now);
  await c.db.prepare('insert into studentGoals (id, studentId, rank, school, note, since, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, studentId, g.rank, g.school, g.note, since, now, now).run();
  for (const r of replaced) await c.db.prepare('update studentGoals set endedOn = ?, updatedAt = ?, version = version + 1 where id = ?').bind(since < r.since ? r.since : since, now, r.id).run();
  await audit(c, 'studentGoalAdd', id, { studentId, replaced: replaced.map(r => r.id) });
  return { id, becomesPast: replaced.map(goalView) };
}
export async function goalRow(c, id, studentId) {
  const g = await c.db.prepare('select * from studentGoals where id = ?').bind(String(id || '')).first();
  if (!g || (studentId && g.studentId !== studentId)) fail('notFound', '志望校が見つかりません', 404);
  return g;
}
// 書き間違いを直す（順位・学校名・ひとこと・いつから）。前の志望に動かすのは endGoal
export async function updateGoal(c, g, input) {
  const v = goalInput({ rank: g.rank, school: g.school, note: g.note, since: g.since, ...input });
  if (input.version !== undefined && Number(input.version) !== g.version) fail('conflict', 'ほかで直されました。開き直してください', 409);
  await c.db.prepare('update studentGoals set rank = ?, school = ?, note = ?, since = ?, updatedAt = ?, version = version + 1 where id = ?').bind(v.rank, v.school, v.note, v.since || g.since, iso(c.now), g.id).run();
  await audit(c, 'studentGoalUpdate', g.id);
}
export async function endGoal(c, g, endedOn) {
  if (g.endedOn) fail('alreadyPast', 'もう前の志望です', 409);
  const d = endedOn || todayJst(c.now);
  if (!validDate(d)) fail('badDate', '日付を確かめてください');
  await c.db.prepare('update studentGoals set endedOn = ?, updatedAt = ?, version = version + 1 where id = ?').bind(d, iso(c.now), g.id).run();
  await audit(c, 'studentGoalEnd', g.id);
}

export async function saveProfileNote(c, studentId, note) {
  const v = String(note || '').trim();
  if (v.length > 2000) fail('tooLong', '生徒のことは2000文字以内にしてください');
  await c.db.prepare('update students set profileNote = ?, updatedAt = ? where id = ?').bind(v, iso(c.now), studentId).run();
  await audit(c, 'studentProfileNote', studentId);
  return v;
}

// 面談の記録を書く。meetingId があれば予定の面談につける（1 つの面談に 1 つ。あれば書き直す）。無ければ id で直すか、familyId と date で直接足す
export async function meetingRecordTarget(c, b) {
  if (b.meetingId) {
    const m = await c.db.prepare('select * from meetings where id = ?').bind(String(b.meetingId)).first();
    if (!m || m.status === 'cancelled') fail('notFound', '面談が見つかりません', 404);
    if (!m.familyId && !m.withName) fail('notFound', '面談が見つかりません', 404);
    const rec = await c.db.prepare('select * from meetingRecords where meetingId = ?').bind(m.id).first();
    return { meeting: m, rec, familyId: m.familyId, date: m.date, title: m.title || '面談', studentId: m.studentId };
  }
  if (b.id) {
    const rec = await c.db.prepare('select * from meetingRecords where id = ?').bind(String(b.id)).first();
    if (!rec) fail('notFound', '面談の記録が見つかりません', 404);
    return { meeting: null, rec, familyId: rec.familyId, date: rec.date, title: rec.title, studentId: rec.studentId };
  }
  const familyId = String(b.familyId || '');
  if (!familyId || !(await c.db.prepare('select id from families where id = ?').bind(familyId).first())) fail('needFamily', '相手（契約者）を選んでください');
  if (!validDate(b.date)) fail('badDate', '日付を入れてください');
  return { meeting: null, rec: null, familyId, date: String(b.date), title: '', studentId: String(b.studentId || '') };
}
export function meetingRecordInput(t, b) {
  const body = String(b.body || '').trim(), title = t.meeting ? t.title : String(b.title === undefined ? t.title : b.title || '').trim();
  if (!body) fail('needBody', '記録の文を入れてください');
  if (body.length > 4000) fail('tooLong', '記録は4000文字以内にしてください');
  if (title.length > 40) fail('tooLong', '形は40文字以内にしてください');
  const date = !t.meeting && b.date !== undefined ? String(b.date) : t.date;
  if (!validDate(date)) fail('badDate', '日付を確かめてください');
  return { body, title, date };
}
export async function saveMeetingRecord(c, t, v, version) {
  const now = iso(c.now);
  if (t.rec) {
    if (version !== undefined && version !== null && version !== '' && Number(version) !== t.rec.version) fail('conflict', 'ほかで直されました。開き直してください', 409);
    await c.db.prepare('update meetingRecords set body = ?, title = ?, date = ?, authorId = ?, updatedAt = ?, version = version + 1 where id = ?').bind(v.body, v.title, v.date, c.actor ? c.actor.id : '', now, t.rec.id).run();
    await audit(c, 'meetingRecordUpdate', t.rec.id);
    return t.rec.id;
  }
  const id = newId('mr');
  await c.db.prepare('insert into meetingRecords (id, meetingId, familyId, studentId, date, title, body, authorId, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, t.meeting ? t.meeting.id : '', t.familyId, t.studentId || '', v.date, v.title, v.body, c.actor ? c.actor.id : '', now, now).run();
  await audit(c, 'meetingRecordAdd', id);
  return id;
}

export const profileRoutes = {
  // 部活・やりたいこと・その他（教室管理者）
  'students/profile/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentRow(c, b.studentId);
    return { profile: { ...(await studentProfile(c.db, s.id)), note: await saveProfileNote(c, s.id, b.note) } };
  },
  // 志望校（教室管理者）。id があれば直す、無ければ足す
  'students/goals/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentRow(c, b.studentId);
    if (b.id) await updateGoal(c, await goalRow(c, b.id, s.id), b);
    else await addGoal(c, s.id, b);
    return { profile: await studentProfile(c.db, s.id) };
  },
  'students/goals/end': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const g = await goalRow(c, b.id);
    await endGoal(c, g, b.endedOn);
    return { profile: await studentProfile(c.db, g.studentId) };
  },
  // 入れ間違いだけ（志望が変わったときは前の志望として残す）
  'students/goals/delete': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const g = await goalRow(c, b.id);
    await c.db.prepare('delete from studentGoals where id = ?').bind(g.id).run();
    await audit(c, 'studentGoalDelete', g.id, { school: g.school });
    return { profile: await studentProfile(c.db, g.studentId) };
  },
  // 面談の記録（教室管理者）
  'meetings/records/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    let t;
    if (!b.meetingId && !b.id && b.studentId && !b.familyId) { const s = await studentRow(c, b.studentId); t = await meetingRecordTarget(c, { ...b, familyId: s.familyId }); }
    else t = await meetingRecordTarget(c, b);
    const id = await saveMeetingRecord(c, t, meetingRecordInput(t, b), b.version);
    return { id, log: await meetingLog(c.db, t.familyId) };
  },
  'meetings/records/delete': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const rec = await c.db.prepare('select * from meetingRecords where id = ?').bind(String(b.id || '')).first();
    if (!rec) fail('notFound', '面談の記録が見つかりません', 404);
    await c.db.prepare('delete from meetingRecords where id = ?').bind(rec.id).run();
    await audit(c, 'meetingRecordDelete', rec.id, { meetingId: rec.meetingId, date: rec.date });
    const fam = rec.familyId || ((await c.db.prepare('select familyId from meetings where id = ?').bind(rec.meetingId).first()) || {}).familyId || '';
    return { log: await meetingLog(c.db, fam) };
  },
};
