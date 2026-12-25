'use strict';
// 案内のメールを会話から送る（cf/v2/mcp-invites.mjs。2026-12-25）。人・宛先はすべて架空。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const W = 'w'.repeat(40), C = 'c'.repeat(40);
const COND = { minutes: 100, fee: 2750, deliveryMode: 'in_person', groupSize: '講師1名につき生徒1名（1対1）', note: '架空の特記事項', fromMonth: '2026-11' };
async function world(scope = 'all') {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: W, V2_CLERK_KEY: C, V2_SERVICE_WRITE_SCOPE: scope, LINE_CHANNEL_SECRET: 's'.repeat(32), LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test' });
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const write = (route, b) => h.call(route, { ...b, serviceWriteKey: W });
  return { h, auth, write };
}
const code = r => r.error && r.error.code;

test('講師への LINE の案内: 下見では送らず合言葉も作らない。実行で 1 通だけ送り、合言葉は会話に返さない', async () => {
  const { h, auth, write } = await world();
  const t = (await h.ok('staff/me', { auth: await h.staffWith(auth, ['teacher'], 'teacher@example.invalid') })).me;
  const R = 'mcp/staff/line-invite', made = () => h.rows('select * from lineStaffCodes where staffId = ?', t.id).length, before = made(), mails = h.mails().length;
  const dry = await write(R, { staffId: t.id, dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.mail.to, 'te***@example.invalid'); assert.match(dry.mail.body, /line\.me\/R\/ti\/p\/%40000test[\s\S]*合言葉：…/);
  assert.deepEqual([made(), h.mails().length], [before, mails]);
  assert.equal(code(await write(R, { staffId: t.id, requestId: 'req-line-01' })), 'needConfirm');
  const done = await write(R, { staffId: t.id, requestId: 'req-line-01', confirm: dry.confirm });
  assert.equal(done.ok, true, JSON.stringify(done));
  const mail = h.mails().at(-1), secret = /合言葉：([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(mail.body)[1];
  assert.equal(mail.to, 'teacher@example.invalid'); assert.equal(h.mails().length, mails + 1);
  assert.ok(!JSON.stringify([done, h.rows('select * from mcpRequests')]).includes(secret));
  assert.equal(mail.body.replace(secret, '…'), dry.mail.body, '下見と同じ文が届く');
  assert.equal((await write(R, { staffId: t.id, requestId: 'req-line-01', confirm: dry.confirm })).repeated, true);
  assert.equal(h.mails().length, mails + 1);
  // 事務員の鍵・ログインなし・ほかの代表だけの道は通らない
  assert.equal((await h.call(R, { staffId: t.id, dryRun: true, clerkKey: C })).ok, false);
  assert.equal((await h.call(R, { staffId: t.id, dryRun: true })).ok, false);
  assert.equal((await write('admin/line/staff/invite', { staffId: t.id, email: t.email })).ok, false);
  h.db2._sqlite.prepare("update staff set status = 'stopped' where id = ?").run(t.id);
  assert.equal(code(await write(R, { staffId: t.id, dryRun: true })), 'notFound');
});

test('入塾の招待: QR で作った案内にアドレスを入れて送る。受講条件はそのまま、前のリンクは使えない', async () => {
  const { h, auth, write } = await world();
  await h.ok('admin/terms/set', { auth, version: '2026-11-r9', title: '共通規約', url: 'https://www.stepwise-education.jp/terms/2026-11-20261015-r9/', from: '2026-11-01' });
  const trial = await h.ok('admin/trials/create', { auth, familyName: '架空', givenName: '一郎', grade: '中2', school: '' });
  const R = 'mcp/enrollment/invite', a = { studentId: trial.studentId, email: 'Parent@example.invalid' };
  assert.equal(code(await write(R, { ...a, dryRun: true })), 'noOffer');
  const old = await h.ok('admin/enrollment/offer', { auth, studentId: trial.studentId, link: true, ...COND });
  const fam = () => h.rows('select * from families where id = ?', trial.familyId)[0], mails = h.mails().length;
  assert.equal(code(await write(R, { ...a, email: 'bad', dryRun: true })), 'badEmail');
  assert.equal(code(await write(R, { ...a, email: undefined, dryRun: true })), 'badEmail');
  const dry = await write(R, { ...a, dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual([dry.condition.minutes, dry.condition.fee, dry.condition.note, dry.mail.to], [100, 2750, '架空の特記事項', 'pa***@example.invalid']);
  assert.deepEqual([fam().email, h.mails().length], ['', mails]);
  assert.equal(code(await write(R, { ...a, email: 'other@example.invalid', requestId: 'req-enr-01', confirm: dry.confirm })), 'needConfirm', '宛先を変えたら見せ直す');
  const done = await write(R, { ...a, requestId: 'req-enr-01', confirm: dry.confirm });
  assert.deepEqual([done.ok, done.mailed], [true, true], JSON.stringify(done));
  const mail = h.mails().at(-1), token = h.linkFrom(mail);
  assert.deepEqual([mail.to, h.mails().length, fam().email], ['parent@example.invalid', mails + 1, 'parent@example.invalid']);
  assert.ok(!JSON.stringify([done, h.rows('select * from mcpRequests')]).includes(token), 'リンクは会話に返さない');
  assert.equal(h.rows('select count(*) n from conditions')[0].n, 1, '条件書は作り直さない');
  assert.equal((await write(R, { ...a, requestId: 'req-enr-01', confirm: dry.confirm })).repeated, true);
  assert.equal(h.mails().length, mails + 1);
  assert.equal((await h.call('family/invite/accept', { token: decodeURIComponent(old.inviteUrl.split('#invite=')[1]), password: 'family password 1', email: 'x@example.invalid' })).ok, false);
  assert.equal((await h.ok('family/invite/accept', { token, password: 'family password 1' })).returnTo, 'enroll');
  assert.equal(code(await write(R, { ...a, dryRun: true })), 'registered');
  assert.equal((await h.call(R, { ...a, dryRun: true, clerkKey: C })).ok, false);
});

test('ほかの家族のアドレスと、テストの範囲の外は断る', async () => {
  const { h, auth, write } = await world('');
  await h.ok('admin/terms/set', { auth, version: '2026-11-r9', title: '共通規約', url: 'https://www.stepwise-education.jp/terms/2026-11-20261015-r9/', from: '2026-11-01' });
  await h.ok('admin/families/create', { auth, name: '別の家', email: 'used@example.invalid' });
  const make = async familyName => { const t = await h.ok('admin/trials/create', { auth, familyName, givenName: '一郎', grade: '中2', school: '' }); await h.ok('admin/enrollment/offer', { auth, studentId: t.studentId, link: true, ...COND }); return t.studentId; };
  assert.equal(code(await write('mcp/enrollment/invite', { studentId: await make('【テスト】架空'), email: 'used@example.invalid', dryRun: true })), 'duplicate');
  assert.equal(code(await write('mcp/enrollment/invite', { studentId: await make('架空'), email: 'a@example.invalid', dryRun: true })), 'outOfScope');
});
