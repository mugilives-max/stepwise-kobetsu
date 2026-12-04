'use strict';
// 通帳の入金と請求の突き合わせ（cf/v2/bank-credits.mjs。2026-12-04）。家族・振込名はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world() {
  const h = await createV2(); const boot = await h.owner();
  h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const sql = (q, ...a) => h.db2._sqlite.prepare(q).run(...a);
  const family = async (name, email, guardianKana, studentKana) => {
    const fam = (await h.ok('admin/families/create', { auth: boot, name, email })).family;
    const kid = (await h.ok('admin/students/create', { auth: boot, familyId: fam.id, familyName: name, givenName: '一郎' })).student;
    if (guardianKana) sql("update families set guardianKana = ?, guardianFamilyKana = ? where id = ?", guardianKana, guardianKana.split(' ')[0], fam.id);
    sql('update students set familyKana = ? where id = ?', studentKana, kid.id);
    return fam;
  };
  const t = '2026-12-01T06:00:00.000Z';
  const invoice = (id, familyId, month, total, status = 'confirmed') => sql("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, 'staff:x', ?, ?)", id, familyId, month, status, total, t, t, t);
  const a = await family('【テスト】青木', 'aoki@example.invalid', 'あおき はなこ', 'あおき');
  const b = await family('【テスト】井上', 'inoue@example.invalid', '', 'いのうえ'); // 保護者のふりがなが無く、生徒の姓だけ
  const d = await family('【テスト】大野', 'oono@example.invalid', 'おおの じろう', 'おおの');
  invoice('inv_a11', a.id, '2026-11', 40500);
  invoice('inv_b11', b.id, '2026-11', 103500, 'reported');
  invoice('inv_d11', d.id, '2026-11', 45000);
  h.clock = Date.parse('2026-12-04T00:00:00Z');
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  const write = (route, body = {}) => h.call(route, { ...body, serviceWriteKey: WKEY });
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  const credits = () => h.rows('select * from bankCredits order by date, payer');
  return { h, auth, a, b, d, write, clerk, credits, invoice };
}
const ACC = 'イオン銀行 普通預金';

test('credits: exact name+amount, a different holder by amount only, a wrong amount by name; unrelated income is not kept; repeats do not add', async () => {
  const { h, auth, write, clerk, credits } = await world();
  const entries = [
    { date: '2026-12-02', amount: 40500, description: 'アオキ ハナコ', account: ACC },
    { date: '2026-12-02', amount: 103500, description: '振込 ｲﾉｳｴ ﾀﾛｳ', account: ACC }, // 半角カナ・頭に「振込」
    { date: '2026-12-03', amount: 45000, description: 'ヤマダ タロウ', account: ACC }, // 金額だけ合う（別の名義）
    { date: '2026-12-01', amount: 51474, description: 'カ)キュウヨ', account: ACC }, // 給与など。置かない
    { date: '2026-12-01', amount: -3000, description: 'アオキ ハナコ', account: ACC }, // 出金は見ない
  ];
  assert.equal((await clerk('mcp/bank/credits', { entries })).error.code, 'service', '事務員の鍵では渡せない');
  const dry = await write('mcp/bank/credits', { entries, dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.added.map(x => [x.payer, x.match, x.month, x.total]), [['アオキ ハナコ', 'exact', '2026-11', 40500], ['イノウエ タロウ', 'exact', '2026-11', 103500], ['ヤマダ タロウ', 'amount', '2026-11', 45000]]);
  assert.equal(dry.ignored, 1); assert.equal(credits().length, 0, '試すだけなら置かない');
  const r = await write('mcp/bank/credits', { entries });
  assert.equal(r.ok, true); assert.equal(r.open, 3);
  assert.equal(credits().some(k => /キュウヨ/.test(k.payer)), false, '塾に関係のない入金は置かない');
  const again = await write('mcp/bank/credits', { entries });
  assert.deepEqual([again.added.length, again.already, credits().length], [0, 3, 3], '同じ明細は増えない');
  // 名字は合うが金額が違う
  const name = await write('mcp/bank/credits', { entries: [{ date: '2026-12-04', amount: 40000, description: 'アオキ ハナコ', account: ACC }] });
  assert.deepEqual(name.added.map(x => x.match), ['name']);
  const list = (await h.ok('billing/bank/list', { auth })).credits;
  assert.equal(list.length, 4);
  assert.equal(list.find(k => k.match === 'name').total, 40500, '向いている請求の金額を見せる');
  assert.equal((await h.call('billing/bank/apply', { auth, id: list.find(k => k.match === 'name').id })).error.code, 'amountDiffers');
});

test('apply marks the invoice paid on the credit date; a manual record clears the candidate; dismiss hides it; a later-month invoice is not matched by an earlier credit', async () => {
  const { h, auth, a, write, credits, invoice } = await world();
  invoice('inv_a12', a.id, '2026-12', 40500);
  await write('mcp/bank/credits', { entries: [
    { date: '2026-12-02', amount: 40500, description: 'アオキ ハナコ', account: ACC },
    { date: '2026-12-03', amount: 45000, description: 'ヤマダ タロウ', account: ACC },
    { date: '2026-12-02', amount: 103500, description: 'イノウエ タロウ', account: ACC },
  ] });
  const list = (await h.ok('billing/bank/list', { auth })).credits;
  const aoki = list.find(k => k.payer === 'アオキ ハナコ');
  assert.equal(aoki.invoiceId, 'inv_a11', '12/2 の入金は 11 月分（12 月分は月が終わっていないので古い方から）');
  await h.ok('billing/bank/apply', { auth, id: aoki.id, version: aoki.version });
  const inv = h.rows('select * from invoices where id = ?', 'inv_a11')[0];
  assert.deepEqual([inv.status, inv.paidOn, inv.paidMethod], ['paid', '2026-12-02', '振込']);
  assert.equal((await h.call('billing/bank/apply', { auth, id: aoki.id })).error.code, 'badStatus', '二度は押せない');
  // 手で入金を記録したら、その請求に向いていた候補は消える
  const v = h.rows('select version from invoices where id = ?', 'inv_b11')[0].version;
  await h.ok('billing/paid', { auth, id: 'inv_b11', version: v, paidOn: '2026-12-02' });
  assert.equal(credits().find(k => k.invoiceId === 'inv_b11').status, 'applied');
  const yamada = (await h.ok('billing/bank/list', { auth })).credits.find(k => k.payer === 'ヤマダ タロウ');
  await h.ok('billing/bank/dismiss', { auth, id: yamada.id, version: yamada.version });
  assert.deepEqual((await h.ok('billing/bank/list', { auth })).credits, []);
  assert.equal(h.rows('select status from invoices where id = ?', 'inv_d11')[0].status, 'confirmed', '見送った候補の請求はそのまま');
});
