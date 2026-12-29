'use strict';
// カレンダーの送りが途中で切れても、自動で片づき、同じ予定が二重に入らない（2026-12-21 に 144 件が「送信中」のまま残った）。
// メール・LINE の送信中・結果不明は、これまでどおり自動では送り直さない
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const GAS = { GAS_URL: 'https://gas.example.invalid', SYNC_KEY: 'x'.repeat(30) };
const MIN = 60e3;
// Apps Script と Google カレンダーの代わり。一度使った予定 ID での作成は断る。cutAt 回目の頼みは返事の前に切れる（landed 件だけ入る）
function google() {
  const g = { events: new Map(), used: new Set(), requests: [], cutAt: 0, landed: 0 };
  g.fetcher = async (_url, init) => {
    const items = JSON.parse(init.body).items, results = [], writebacks = [];
    g.requests.push(items);
    const cut = g.requests.length === g.cutAt;
    for (const it of cut ? items.slice(0, g.landed) : items) {
      let status = 'sent', error = '';
      if (it.kind === 'calendarCreate') {
        if (g.used.has(it.body.id)) { status = 'unknown'; error = 'API call to calendar.events.insert failed with error: The requested identifier already exists.'; }
        else { g.used.add(it.body.id); g.events.set(it.body.id, it.body); writebacks.push({ marker: it.marker, eventId: it.body.id + '@google.com', meetUrl: '' }); }
      } else if (it.kind === 'calendarDelete') g.events.delete(String(it.eventId).split('@')[0]);
      results.push({ id: it.deliveryId, status, error });
    }
    if (cut) return new Promise(() => {}); // Worker ごと切れて、続きは動かない
    return { ok: true, json: async () => ({ ok: true, done: results.length, writebacks, failed: [], results }) };
  };
  return g;
}
const settle = () => new Promise(r => setTimeout(r, 300));
async function world(lessons) {
  const h = await createV2(), auth = await h.owner(), g = google();
  h.db2._sqlite.prepare("insert into settings (key, value, updatedAt) values ('live', '1', '')").run();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500, deliveryMode: 'in_person' })).student;
  const me = (await h.ok('staff/me', { auth })).me;
  const base = { auth, studentId: kid.id, minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id };
  for (let i = 0; i < lessons; i++) await h.ok('schedule/lessons/create', { ...base, date: '2026-10-' + String(12 + Math.floor(i / 5)), start: (13 + i % 5) + ':00', send: 'show' });
  const { syncTentativeCalendar } = await import('../cf/v2/tentative-calendar.mjs');
  const admin = await import('../cf/v2/effects-admin.mjs'), fx = await import('../cf/v2/effects.mjs');
  const states = () => Object.fromEntries(h.rows("select status || '/' || deliveryState k, count(*) n from effects where kind like 'calendar%' group by 1").map(r => [r.k, r.n]));
  return { h, auth, base, g, admin, fx, states,
    sync: () => syncTentativeCalendar(GAS, h.env.DB2, h.clock, g.fetcher),
    resume: () => admin.resumeCalendarEffects(GAS, h.env.DB2, h.clock, g.fetcher) };
}
const oneEach = (g, n) => { assert.equal(g.events.size, n); assert.equal(new Set([...g.events.values()].map(e => e.start.dateTime)).size, n, '同じ授業の予定は 1 つ'); };

test('途中で切れても「送信中」に残るのは 1 束だけで、10 分ごとの処理が続きを送る。二重にならない', async () => {
  const w = await world(25), { h, g } = w;
  g.cutAt = 2; g.landed = 4;
  w.sync(); await settle();
  assert.deepEqual(g.requests.map(x => x.length), [10, 10]);
  assert.deepEqual(w.states(), { 'pending/': 5, 'pending/sending': 10, 'sent/sent': 10 });
  h.clock += 5 * MIN;
  assert.equal((await w.resume()).resumed, 5, '未着手の分だけ。送信中はまだ待つ');
  h.clock += 10 * MIN;
  assert.equal((await w.resume()).resumed, 10);
  assert.deepEqual(w.states(), { 'sent/sent': 25 });
  oneEach(g, 25);
  h.db2._sqlite.prepare("update settings set value = '' where key = 'calendarSyncLock'").run();
  const again = await w.sync();
  assert.deepEqual([again.kept, again.created, again.recreated], [25, 0, 0]);
});

test('切れた直後の写しは全件を作り直さない。作り直したあとの古い「送信中」は取り下げ、入っていた予定は消える', async () => {
  const w = await world(3), { h, g } = w;
  g.cutAt = 1; g.landed = 2;
  w.sync(); await settle();
  h.db2._sqlite.prepare("update settings set value = '' where key = 'calendarSyncLock'").run();
  h.clock += 4 * MIN;
  assert.deepEqual(await w.sync().then(r => [r.kept, r.recreated]), [3, 0]);
  // 古い版で起きたこと: 2 回目の写し（消す・作る）も、送る前に切れて全部「送信中」で残る
  h.clock += 60 * MIN;
  await w.sync();
  h.db2._sqlite.prepare("update effects set status = 'pending', deliveryState = 'sending' where kind = 'calendarDelete'").run();
  for (const e of h.rows("select payload from effects where status = 'pending' and kind = 'calendarCreate'")) { const p = JSON.parse(e.payload); g.events.set(p.body.id, p.body); }
  assert.equal(g.events.size, 6, '二重に入っている');
  h.clock += 11 * MIN;
  await w.resume();
  assert.deepEqual(w.states(), { 'dismissed/sending': 3, 'sent/sent': 6 });
  oneEach(g, 3);
  assert.deepEqual(await w.sync().then(r => [r.kept, r.recreated]), [3, 0]);
});

test('要らなくなった作成は、消す頼みを 1 つ積んで取り下げる。送り直しは新しい送信 ID で', async () => {
  const w = await world(0), { h, g, fx } = w;
  const id = 'v2m' + 'a'.repeat(40), end = new Date(h.clock + 5 * 86400e3).toISOString();
  g.events.set(id, {}); g.used.add(id);
  const [q] = await fx.recordEffects(h.env.DB2, [{ kind: 'calendarCreate', marker: id, body: { id, end: { dateTime: end } }, audience: 'calendar' }], h.clock);
  const [d] = await fx.recordEffects(h.env.DB2, [{ kind: 'calendarDelete', eventId: 'v2t0', audience: 'calendar' }], h.clock);
  h.db2._sqlite.prepare("update effects set deliveryState = 'unknown', status = 'failed', error = 'HTTP 429', attempts = 1, attemptAt = createdAt where id in (?, ?)").run(q.id, d.id);
  const key = h.rows('select deliveryKey k from effects where id = ?', d.id)[0].k;
  h.clock += 11 * MIN;
  await w.resume();
  assert.equal(h.rows('select status from effects where id = ?', q.id)[0].status, 'dismissed');
  h.clock += 20 * 86400e3 - 11 * MIN; // 48 時間を過ぎていても、カレンダーは朝に送り直す
  await w.admin.retryFailedEffects(GAS, h.env.DB2, h.clock, g.fetcher);
  assert.ok(!g.events.has(id));
  assert.equal(h.rows('select status from effects where id = ?', d.id)[0].status, 'sent');
  assert.notEqual(g.requests.flat().find(x => x.eventId === 'v2t0').deliveryId, key);
});

test('消す頼みに「もう削除済み」と返ったら済みにする。前に失敗と数えたものも、送り直さずに済みにする', async () => {
  const w = await world(0), { h, g, fx } = w;
  const GONE = 'Podczas wywoływania metody calendar.events.delete przez interfejs API wystąpił błąd: Resource has been deleted';
  const del = id => ({ kind: 'calendarDelete', eventId: id, audience: 'calendar' });
  const [a, b, c] = await fx.recordEffects(h.env.DB2, [del('v2ta'), del('v2tb'), del('v2tc')], h.clock);
  const reply = error => async (_u, init) => ({ ok: true, json: async () => ({ ok: true, done: 0, writebacks: [], failed: [], results: JSON.parse(init.body).items.map(i => ({ id: i.deliveryId, status: 'unknown', error })) }) });
  const state = id => h.rows("select status || '/' || deliveryState || '/' || error s from effects where id = ?", id)[0].s;
  await fx.deliverEffects(GAS, h.env.DB2, [{ id: a.id, item: a.item }], reply(GONE), h.clock);
  assert.equal(state(a.id), 'sent/sent/');
  await fx.deliverEffects(GAS, h.env.DB2, [{ id: c.id, item: c.item }], reply('Backend Error'), h.clock);
  assert.match(state(c.id), /^failed\/unknown\//, 'ほかの理由は済みにしない');
  h.db2._sqlite.prepare("update effects set status = 'failed', deliveryState = 'failed', attempts = 3, attemptAt = createdAt, error = ? where id = ?").run('自動で送り直します（' + GONE + '）', b.id);
  await w.resume();
  assert.equal(state(b.id), 'sent/sent/');
  assert.equal(g.requests.length, 0, '送り直していない');
});

test('確定の授業の作成が切れていても、入っていれば済みにして予定 ID を書き戻し、Meet を取りに行く', async () => {
  const w = await world(0), { h, g, base, auth } = w;
  await h.ok('schedule/lessons/create', { ...base, deliveryMode: 'online', date: '2026-10-12', start: '18:00' });
  let l = h.rows('select * from lessons')[0];
  await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
  const marker = h.rows('select calendarEventId m from lessons')[0].m;
  g.used.add(marker); g.events.set(marker, { start: {} });
  h.db2._sqlite.prepare("update effects set deliveryState = 'sending', attempts = 1, attemptAt = createdAt where kind = 'calendarCreate'").run();
  h.clock += 11 * MIN;
  await w.resume();
  l = h.rows('select * from lessons')[0];
  assert.equal(l.calendarEventId, marker + '@google.com');
  assert.deepEqual(w.states(), { 'sent/sent': 2 });
  assert.equal(g.requests.at(-1)[0].kind, 'calendarMeet');
  assert.equal(g.events.size, 1);
});

test('予定の変更は、あとの変更があれば取り下げ、なければ送り直す', async () => {
  const w = await world(0), { h, g, fx } = w;
  const patch = (m, s) => ({ kind: 'calendarPatch', marker: m, body: { summary: s }, audience: 'calendar' });
  await fx.recordEffects(h.env.DB2, [patch('e1@google.com', '古い'), patch('e1@google.com', '新しい'), patch('e2@google.com', 'だけ')], h.clock);
  h.db2._sqlite.prepare("update effects set deliveryState = 'sending', attempts = 1, attemptAt = createdAt where kind = 'calendarPatch'").run();
  h.clock += 11 * MIN;
  await w.resume();
  assert.deepEqual(g.requests.flat().map(x => x.body.summary), ['新しい', 'だけ']);
});

test('メールと LINE の送信中・結果不明は、どの処理でも送り直さない', async () => {
  const w = await world(0), { h, g, fx, admin } = w;
  const q = await fx.recordEffects(h.env.DB2, ['mail', 'mail', 'line', 'line'].map(kind => ({ kind, to: kind === 'line' ? ['U1'] : 'a@example.invalid', subject: 's', body: 'b', text: 't' })), h.clock);
  q.forEach((x, i) => h.db2._sqlite.prepare("update effects set status = ?, deliveryState = ?, attempts = 1, attemptAt = createdAt where id = ?").run(...(i % 2 ? ['failed', 'unknown'] : ['pending', 'sending']), x.id));
  const before = h.rows('select * from effects where id >= ?', q[0].id);
  h.clock += 11 * MIN;
  await w.resume();
  await admin.retryFailedEffects(GAS, h.env.DB2, h.clock, g.fetcher);
  await admin.sweepStaleEffects({ ...h.env, ...GAS }, h.env.DB2, h.clock);
  const mine = g.requests.flat().filter(x => x.to === 'a@example.invalid');
  assert.equal(mine.length, 0);
  assert.deepEqual(h.rows('select * from effects where id between ? and ?', q[0].id, q.at(-1).id), before);
});
