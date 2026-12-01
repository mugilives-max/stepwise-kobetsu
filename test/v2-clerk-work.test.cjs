'use strict';
// 事務作業の依頼（代表 → 事務員。docs/CLERK.md 5 章、cf/v2/clerk.mjs、0051_clerk_work.sql）。2026-11-30 本人「aiにやってほしい内容を基本的に入れていきたいね。その器が欲しい」
// 事務員の権限は「基本 NG で、少しずつ限定された範囲で広げていく」。お金の仕事は、代表が請求のページで頼んだ請求の確定だけ。宛先はすべて架空
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', guardianFamilyName: '架空', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1750 })).student;
  await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' });
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 2, minutes: 60, fee: 3200 })).line;
  await h.ok('billing/plans/consent', { auth, id: line.id, version: h.rows('select * from planLines where id = ?', line.id)[0].version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const lesson = async date => {
    const keep = h.clock; h.clock = at('2026-09-01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', force: true });
    const l = h.rows('select * from lessons where studentId = ? and date = ?', kid.id, date)[0];
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version, force: true });
    h.clock = keep; return h.rows('select * from lessons where id = ?', l.id)[0];
  };
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  return { h, auth, fam, kid, lesson, clerk };
}

test('the owner adds work, the clerk reads it first and finishes or returns it; the clerk cannot add work to itself', async () => {
  const { h, auth, clerk } = await world();
  const w = (await h.ok('clerk/work/add', { auth, title: '北辰の成績票を取り込んで', dueDate: '2026-12-05' })).work;
  await h.ok('clerk/work/add', { auth, title: '期日なしの依頼' });
  const list = await clerk('mcp/clerk/notes/list', {});
  assert.deepEqual(list.work.map(x => x.title), ['北辰の成績票を取り込んで', '期日なしの依頼'], '期日の早い順、期日なしは後');
  assert.equal((await clerk('mcp/clerk/work/add', { title: '自分で足す' })).error.code, 'service', '事務員は自分に仕事を足せない');
  assert.equal((await clerk('mcp/clerk/work/finish', { id: w.id })).error.code, 'needResult');
  const r = await clerk('mcp/clerk/work/finish', { id: w.id, status: 'returned', result: '成績票が提出箱にありません。入れてください' });
  assert.equal(r.work.status, 'returned');
  const after = await h.ok('clerk/notes/list', { auth });
  assert.deepEqual([after.work.length, after.workDone[0].status], [1, 'returned'], '戻したものは代表の画面に出る');
  assert.equal((await h.call('clerk/work/add', { auth, title: ' ' })).error.code, 'needTitle');
  assert.equal((await h.call('clerk/work/add', { auth, title: 'x', dueDate: '2026-13-01' })).error.code, 'badDate');
});

test('invoice: only an owner-delegated confirmation with the same amount, after the month (and the chosen day); otherwise it waits or returns', async () => {
  const { h, auth, kid, lesson, clerk } = await world();
  const l1 = await lesson('2026-09-08'), l2 = await lesson('2026-09-15');
  h.clock = at('2026-09-20T12:00:00');
  for (const l of [l1, l2]) { const cur = h.rows('select * from lessons where id = ?', l.id)[0]; if (cur.status !== 'done') await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version }); }
  assert.equal((await h.call('billing/confirm/delegate', { auth, familyId: kid.familyId, month: '2026-09', expectedTotal: 6399 })).error.code, 'changed', '画面の金額と違えば頼めない');
  const w = (await h.ok('billing/confirm/delegate', { auth, familyId: kid.familyId, month: '2026-09', expectedTotal: 6400 })).work;
  assert.deepEqual(w.action, { type: 'confirmInvoice', familyId: kid.familyId, month: '2026-09', total: 6400 });
  assert.match(w.title, /9月分の請求を確定（6,400円）/);
  assert.equal((await h.call('billing/confirm/delegate', { auth, familyId: kid.familyId, month: '2026-09', expectedTotal: 6400 })).error.code, 'alreadyAsked');
  assert.equal((await clerk('mcp/clerk/work/confirmInvoice', { id: w.id })).error.code, 'tooEarly', '月が終わるまで待つ（依頼はそのまま）');
  assert.equal((await clerk('mcp/clerk/work/finish', { id: w.id, result: '確定した' })).error.code, 'useTool', '請求の確定は道具で');
  // 文だけの依頼では確定できない
  const plain = (await h.ok('clerk/work/add', { auth, title: '9月分の請求を確定して' })).work;
  h.clock = at('2026-10-01T07:00:00');
  assert.equal((await clerk('mcp/clerk/work/confirmInvoice', { id: plain.id })).error.code, 'notInvoice');
  const mails = h.mails().length;
  const r = await clerk('mcp/clerk/work/confirmInvoice', { id: w.id });
  assert.deepEqual([r.confirmed, r.work.status], [true, 'done']);
  const inv = h.rows("select * from invoices where familyId = ? and month = '2026-09'", kid.familyId)[0];
  assert.deepEqual([inv.status, inv.total, inv.confirmedBy], ['confirmed', 6400, 'clerk:' + w.id], '誰の依頼で確定したかが残る');
  assert.ok(h.mails().slice(mails).some(m => /9月分の授業料のお知らせ/.test(m.subject)), '保護者にお知らせ');
  assert.equal((await clerk('mcp/clerk/work/confirmInvoice', { id: w.id })).error.code, 'closed', '1 回きり');
});

test('invoice: if the amount changed after delegating, the clerk does not confirm and returns it; a chosen day is waited for', async () => {
  const { h, auth, kid, lesson, clerk } = await world();
  const l1 = await lesson('2026-09-08');
  h.clock = at('2026-09-20T12:00:00');
  const cur = h.rows('select * from lessons where id = ?', l1.id)[0]; if (cur.status !== 'done') await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version });
  const w = (await h.ok('billing/confirm/delegate', { auth, familyId: kid.familyId, month: '2026-09', expectedTotal: 3200, dueDate: '2026-10-03' })).work;
  h.clock = at('2026-10-01T07:00:00');
  assert.equal((await clerk('mcp/clerk/work/confirmInvoice', { id: w.id })).error.code, 'tooEarly', '代表が決めた日まで待つ');
  // 頼んだあとに授業が増えた（金額が変わった）
  const l2 = await lesson('2026-09-15');
  h.clock = at('2026-10-03T07:00:00');
  const c2 = h.rows('select * from lessons where id = ?', l2.id)[0]; if (c2.status !== 'done') await h.ok('schedule/lessons/done', { auth, id: c2.id, version: c2.version });
  const r = await clerk('mcp/clerk/work/confirmInvoice', { id: w.id });
  assert.deepEqual([r.confirmed, r.work.status], [false, 'returned']);
  assert.match(r.work.result, /3,200円）から 6,400円 に変わった/);
  assert.equal(h.rows("select * from invoices where familyId = ?", kid.familyId).length, 0, '確定していない');
});

// 2026-12-01 本人「連携が完了したら確定してお知らせをしましょう」: LINE がつながってから確定する依頼
test('invoice with waitLine: the clerk waits until the family is linked on LINE, then confirms', async () => {
  const { h, auth, kid, lesson, clerk } = await world();
  h.env.LINE_CHANNEL_SECRET = 's'.repeat(32); h.env.LINE_CHANNEL_ACCESS_TOKEN = 't'.repeat(40);
  const l1 = await lesson('2026-09-08');
  h.clock = at('2026-09-20T12:00:00');
  const cur = h.rows('select * from lessons where id = ?', l1.id)[0]; if (cur.status !== 'done') await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version });
  const w = (await h.ok('billing/confirm/delegate', { auth, familyId: kid.familyId, month: '2026-09', expectedTotal: 3200, waitLine: true })).work;
  assert.equal(w.action.waitLine, true);
  assert.match(w.title, /LINE がつながってから/);
  h.clock = at('2026-10-01T07:00:00');
  assert.equal((await clerk('mcp/clerk/work/confirmInvoice', { id: w.id })).error.code, 'waitLine', 'つながるまで待つ（依頼はそのまま）');
  assert.equal(h.rows('select status from clerkWork where id = ?', w.id)[0].status, 'open');
  h.db2._sqlite.prepare("insert into lineContacts (id, kind, lineId, familyId, displayName, status, linkedAt, createdAt, updatedAt) values ('lc_1', 'user', 'U1', ?, '架空 保護者', 'linked', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')").run(kid.familyId);
  const r = await clerk('mcp/clerk/work/confirmInvoice', { id: w.id });
  assert.deepEqual([r.confirmed, r.work.status], [true, 'done'], JSON.stringify(r));
});
