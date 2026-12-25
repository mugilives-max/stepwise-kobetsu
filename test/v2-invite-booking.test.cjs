'use strict';
// 入塾の招待メールの予約（cf/v2/invite-booking.mjs、0066_invite_bookings.sql）。人・宛先はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + ':00+09:00');
const W = 'w'.repeat(40), C = 'c'.repeat(40), TO = 'parent@example.invalid';
const COND = { fromMonth: '2027-01', minutes: 100, fee: 2750, deliveryMode: 'in_person' };

async function world({ gas = true } = {}) {
  const h = await createV2(); await h.owner(); h.clock = at('2026-12-26T00:10');
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all', V2_CLERK_KEY: C, GAS_URL: 'https://gas.example.invalid/exec', SYNC_KEY: 'k'.repeat(40) });
  const mail = { ok: gas };
  globalThis.fetch = async (url, init = {}) => new Response(JSON.stringify(mail.ok ? { ok: true, done: JSON.parse(init.body).items.length } : { error: 'down' }));
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  await h.ok('admin/terms/set', { auth, version: '2026-11-r9', title: '共通規約', url: 'https://www.stepwise-education.jp/terms/2026-11-20261015-r9/', from: '2026-11-01' });
  const t = await h.ok('admin/trials/create', { auth, familyName: '架空', givenName: '一郎', grade: '中2', school: '' });
  const offerId = (await h.ok('admin/enrollment/offer', { auth, studentId: t.studentId, link: true, ...COND })).enrollment.id;
  await h.ok('admin/enrollment/email', { auth, offerId, email: TO });
  const { runV2Bookings } = await import('../cf/v2/index.mjs');
  const row = () => ({ ...h.rows('select * from inviteBookings order by createdAt desc, rowid desc limit 1')[0] });
  return { h, auth, t, offerId, mail, row, run: when => runV2Bookings(h.env, at(when)), book: (sendAt, over = {}) => h.call('admin/enrollment/book', { auth, offerId, email: TO, sendAt, ...over }),
    hub: async () => (await h.ok('students/hub', { auth, studentId: t.studentId })).enrollment,
    invites: () => h.mails().filter(m => m.to === TO).length, alerts: () => h.mails().filter(m => /予約した招待を送れませんでした/.test(m.subject)) };
}

test('予約しただけでは送らず、時刻になったら 1 回だけ送る', async () => {
  const { h, book, run, row, hub, invites, alerts } = await world();
  assert.equal((await book('2026-12-26T08:00')).booking.when, '12月26日 8:00');
  assert.deepEqual([invites(), (await hub()).booking.status], [0, 'waiting']);
  await run('2026-12-26T07:50'); assert.equal(invites(), 0);
  await Promise.all([run('2026-12-26T08:00'), run('2026-12-26T08:00')]); await run('2026-12-26T08:10');
  assert.deepEqual([invites(), row().status, alerts().length], [1, 'sent', 0]);
  assert.deepEqual([(await hub()).booking, !!(await hub()).mailedAt], [null, true]);
  assert.equal((await h.ok('family/invite/accept', { token: h.linkFrom(h.mails().at(-1)), password: 'family password 1' })).returnTo, 'enroll');
});

test('時刻のきざみ・過去・先すぎる・存在しない日・違う宛先・講師は断る', async () => {
  const { h, auth, offerId, book, row } = await world();
  for (const s of ['2026-12-26T08:05', '2026-12-26T00:00', '2027-01-20T08:00', '2026-12-32T08:00', '2026-02-30T08:00', '', '8時']) assert.equal((await book(s)).error.code, 'badTime', s);
  assert.equal((await book('2026-12-26T08:00', { email: 'other@example.invalid' })).error.code, 'cannotBook');
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid');
  for (const r of ['book', 'unbook']) assert.equal((await h.call('admin/enrollment/' + r, { auth: tAuth, offerId, email: TO, sendAt: '2026-12-26T08:00' })).ok, false);
  assert.equal(row().id, undefined);
});

test('取り消す・日時を変える・手で送る・QR を作り直す・アドレスを変える・案内を取り消すと、前の予約では送らない', async () => {
  const { h, auth, offerId, book, run, row, invites, alerts } = await world(), T = '2026-12-26T08:00';
  await book(T); await h.ok('admin/enrollment/unbook', { auth, offerId }); assert.equal(row().status, 'cancelled');
  assert.equal((await h.call('admin/enrollment/unbook', { auth, offerId })).error.code, 'noBooking');
  await book(T); await book('2026-12-27T09:00'); assert.equal(h.rows("select * from inviteBookings where status = 'waiting'").length, 1);
  await run(T); assert.equal(invites(), 0);
  await h.ok('admin/enrollment/resend', { auth, offerId }); assert.deepEqual([invites(), row().status], [1, 'cancelled']);
  await book(T); await h.ok('admin/enrollment/resend', { auth, offerId, link: true }); assert.equal(row().status, 'cancelled');
  await book(T); await h.ok('admin/enrollment/email', { auth, offerId, email: 'new@example.invalid' }); assert.equal(row().status, 'cancelled');
  await h.ok('admin/enrollment/email', { auth, offerId, email: TO });
  await book(T); await h.ok('admin/enrollment/withdraw', { auth, offerId }); assert.equal(row().status, 'cancelled');
  await run('2026-12-27T09:00'); assert.deepEqual([invites(), alerts().length], [1, 0]);
});

test('予約のあとで中身が変わった・遅れすぎた・送れなかったときは送らず、代表に 1 回知らせる', async () => {
  for (const [name, change, when, reason] of [
    ['宛先', h => h.db2._sqlite.prepare("update families set email = 'x@example.invalid'").run(), '08:00', /アドレスが変わりました/],
    ['条件', h => h.db2._sqlite.prepare("update conditions set status = 'replaced'").run(), '08:00', /受講条件が変わりました/],
    ['登録済み', h => h.db2._sqlite.prepare("update families set passHash = 'x'").run(), '08:00', /登録済み/],
    ['遅れ', () => {}, '14:10', /6 時間以上/]]) {
    const { h, book, run, row, hub, invites, alerts } = await world();
    await book('2026-12-26T08:00'); change(h);
    await run('2026-12-26T' + when); await run('2026-12-26T14:20');
    assert.deepEqual([invites(), row().status, alerts().length], [0, 'stopped', 1], name);
    assert.match(row().reason, reason); assert.match(alerts()[0].body, reason); assert.match((await hub()).booking.reason, reason);
  }
  const { h, book, run, row, mail, alerts } = await world(); await book('2026-12-26T08:00'); mail.ok = false;
  await run('2026-12-26T08:00'); assert.deepEqual([row().status, alerts().length], ['stopped', 1]); assert.match(alerts()[0].body, /送信失敗/); void h;
});

test('送っている途中で止まった予約は送り直さず、確かめるよう知らせる', async () => {
  const { h, book, run, row, invites, alerts } = await world(); await book('2026-12-26T08:00');
  h.db2._sqlite.prepare("update inviteBookings set status = 'sending', updatedAt = ?").run(new Date(at('2026-12-26T08:00')).toISOString());
  await run('2026-12-26T08:10'); assert.equal(row().status, 'sending');
  await run('2026-12-26T08:40'); assert.deepEqual([invites(), row().status, alerts().length], [0, 'stopped', 1]);
});

test('会話から: 日時つきの下見と確認値で予約し、取り消せる。日時なしの確認値では予約できない', async () => {
  const { h, t, run, row, invites } = await world(), I = 'mcp/enrollment/invite', U = 'mcp/enrollment/unbook', w = (r, b) => h.call(r, { serviceWriteKey: W, studentId: t.studentId, ...b }), sendAt = '2026-12-26 08:00';
  const now = await w(I, { dryRun: true }), dry = await w(I, { dryRun: true, sendAt });
  assert.equal(dry.sendAt, '12月26日 8:00'); assert.notEqual(now.confirm, dry.confirm); assert.equal(row().id, undefined);
  assert.equal((await w(I, { sendAt, requestId: 'req-book-01', confirm: now.confirm })).error.code, 'needConfirm');
  const done = await w(I, { sendAt, requestId: 'req-book-01', confirm: dry.confirm }); assert.deepEqual([done.booked, done.mailed, invites()], [true, false, 0], JSON.stringify(done));
  assert.equal((await w(I, { sendAt, requestId: 'req-book-01', confirm: dry.confirm })).repeated, true); assert.equal(h.rows('select * from inviteBookings').length, 1);
  assert.equal((await h.call(U, { clerkKey: C, studentId: t.studentId })).ok, false);
  assert.equal((await w(U, { dryRun: true })).sendAt, '12月26日 8:00'); assert.equal(row().status, 'waiting');
  await w(U, {}); await run('2026-12-26T08:00'); assert.deepEqual([row().status, invites()], ['cancelled', 0]);
});

test('10 分ごとの cron は予約だけを動かす（朝の処理を呼ばない）。設定と文字が同じ', () => {
  const fs = require('node:fs'), path = require('node:path'), read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const worker = read('cf/worker/index.mjs'), cron = worker.match(/BOOKING_CRON = "([^"]+)"/)[1];
  assert.ok(read('cf/wrangler.jsonc').includes(JSON.stringify(cron)));
  assert.ok(worker.indexOf('=== BOOKING_CRON) { await runV2Bookings(env); return; }') > 0);
  assert.ok(worker.indexOf('=== BOOKING_CRON') < worker.indexOf('await runV2Scheduled(env)'));
});
