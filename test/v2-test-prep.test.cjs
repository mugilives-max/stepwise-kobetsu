'use strict';
// テスト前（2026-11-27 本人「テストの少なくとも 2 週間前、できれば 3 回分はテスト対策」）。cf/v2/test-prep.mjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

test('upcoming tests within 3 weeks show the prep lessons in the 14 days before; fewer than 3 is short; drafts do not count', async () => {
  const h = await createV2(); const auth = await h.owner();
  const me = (await h.ok('staff/me', { auth })).me;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const t0 = (await h.ok('home/today', { auth })).today;
  const day = n => new Date(Date.parse(t0 + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  await h.ok('schedule/events/add', { auth, studentId: kid.id, kind: 'test', title: '期末テスト', date: day(10), dateTo: day(11) });
  await h.ok('schedule/events/add', { auth, studentId: kid.id, kind: 'test', title: '遠いテスト', date: day(40) });
  const lesson = (n, send) => h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: day(n), start: '18:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send, force: true });
  await lesson(2, 'decide'); await lesson(5, 'show'); await lesson(7, 'hold'); await lesson(12, 'show');
  let p = (await h.ok('home/today', { auth })).testPrep;
  assert.deepEqual(p.map(x => [x.title, x.daysLeft, x.firm, x.planned, x.drafts, x.short]), [['期末テスト', 10, 1, 1, 1, true]], '3 週間より先のテストは出ない。テストの日より後の授業は数えない');
  assert.deepEqual(p[0].window, { from: day(-4), to: day(9) });
  await lesson(8, 'show');
  p = (await h.ok('tests/prep', { auth })).prep;
  assert.equal(p[0].short, false, '確定 1・調整中 2 で 3 回');
});
