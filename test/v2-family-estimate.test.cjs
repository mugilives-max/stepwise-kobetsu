'use strict';
// 保護者が請求額をいつでも確かめられる（点検の 1。2026-11-24 本人「請求額の件から直していこう」）
// - 確定前の月は「見込み」（実施済み＋決定した授業の予定）
// - 確かめることがある授業・料金だけ外して次の月へ（家族の請求ごとは止めない）。自動の確定は前と同じく止まる
// - 代表はまとめて確定できる（画面で見ていた金額と違う家族は飛ばす）
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
async function world() {
  const h = await createV2(); const auth = await h.owner();
  const family = async (name, email) => {
    const fam = (await h.ok('admin/families/create', { auth, name, email })).family;
    const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: name.replace('家', ''), givenName: '一郎', baseRate30: 1750 })).student;
    const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
    h.clock = at('2026-09-01T10:00:00');
    const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-10-31', count: 8, minutes: 60, fee: 3200 })).line;
    await h.ok('billing/plans/consent', { auth, id: line.id, version: h.rows('select version from planLines where id = ?', line.id)[0].version, consentDate: '2026-09-01', consenterName: '【テスト】保護者', consentedAt: '2026-09-01T09:00:00+09:00', via: 'LINE' });
    return { fam, kid, parent };
  };
  const lesson = async (studentId, date) => {
    const keep = h.clock; h.clock = at('2026-09-01T10:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId, date, start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', force: true });
    const l = h.rows('select * from lessons where studentId = ? and date = ?', studentId, date)[0];
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version, force: true });
    h.clock = keep;
    return l;
  };
  const done = async l => { const cur = h.rows('select * from lessons where id = ?', l.id)[0]; await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version }); };
  return { h, auth, family, lesson, done };
}

test('parents see an estimate (done + planned) until the month is confirmed; a lesson to check is left out and carried, not the whole bill', async () => {
  const { h, auth, family, lesson, done } = await world();
  const { fam, kid, parent } = await family('架空家', 'parent@example.invalid');
  const a = await lesson(kid.id, '2026-09-08'), b = await lesson(kid.id, '2026-09-15'), c = await lesson(kid.id, '2026-09-22');
  h.clock = at('2026-09-16T12:00:00'); await done(a); await done(b);
  h.clock = at('2026-09-20T12:00:00');
  let money = await h.ok('family/money', { auth: parent });
  assert.deepEqual(money.estimates.map(e => [e.month, e.total, e.planned]), [['2026-09', 9600, 1]], '9月の見込み: 実施済み 2 回と予定 1 回');
  assert.deepEqual(money.estimates[0].students[0].items.map(i => [i.date, i.planned]), [['2026-09-08', false], ['2026-09-15', false], ['2026-09-22', true]]);
  assert.equal(money.invoices.length, 0);

  // 9/22 は遅いキャンセルで、キャンセル料に減額・免除の申請が出ている（回答待ち）。家族の請求は止めず、その料金だけ外して次の月へ。自動の確定は止まる
  h.db2._sqlite.prepare("update lessons set status = 'cancelled' where id = ?").run(c.id);
  h.db2._sqlite.prepare("insert into cancellationFees (id, lessonId, studentId, type, receivedAt, standardAmount, amount, decision, decidedAt, decidedBy, reliefStatus, reliefReason, reliefRequestedAt, createdAt, updatedAt) values ('cf_test', ?, ?, 'late', '2026-09-22T08:00:00.000Z', 1600, 1600, 'charge', '2026-09-22T08:00:00.000Z', 'system:auto', 'pending', '【テスト】熱', '2026-09-22T09:00:00.000Z', '2026-09-22T08:00:00.000Z', '2026-09-22T08:00:00.000Z')").run(c.id, kid.id);
  h.clock = at('2026-10-02T12:00:00');
  const pv = (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' })).preview;
  assert.deepEqual([pv.total, pv.canConfirm, pv.auto, pv.held.map(x => [x.date, x.reason])], [6400, true, false, [['2026-09-22', 'relief']]]);
  const list = await h.ok('billing/month', { auth, month: '2026-09' });
  assert.equal(list.families[0].preview.held.length, 1);
  await h.ok('billing/confirm', { auth, familyId: fam.id, month: '2026-09', expectedTotal: 6400, dueReviewed: true });
  money = await h.ok('family/money', { auth: parent });
  assert.deepEqual(money.invoices.map(v => [v.month, v.total]), [['2026-09', 6400]]);
  assert.deepEqual(money.estimates, [], '確定した月は見込みに出さない。回答待ちのキャンセル料は見込みに入れない');
  // 申請に回答すると、次の月の請求に入る
  h.db2._sqlite.prepare("update cancellationFees set reliefStatus = 'unchanged', reliefResponse = '規定どおり' where id = 'cf_test'").run();
  h.clock = at('2026-10-30T12:00:00');
  const next = (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-10' })).preview;
  assert.deepEqual([next.total, next.held.length, next.students[0].items.map(i => [i.kind, i.date, i.carried])], [1600, 0, [['cancelFee', '2026-09-22', true]]]);
});

test('previous and current month estimates do not count the same lesson twice', async () => {
  const { h, family, lesson, done } = await world();
  const { kid, parent } = await family('架空家', 'parent@example.invalid');
  const a = await lesson(kid.id, '2026-09-29'); await lesson(kid.id, '2026-10-06');
  h.clock = at('2026-09-30T12:00:00'); await done(a);
  h.clock = at('2026-10-01T12:00:00');
  const money = await h.ok('family/money', { auth: parent });
  assert.deepEqual(money.estimates.map(e => [e.month, e.total, e.students[0].items.map(i => i.date)]), [['2026-10', 3200, ['2026-10-06']], ['2026-09', 3200, ['2026-09-29']]]);
});

test('the owner confirms several families at once; a family whose amount changed is skipped and nothing is sent to it', async () => {
  const { h, auth, family, lesson, done } = await world();
  const one = await family('架空家', 'parent@example.invalid'), two = await family('見本家', 'parent2@example.invalid');
  const x = await lesson(one.kid.id, '2026-09-08'), y = await lesson(two.kid.id, '2026-09-09');
  h.clock = at('2026-09-20T12:00:00'); await done(x); await done(y);
  h.clock = at('2026-10-02T12:00:00');
  assert.equal((await h.call('billing/confirmMany', { auth, month: '2026-09', families: [{ familyId: one.fam.id, expectedTotal: 3200 }] })).error.code, 'needDueReview');
  const before = h.mails().length;
  const r = await h.ok('billing/confirmMany', { auth, month: '2026-09', dueReviewed: true, families: [{ familyId: one.fam.id, expectedTotal: 3200 }, { familyId: two.fam.id, expectedTotal: 9999 }] });
  assert.deepEqual([r.confirmed.map(v => v.familyId), r.skipped.map(v => [v.familyId, v.code])], [[one.fam.id], [[two.fam.id, 'changed']]]);
  assert.equal(h.mails().length - before, 1, '確定した家族にだけお知らせ');
  assert.equal(h.rows("select count(*) n from invoices where status <> 'void'")[0].n, 1);
  assert.equal((await h.call('billing/confirmMany', { auth, month: '2026-11', dueReviewed: true, families: [{ familyId: one.fam.id, expectedTotal: 0 }] })).error.code, 'tooEarly');
});
