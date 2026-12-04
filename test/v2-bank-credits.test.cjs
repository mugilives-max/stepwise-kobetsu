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

test('pay numbers: numbers start at 1001 and never change; a number at the head of the payer decides the family; unknown numbers fall back to the surname', async () => {
  const { h, a, d, write } = await world();
  const sql = (q, ...x) => h.db2._sqlite.prepare(q).run(...x);
  const { ensurePayNo } = await import('../cf/v2/pay-no.mjs');
  const na = await ensurePayNo(h.db2, a.id), nd = await ensurePayNo(h.db2, d.id);
  assert.deepEqual([na, nd, await ensurePayNo(h.db2, a.id)], ['1001', '1002', '1001'], '1001 から順に、決めたら変えない');
  sql("update invoices set payNo = ? where id = 'inv_d11'", nd);
  const r = await write('mcp/bank/credits', { entries: [
    { date: '2026-12-03', amount: 45000, description: '1002 ヤマダ タロウ', account: ACC }, // 名義は合わないが番号で大野家
    { date: '2026-12-03', amount: 40000, description: '１００１ アオキ ハナコ', account: ACC }, // 全角の番号、金額が違う
    { date: '2026-12-03', amount: 40500, description: '9999 アオキ ハナコ', account: ACC }, // 知らない番号は名字で
  ], dryRun: true });
  const got = r.added.map(x => [x.payer, x.match, x.total]).sort((p, q) => p[0].localeCompare(q[0]));
  assert.deepEqual(got, [
    ['1001 アオキ ハナコ', 'name', 40500], // 全角は半角にそろえて残す
    ['1002 ヤマダ タロウ', 'exact', 45000],
    ['9999 アオキ ハナコ', 'exact', 40500],
  ]);
  const fam = p => r.added.find(x => x.payer === p).family;
  assert.match(fam('1002 ヤマダ タロウ'), /大野/); assert.match(fam('1001 アオキ ハナコ'), /青木/); assert.match(fam('9999 アオキ ハナコ'), /青木/);
});

test('pay numbers: confirming a December invoice gives the number and shows it on the notice, the invoice and the parent page; November stays without', async () => {
  const h = await createV2(); let auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  h.db2._sqlite.prepare("update families set guardianKana = 'かくう はなこ' where id = ?").run(fam.id);
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  let parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  await h.ok('admin/billing/settings/set', { auth, bank: '架空銀行 架空支店 普通 0000000 ステップワイズ', note: '' });
  const at = async t => { // 時計を進めたらログインし直す
    h.clock = Date.parse(t);
    auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
    parent = (await h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' })).auth;
  };
  const plan = async m => {
    await at(`${m}-01T00:00:00Z`);
    const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: `${m}-01`, endDate: `${m}-28`, count: 1, minutes: 90, fee: 4500 })).line;
    await h.ok('billing/plans/send', { auth, familyId: fam.id });
    await h.ok('family/plans/decide', { consenterName: '架空 保護者', auth: parent, id: line.id, version: line.version + 1, approvedCount: 1 });
  };
  const done = m => h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: `${m}-10`, start: '17:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', done: true });
  await plan('2026-11');
  await plan('2026-12'); await done('2026-11');
  await at('2027-01-02T03:00:00Z'); await done('2026-12');
  const nov = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-11' })).invoice;
  assert.equal(h.rows('select payNo from invoices where id = ?', nov.id)[0].payNo, '', '11 月分は番号なし');
  assert.equal(h.rows('select payNo from families where id = ?', fam.id)[0].payNo, '', '11 月分の確定では番号を決めない');
  assert.doesNotMatch(h.mails().at(-1).body, /振込名義/);
  const dec = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-12' })).invoice;
  assert.equal(h.rows('select payNo from families where id = ?', fam.id)[0].payNo, '1001');
  assert.equal(h.rows('select payNo from invoices where id = ?', dec.id)[0].payNo, '1001');
  assert.match(h.mails().at(-1).body, /振込名義の頭に「1001」を付けてください（例：1001 カクウ ハナコ）。/);
  const v = (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-12' })).invoice;
  assert.equal(v.payNo, '1001');
  const html = await (await h.raw('GET', (await h.ok('files/link', { auth: parent, id: v.invoiceDocId })).url)).text();
  assert.match(html, /振込名義/); assert.match(html, /1001/);
  const money = await h.ok('family/money', { auth: parent });
  assert.deepEqual(money.invoices.map(x => [x.month, x.payNo]).sort(), [['2026-11', ''], ['2026-12', '1001']]);
});
