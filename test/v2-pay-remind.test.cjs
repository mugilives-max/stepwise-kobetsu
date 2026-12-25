'use strict';
// 授業料の支払いの知らせ（cf/v2/pay-remind.mjs）: 期限の 5 日前は朝の定時に自動で 1 回、期限を過ぎたら代表が見て押す
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
async function world() {
  const h = await createV2(), auth = await h.owner();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const add = async (n, email) => {
    const fam = (await h.ok('admin/families/create', { auth, name: `【テスト】${n}`, guardianFamilyName: n, guardianGivenName: '花子', email })).family;
    await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: n, givenName: '一郎', grade: '中3', baseRate30: 1500 });
    h.db2._sqlite.prepare("update families set status = 'active' where id = ?").run(fam.id);
    return fam;
  };
  const inv = (id, fam, due = '2026-12-31', status = 'confirmed', total = 45000) => h.db2._sqlite.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, createdAt, updatedAt, dueDate, payNo) values (?, ?, ?, ?, ?, '2026-12-03T06:00:00Z', '2026-12-03T06:00:00Z', '2026-12-03T06:00:00Z', ?, '1001')").run(id, fam.id, id.slice(0, 7), status, total, due);
  const { autoPayRemind, payRemindWaiting } = await import('../cf/v2/pay-remind.mjs');
  const auto = async when => { const c = { env: h.env, db: h.db2, now: at(when), effects: [], actor: null, userAgent: 'scheduled' }; c.result = await autoPayRemind(c); return c; };
  return { h, auth, add, inv, auto, payRemindWaiting };
}

test('five days before the due date the morning job notifies only families whose payment is still unknown, once', async () => {
  const { h, add, inv, auto } = await world();
  const [a, b, d, e, z] = [await add('青木', 'a@example.invalid'), await add('馬場', 'b@example.invalid'), await add('土井', 'd@example.invalid'), await add('江藤', 'e@example.invalid'), await add('財前', 'z@example.invalid')];
  inv('2026-11', a); inv('2026-11-b', b, '2026-12-31', 'reported'); inv('2026-11-d', d, '2026-12-31', 'paid'); inv('2026-11-e', e); inv('2026-11-z', z, '2026-12-31', 'confirmed', 0);
  h.db2._sqlite.prepare("insert into bankCredits (id, date, amount, dedupeKey, seq, match, status, familyId, invoiceId, createdAt, updatedAt) values ('k1', '2026-12-20', 45000, 'k', 0, 'name', 'open', ?, '2026-11-e', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z')").run(e.id);
  assert.equal((await auto('2026-12-25T08:10:00')).effects.length, 0, '6 日前には送らない');
  const c = await auto('2026-12-26T08:10:00');
  assert.deepEqual(c.effects.map(x => [x.kind, x.to]), [['mail', 'a@example.invalid']], '連絡済み・入金済み・通帳の候補あり・0 円には送らない');
  assert.match(c.effects[0].subject, /11月分の授業料のお支払期限のお知らせ/);
  assert.match(c.effects[0].body, /合計：45,000円\n支払期限：12\/31\(木\)[\s\S]*「1001」/);
  assert.equal((await auto('2026-12-27T08:10:00')).effects.length, 0, '同じ請求に二度は送らない');
});

test('a missed morning is caught up until the due date, never after it; nothing goes out before the switch-over', async () => {
  const { h, add, inv, auto } = await world(), a = await add('青木', 'a@example.invalid');
  inv('2026-11', a);
  h.db2._sqlite.prepare("update settings set value = '' where key = 'live'").run();
  assert.equal((await auto('2026-12-29T08:10:00')).result.skipped, 'notLive');
  h.db2._sqlite.prepare("update settings set value = '1' where key = 'live'").run();
  assert.equal((await auto('2027-01-01T08:10:00')).effects.length, 0, '期限を過ぎたら自動では送らない');
  assert.equal((await auto('2026-12-31T08:10:00')).effects.length, 1);
});

test('a notice is dropped right before delivery once the family reports, the bank shows a credit, or the due date passes', async () => {
  const { h, add, inv, auto } = await world(), a = await add('青木', 'a@example.invalid');
  inv('2026-11', a);
  const { currentNotice } = await import('../cf/v2/notice-policy.mjs');
  const item = (await auto('2026-12-26T08:10:00')).effects[0], ok = when => currentNotice(h.db2, item, at(when));
  assert.equal(await ok('2026-12-31T23:00:00'), true);
  assert.equal(await ok('2027-01-01T00:10:00'), false);
  h.db2._sqlite.prepare("insert into bankCredits (id, date, amount, dedupeKey, seq, match, status, familyId, invoiceId, createdAt, updatedAt) values ('k1', '2026-12-26', 45000, 'k', 0, 'name', 'open', ?, '2026-11', '2026-12-26T00:00:00Z', '2026-12-26T00:00:00Z')").run(a.id);
  assert.equal(await ok('2026-12-26T09:00:00'), false);
  h.db2._sqlite.prepare("delete from bankCredits").run();
  h.db2._sqlite.prepare("update invoices set status = 'reported'").run();
  assert.equal(await ok('2026-12-26T09:00:00'), false);
});

test('overdue invoices wait on the home for the owner, who sees who gets what and sends at most once a day', async () => {
  const { h, auth, add, inv, payRemindWaiting } = await world(), a = await add('青木', 'a@example.invalid');
  const { todayJst, addDays } = await import('../cf/v2/schedule.mjs');
  const today = todayJst(h.clock);
  inv('2026-08', a, addDays(today, -1)); inv('2026-09', a, today);
  const waiting = days => payRemindWaiting({ db: h.db2, env: h.env, now: h.clock + days * 86400e3 });
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'payRemind').count, 1, '期限の当日はまだ数えない');
  const [v, ...rest] = (await h.ok('billing/reminds/list', { auth })).invoices;
  assert.deepEqual([rest.length, v.to, v.sentToday], [0, 'メール（a@example.invalid）', false]);
  assert.match(v.text, /お支払期限を過ぎましたが、まだご入金を確認できていません/);
  const n = h.mails().length;
  assert.equal((await h.call('billing/reminds/send', { auth, id: v.id, confirm: 'x' })).error.code, 'stale');
  assert.equal((await h.call('billing/reminds/send', { auth, id: '2026-09', confirm: 'x' })).error.code, 'notFound');
  assert.equal(h.mails().length, n);
  await h.ok('billing/reminds/send', { auth, id: v.id, confirm: v.confirm });
  assert.equal(h.mails().length, n + 1);
  assert.equal(h.mails().at(-1).to, 'a@example.invalid');
  assert.equal((await h.call('billing/reminds/send', { auth, id: v.id, confirm: v.confirm })).error.code, 'tooSoon');
  assert.equal(h.mails().length, n + 1);
  assert.equal((await h.ok('home/today', { auth })).todo.some(x => x.key === 'payRemind'), false);
  assert.equal(await waiting(7), 2, '7 日たっても入金が分からなければ、また出る');
  assert.deepEqual((await h.ok('billing/family', { auth, familyId: a.id, month: '2026-08' })).invoice.reminds, [today]);
});
