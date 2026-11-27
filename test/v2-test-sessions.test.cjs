'use strict';
// テストの日程（模試などを 1 回だけ登録して、受ける生徒をぶら下げる。2026-11-27 本人）。cf/v2/test-sessions.mjs・0044_test_sessions.sql
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = async (givenName, grade) => (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName, grade, baseRate30: 1500 })).student;
  const a = await kid('一郎', '中3'), b = await kid('花子', '中3'), c = await kid('次郎', '中1');
  const events = sid => h.rows("select title, date, sessionId from sharedEvents where studentId = ? and kind = 'test'", sid);
  return { h, auth, a, b, c, events };
}

test('a session is registered once; each chosen student gets a test event; moving the date moves every event; removing a student removes only theirs', async () => {
  const { h, auth, a, b, c, events } = await world();
  const base = { auth, series: '北辰テスト', name: '3年7回', date: '2026-12-06', grade: '中3' };
  const dry = await h.ok('tests/sessions/save', { ...base, studentIds: [a.id, b.id], dryRun: true });
  assert.deepEqual([dry.plan.session.title, dry.plan.add.length, dry.plan.mails], ['北辰テスト（3年7回）', 2, 0]);
  assert.equal(h.rows('select count(*) n from testSessions')[0].n, 0, 'dryRun は書かない');
  const s = (await h.ok('tests/sessions/save', { ...base, studentIds: [a.id, b.id] })).session;
  assert.deepEqual(s.members.map(m => m.name).sort(), ['【テスト】架空 一郎', '【テスト】架空 花子']);
  assert.deepEqual(events(a.id).map(e => [e.title, e.date, e.sessionId]), [['北辰テスト（3年7回）', '2026-12-06', s.id]]);
  assert.equal((await h.call('tests/sessions/save', { ...base })).error.code, 'duplicate', '同じ回・同じ日は 1 つだけ');
  assert.equal((await h.call('tests/sessions/save', { ...base, date: '2026-12-20' })).error.code, 'duplicate', '日付が違っても同じ年度の同じ回は 1 つだけ');
  assert.equal((await h.ok('tests/sessions/save', { ...base, date: '2027-12-05' })).session.title, '北辰テスト（3年7回）', '次の年度の同じ回は登録できる');
  // 日付を直すと、つながる生徒の予定もそろう
  const moved = (await h.ok('tests/sessions/save', { auth, id: s.id, version: s.version, date: '2026-12-13' })).session;
  assert.deepEqual([events(a.id)[0].date, events(b.id)[0].date], ['2026-12-13', '2026-12-13']);
  // 受ける生徒をそろえる: 花子さんを外し、次郎さんを足す
  const next = (await h.ok('tests/sessions/save', { auth, id: s.id, version: moved.version, studentIds: [a.id, c.id] })).session;
  assert.deepEqual(next.members.map(m => m.name).sort(), ['【テスト】架空 一郎', '【テスト】架空 次郎']);
  assert.equal(events(b.id).length, 0);
  // 結果が入った生徒は外せない・日程ごと消せない
  // 結果を結びつける（実施日は今日までしか入れられないので、台帳に直接入れる）
  h.db2._sqlite.prepare("insert into exams (id, studentId, kind, series, name, date, grade, eventId, createdAt, updatedAt) values ('ex_t', ?, 'mock', '北辰テスト', '3年7回', '2026-12-13', '中3', ?, '', '')").run(a.id, h.rows('select id from sharedEvents where studentId = ?', a.id)[0].id);
  const linked = h.rows("select count(*) n from exams where eventId <> ''")[0].n;
  assert.equal(linked, 1, '結果を結びつけた');
  {
    assert.equal((await h.call('tests/sessions/save', { auth, id: s.id, version: next.version, studentIds: [c.id] })).error.code, 'hasResult');
    assert.equal((await h.call('tests/sessions/delete', { auth, id: s.id })).error.code, 'hasResult');
  }
  const list = await h.ok('tests/sessions/list', { auth });
  assert.equal(list.sessions.length, 2, '今年度と次の年度');
});

test('adopt: existing per-student 北辰 events with the same title and date become one session; school tests are left alone', async () => {
  const { h, auth, a, b, c, events } = await world();
  for (const s of [a, b]) await h.ok('schedule/events/add', { auth, studentId: s.id, kind: 'test', title: '北辰テスト（3年6回）', date: '2026-11-08' });
  await h.ok('schedule/events/add', { auth, studentId: c.id, kind: 'test', title: '2学期期末テスト', date: '2026-11-19' });
  const dry = await h.ok('tests/sessions/adopt', { auth, dryRun: true });
  assert.deepEqual(dry.sessions.map(x => [x.title, x.students.length]), [['北辰テスト（3年6回）', 2]]);
  await h.ok('tests/sessions/adopt', { auth });
  const id = events(a.id)[0].sessionId;
  assert.ok(id && events(b.id)[0].sessionId === id, '同じ日程につながる');
  assert.equal(events(c.id)[0].sessionId, '', '学校の定期テストはまとめない');
  const again = await h.ok('tests/sessions/adopt', { auth });
  assert.equal(again.sessions.length, 0, '2 回目は何もしない');
});
