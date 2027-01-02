'use strict';
// 休校（2027-01-02 本人）: 教室全体・終日の休みの日付だけを、保護者・生徒の予定に出す。
// 講師ひとりの休み・時間帯だけの休み・メモ（理由）は出さない。時計は 2026-10-02 12:00（日本時間）から始まる。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const RANGE = { from: '2026-10-01', to: '2026-10-31' };

test('families and students see whole-classroom, all-day closures as dates only; never one teacher\'s days off, part-day ones or the note', async () => {
  const h = await createV2(), auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const see = async () => (await h.ok('family/schedule', { auth: parent, ...RANGE }));
  await h.ok('schedule/unavailability/add', { auth, staffId: '', date: '2026-10-09', note: '塾の中のメモ' });
  assert.deepEqual((await see()).closures, ['2026-10-09'], '生徒がまだいない家族にも出る');
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500, deliveryMode: 'in_person' })).student;
  const k = new URL(kid.link).searchParams.get('k'), mails = h.mails().length;
  const extra = (await h.ok('schedule/unavailability/add', { auth, staffId: '', date: '2026-10-10', note: '塾の中のメモ' })).id;
  await h.ok('schedule/unavailability/add', { auth, staffId: '', date: '2026-10-10' });
  await h.ok('schedule/unavailability/add', { auth, date: '2026-10-12', note: '塾の中のメモ' });
  await h.ok('schedule/unavailability/add', { auth, staffId: '', date: '2026-10-13', start: '18:00', end: '19:00' });
  await h.ok('schedule/unavailability/add', { auth, staffId: '', date: '2026-11-01' });
  for (const r of [await see(), await h.ok('student/schedule', { k, ...RANGE })]) {
    assert.deepEqual(r.closures, ['2026-10-09', '2026-10-10'], '同じ日は 1 つ。講師ひとり・時間帯・期間の外は出ない');
    assert.ok(!JSON.stringify(r).includes('塾の中のメモ'), 'メモは答えのどこにも入らない');
  }
  assert.equal(h.mails().length, mails, 'メールは増えない');
  await h.ok('schedule/unavailability/delete', { auth, id: extra });
  h.rows("delete from staffUnavailability where date = '2026-10-10'");
  assert.deepEqual((await see()).closures, ['2026-10-09'], '消すと出なくなる');
});

test('the month cell, the day list and the week box show 休校', async () => {
  const fs = require('node:fs'), path = require('node:path'), read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['family/app.js', 'student/app.js']) { const s = read(f); assert.match(s, /closedBar\(d\.closures, date\)/); assert.equal((s.match(/closures: d\.closures \|\| \[\]/g) || []).length, 2, f); }
  assert.match(read('assets/v2/week-view.js'), /wk-off">休校/);
  assert.match(read('assets/v2/portal-ui.js'), /const closed = closures\.includes\(date\)/);
});
