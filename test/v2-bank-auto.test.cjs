'use strict';
// 通帳の入金を自動で入金済みにする（cf/v2/bank-credits.mjs の autoApplyCredits。2026-12-26）。家族・振込名はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const WKEY = 'w'.repeat(40), ACC = 'イオン銀行 普通預金', T = '2026-12-01T06:00:00.000Z';
async function world() {
  const h = await createV2(), boot = await h.owner();
  Object.assign(h.env, { V2_SERVICE_WRITE_KEY: WKEY, V2_SERVICE_WRITE_SCOPE: 'all', LINE_CHANNEL_SECRET: 's'.repeat(32), LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40) });
  const sql = (q, ...a) => h.db2._sqlite.prepare(q).run(...a);
  sql("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')");
  let n = 0;
  const family = async (name, kana, line = true) => {
    const fam = (await h.ok('admin/families/create', { auth: boot, name: '【テスト】' + name, email: `f${++n}@example.invalid` })).family;
    const kid = (await h.ok('admin/students/create', { auth: boot, familyId: fam.id, familyName: name, givenName: '一郎' })).student;
    sql("update families set status = 'active', guardianKana = ?, guardianFamilyKana = ? where id = ?", kana + ' はなこ', kana, fam.id);
    if (line) sql("insert into lineContacts (id, kind, lineId, displayName, status, familyId, linkedAt, createdAt, updatedAt) values (?, 'user', ?, '花子', 'linked', ?, ?, ?, ?)", 'lc' + n, 'U' + n, fam.id, T, T, T);
    return { ...fam, kid };
  };
  const invoice = (id, fam, month, total, status = 'confirmed', at = T) => sql("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, 'staff:x', ?, ?)", id, fam.id, month, status, total, at, at, at);
  const at = async t => { h.clock = Date.parse(t); return (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth; };
  const credit = (date, amount, description) => h.call('mcp/bank/credits', { entries: [{ date, amount, description, account: ACC }], serviceWriteKey: WKEY });
  const { autoApplyCredits } = await import('../cf/v2/bank-credits.mjs');
  const morning = async () => { const sent = [], c = { env: h.env, db: h.db2, now: h.clock, effects: [], actor: null, userAgent: 'scheduled' }; const r = await autoApplyCredits(c, async () => { sent.push(...c.effects.splice(0)); }); return { r, sent, kinds: sent.map(x => x.kind) }; };
  const inv = id => h.rows('select * from invoices where id = ?', id)[0];
  const list = async auth => (await h.ok('billing/bank/list', { auth })).credits;
  return { h, sql, family, invoice, at, credit, morning, inv, list };
}

test('金額と名字が合えば朝に 1 回だけ入金済みにし、保護者に LINE、代表にメール。戻したあとは自動でまた付けない', async () => {
  const { h, family, invoice, at, credit, morning, inv, list } = await world();
  const a = await family('青木', 'あおき'), b = await family('馬場', 'ばば', false);
  invoice('a11', a, '2026-11', 40500); invoice('b11', b, '2026-11', 45000, 'reported');
  const auth = await at('2026-12-04T21:30:00Z');
  await credit('2026-12-03', 40500, 'アオキ ハナコ'); await credit('2026-12-04', 45000, 'ババ ハナコ');
  assert.deepEqual((await list(auth)).map(k => [k.auto, k.hold]), [[true, ''], [true, '']]);
  assert.equal(inv('a11').status, 'confirmed', '受け取っただけでは入金済みにしない');
  const m = await morning();
  assert.deepEqual(m.r, { applied: 2, failed: 0 });
  assert.deepEqual([inv('a11').status, inv('a11').paidOn, inv('a11').paidMethod, inv('b11').status, inv('b11').paidOn], ['paid', '2026-12-03', '振込', 'paid', '2026-12-04']);
  assert.deepEqual(m.kinds, ['line', 'mail'], 'LINE につながっていない家族には何も送らない');
  assert.match(m.sent[0].text, /11月分の授業料（40,500円）の入金を確認しました/);
  assert.equal(m.sent[1].to, 'TEACHER');
  assert.match(m.sent[1].body, /11月分 40,500円（12\/3 アオキ ハナコ）　保護者に LINE で知らせました/);
  assert.match(m.sent[1].body, /LINE につながっていないので/);
  assert.deepEqual((await morning()).kinds, [], '次の朝は何もしない');
  await h.ok('billing/paid', { auth, id: 'a11', version: inv('a11').version, undo: true, reason: '架空の理由' });
  await credit('2026-12-03', 40500, 'アオキ ハナコ');
  assert.deepEqual((await morning()).kinds, []);
  assert.equal(inv('a11').status, 'confirmed');
});

test('迷うものは自動にせず、理由を見せて代表に残す', async () => {
  const { sql, family, invoice, at, credit, morning, inv, list } = await world();
  const names = [['青木', 'あおき'], ['馬場', 'ばば'], ['大', 'おお'], ['大野', 'おおの'], ['千葉', 'ちば'], ['土井', 'どい'], ['江藤', 'えとう']], f = {};
  for (const [n, k] of names) f[k] = await family(n, k);
  invoice('amount', f['あおき'], '2026-11', 11000);
  invoice('two10', f['ばば'], '2026-10', 12000); invoice('two11', f['ばば'], '2026-11', 12000);
  invoice('oo', f['おお'], '2026-11', 13000); invoice('oono', f['おおの'], '2026-11', 13000);
  invoice('twice', f['ちば'], '2026-11', 14000);
  invoice('early', f['どい'], '2026-11', 15000, 'confirmed', '2026-12-10T00:00:00.000Z');
  invoice('prev', f['えとう'], '2026-10', 16000, 'paid'); sql("update invoices set paidOn = '2026-12-04' where id = 'prev'");
  invoice('next', f['えとう'], '2026-11', 16000, 'confirmed', '2026-12-05T00:00:00.000Z');
  const auth = await at('2026-12-15T21:30:00Z');
  await credit('2026-12-12', 11000, 'ヤマダ タロウ');
  await credit('2026-12-12', 12000, 'ババ ハナコ');
  await credit('2026-12-12', 13000, 'オオノ ハナコ');
  await credit('2026-12-12', 14000, 'チバ ハナコ'); await credit('2026-12-13', 14000, 'チバ ハナコ');
  await credit('2026-12-09', 15000, 'ドイ ハナコ');
  await credit('2026-12-14', 16000, 'エトウ ハナコ'); // 10 月分を手で記録したあとに届いた、その入金の明細
  const ks = await list(auth), hold = p => ks.find(k => k.payer.startsWith(p)).hold;
  assert.equal(ks.some(k => k.auto), false, JSON.stringify(ks));
  assert.equal(ks.find(k => k.payer.startsWith('ヤマダ')).match, 'amount');
  assert.match(hold('ババ'), /ほかにもあります/); assert.match(hold('オオノ'), /名字|ほかにも/); assert.match(hold('チバ'), /2 件以上/); assert.match(hold('ドイ'), /確定する前/); assert.match(hold('エトウ'), /手で記録したばかり/);
  assert.deepEqual((await morning()).kinds, []);
  for (const id of ['amount', 'two10', 'two11', 'oo', 'oono', 'twice', 'early', 'next']) assert.equal(inv(id).status, 'confirmed', id);
});

test('振込番号で家族が決まれば名義が違っても自動。続けて翌月分も自動になる', async () => {
  const { h, family, invoice, at, credit, morning, inv } = await world();
  const { ensurePayNo } = await import('../cf/v2/pay-no.mjs');
  const a = await family('青木', 'あおき'), b = await family('馬場', 'ばば'), no = await ensurePayNo(h.db2, a.id);
  invoice('a11', a, '2026-11', 40500); invoice('b11', b, '2026-11', 40500);
  await at('2026-12-28T21:30:00Z');
  await credit('2026-12-28', 40500, `${no} ヤマダ タロウ`);
  assert.equal((await morning()).r.applied, 1); assert.deepEqual([inv('a11').status, inv('b11').status], ['paid', 'confirmed']);
  invoice('a12', a, '2026-12', 40500, 'confirmed', '2027-01-03T06:00:00.000Z');
  await at('2027-01-05T21:30:00Z');
  await credit('2027-01-05', 40500, `${no} ヤマダ タロウ`);
  assert.equal((await morning()).r.applied, 1, '前の月の分が通帳の明細から入金済みなら、翌月分は手の記録と取り違えない');
  assert.equal(inv('a12').paidOn, '2027-01-05');
});

test('止めているとき・切り替え前は何もしない。朝の定時では支払期限の知らせより先に動く', async () => {
  const { h, sql, family, invoice, at, credit, morning, inv, list } = await world();
  const a = await family('青木', 'あおき'); invoice('a11', a, '2026-11', 40500);
  sql("update invoices set dueDate = '2026-12-31' where id = 'a11'");
  let auth = await at('2026-12-26T21:30:00Z'); await credit('2026-12-26', 40500, 'アオキ ハナコ');
  assert.equal((await h.ok('admin/billing/settings', { auth })).settings.bankAuto, true);
  await h.ok('billing/bank/auto', { auth, on: false });
  assert.equal((await h.ok('admin/billing/settings', { auth })).settings.bankAuto, false);
  assert.equal((await list(auth))[0].auto, false); assert.equal((await morning()).r.skipped, 'off');
  await h.ok('billing/bank/auto', { auth, on: true });
  sql("update settings set value = '' where key = 'live'"); assert.equal((await morning()).r.skipped, 'notLive');
  sql("update settings set value = '1' where key = 'live'"); assert.equal(inv('a11').status, 'confirmed');
  const { runV2Scheduled } = await import('../cf/v2/index.mjs');
  const r = await runV2Scheduled(h.env, Date.parse('2026-12-26T23:10:00Z'));
  assert.deepEqual([r.bankAuto, r.payRemind], [{ applied: 1, failed: 0 }, []]);
  assert.equal(inv('a11').status, 'paid');
  assert.equal(h.rows("select count(*) n from effects where kind = 'line'")[0].n, 1, '控えに残して送る');
});

test('入金日だけを直すと領収書が新しい日付になり、保護者には何も届かない（画面・会話）', async () => {
  const { h, family, invoice, at, inv } = await world();
  const a = await family('青木', 'あおき'); invoice('a11', a, '2026-11', 40500);
  const auth = await at('2026-12-20T03:00:00Z');
  await h.ok('billing/paid', { auth, id: 'a11', version: inv('a11').version, paidOn: '2026-12-04' });
  const count = () => h.rows('select count(*) n from effects')[0].n, before = count();
  const fix = b => h.call('mcp/billing/paidDate', { studentId: a.kid.id, month: '2026-11', paidOn: '2026-12-14', ...b, serviceWriteKey: WKEY });
  const dry = await fix({ dryRun: true });
  assert.deepEqual([dry.from, dry.paidOn, inv('a11').paidOn], ['2026-12-04', '2026-12-14', '2026-12-04'], JSON.stringify(dry));
  assert.equal((await fix({ requestId: 'req-date-01' })).error.code, 'needConfirm');
  assert.equal((await fix({ requestId: 'req-date-01', confirm: dry.confirm })).status, 'paid');
  assert.equal((await fix({ requestId: 'req-date-01', confirm: dry.confirm })).repeated, true);
  assert.deepEqual([inv('a11').status, inv('a11').paidOn], ['paid', '2026-12-14']);
  const doc = (await h.ok('billing/family', { auth, familyId: a.id, month: '2026-11' })).invoice.receiptDocId;
  assert.match(h.rows('select note from files where id = ?', doc)[0].note, /2026-12-14/);
  assert.equal((await fix({ dryRun: true })).error.code, 'same'); assert.equal((await fix({ dryRun: true, paidOn: '2026-12-21' })).error.code, 'badDate');
  await h.ok('billing/paid', { auth, id: 'a11', version: inv('a11').version, fixDate: true, paidOn: '2026-12-15' });
  assert.equal(inv('a11').paidOn, '2026-12-15'); assert.equal(count(), before);
});
