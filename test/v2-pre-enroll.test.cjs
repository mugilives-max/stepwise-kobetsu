'use strict';
// 入塾前の生徒（students.trial = 1。2026-12-26）: 授業の種類は授業ごと。体験のほかは調整中まで、受講計画は下書きまで。人・宛先はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const W = 'w'.repeat(40);

async function world() {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all' });
  const { studentId } = await h.ok('admin/trials/create', { auth, familyName: '架空', givenName: '一郎', grade: '中2', school: '' });
  const L = { auth, studentId, start: '18:00', minutes: 90, subject: '英語', deliveryMode: 'in_person' };
  return { h, auth, studentId, L, make: (o = {}) => h.call('schedule/lessons/create', { ...L, date: '2026-10-23', ...o }), w: (r, b) => h.call(r, { serviceWriteKey: W, studentId, ...b }),
    row: id => ({ ...h.rows('select * from lessons where id = ?', id)[0] }), rows: () => h.rows('select id, version, kind, status, askedAt, calendarEventId from lessons order by date, start').map(r => ({ ...r })) };
}
const code = async p => (await p).error?.code;

test('通常の授業は下書き・調整中まで。確定・承認のお願い・実施済みは断り、入塾のあとに確定できる', async () => {
  const { h, auth, studentId, make, w, row, rows } = await world(), mails = h.mails().length;
  assert.equal(await code(make()), 'needKind');
  for (const send of ['decide', 'ask', undefined]) assert.equal(await code(make({ kind: '通常', send })), 'notEnrolled');
  assert.equal(await code(make({ kind: '体験', send: 'decide', extra: [{ start: '20:00', minutes: 60, subject: '数学', kind: '通常', deliveryMode: 'in_person' }] })), 'notEnrolled', '1 つでも混ざれば何も作らない');
  assert.equal(await code(make({ kind: '通常', send: 'done', date: '2026-10-01' })), 'notEnrolled');
  assert.equal(rows().length, 0);
  assert.equal((await make({ kind: '通常', send: 'hold' })).held, true);
  assert.equal((await make({ kind: '通常', send: 'show', date: '2026-10-24' })).shown, true);
  const [a, b] = rows(); assert.deepEqual([a.status, b.status, b.askedAt, b.calendarEventId], ['held', 'proposed', '', '']);
  await h.ok('schedule/lessons/show', { auth, studentId, lessonIds: [a.id] }); assert.deepEqual([row(a.id).status, row(a.id).kind], ['proposed', '通常'], '見せても体験に変わらない');
  const ids = [a.id, b.id];
  assert.equal(await code(h.call('schedule/lessons/ask', { auth, studentId, lessonIds: ids })), 'notEnrolled');
  assert.equal(await code(h.call('schedule/lessons/askPreview', { auth, studentId, lessonIds: ids })), 'notEnrolled');
  assert.equal(await code(h.call('schedule/lessons/decide', { auth, id: a.id, version: row(a.id).version })), 'notEnrolled');
  assert.equal(await code(w('mcp/lessons/decide', { lessonIds: ids, dryRun: true })), 'notEnrolled');
  assert.equal(await code(w('mcp/notices/preview', { lessonIds: ids, studentIds: [studentId] })), 'notEnrolled');
  assert.ok(rows().every(l => l.status === 'proposed' && !l.askedAt && !l.calendarEventId)); assert.equal(h.mails().length, mails);
  await h.ok('admin/trials/enroll', { auth, studentId });
  await h.ok('schedule/lessons/decide', { auth, id: a.id, version: row(a.id).version, force: true });
  assert.deepEqual([row(a.id).status, row(a.id).kind], ['decided', '通常'], '種類は通常のまま（請求に入る）');
});

test('体験はそのまま確定。調整中からも確定でき、確定のあと通常には変えられない', async () => {
  const { h, auth, studentId, make, w, row, rows } = await world();
  assert.equal((await make({ kind: '体験', send: 'show' })).shown, true);
  const id = rows()[0].id, pv = await w('mcp/notices/preview', { lessonIds: [id], studentIds: [studentId] });
  assert.equal((await w('mcp/notices/send', { requestId: 'req-pre-0001', lessonIds: [id], studentIds: [studentId], confirm: pv.confirm })).ok, true);
  assert.equal(row(id).status, 'decided'); assert.ok(row(id).calendarEventId);
  const base = { version: row(id).version, date: '2026-10-23', start: '18:00', minutes: 90, subject: '英語', kind: '通常', deliveryMode: 'in_person' };
  assert.equal(await code(h.call('schedule/lessons/update', { auth, id, ...base })), 'notEnrolled');
  assert.equal(await code(w('mcp/lessons/reschedule', { lessonId: id, ...base, dryRun: true })), 'notEnrolled');
  await make({ kind: '体験', send: 'decide', date: '2026-10-30' }); assert.equal(rows()[1].status, 'decided');
});

test('受講計画は下書きまで。案内した条件の単価で作り、送るのは入塾のあと（合意した条件と結び直す）', async () => {
  const { h, auth, studentId, w } = await world();
  await h.ok('admin/terms/set', { auth, version: '2026-11-r9', title: '共通規約', url: 'https://www.stepwise-education.jp/terms/2026-11-20261015-r9/', from: '2026-10-01' });
  await h.ok('admin/enrollment/offer', { auth, studentId, link: true, fromMonth: '2026-11', minutes: 90, fee: 4500, deliveryMode: 'in_person' });
  const lines = [{ subject: '英語', kind: '通常', count: 4, minutes: 60 }];
  const made = await w('mcp/plans/draft', { month: '2026-11', lines, requestId: 'req-pre-plan1' }); assert.equal(made.saved, 1); assert.equal(made.savedLines[0].fee, 3000);
  const id = made.savedLines[0].lineId, line = () => h.rows('select * from planLines where id = ?', id)[0], familyId = h.rows('select familyId from students')[0].familyId;
  for (const r of ['billing/plans/send', 'billing/plans/sendPreview']) assert.equal(await code(h.call(r, { auth, familyId, ids: [id] })), 'notEnrolled');
  assert.equal(await code(h.call('billing/plans/consent', { auth, id, version: line().version, via: 'LINE', consentedAt: '2026-10-01' })), 'notEnrolled');
  for (const r of ['mcp/plans/send', 'mcp/plans/consent']) assert.equal(await code(w(r, { lineIds: [id], dryRun: true })), 'notEnrolled');
  assert.equal(line().status, 'draft');
  h.db2._sqlite.prepare("update conditions set status = 'agreed', agreedAt = '2026-10-10T00:00:00Z', fee = 4200 where studentId = ?").run(studentId);
  await h.ok('admin/trials/enroll', { auth, studentId });
  assert.equal(await code(h.call('billing/plans/send', { auth, familyId, ids: [id] })), 'needSpecial', '合意した条件より高い下書きは送らない'); assert.equal(line().status, 'draft');
  h.db2._sqlite.prepare('update planLines set fee = 2800 where id = ?').run(id);
  await h.ok('billing/plans/send', { auth, familyId, ids: [id] }); assert.deepEqual([line().status, line().conditionId], ['proposed', h.rows('select id from conditions')[0].id]);
});
