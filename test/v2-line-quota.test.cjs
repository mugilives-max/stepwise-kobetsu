'use strict';
// 公式 LINE の通数を数えて見張る（cf/v2/line-quota.mjs。2026-12-25）。LINE の API は差し替える。宛先・ID は架空。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + ':00+09:00');
async function world() {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: 's'.repeat(32), LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40) });
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const line = { quota: { type: 'limited', value: 200 }, used: 0, down: false };
  const fetcher = async url => line.down ? new Response('{}', { status: 500 }) : new Response(JSON.stringify(String(url).endsWith('/consumption') ? { totalUsage: line.used } : line.quota));
  const mod = await import('../cf/v2/line-quota.mjs');
  const watch = async when => { const c = { env: h.env, db: h.db2, now: at(when), effects: [] }; await mod.watchLineQuota(c, fetcher); return c.effects.map(e => e.subject.replace('[ステップワイズ] ', '')); };
  const view = when => mod.quotaView({ env: h.env, db: h.db2, now: at(when) });
  const sent = (n, day, type = 'remind', to = ['U1']) => { for (let i = 0; i < n; i++) h.db2._sqlite.prepare("insert into effects (createdAt, kind, payload, status, sentAt) values (?, 'line', ?, 'sent', ?)").run(day + 'T00:00:00.000Z', JSON.stringify({ kind: 'line', to, notice: { type } }), day + 'T00:00:00.000Z'); };
  return { h, auth, line, fetcher, watch, view, sent };
}
const LOW = '今月の LINE の通数が少なくなっています', FEW = '今月の LINE の通数が残りわずかです', OUT = '今月の LINE の通数を使い切りました';

test('7 割・9 割・使い切りで 1 回ずつ知らせ、月とプランが変わったら数え直す', async () => {
  const { line, watch, view } = await world();
  line.used = 139; assert.deepEqual(await watch('2026-12-20T08:10'), []);
  line.used = 140; assert.deepEqual(await watch('2026-12-20T22:00'), [LOW]);
  assert.deepEqual(await watch('2026-12-21T08:10'), [], '同じ段では二度知らせない');
  line.used = 180; assert.deepEqual(await watch('2026-12-22T08:10'), [FEW]);
  line.used = 200; assert.deepEqual(await watch('2026-12-23T08:10'), [OUT]);
  assert.deepEqual([(await view('2026-12-23T09:00')).left, (await view('2026-12-23T09:00')).level], [0, 3]);
  assert.equal((await view('2027-01-01T00:05')).known, false, '前の月の数を今月の数として出さない');
  line.used = 3; assert.deepEqual(await watch('2027-01-01T08:10'), []);
  line.used = 150; assert.deepEqual(await watch('2027-01-10T08:10'), [LOW]);
  line.quota = { type: 'limited', value: 5000 }; assert.deepEqual(await watch('2027-01-10T22:00'), []);
  line.used = 3600; assert.deepEqual(await watch('2027-01-20T08:10'), [LOW]);
  line.quota = { type: 'none' }; assert.deepEqual(await watch('2027-01-21T08:10'), []);
  assert.deepEqual([(await view('2027-01-21T09:00')).limit, (await view('2027-01-21T09:00')).left], [0, null]);
});

test('月末に足りない見込みを早めに知らせる。内訳は種類ごと・届けた人数で数える', async () => {
  const { line, watch, view, sent } = await world();
  sent(56, '2026-12-08'); sent(40, '2026-11-30'); sent(2, '2026-12-01', 'invoice', ['U1', 'U2']);
  line.used = 100;
  assert.deepEqual(await watch('2026-12-10T08:10'), []); // 100 + (56+40+4)/28×21 = 175
  let v = await view('2026-12-10T09:00');
  assert.deepEqual([v.forecast, v.level, v.byType], [175, 0, [{ label: '授業のリマインド', count: 56 }, { label: '請求', count: 4 }]]);
  sent(40, '2026-12-09');
  assert.deepEqual(await watch('2026-12-10T22:00'), [LOW]);
  v = await view('2026-12-10T22:30'); assert.deepEqual([v.forecast, v.level], [205, 1]);
});

test('LINE から読めない日が 3 日続いたら 1 回知らせ、読めたら戻る', async () => {
  const { line, watch, view } = await world();
  line.used = 10; await watch('2026-12-10T08:10'); line.down = true;
  assert.deepEqual(await watch('2026-12-11T08:10'), []);
  const v = await view('2026-12-11T09:00'); assert.deepEqual([v.used, v.error], [10, 'HTTP 500'], '最後に見た数は残る');
  assert.deepEqual(await watch('2026-12-13T22:00'), []);
  assert.deepEqual(await watch('2026-12-14T08:10'), ['LINE の通数を確かめられていません']);
  assert.deepEqual(await watch('2026-12-14T22:00'), []);
  line.down = false; assert.deepEqual(await watch('2026-12-15T08:10'), []);
  assert.equal((await view('2026-12-15T09:00')).error, '');
});

test('画面: 代表だけが読め、少ないときはホームのアラートに出る。定時の処理が代表へのメールを積む', async () => {
  const { h, auth, line, fetcher } = await world(), real = globalThis.fetch; globalThis.fetch = fetcher;
  try {
    line.used = 190; h.clock = at('2026-10-05T10:00');
    const q = (await h.ok('admin/line/quota', { auth })).quota;
    assert.deepEqual([q.used, q.left, q.level], [190, 10, 2]);
    assert.equal((await h.ok('admin/line/messages', { auth })).quota.used, 190);
    assert.deepEqual((await h.ok('home/today', { auth })).alerts.map(a => [a.key, a.title]), [['lineQuota', FEW]]);
    const teacher = await h.staffWith(auth, ['teacher'], 't@example.invalid');
    assert.equal((await h.call('admin/line/quota', { auth: teacher })).ok, false);
    assert.deepEqual((await h.ok('home/today', { auth: teacher })).alerts, []);
    const { runV2Scheduled, runV2Nightly } = await import('../cf/v2/index.mjs');
    const told = () => h.mails().filter(m => m.subject.endsWith(FEW));
    await runV2Scheduled(h.env, at('2026-10-06T08:10')); await runV2Nightly(h.env, at('2026-10-06T22:00'));
    assert.equal(told().length, 1); assert.equal(told()[0].to, 'TEACHER'); assert.match(told()[0].body, /190 \/ 200 通（残り 10 通）/);
    line.used = 200; await runV2Nightly(h.env, at('2026-10-07T22:00'));
    assert.equal(h.mails().filter(m => m.subject.endsWith(OUT)).length, 1);
  } finally { globalThis.fetch = real; }
});

test('使い切って断られた LINE は、理由が分かる文で控えに残る', async () => {
  const { h } = await world(), { pushLine } = await import('../cf/v2/line-send.mjs');
  const r = await pushLine(h.env, { to: ['U1'], text: 'x' }, 'k', async () => new Response(JSON.stringify({ message: 'You have reached your monthly limit.' }), { status: 429 }));
  assert.deepEqual(r, { state: 'failed', error: '今月の LINE の通数を使い切ったため送れませんでした' });
});
