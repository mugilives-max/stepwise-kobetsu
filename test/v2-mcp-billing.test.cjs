'use strict';
// 入金の記録を会話から（cf/v2/mcp-billing.mjs。2026-12-25）。家族はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world(scope = 'all') {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: WKEY, V2_CLERK_KEY: CKEY, V2_SERVICE_WRITE_SCOPE: scope, LINE_CHANNEL_SECRET: 's'.repeat(32), LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40) });
  const sql = (q, ...a) => h.db2._sqlite.prepare(q).run(...a);
  sql("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')");
  const fam = (await h.ok('admin/families/create', { auth, name: '架空 花子', email: 'kakuu@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎' })).student;
  h.clock = Date.parse('2026-12-25T12:00:00Z');
  const t = '2026-12-01T06:00:00.000Z';
  sql("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt) values ('inv1', ?, '2026-11', 'reported', 103500, ?, 'staff:x', ?, ?)", fam.id, t, t, t);
  const link = () => sql("insert into lineContacts (id, kind, lineId, displayName, status, familyId, linkedAt, createdAt, updatedAt) values ('lc1', 'user', 'U1', '花子', 'linked', ?, ?, ?, ?)", fam.id, t, t, t);
  const write = b => h.call('mcp/billing/paid', { studentId: kid.id, month: '2026-11', paidOn: '2026-12-25', amount: 103500, ...b, serviceWriteKey: WKEY });
  const inv = () => h.rows("select * from invoices where id = 'inv1'")[0];
  const lines = () => h.rows("select * from effects where kind = 'line'");
  return { h, fam, kid, sql, link, write, inv, lines };
}

test('下見では何も変えず、confirm が合うときだけ入金済みにする。LINE に 1 通、同じ依頼をくり返しても増えない', async () => {
  const { link, write, inv, lines, h, sql, fam } = await world(); link();
  assert.equal((await write({ dryRun: true })).line, null, '保護者ページに登録していない家族には届かないので、下見にも出さない');
  sql("update families set status = 'active' where id = ?", fam.id);
  const dry = await write({ dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual([dry.total, dry.before, dry.paidOn, dry.line.to], [103500, 'reported', '2026-12-25', 'LINE（花子）']);
  assert.match(dry.line.text, /入金を確認しました/);
  assert.equal(inv().status, 'reported'); assert.equal(lines().length, 0);
  assert.equal((await write({ requestId: 'req-paid-01' })).error.code, 'needConfirm');
  assert.equal((await write({ requestId: 'req-paid-01', confirm: dry.confirm, paidOn: '2026-12-24' })).error.code, 'needConfirm', '日付を変えたら見せ直す');
  const done = await write({ requestId: 'req-paid-01', confirm: dry.confirm });
  assert.equal(done.status, 'paid', JSON.stringify(done));
  assert.deepEqual([inv().status, inv().paidOn, inv().paidMethod], ['paid', '2026-12-25', '振込']);
  assert.equal(lines().length, 1);
  assert.equal((await write({ requestId: 'req-paid-01', confirm: dry.confirm })).repeated, true);
  assert.equal((await write({ requestId: 'req-paid-02', confirm: dry.confirm })).error.code, 'already');
  assert.equal(lines().length, 1);
  assert.equal(h.rows("select count(*) n from auditLog where action = 'invoicePaid'")[0].n, 1);
});

test('金額違い・先の日付・日付なし・請求なしは断る。つながっていない家族には何も届かない', async () => {
  const { write, inv, h } = await world(), code = async b => (await write({ dryRun: true, ...b })).error.code;
  assert.equal(await code({ amount: 100000 }), 'amountDiffers');
  assert.equal(await code({ amount: undefined }), 'needAmount');
  assert.equal(await code({ paidOn: '2026-12-26' }), 'badDate');
  assert.equal(await code({ paidOn: undefined }), 'badDate');
  assert.equal(await code({ month: '2026-10' }), 'notFound');
  const mails = h.mails().length, dry = await write({ dryRun: true });
  assert.equal(dry.line, null);
  assert.equal((await write({ requestId: 'req-paid-03', confirm: dry.confirm })).status, 'paid');
  assert.equal(inv().status, 'paid'); assert.equal(h.mails().length, mails);
});

test('途中で止まった依頼は、同じ requestId で結果だけ記録する。事務員の鍵と範囲の外は断る', async () => {
  const { h, kid, sql, write, inv } = await world();
  const dry = await write({ dryRun: true });
  assert.equal((await write({ requestId: 'req-paid-04', confirm: dry.confirm })).status, 'paid');
  sql("update mcpRequests set status = 'running', result = '' where requestId = 'req-paid-04'");
  const v = inv().version, r = await write({ requestId: 'req-paid-04', confirm: dry.confirm });
  assert.equal(r.status, 'paid', JSON.stringify(r)); assert.equal(inv().version, v);
  const body = { studentId: kid.id, month: '2026-11', paidOn: '2026-12-25', amount: 103500, dryRun: true };
  assert.equal((await h.call('mcp/billing/paid', { ...body, clerkKey: CKEY })).ok, false);
  assert.equal((await h.call('mcp/billing/paid', body)).ok, false);
  const t = await world('');
  assert.equal((await t.write({ dryRun: true })).error.code, 'outOfScope');
});
