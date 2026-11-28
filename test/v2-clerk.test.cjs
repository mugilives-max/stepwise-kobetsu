'use strict';
// 事務員（AI）の鍵・実行記録・お願い（docs/CLERK.md、cf/v2/clerk.mjs、0041_clerk_notes.sql）。生徒・宛先はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const RKEY = 'r'.repeat(40), WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = RKEY; h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】青木さん', email: 'aoki@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】青木', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  const cok = async (route, body = {}) => { const r = await clerk(route, body); assert.equal(r.ok, true, route + ' ' + JSON.stringify(r)); return r; };
  return { h, auth, kid, clerk, cok };
}
const item = (key, studentId, date, start) => ({ key, studentId, date, start, minutes: 90, subject: '英語', deliveryMode: 'in_person' });

test('clerk key: drafts, fixes, previews and notes pass; mail and parent-visible routes and general APIs are refused', async () => {
  const { h, auth, kid, clerk, cok } = await world();
  const saved = await cok('mcp/lessons/save', { requestId: 'clerk-save-0001', items: [item('k1', kid.id, '2026-10-20', '17:00')] });
  const id = saved.items[0].lessonId;
  assert.equal(h.rows(`select status from lessons where id = '${id}'`)[0].status, 'held', '下書きで保存');
  await cok('mcp/lessons/fix', { lessonId: id, version: 1, start: '18:00' });
  await cok('mcp/notices/preview', { lessonIds: [id], studentIds: [kid.id] });
  for (const route of ['mcp/notices/send', 'mcp/lessons/show', 'mcp/lessons/reschedule', 'mcp/lessons/rest', 'mcp/exams/save', 'mcp/contacts/resolve', 'mcp/trials/create', 'schedule/lessons/decide', 'home/today'])
    assert.equal((await clerk(route, { lessonIds: [id] })).error.code, 'service', route + ' は事務員の鍵では通さない');
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: 'x'.repeat(40), lessonIds: [id] })).error.code, 'badKey');
  h.env.V2_CLERK_KEY = WKEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: WKEY, lessonIds: [id] })).error.code, 'badKey', '書き込みの鍵と同じ値は事務員の鍵にならない');
  h.env.V2_CLERK_KEY = RKEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: RKEY, lessonIds: [id] })).error.code, 'badKey', '読み取りの鍵と同じ値も');
  delete h.env.V2_CLERK_KEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: CKEY, lessonIds: [id] })).error.code, 'badKey', '鍵が無ければ誰も入れない');
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid' && /日程/.test(m.subject)).length, 0, '保護者にメールは届かない');
  void auth;
});

test('notes: asks show on the owner home without a cap, same key rewrites, dismissed keys stay quiet, did goes to the log', async () => {
  const { h, auth, kid, cok } = await world();
  const asks = Array.from({ length: 7 }, (_, i) => ({ kind: 'ask', key: 'unconfirmed:l' + i, title: '確定していない授業 ' + i, body: '明日の授業', recommend: '確定する', link: '#schedule/todo', studentId: kid.id }));
  const w = await cok('mcp/clerk/notes/write', { items: [...asks, { kind: 'did', title: '下書きの時刻を直した' }] });
  assert.deepEqual([...new Set(w.items.map(x => x.result))], ['created']);
  let home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 7, '上限なし（2026-11-27 本人）');
  const again = await cok('mcp/clerk/notes/write', { items: [{ ...asks[0], body: '今日の授業になった' }] });
  assert.equal(again.items[0].result, 'updated');
  home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 7);
  assert.equal(home.clerk.find(x => x.key === 'unconfirmed:l0').body, '今日の授業になった');
  // 代表が済み・見送り
  await h.ok('clerk/notes/close', { auth, ids: [home.clerk[0].id], status: 'done' });
  await h.ok('clerk/notes/close', { auth, ids: [home.clerk.find(x => x.key === 'unconfirmed:l1').id], status: 'dismissed' });
  home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 5);
  const back = await cok('mcp/clerk/notes/write', { items: [asks[0], asks[1]] });
  assert.deepEqual(back.items.map(x => x.result), ['created', 'dismissedBefore'], '済みは事情が戻れば出し直せる。見送りは出し直さない');
  // 事務員が片づいたものを済みにする
  const list = await cok('mcp/clerk/notes/list', {});
  assert.equal(list.asks.length, 6);
  assert.ok(list.log.some(x => x.kind === 'did' && x.status === 'done'));
  await cok('mcp/clerk/notes/close', { ids: [list.asks[0].id] });
  assert.equal((await h.ok('clerk/notes/list', { auth })).asks.length, 5);
  // 外の場所へのリンクは書けない
  const bad = await cok('mcp/clerk/notes/write', { items: [{ kind: 'ask', title: 'x', link: 'https://example.invalid' }] });
  assert.equal(bad.items[0].result, 'invalid');
  // 講師には出ない
  const tAuth = await h.staffWith(auth, ['teacher'], 't@example.invalid');
  assert.deepEqual((await h.ok('home/today', { auth: tAuth })).clerk, []);
  assert.equal((await h.call('clerk/notes/list', { auth: tAuth })).ok, false);
});

test('the write key can also write notes (the owner calls the clerk in a conversation)', async () => {
  const { h } = await world();
  const r = await h.call('mcp/clerk/notes/write', { serviceWriteKey: WKEY, items: [{ kind: 'did', title: '会話で頼まれて下書きを保存' }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(h.rows("select createdBy from clerkNotes")[0].createdBy, 'service');
});
