'use strict';
// 入塾見送り（cf/v2/trial-decline.mjs、0067_trial_declined.sql）。人・宛先はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + ':00+09:00');
const W = 'w'.repeat(40), C = 'c'.repeat(40), TO = 'parent@example.invalid';
const COND = { fromMonth: '2027-01', minutes: 100, fee: 2750, deliveryMode: 'in_person' };

async function world() {
  const h = await createV2(); await h.owner(); h.clock = at('2026-12-26T09:00');
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all', V2_CLERK_KEY: C });
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  await h.ok('admin/terms/set', { auth, version: '2026-11-r9', title: '共通規約', url: 'https://www.stepwise-education.jp/terms/2026-11-20261015-r9/', from: '2026-11-01' });
  const { studentId } = await h.ok('admin/trials/create', { auth, familyName: '架空', givenName: '一郎', grade: '中2', school: '' });
  const offer = async () => { const r = await h.ok('admin/enrollment/offer', { auth, studentId, link: true, ...COND }); return { id: r.enrollment.id, token: decodeURIComponent(r.inviteUrl.split('#invite=')[1]) }; };
  return { h, auth, studentId, offer, student: () => ({ ...h.rows('select * from students').find(s => s.id === studentId) }),
    listed: async () => (await h.ok('students/list', { auth })).families.flatMap(f => f.students).find(s => s.id === studentId), hub: async () => h.ok('students/hub', { auth, studentId }) };
}
const accept = (h, token) => h.call('family/invite/accept', { token, email: TO, password: 'family password 1' });

test('見送ると案内・予約・QR が使えなくなり、何も送らず、連絡先と理由は残る。戻せる', async () => {
  const { h, auth, studentId, offer, student, listed, hub } = await world(), o = await offer(), sent = h.mails().length;
  await h.ok('admin/enrollment/email', { auth, offerId: o.id, email: TO });
  await h.ok('admin/enrollment/book', { auth, offerId: o.id, email: TO, sendAt: '2026-12-27T08:00' });
  await h.ok('admin/trials/decline', { auth, studentId, reason: '架空の理由' });
  assert.deepEqual([student().status, student().declinedOn, student().declineReason, student().trial], ['left', '2026-12-26', '架空の理由', 1]);
  assert.deepEqual([h.rows('select status from enrollmentOffers')[0].status, h.rows('select status from inviteBookings')[0].status, h.rows('select status from conditions')[0].status, h.rows('select email from families where id = \'' + student().familyId + '\'')[0].email], ['withdrawn', 'cancelled', 'replaced', TO]);
  assert.equal((await accept(h, o.token)).error.code, 'expiredLink');
  assert.equal(h.mails().length, sent, 'メールは出ない');
  assert.deepEqual([(await listed()).declinedOn, (await hub()).student.declineReason], ['2026-12-26', '架空の理由']);
  assert.equal((await h.call('admin/trials/decline', { auth, studentId })).error.code, 'already');
  assert.match((await h.call('admin/enrollment/offer', { auth, studentId, link: true, ...COND })).error.message, /入塾を見送った生徒/);
  assert.equal((await h.call('admin/trials/enroll', { auth, studentId })).error.code, 'declined');
  await h.ok('admin/trials/undecline', { auth, studentId });
  assert.deepEqual([student().status, student().declinedOn, student().declineReason, (await listed()).declinedOn, (await hub()).enrollment.offer], ['enrolled', '', '', '', null]);
  assert.equal((await h.call('admin/trials/undecline', { auth, studentId })).error.code, 'notDeclined');
  assert.equal((await accept(h, (await offer()).token)).ok, true, '戻したあと、作り直した案内で申し込める');
});

test('先の体験授業が残っていれば止まる。過ぎた授業は残したまま見送れる', async () => {
  const { h, auth, studentId, offer, student } = await world(); await offer();
  await h.ok('schedule/lessons/create', { auth, studentId, date: '2026-12-28', start: '18:00', minutes: 60, subject: '英語', kind: '体験', deliveryMode: 'in_person' });
  const r = await h.call('admin/trials/decline', { auth, studentId }); assert.equal(r.error.code, 'lessonsLeft'); assert.match(r.error.message, /12\/28 18:00/);
  assert.deepEqual([student().status, h.rows('select status from enrollmentOffers')[0].status], ['enrolled', 'offered'], '何も変わらない');
  h.clock = at('2026-12-29T09:00');
  const auth2 = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  await h.ok('admin/trials/decline', { auth: auth2, studentId }); assert.equal(h.rows('select * from lessons').length, 1);
});

test('入塾している生徒・退会した生徒・講師・未ログインは断る', async () => {
  const { h, auth, studentId } = await world(), f = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'k@example.invalid' })).family;
  const s = (await h.ok('admin/students/create', { auth, familyId: f.id, familyName: '架空', givenName: '二郎', baseRate30: 1500 })).student;
  assert.equal((await h.call('admin/trials/decline', { auth, studentId: s.id })).error.code, 'notTrial');
  h.db2._sqlite.prepare("update students set status = 'left' where id = ?").run(s.id);
  assert.equal((await h.call('admin/trials/undecline', { auth, studentId: s.id })).error.code, 'notDeclined');
  assert.match((await h.call('schedule/lessons/create', { auth, studentId: s.id, date: '2026-12-28', start: '18:00', minutes: 60, subject: '英語' })).error.message, /退会した生徒/);
  const teacher = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid');
  for (const r of ['decline', 'undecline']) for (const a of [teacher, '']) assert.equal((await h.call('admin/trials/' + r, { auth: a, studentId })).ok, false);
});

test('兄弟が在籍していれば、家族の招待は使えるまま。案内の取り消しでも QR は使えなくなる', async () => {
  const { h, auth, studentId, offer, student } = await world(), a = await offer();
  await h.ok('admin/enrollment/withdraw', { auth, offerId: a.id }); assert.equal((await accept(h, a.token)).error.code, 'expiredLink');
  const b = await offer(); await h.ok('admin/students/create', { auth, familyId: student().familyId, familyName: '架空', givenName: '三郎', baseRate30: 1500 });
  await h.ok('admin/trials/decline', { auth, studentId }); assert.equal((await accept(h, b.token)).ok, true);
});

test('会話から: 下見では変えず、確認値で見送り・取り消し。事務員の鍵では通らない', async () => {
  const { h, studentId, offer, student } = await world(), R = 'mcp/trials/decline', w = b => h.call(R, { serviceWriteKey: W, studentId, ...b }); await offer();
  const dry = await w({ dryRun: true, reason: '架空の理由' }); assert.deepEqual([dry.action, dry.offerWithdrawn, dry.mails, student().status], ['入塾見送り', true, 0, 'enrolled']);
  assert.equal((await w({ reason: '別の理由', confirm: dry.confirm, requestId: 'req-dec-001' })).error.code, 'needConfirm'); assert.equal(student().status, 'enrolled');
  const run = { reason: '架空の理由', confirm: dry.confirm, requestId: 'req-dec-001' };
  assert.equal((await w(run)).ok, true); assert.equal((await w(run)).repeated, true); assert.equal(student().declinedOn, '2026-12-26');
  assert.equal((await h.call(R, { clerkKey: C, studentId, undo: true, dryRun: true })).ok, false);
  const back = await w({ undo: true, dryRun: true }); assert.equal(back.action, '入塾前に戻す');
  assert.equal((await w({ undo: true, confirm: back.confirm, requestId: 'req-dec-002' })).ok, true); assert.deepEqual([student().status, student().declinedOn], ['enrolled', '']);
});
