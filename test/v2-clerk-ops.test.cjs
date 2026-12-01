'use strict';
// 代表の答えで動く授業の操作（cf/v2/clerk.mjs の checkOps・runOps。docs/CLERK.md 5-3）。2026-12-01 本人「その形で作って」
// 事務員はお願いの選択肢に操作を付けて出す → 代表が会話で選ぶと依頼になる → 事務員が次の朝に実行する。メールが届く操作は付けられない。宛先はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY; h.env.V2_SERVICE_WRITE_SCOPE = 'all';
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', guardianFamilyName: '架空', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1750 })).student;
  await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' });
  const row = id => h.rows('select * from lessons where id = ?', id)[0];
  // 調整中（または下書き）の授業を作る
  const lesson = async (date, start, subject, show = true) => {
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes: 90, subject, deliveryMode: 'in_person', force: true, send: show ? 'show' : 'hold' });
    const l = h.rows('select * from lessons where studentId = ? and date = ? and start = ?', kid.id, date, start)[0];
    return row(l.id);
  };
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  const writer = (route, body = {}) => h.call(route, { ...body, serviceWriteKey: WKEY });
  return { h, auth, kid, lesson, row, clerk, writer };
}

test('past adjusting lessons: the owner picks the option, the clerk confirms them and fixes the times the next morning, no mail', async () => {
  const { h, kid, lesson, row, clerk, writer } = await world();
  const eng = await lesson('2026-10-10', '16:00', '英語'), math = await lesson('2026-10-10', '17:40', '数学');
  h.clock = at('2026-10-13T07:00:00');
  const action = [
    { type: 'decideLessons', lessonIds: [eng.id, math.id], agreement: '10/13 代表：17:40 開始の 2 コマで実施した' },
    { type: 'moveLesson', lessonId: math.id, start: '19:10' },
    { type: 'moveLesson', lessonId: eng.id, start: '17:40' },
  ];
  const w = await clerk('mcp/clerk/notes/write', { items: [{ kind: 'ask', key: 'unconfirmed:2026-10-10', title: '10/10 の一郎さんの 2 コマを 17:40 開始で実施済みにしますか？',
    options: [{ label: '英語 17:40・数学 19:10 で実施済み', recommended: true, action }, { label: '時刻は会話で言う' }] }] });
  assert.equal(w.items[0].result, 'created', JSON.stringify(w));
  const ask = (await clerk('mcp/clerk/notes/list', {})).asks[0];
  assert.match(ask.options[0].does, /一郎さん 10\/10 16:00 英語・一郎さん 10\/10 17:40 数学 を確定/);
  assert.match(ask.options[0].does, /10\/10 16:00 英語（90分）→ 10\/10 17:40（90分） に直す/);
  assert.equal(ask.options[0].action.ops[0].versions[eng.id], eng.version, 'サーバーが今の版を固める');
  // 事務員は自分で選べない・答えていない操作は実行できない
  assert.equal((await clerk('mcp/clerk/notes/answer', { id: ask.id, choice: 1 })).error.code, 'service');
  // 代表が会話で選ぶ → 依頼になる
  const a = await writer('mcp/clerk/notes/answer', { id: ask.id, choice: 1 });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.work.action.type, 'lessonOps');
  assert.equal(a.work.action.askId, ask.id);
  assert.equal((await clerk('mcp/clerk/work/finish', { id: a.work.id, result: '済ませた' })).error.code, 'useTool', '操作は run で');
  const mails = h.mails().length;
  const r = await clerk('mcp/clerk/work/run', { id: a.work.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ran, true, JSON.stringify(r));
  assert.deepEqual([row(eng.id).status, row(eng.id).start, row(math.id).status, row(math.id).start], ['done', '17:40', 'done', '19:10']);
  assert.equal(row(eng.id).agreement, '10/13 代表：17:40 開始の 2 コマで実施した');
  assert.equal(h.mails().length, mails, 'メールは 0');
  const after = await clerk('mcp/clerk/notes/list', {});
  assert.equal(after.asks.length, 0, 'お願いは済みになる');
  assert.equal(after.workDone[0].status, 'done');
  assert.equal((await clerk('mcp/clerk/work/run', { id: a.work.id })).error.code, 'closed');
  assert.ok(kid.id);
});

test('only mail-free operations can be attached, and a changed lesson or a blocked step goes back to the owner', async () => {
  const { h, auth, lesson, row, clerk, writer } = await world();
  const a1 = await lesson('2026-10-20', '18:00', '英語'), draft = await lesson('2026-10-24', '18:00', '英語', false);
  const write = opts => clerk('mcp/clerk/notes/write', { items: [{ kind: 'ask', key: 'k:' + Math.random().toString(36).slice(2), title: '問い', options: opts }] });
  const bad = async (action, re) => { const r = await write([{ label: 'する', action }, { label: 'しない' }]); assert.equal(r.items[0].result, 'invalid'); assert.match(r.items[0].error, re); };
  await bad({ type: 'sendNotice', lessonIds: [a1.id] }, /だけです/);
  await bad({ type: 'decideLessons', lessonIds: [a1.id] }, /合意の記録/);
  await bad({ type: 'showLessons', lessonIds: [a1.id] }, /下書きの授業だけ/);
  await bad({ type: 'moveLesson', lessonId: a1.id, date: '2026-10-40' }, /date/);
  await bad({ type: 'decideLessons', lessonIds: ['ls_none'], agreement: 'x' }, /見つかりません/);
  // 確定した授業の日時を動かす操作は付けられない（保護者にお知らせが届く）
  const dec = await lesson('2026-10-21', '18:00', '数学');
  await h.ok('schedule/lessons/decide', { auth, id: dec.id, version: row(dec.id).version, force: true });
  await bad({ type: 'moveLesson', lessonId: dec.id, start: '19:00' }, /お知らせが届く/);
  // 実行の前に授業が変わったら、何もせず戻す
  let w = await write([{ label: '見せる', action: { type: 'showLessons', lessonIds: [draft.id] } }, { label: 'しない' }]);
  let ask = (await clerk('mcp/clerk/notes/list', {})).asks.find(x => x.id === w.items[0].id);
  let ans = await writer('mcp/clerk/notes/answer', { id: ask.id, choice: '見せる' });
  await h.ok('schedule/lessons/update', { auth, id: draft.id, version: row(draft.id).version, start: '18:30' });
  let r = await clerk('mcp/clerk/work/run', { id: ans.work.id });
  assert.equal(r.ran, false);
  assert.match(r.work.result, /授業が変わった/);
  assert.equal(row(draft.id).status, 'held');
  // 代表の言葉が付いても依頼になり、事務員が読める。確定はメールなし
  w = await write([{ label: '確定', action: { type: 'decideLessons', lessonIds: [a1.id], agreement: 'LINE で合意' } }, { label: 'しない' }]);
  ask = (await clerk('mcp/clerk/notes/list', {})).asks.find(x => x.id === w.items[0].id);
  ans = await writer('mcp/clerk/notes/answer', { id: ask.id, choice: 1, answer: 'お願いします' });
  assert.match(ans.work.body, /代表の言葉：お願いします/);
  r = await clerk('mcp/clerk/work/run', { id: ans.work.id });
  assert.equal(r.ran, true, JSON.stringify(r));
  assert.equal(row(a1.id).status, 'decided');
  // その場で済ませた（close）ときは依頼にしない
  w = await write([{ label: '見せる', action: { type: 'showLessons', lessonIds: [draft.id] } }, { label: 'しない' }]);
  ans = await writer('mcp/clerk/notes/answer', { id: w.items[0].id, choice: 1, close: true });
  assert.equal(ans.work, undefined);
  // did には操作を付けられない
  const d = await clerk('mcp/clerk/notes/write', { items: [{ kind: 'did', title: 'x', options: [{ label: 'a', action: { type: 'showLessons', lessonIds: [draft.id] } }, { label: 'b' }] }] });
  assert.equal(d.items[0].result, 'invalid');
  // 文だけの依頼は run では動かない
  const later = (await h.ok('clerk/work/add', { auth, title: '文の依頼', dueDate: '2026-10-31' })).work;
  assert.equal((await clerk('mcp/clerk/work/run', { id: later.id })).error.code, 'notOps');
});
