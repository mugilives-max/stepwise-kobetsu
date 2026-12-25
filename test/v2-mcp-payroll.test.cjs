'use strict';
// 講師の給与を会話から（cf/v2/mcp-payroll.mjs。2026-12-25）。講師・生徒はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + '+09:00');
const R = 'r'.repeat(40), W = 'w'.repeat(40), K = 'k'.repeat(40);

async function world({ meetingHourly = 1500, scope = 'all' } = {}) {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { V2_SERVICE_KEY: R, V2_SERVICE_WRITE_KEY: W, V2_CLERK_KEY: K, V2_SERVICE_WRITE_SCOPE: scope });
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid'), t = (await h.ok('staff/me', { auth: tAuth })).me;
  await h.ok('payroll/rates/save', { auth, staffId: t.id, startsOn: '2026-09', lessonHourly: 1500, meetingHourly });
  h.clock = at('2026-09-01T09:00:00');
  for (const [date, start] of [['2026-09-12', '12:00'], ['2026-09-12', '13:30'], ['2026-09-19', '13:00'], ['2026-09-19', '14:30'], ['2026-09-27', '14:30'], ['2026-09-27', '16:10']]) {
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes: 90, subject: '数学', deliveryMode: 'in_person', staffId: t.id, force: true });
    const l = h.rows('select * from lessons where date = ? and start = ?', date, start)[0];
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
  }
  h.clock = at('2026-10-02T12:00:00');
  const w = (route, body = {}) => h.call('mcp/payroll/' + route, { ...body, serviceWriteKey: W });
  const wok = async (route, body) => { const r = await w(route, body); assert.equal(r.ok, true, JSON.stringify(r)); return r; };
  // 試し → 同じ内容を confirm つきで
  const run = async (route, body, requestId) => { const d = await wok(route, { ...body, dryRun: true }); return { d, r: await wok(route, { ...body, requestId, confirm: d.confirm }) }; };
  return { h, auth, tAuth, t, w, wok, run };
}
const early = { date: '2026-09-19', reason: '早退', intervals: [{ start: '12:55', end: '13:00', kind: 'prep' }, { start: '13:00', end: '15:00', kind: 'lesson' }, { start: '15:00', end: '15:05', kind: 'prep' }] };
const long = { date: '2026-09-27', reason: '面談に同席', intervals: [{ start: '14:25', end: '14:30', kind: 'prep' }, { start: '14:30', end: '16:00', kind: 'lesson' }, { start: '16:00', end: '16:10', kind: 'prep' }, { start: '16:10', end: '17:40', kind: 'lesson' },
  { start: '17:40', end: '17:45', kind: 'prep' }, { start: '17:45', end: '18:00', kind: 'other', label: '面談の待機' }, { start: '18:00', end: '19:00', kind: 'meeting' }] };

test('通るのは代表との会話の鍵だけ。読み取り・事務員の鍵と、給与の一般の道は断る', async () => {
  const { h, t, w } = await world();
  for (const r of ['month', 'workday', 'meeting-rate', 'confirm', 'paid']) {
    assert.equal((await h.call('mcp/payroll/' + r, { serviceKey: R, staffId: t.id, month: '2026-09' })).error.code, 'service', r);
    assert.equal((await h.call('mcp/payroll/' + r, { clerkKey: K, staffId: t.id, month: '2026-09' })).error.code, 'service', r);
  }
  assert.equal((await h.call('payroll/confirm', { serviceWriteKey: W, staffId: t.id, month: '2026-09' })).error.code, 'service');
  h.env.V2_SERVICE_WRITE_SCOPE = '';
  assert.equal((await w('confirm', { staffId: t.id, month: '2026-09', dryRun: true })).error.code, 'outOfScope');
  assert.deepEqual((await w('month', { month: '2026-09' })).staff, []);
});

test('講師と教室管理者は、自分のログインでは呼べない', async () => {
  const { h, auth, t, tAuth } = await world();
  const m = await h.staffWith(auth, ['manager'], 'manager@example.invalid');
  for (const a of [tAuth, m]) assert.equal((await h.call('mcp/payroll/month', { auth: a, staffId: t.id, month: '2026-09' })).error.code, 'forbidden');
});

test('実績（早退・待機・面談）→ 確定 → 支払いの記録まで。試し実行は何も変えず、メールは確定の 1 通だけ', async () => {
  const { h, t, w, wok, run } = await world();
  const before = h.mails().length, id = { staffId: t.id };
  const m0 = (await wok('month', { month: '2026-09' })).staff[0];
  assert.deepEqual([m0.preview.gross, m0.suggested.length], [14500, 3]);
  const e = await run('workday', { ...id, ...early }, 'req-work-0001');
  assert.deepEqual([e.d.monthBefore.gross, e.d.monthAfter.gross, e.r.month.gross], [14500, 13000, 13000], '試しの見込みと保存のあとが同じ');
  assert.equal(e.r.day.status, 'confirmed');
  await run('workday', { ...id, ...long }, 'req-work-0002');
  assert.equal(h.mails().length, before);
  assert.equal((await w('confirm', { ...id, month: '2026-09', requestId: 'req-conf-0001', confirm: 'x' })).error.code, 'needConfirm');
  const c = await run('confirm', { ...id, month: '2026-09' }, 'req-conf-0001');
  assert.deepEqual([c.d.gross, c.d.withholding, c.d.net], [14875, 455, 14420]);
  assert.deepEqual([c.r.payroll.status, c.r.payroll.net], ['confirmed', 14420]);
  assert.doesNotMatch(JSON.stringify([c.d, c.r]), /teacher@example|accountNumber|payee/);
  const sent = h.mails().slice(before);
  assert.deepEqual([sent.length, sent[0].to, sent[0].subject, sent[0].body], [1, 'teacher@example.invalid', c.d.mail.subject, c.d.mail.body], '見せた文がそのまま届く');
  assert.equal((await wok('confirm', { ...id, month: '2026-09', requestId: 'req-conf-0001', confirm: c.d.confirm })).repeated, true);
  assert.equal(h.mails().length, before + 1, '同じ依頼を繰り返しても 2 通目は無い');
  assert.equal((await w('workday', { ...id, ...early, dryRun: true })).error.code, 'confirmed', '確定のあとは実績を変えない');
  assert.equal((await h.call('mcp/requests/get', { serviceWriteKey: W, requestId: 'req-conf-0001' })).result.payroll.net, 14420);
  const clerk = await h.call('mcp/requests/get', { clerkKey: K, requestId: 'req-conf-0001' });
  assert.deepEqual([clerk.found, clerk.result], [false, undefined], '事務員は依頼の ID を知っていても給与を読めない');
  const p = await run('paid', { ...id, month: '2026-09', paidOn: '2026-10-02' }, 'req-paid-0001');
  assert.deepEqual([p.r.status, p.r.net], ['paid', 14420]);
  assert.equal((await wok('month', { ...id, month: '2026-09' })).staff[0].payroll.paidOn, '2026-10-02');
});

test('見せたあとに変わったら止まる。面談の時給が無ければ確定の確認値を出さない。まだの時間は入れられない', async () => {
  const { t, w, wok, run } = await world({ meetingHourly: null }), id = { staffId: t.id };
  const c0 = await wok('confirm', { ...id, month: '2026-09', dryRun: true });
  await run('workday', { ...id, ...early }, 'req-work-0003');
  assert.equal((await w('confirm', { ...id, month: '2026-09', requestId: 'req-conf-0002', confirm: c0.confirm })).error.code, 'needConfirm');
  await run('workday', { ...id, ...long }, 'req-work-0004');
  const c1 = await wok('confirm', { ...id, month: '2026-09', dryRun: true });
  assert.match(c1.issues.join(), /面談の時給が決まっていません/); assert.equal(c1.confirm, undefined);
  assert.equal((await w('workday', { ...id, date: '2026-10-02', reason: 'x', intervals: [{ start: '18:00', end: '19:00', kind: 'lesson' }], dryRun: true })).error.code, 'futureWork');
  assert.equal((await w('confirm', { ...id, month: '2026-10', dryRun: true })).error.code, 'tooEarly');
});

test('記録と確認の間で止まった依頼は、同じ requestId で続きから済む', async () => {
  const { h, t, wok } = await world(), id = { staffId: t.id };
  const d = await wok('workday', { ...id, ...early, dryRun: true });
  await wok('workday', { ...id, ...early, requestId: 'req-half-0001', confirm: d.confirm });
  h.db2._sqlite.prepare("update workDays set status = 'submitted', confirmedAt = ''").run();
  h.db2._sqlite.prepare("update mcpRequests set status = 'running', result = '{}' where requestId = 'req-half-0001'").run();
  const r = await wok('workday', { ...id, ...early, requestId: 'req-half-0001', confirm: d.confirm });
  assert.equal(r.day.status, 'confirmed');
});

test('面談の時給: 試しの額と保存のあとが同じ。前の月と授業の時給は変わらず、確定した月からは変えられない', async () => {
  const { h, auth, t, w, wok, run } = await world({ meetingHourly: null }), id = { staffId: t.id }, mails = h.mails().length;
  h.db2._sqlite.prepare("update staffRates set startsOn = '2026-08-01'").run();
  await run('workday', { ...id, ...long }, 'req-rate-work1');
  const body = { ...id, startsOn: '2026-09', meetingHourly: 2000 };
  const rows = () => h.rows('select startsOn, lessonHourly, meetingHourly, meetingConfigured from staffRates order by startsOn').map(r => ({ ...r }));
  const was = rows(), d = await wok('meeting-rate', { ...body, dryRun: true });
  assert.deepEqual([d.before, d.after, d.lessonHourly, d.monthBefore.issues.length, d.monthAfter.canConfirm], [null, 2000, 1500, 1, true]);
  assert.deepEqual(rows(), was, '試し実行は何も変えない');
  assert.equal((await w('meeting-rate', { ...body, meetingHourly: 1800, requestId: 'req-rate-0001', confirm: d.confirm })).error.code, 'needConfirm');
  const r = await wok('meeting-rate', { ...body, requestId: 'req-rate-0001', confirm: d.confirm });
  assert.equal(r.month.gross, d.monthAfter.gross);
  assert.equal(r.month.gross - d.monthBefore.gross, 2000, '面談 1 時間の分だけ増える');
  assert.deepEqual(rows(), [...was, { startsOn: '2026-09-01', lessonHourly: 1500, meetingHourly: 2000, meetingConfigured: 1 }]);
  assert.equal((await wok('meeting-rate', { ...body, requestId: 'req-rate-0001', confirm: d.confirm })).repeated, true);
  assert.equal((await w('meeting-rate', { ...body, dryRun: true })).error.code, 'same');
  for (const meetingHourly of [0, -1, 1500.5, '2000', undefined]) assert.equal((await w('meeting-rate', { ...body, meetingHourly, dryRun: true })).error.code, 'badRate');
  assert.equal((await w('meeting-rate', { ...body, startsOn: '2026-07', dryRun: true })).error.code, 'noLessonRate');
  const early = await wok('meeting-rate', { ...body, startsOn: '2026-08', meetingHourly: 1800, dryRun: true });
  assert.deepEqual(early.later.map(x => [x.startsOn, x.meetingHourly]), [['2026-09', 2000]], 'あとの月の設定が残ることを見せる');
  const next = await wok('meeting-rate', { ...body, startsOn: '2026-11', meetingHourly: 1800, dryRun: true });
  assert.equal(next.monthAfter, undefined);
  assert.equal(h.mails().length, mails);
  await h.ok('payroll/confirm', { auth, staffId: t.id, month: '2026-09' });
  assert.equal((await w('meeting-rate', { ...body, meetingHourly: 1800, dryRun: true })).error.code, 'confirmed');
});

test('面談の時給: 保存のあとで止まった依頼は、同じ requestId で済む', async () => {
  const { h, t, wok } = await world({ meetingHourly: null }), body = { staffId: t.id, startsOn: '2026-09', meetingHourly: 2000 };
  const d = await wok('meeting-rate', { ...body, dryRun: true }), send = () => wok('meeting-rate', { ...body, requestId: 'req-rate-half', confirm: d.confirm });
  await send();
  h.db2._sqlite.prepare("update mcpRequests set status = 'running', result = '{}' where requestId = 'req-rate-half'").run();
  assert.equal((await send()).after, 2000);
  assert.equal((await send()).repeated, true);
});
