'use strict';
// 学校の行事・長期休み（学校と学年に 1 回だけ登録し、当てはまる生徒に自動で出す。2026-12-21 本人）。cf/v2/school-events.mjs・0062_school_events.sql
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

async function world() {
  const h = await createV2(); await h.owner(); h.clock = Date.parse('2026-12-28T09:00:00+09:00');
  const { auth } = await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' });
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = async (givenName, grade, school) => (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName, grade, school, baseRate30: 1500 })).student;
  const a = await kid('一郎', '中3', '架空第一中学校'), b = await kid('花子', '中1', '架空第二中学校'), c = await kid('次郎', '高1', '');
  h.db2._sqlite.prepare('update students set testOnly = 0').run();
  const month = async () => (await h.ok('schedule/staff/range', { auth, from: '2026-12-20', to: '2027-02-28' })).events.map(e => [e.title, e.studentId, e.date, e.dateTo, !!e.schoolBreak]);
  return { h, auth, a, b, c, kid, month };
}
const BREAK = { kind: 'break', title: '冬休み', date: '2026-12-25', dateTo: '2027-01-07' };

test('one registration per school shows up for its students only, stays one period, and never writes per-student events', async () => {
  const { h, auth, a, b, kid, month } = await world();
  const body = { auth, schools: ['架空第一中学校', '架空第二中学校'], events: [BREAK, { title: '始業式', date: '2027-01-08' }] };
  const dry = await h.ok('schools/events/save', { ...body, dryRun: true });
  assert.deepEqual([dry.events.length, dry.mails, h.rows('select count(*) n from schoolEvents')[0].n], [4, 0, 0], 'dryRun は書かない');
  await h.ok('schools/events/save', body);
  assert.deepEqual((await month()).filter(e => e[0] === '冬休み').sort((x, y) => x[1].localeCompare(y[1])), [a, b].map(s => ['冬休み', s.id, '2026-12-25', '2027-01-07', true]).sort((x, y) => x[1].localeCompare(y[1])));
  assert.equal(h.rows('select count(*) n from sharedEvents')[0].n, 0);
  const again = await h.ok('schools/events/save', body);
  assert.deepEqual([again.events.length, again.skipped.length], [0, 4], '同じ計画表を入れ直しても増えない');
  const late = await kid('三郎', '中2', '架空第一中学校'); h.db2._sqlite.prepare('update students set testOnly = 0').run();
  assert.ok((await month()).some(e => e[0] === '冬休み' && e[1] === late.id), 'あとから入った生徒にも付く');
  assert.equal((await h.call('schools/events/save', { ...body, schools: ['第一中'] })).error.code, 'unknownSchool');
});

test('break status is read from the period; grade and all-school events reach only matching students', async () => {
  const { h, auth, a, b, c, month } = await world();
  await h.ok('schools/events/save', { auth, schools: ['架空第一中学校'], events: [BREAK] });
  await h.ok('schools/events/save', { auth, schools: [''], grade: '中3', events: [{ title: '公立高校入試（学力検査）', date: '2027-02-25' }] });
  const hub = async id => (await h.ok('students/hub', { auth, studentId: id })).onBreak;
  assert.deepEqual(await hub(a.id), { title: '冬休み', date: '2026-12-25', dateTo: '2027-01-07' });
  assert.equal(await hub(b.id), null); assert.equal(await hub(c.id), null);
  assert.deepEqual((await month()).filter(e => e[0].startsWith('公立')).map(e => e[1]), [a.id]);
  h.clock = Date.parse('2027-01-08T00:30:00+09:00');
  assert.equal(await hub(a.id), null, '始業式の日は休みではない');
});

test('editing needs the current version; moving the start keeps the length; delete removes it from every student', async () => {
  const { h, auth, month } = await world();
  const e = (await h.ok('schools/events/save', { auth, schools: ['架空第一中学校'], events: [BREAK] })).events[0];
  const next = (await h.ok('schools/events/save', { auth, id: e.id, version: e.version, date: '2026-12-26' })).events[0];
  assert.deepEqual([next.date, next.dateTo, next.title], ['2026-12-26', '2027-01-08', '冬休み']);
  assert.equal((await h.call('schools/events/save', { auth, id: e.id, version: e.version, title: '冬季休業' })).error.code, 'conflict');
  await h.ok('schools/events/delete', { auth, id: e.id });
  assert.deepEqual(await month(), []);
});

test('long periods are drawn on their first and last day only', async () => {
  const { spanMark } = await import('../assets/v2/event-span.js');
  const e = { ...BREAK, kind: 'event' }, m = d => spanMark(e, d);
  assert.deepEqual([m('2026-12-25'), m('2026-12-26'), m('2027-01-07')], ['start', 'mid', 'end']);
  assert.equal(spanMark({ kind: 'event', date: '2027-02-17', dateTo: '2027-02-18' }, '2027-02-17'), '', '2 日間は毎日出す');
  assert.equal(spanMark({ kind: 'test', date: '2026-12-01', dateTo: '2026-12-07' }, '2026-12-03'), '', 'テストは毎日出す');
});
