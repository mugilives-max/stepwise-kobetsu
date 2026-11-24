'use strict';
// 作り直し（v2）5段目: 受講合意書・キャンセル料・請求、今の台帳からの写し。cf/v2/billing.mjs・plan-calc.mjs・migrate-billing.mjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
async function world() {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1750 })).student;
  const sis = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '花子', baseRate30: 1750 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  // 9月の授業を作って決定する（9/1 の時点で）
  const lesson = async (studentId, date, start = '17:00', subject = '数学', minutes = 60) => {
    const keep = h.clock; h.clock = at('2026-09-01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId, date, start, minutes, subject, deliveryMode: 'in_person', force: true });
    const l = h.rows('select * from lessons where studentId = ? and date = ? and start = ?', studentId, date, start)[0];
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version, force: true }); // 受講計画を超える授業も、確かめたうえで確定する
    h.clock = keep;
    return h.rows('select * from lessons where id = ?', l.id)[0];
  };
  const done = async l => { const cur = h.rows('select * from lessons where id = ?', l.id)[0]; await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version }); };
  const plan = async (studentId, extra = {}) => (await h.ok('billing/plans/save', { auth, studentId, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 4, minutes: 60, fee: 3200, ...extra })).line;
  const line = id => h.rows('select * from planLines where id = ?', id)[0];
  return { h, auth, fam, kid, sis, parent, lesson, done, plan, line };
}

test('plans: overlap is refused, add-ons stay inside the parent, sending notifies the family once, and families approve with fewer lessons', async () => {
  const { h, auth, kid, sis, parent, plan, line, lesson } = await world();
  const a = await plan(kid.id), b = await plan(sis.id, { subject: '英語' });
  assert.equal((await h.call('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-15', endDate: '2026-10-15', count: 2, minutes: 60, fee: 3200 })).error.code, 'overlap');
  assert.equal((await h.call('billing/plans/save', { auth, studentId: kid.id, parentId: a.id, subject: '数学', kind: '通常', startDate: '2026-09-20', endDate: '2026-10-05', count: 2, minutes: 60, fee: 3200 })).error.code, 'badParent', '追加の計画は元の期間の中');
  const add = (await h.ok('billing/plans/save', { auth, studentId: kid.id, parentId: a.id, subject: '数学', kind: '通常', startDate: '2026-09-20', endDate: '2026-09-30', count: 2, minutes: 60, fee: 3200, comment: 'テスト前の追加' })).line;
  assert.equal((await h.ok('family/money', { auth: parent })).plans.length, 0, '下書きは見せない');
  const before = h.mails().length;
  assert.equal((await h.ok('billing/plans/send', { auth, familyId: kid.familyId })).sent, 3);
  assert.equal(h.mails().length, before + 1, '家族に1通');
  assert.equal(h.mails().at(-1).status, 'dismissed', '切り替え前は送らない');
  await lesson(kid.id, '2026-09-08'); await lesson(kid.id, '2026-09-15');
  const money = await h.ok('family/money', { auth: parent });
  assert.equal(money.plans.find(p => p.id === a.id).minCount, 2, 'すでに決まっている授業より少なくはできない');
  assert.equal((await h.call('family/plans/decide', { consenterName:'架空 保護者', auth: parent, id: a.id, version: line(a.id).version, approvedCount: 1 })).error.code, 'badCount');
  h.clock = at('2026-09-01T09:00:00');
  const ok = await h.ok('family/plans/decide', { consenterName:'架空 保護者', auth: parent, id: a.id, version: line(a.id).version, approvedCount: 3 });
  assert.deepEqual([ok.line.status, ok.line.approvedCount, ok.line.approvedVia, ok.line.approvedBy], ['approved', 3, '保護者ページ', 'family']);
  await h.ok('family/plans/decide', { consenterName:'架空 保護者', auth: parent, id: b.id, version: line(b.id).version, approvedCount: 0 });
  assert.equal(line(b.id).status, 'declined', '0回は見送り');
  h.clock = at('2026-10-02T12:00:00');
  // LINE での承諾を先生が記録し、保護者が確かめる
  assert.equal((await h.call('billing/plans/consent', { auth, id: add.id, version: line(add.id).version, consentDate: '2026-10-02' })).error.code, 'needVia');
  assert.equal((await h.call('billing/plans/consent', { auth, id: add.id, version: line(add.id).version, consentDate: '2026-10-01', consenterName: '架空 保護者', consentedAt: '2026-10-01T09:00:00+09:00', via: 'LINE' })).error.code, 'afterLessonConsent', '期間後に初めて承認することはできない');
  await h.ok('billing/plans/consent', { auth, id: add.id, version: line(add.id).version, consentDate: '2026-09-19', consenterName: '架空 保護者', consentedAt: '2026-09-19T09:00:00+09:00', via: 'LINE', note: '9/19 に LINE で相談済み' });
  assert.equal((await h.call('family/plans/ack', { auth: parent, id: add.id, version: line(add.id).version, ack: 'inquiry' })).error.code, 'needNote');
  await h.ok('family/plans/ack', { auth: parent, id: add.id, version: line(add.id).version, ack: 'inquiry', note: '回数を確かめたいです' });
  assert.match(h.mails().at(-1).subject, /計画の問い合わせ/);
  // 直すと承認は消えて下書きに戻る
  const edited = await h.ok('billing/plans/save', { auth, id: a.id, version: line(a.id).version, fee: 3300 });
  assert.deepEqual([edited.line.status, edited.line.approvedCount], ['draft', null]);
});

test('the month bill: approved lessons at the plan fee, unapproved ones wait, open issues block, and confirming freezes the lessons', async () => {
  const { h, auth, kid, sis, parent, plan, line, lesson, done } = await world();
  const a = await plan(kid.id, { count: 2 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const l1 = await lesson(kid.id, '2026-09-08'), l2 = await lesson(kid.id, '2026-09-15', '17:00', '数学', 90), l3 = await lesson(kid.id, '2026-09-22'), s1 = await lesson(sis.id, '2026-09-10', '18:00', '英語');
  // 計画に入らない2件は、授業ごとの合意の記録がない授業にする（記録があれば計画がなくても請求する。下のテスト）
  h.db2._sqlite.prepare("update lessons set decidedBy = '', agreement = '' where id in (?, ?)").run(l3.id, s1.id);
  h.clock = at('2026-10-02T12:00:00');
  for (const l of [l1, l2, l3]) await done(l);
  let p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  // 2026-10-27 から、決定した授業は終わりの時刻を過ぎたら自動で実施済み。実施済みにしていない授業で止まらない
  assert.doesNotMatch(p.issues.join(), /実施済みになっていません/); assert.equal(h.rows('select status from lessons where id = ?', s1.id)[0].status, 'done');
  await done(s1);
  p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  const kidRow = p.students.find(s => s.studentId === kid.id);
  assert.deepEqual(kidRow.items.map(i => i.amount), [3200, 4800], '計画の1回の授業料。長さが違えば時間で割り戻す');
  assert.equal(kidRow.pending.length, 1, '計画の回数を超えた授業は承認待ち');
  assert.equal(p.students.find(s => s.studentId === sis.id).pending[0].estimate, 3500, '計画のない授業の見込みは基本単価');
  assert.deepEqual([p.total, p.canConfirm, p.auto], [8000, true, false], '承認のない授業があると自動では確定しない');
  assert.equal((await h.call('billing/confirm', { auth, dueReviewed:true, familyId: kid.familyId, month: '2026-09', expectedTotal: 7999 })).error.code, 'changed');
  const inv = (await h.ok('billing/confirm', { auth, dueReviewed:true, familyId: kid.familyId, month: '2026-09', expectedTotal: 8000 })).invoice;
  assert.equal(inv.total, 8000);
  assert.equal((await h.call('billing/confirm', { auth, dueReviewed:true, familyId: kid.familyId, month: '2026-09' })).error.code, 'already');
  assert.deepEqual(h.rows('select invoiceId from lessons where id in (?, ?)', l1.id, l2.id).map(r => r.invoiceId), [inv.id, inv.id]);
  assert.equal((await h.call('billing/plans/save', { auth, id: a.id, version: line(a.id).version, fee: 1 })).error.code, 'locked', '請求に入った計画は直せない');
  // 保護者: 請求を見る・振込の連絡。教室管理者: 入金を記録
  const fam = await h.ok('family/money', { auth: parent });
  assert.deepEqual([fam.invoices[0].total, fam.invoices[0].items.length], [8000, 2]);
  await h.ok('family/invoices/report', { auth: parent, id: inv.id, version: inv.version });
  assert.match(h.mails().at(-1).subject, /振込の連絡/);
  const cur = h.rows('select * from invoices where id = ?', inv.id)[0];
  assert.equal((await h.call('billing/void', { auth, id: inv.id, version: cur.version })).error.code, 'needReason');
  await h.ok('billing/paid', { auth, id: inv.id, version: cur.version, paidOn: '2026-10-02' });
  assert.equal((await h.call('billing/void', { auth, id: inv.id, version: cur.version + 1, reason: 'x' })).error.code, 'paid');
  await h.ok('billing/paid', { auth, id: inv.id, version: cur.version + 1, undo: true, reason: '別の家族の入金だった' });
  assert.equal(h.rows('select status from invoices where id = ?', inv.id)[0].status, 'reported');
  await h.ok('billing/void', { auth, id: inv.id, version: cur.version + 2, reason: '金額の誤り' });
  assert.equal(h.rows('select count(*) n from lessons where invoiceId <> ?', '')[0].n, 0, '取り消すと授業は請求前に戻る');
  // 承認が足りたら、次の確定で全部入る
  await h.ok('billing/plans/save', { auth, studentId: sis.id, subject: '英語', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 1, minutes: 60, fee: 2800 });
  const ln = h.rows("select * from planLines where studentId = ? and subject = '英語'", sis.id)[0];
  await h.ok('billing/plans/consent', { auth, id: ln.id, version: ln.version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: 'LINE', note: '9/1 に口頭で承諾' });
  const again = await h.ok('billing/confirm', { auth, dueReviewed:true, familyId: kid.familyId, month: '2026-09' });
  assert.equal(again.invoice.total, 3200 + 4800 + 2800);
});

test('cancellation fees: late notice is 1,000 yen, a no-show costs the lesson, decisions need reasons, and families can ask for relief', async () => {
  const { h, auth, kid, parent, plan, line, lesson } = await world();
  const a = await plan(kid.id, { fee: 3500 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const l1 = await lesson(kid.id, '2026-09-08'), l2 = await lesson(kid.id, '2026-09-09');
  h.clock = at('2026-09-07T23:30:00');
  await h.ok('family/lessons/request', { auth: parent, lessonId: l1.id, kind: 'cancel', note: '熱が出ました' });
  let fee = h.rows('select * from cancellationFees where lessonId = ?', l1.id)[0];
  assert.deepEqual([fee.type, fee.standardAmount, fee.decision], ['late', 1000, 'pending']);
  const rq = h.rows("select id from lessonRequests where lessonId = ? and kind = 'cancel'", l1.id)[0];
  await h.ok('family/lessons/withdraw', { auth: parent, requestId: rq.id });
  assert.equal(h.rows('select count(*) n from cancellationFees')[0].n, 0, '取り下げたらキャンセル料も消える');
  await h.ok('family/lessons/request', { auth: parent, lessonId: l1.id, kind: 'cancel', note: '熱が出ました' });
  h.clock = at('2026-09-09T18:30:00');
  const cur2 = h.rows('select * from lessons where id = ?', l2.id)[0];
  await h.ok('schedule/lessons/cancel', { auth, id: l2.id, version: cur2.version });
  const noshow = h.rows('select * from cancellationFees where lessonId = ?', l2.id)[0];
  assert.deepEqual([noshow.type, noshow.standardAmount], ['noshow', 3500], '開始後は授業料');
  fee = h.rows('select * from cancellationFees where lessonId = ?', l1.id)[0];
  assert.equal((await h.call('billing/fees/decide', { auth, id: fee.id, version: fee.version, decision: 'waive' })).error.code, 'needNote');
  await h.ok('billing/fees/decide', { auth, id: fee.id, version: fee.version, decision: 'charge' });
  await h.ok('billing/fees/decide', { auth, id: noshow.id, version: noshow.version, decision: 'adjust', amount: 1500, note: '初回のため減額' });
  assert.match(h.mails().at(-1).body, /1,500円/);
  const money = await h.ok('family/money', { auth: parent });
  assert.equal(money.fees.length, 2);
  fee = h.rows('select * from cancellationFees where lessonId = ?', l1.id)[0];
  await h.ok('family/fees/relief', { auth: parent, id: fee.id, version: fee.version, reason: '病院の受診のためでした' });
  h.clock = at('2026-10-02T12:00:00');
  let p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.match(p.issues.join(), /減額・免除の申請があります/);
  fee = h.rows('select * from cancellationFees where lessonId = ?', l1.id)[0];
  await h.ok('billing/fees/relief', { auth, id: fee.id, version: fee.version, result: 'waived', response: 'お大事になさってください' });
  p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.deepEqual([p.total, p.canConfirm, p.students[0].items.map(i => i.label)], [1500, true, ['キャンセル料（減額）']]);
  assert.equal((await h.ok('billing/month', { auth, month: '2026-09' })).families.find(f => f.familyId === kid.familyId).preview.cancelFees, 1, '月の請求の行にキャンセル料の件数（免除は 0 円なので数えない）');
  const cur = h.rows('select * from lessons where id = ?', l2.id)[0];
  await h.ok('billing/confirm', { auth, dueReviewed:true, familyId: kid.familyId, month: '2026-09' });
  assert.equal((await h.call('schedule/lessons/delete', { auth, id: l2.id, version: cur.version })).error.code, 'invoiced');
});

test('bills are never confirmed at night (2026-11-24 本人「請求の自動確定も代表が押す形にして」); the owner sees them on 今日, and a late confirmation keeps 14 days to pay', async () => {
  const { h, auth, kid, sis, plan, line, lesson, done } = await world();
  const fam2 = (await h.ok('admin/families/create', { auth, name: '見本家', email: 'other@example.invalid' })).family;
  const other = (await h.ok('admin/students/create', { auth, familyId: fam2.id, familyName: '見本', givenName: '太郎', baseRate30: 1750 })).student;
  for (const s of [kid, other]) { const a = await plan(s.id); await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' }); }
  const l1 = await lesson(kid.id, '2026-09-08'), l2 = await lesson(other.id, '2026-09-08', '19:00'), l3 = await lesson(sis.id, '2026-09-09');
  h.db2._sqlite.prepare("update lessons set decidedBy = '', agreement = '' where id = ?").run(l3.id); // 合意の記録がない授業
  h.clock = at('2026-10-02T12:00:00'); for (const l of [l1, l2, l3]) await done(l);
  const { runV2Scheduled } = await import('../cf/v2/index.mjs');
  h.db2._sqlite.prepare("insert into settings (key, value, updatedAt) values ('live', '1', '')").run();
  for (const d of ['2026-10-03T08:10:00', '2026-10-04T08:10:00']) assert.equal((await runV2Scheduled(h.env, at(d))).invoices, undefined);
  assert.equal(h.rows('select count(*) n from invoices')[0].n, 0, '夜の処理では確定しない');
  assert.ok(!h.mails().some(m => /請求で確かめることがあります/.test(m.subject)));
  h.clock = at('2026-10-04T09:00:00');
  const today = await h.ok('home/today', { auth });
  assert.deepEqual(today.todo.filter(t => t.key === 'invoices').map(t => [t.label, t.count, t.link]), [['9月分の請求（確定前）', 2, '#billing']]);
  // 通常の期限（10/31）まで 14 日あるうちは 10/31。遅れたら確定の日から 14 日後
  const pv = (await h.ok('billing/family', { auth, familyId: fam2.id, month: '2026-09' })).preview;
  assert.deepEqual([pv.normalDue, pv.dueDate], ['2026-10-31', '2026-10-31']);
  await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam2.id, month: '2026-09' });
  h.clock = at('2026-10-25T09:00:00');
  assert.equal((await h.call('billing/confirm', { auth, dueReviewed: true, familyId: kid.familyId, month: '2026-09', dueDate: '2026-11-01', dueNote: 'LINE' })).error.code, 'needDueAgreement', '下限より前の期日は入れられない');
  await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: kid.familyId, month: '2026-09' });
  assert.deepEqual(h.rows('select familyId, dueDate from invoices order by confirmedAt').map(v => v.dueDate), ['2026-10-31', '2026-11-08']);
  assert.equal((await h.ok('home/today', { auth })).todo.some(t => t.key === 'invoices'), false);
});

test('the copy from the current ledger: plans, cancelled lessons with fees, and family invoices that compare equal', async () => {
  const h = await createV2(); const auth = await h.owner();
  const q = (sql, ...a) => h.db._sqlite.prepare(sql).run(...a);
  q("insert into students (id, name, active, code, rate30) values ('s1', '架空 一郎', 1, 'code-one-xxxxxxxx', 1500), ('s2', '架空 花子', 1, 'code-two-xxxxxxxx', 1500)");
  q("insert into familyAccounts (id, label, status) values ('A', 'x', 'pending')"); q("insert into familyLinks (id, familyId, studentId, active) values ('l1', 'A', 's1', 1), ('l2', 'A', 's2', 1)");
  q("insert into slots (id, date, start, min, status, studentId, done, subject, deliveryMode) values ('a', '2026-09-08', '17:00', 90, 'booked', 's1', 'true', '数学', 'in_person'), ('b', '2026-09-10', '17:00', 60, 'booked', 's2', 'true', '英語', 'in_person')");
  q("insert into planLines (id, studentId, subject, kind, count, startDate, endDate, lessonMin, rate30, status, approvedCount, approvedVia, consentDate) values ('p1', 's1', '数学', '', 4, '2026-09-01', '2026-09-30', 90, 833, 'approved', 4, '保護者ページ', '2026-08-25'), ('p2', 's2', '英語', '', 4, '2026-09-01', '2026-09-30', 60, 1500, 'approved', 4, 'LINE', '2026-08-26')");
  const quote = { type: 'late', amount: 1000, slot: { id: 'gone', date: '2026-09-15', start: '17:00', min: 60, subject: '英語', deliveryMode: 'in_person' }, receivedAt: '2026-09-14T15:00:00Z' };
  q("insert into cancellationFees (id, studentId, slotId, status, decisionJson, createdAt) values ('c1', 's2', 'gone', 'confirmed', ?, '2026-09-14T15:01:00Z')", JSON.stringify({ choice: 'charge', amount: 1000, quote }));
  const item = (id, date, min, subject, amount) => ({ id, date, start: '17:00', min, subject, kind: '', amount, lineId: id === 'a' ? 'p1' : 'p2' });
  q(`insert into "入金管理" ("年月", "生徒ID", "請求額", "請求日", "状態", "請求ID", "実績JSON") values ('2026-09', 's1', 2499, '2026-10-03', '未入金', 'inv1', ?), ('2026-09', 's2', 4000, '2026-10-03', '未入金', 'inv2', ?)`,
    JSON.stringify([item('a', '2026-09-08', 90, '数学', 2499)]), JSON.stringify([item('b', '2026-09-10', 60, '英語', 3000), { id: 'cancel-fee:c1', type: 'cancellation', date: '2026-09-15', start: '17:00', subject: '英語', min: 0, amount: 1000 }]));
  q("insert into approvalEvents (id, studentId, ym, event, recordedAt) values ('e1', 'family:A', '2026-09', 'transferReported', '2026-10-04T01:00:00Z')");
  await h.ok('admin/migrate/identity/apply', { auth, confirm: true });
  await h.ok('admin/migrate/schedule/apply', { auth, confirm: true });
  await h.ok('admin/migrate/records/apply', { auth, confirm: true });
  const pre = await h.ok('admin/migrate/billing/preview', { auth });
  assert.deepEqual([pre.planLines.total, pre.cancelled, pre.fees, pre.invoices.total], [2, 1, 1, 1]);
  await h.ok('admin/migrate/billing/apply', { auth, confirm: true });
  assert.deepEqual(h.rows('select fee from planLines order by id').map(r => r.fee), [2500, 3000], '30分あたりに直す前の、入力した金額に戻す');
  assert.match(pre.problems.join(), /2499円 ではなく 2500円/);
  const inv = h.rows('select * from invoices')[0];
  assert.deepEqual([inv.total, inv.status, inv.reportedAt], [6499, 'reported', '2026-10-04T01:00:00Z'], '家族でまとめ、振込の連絡も写す');
  assert.deepEqual(h.rows("select status from lessons where legacyId like 'cx:%'").map(r => r.status), ['cancelled']);
  assert.equal(h.rows('select invoiceId from cancellationFees')[0].invoiceId, inv.id);
  assert.equal(h.rows("select count(*) n from lessons where invoiceId <> ''")[0].n, 2);
  const cmp = await h.ok('admin/migrate/billing/compare', { auth, month: '2026-09' });
  assert.deepEqual([cmp.families[0].old, cmp.families[0].new, cmp.families[0].same], [6499, 6500, false], '今の仕組みは 2,500円の計画を 2,499円で請求していた。比べると1円の違いとして出る');
  assert.equal((await h.call('admin/migrate/schedule/apply', { auth, confirm: true })).error.code, 'useAll');
  const all = await h.ok('admin/migrate/all/apply', { auth, confirm: true });
  assert.equal(all.billing.invoices, 1);
  assert.equal(h.rows('select count(*) n from invoices')[0].n, 1, '写し直しても増えない');
});

test('a lesson shorter or longer than the plan is charged by the time, rounding down; lessons go to the plan with the same length first', async () => {
  const { h, auth, kid, plan, line, lesson, done } = await world();
  const long = await plan(kid.id, { subject: '英語', count: 2, minutes: 90, fee: 5000 });
  const short = await plan(kid.id, { subject: '英語', count: 1, minutes: 60, fee: 1500, parentId: long.id, comment: '追加' });
  for (const l of [long, short]) await h.ok('billing/plans/consent', { auth, id: l.id, version: line(l.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const a = await lesson(kid.id, '2026-09-05', '17:00', '英語', 60), b = await lesson(kid.id, '2026-09-06', '17:00', '英語', 90), c = await lesson(kid.id, '2026-09-07', '17:00', '英語', 45);
  h.clock = at('2026-10-02T12:00:00'); for (const l of [a, b, c]) await done(l);
  const p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  const items = p.students[0].items.map(i => [i.date, i.minutes, i.planLineId === short.id ? '60分の計画' : '90分の計画', i.amount]);
  assert.deepEqual(items, [['2026-09-05', 60, '60分の計画', 1500], ['2026-09-06', 90, '90分の計画', 5000], ['2026-09-07', 45, '90分の計画', 2500]], '45分は 5,000 × 45 ÷ 90');
  const { lessonAmount } = await import('../cf/v2/plan-calc.mjs');
  assert.equal(lessonAmount({ fee: 5000, minutes: 90 }, { minutes: 60 }), 3333, '1円未満は切り捨て');
  const { typedFee } = await import('../cf/v2/migrate-billing.mjs');
  assert.deepEqual([typedFee(933, 90), typedFee(833, 90), typedFee(700, 90), typedFee(1667, 90), typedFee(1234, 60)], [2800, 2500, 2100, 5000, 2468]);
});

test('staff can send a reminder for plans still waiting for approval, once a day per family', async () => {
  const { h, auth, kid, plan, lesson } = await world();
  assert.equal((await h.call('billing/plans/remind', { auth, familyId: kid.familyId })).error.code, 'nothing');
  await plan(kid.id);
  await h.ok('billing/plans/send', { auth, familyId: kid.familyId });
  await lesson(kid.id, '2026-09-08'); await lesson(kid.id, '2026-09-15');
  const r = await h.ok('billing/plans/remind', { auth, familyId: kid.familyId });
  assert.deepEqual([r.reminded, r.waiting], [1, 2]);
  const mail = h.mails().at(-1);
  assert.match(mail.subject, /受講計画書の確認のお願い/); assert.match(mail.body, /この計画に当たる授業が2回/);
  assert.equal(mail.status, 'dismissed', '切り替え前は送らない');
  assert.equal((await h.call('billing/plans/remind', { auth, familyId: kid.familyId })).error.code, 'tooSoon');
  h.clock += 86400e3;
  await h.ok('billing/plans/remind', { auth, familyId: kid.familyId });
  const month = await h.ok('billing/month', { auth, month: '2026-09' });
  assert.equal(month.families[0].proposedPlans, 1);
});

test('past plans remain visible, but new approval after their period is refused', async () => {
  const { h, auth, kid, parent, plan } = await world();
  const old = await plan(kid.id, { startDate: '2026-05-01', endDate: '2026-05-31' });
  const done = await plan(kid.id, { subject: '英語', startDate: '2026-05-01', endDate: '2026-05-31' });
  await h.ok('billing/plans/send', { auth, familyId: kid.familyId });
  const cur = h.rows('select * from planLines where id = ?', done.id)[0];
  await h.ok('billing/plans/consent', { auth, id: done.id, version: cur.version, consenterName: '架空 保護者', consentedAt: '2026-05-01T09:00:00+09:00', consentDate: '2026-05-01', via: 'LINE' });
  const shown = (await h.ok('family/money', { auth: parent })).plans;
  assert.deepEqual(shown.map(l => [l.subject, l.status]).sort(), [['数学', 'proposed'], ['英語', 'approved']].sort(), '古い承認済みの計画も残る');
  const v = h.rows('select * from planLines where id = ?', old.id)[0];
  assert.equal((await h.call('family/plans/decide', { consenterName:'架空 保護者', auth: parent, id: old.id, version: v.version, approvedCount: 4 })).error.code, 'afterLessonConsent');
});

test('only the checked drafts are sent when ids are given; the rest stay drafts for later', async () => {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const a = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '英語', kind: '演習', startDate: '2026-10-01', endDate: '2026-10-31', count: 6, minutes: 90, fee: 2500 })).line;
  const b = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '演習', startDate: '2026-10-01', endDate: '2026-10-31', count: 6, minutes: 90, fee: 2500 })).line;
  const c = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '英語', kind: '通常', startDate: '2026-10-01', endDate: '2026-10-31', count: 8, minutes: 90, fee: 4500 })).line;
  assert.equal((await h.ok('billing/plans/send', { auth, familyId: fam.id, ids: [a.id, b.id] })).sent, 2);
  assert.deepEqual(h.rows('select id, status from planLines where studentId = ? order by subject, kind', kid.id).map(r => r.status), ['proposed', 'proposed', 'draft']);
  assert.equal((await h.call('billing/plans/send', { auth, familyId: fam.id, ids: ['pl_nothing'] })).error.code, 'nothing');
  assert.equal((await h.ok('billing/plans/send', { auth, familyId: fam.id })).sent, 1, 'ids が無ければ残りの下書き全部');
  void c;
});

test('an invoice document is stored when the month is confirmed and a receipt when paid; the family can open both', async () => {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  await h.ok('admin/billing/settings/set', { auth, bank: '架空銀行 架空支店 普通 0000000 ステップワイズ', note: '' });
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 2, minutes: 90, fee: 4500 })).line;
  await h.ok('billing/plans/send', { auth, familyId: fam.id });
  h.clock = at('2026-09-01T09:00:00');
  await h.ok('family/plans/decide', { consenterName:'架空 保護者', auth: parent, id: line.id, version: line.version + 1, approvedCount: 2 });
  h.clock = at('2026-10-02T12:00:00');
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-10', start: '17:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', done: true });
  const inv = (await h.ok('billing/confirm', { auth, dueReviewed:true, familyId: fam.id, month: '2026-09' })).invoice;
  const fam1 = await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' });
  assert.ok(fam1.invoice.invoiceDocId, '請求書の書面'); assert.equal(fam1.invoice.receiptDocId, '');
  const money = await h.ok('family/money', { auth: parent });
  assert.equal(money.invoices[0].invoiceDocId, fam1.invoice.invoiceDocId);
  const html = await (await h.raw('GET', (await h.ok('files/link', { auth: parent, id: fam1.invoice.invoiceDocId })).url)).text();
  assert.match(html, /請求書/); assert.match(html, /架空銀行/); assert.match(html, /4,500/); assert.match(html, /2026年9月分/); assert.doesNotMatch(html, /<script/);
  const v = h.rows('select version from invoices where id = ?', inv.id)[0].version;
  await h.ok('billing/paid', { auth, id: inv.id, version: v, paidOn: '2026-10-02', method: '振込' });
  const fam2 = await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' });
  assert.ok(fam2.invoice.receiptDocId, '領収書の書面');
  const html2 = await (await h.raw('GET', (await h.ok('files/link', { auth: parent, id: fam2.invoice.receiptDocId })).url)).text();
  assert.match(html2, /領収書/); assert.match(html2, /2026年10月2日/); assert.match(html2, /振込にて受領/);
  const cats = h.rows("select category from files where refType = 'invoice' and refId = ? order by createdAt", inv.id).map(r => r.category);
  assert.deepEqual(cats, ['invoice', 'receipt']);
  const re = await h.ok('admin/billing/docs/rebuild', { auth, id: inv.id });
  assert.notEqual(re.docs.invoiceDocId, fam1.invoice.invoiceDocId, '作り直すと新しい書面');
});

// 2026-10-27 本人「予定が確定している授業に関しては、授業予定時刻が過ぎたら自動で実施済みに変えること」
test('a decided lesson becomes done once its end time passes; until billed it can still be cancelled or rested', async () => {
  const { h, auth, kid, lesson } = await world();
  const l = await lesson(kid.id, '2026-09-08', '17:00', '数学', 60);
  h.clock = at('2026-09-08T17:59:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  assert.equal(h.rows('select status from lessons where id = ?', l.id)[0].status, 'decided', '終わる前は決定のまま');
  h.clock = at('2026-09-08T18:00:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  const d = h.rows('select status, version from lessons where id = ?', l.id)[0];
  assert.deepEqual([d.status, d.version], ['done', l.version], '終わりの時刻で実施済み（版は上げない）');
  assert.ok(h.rows("select * from auditLog where action = 'lessonAutoDone'").length, '記録を残す');
  // 欠席だった: 請求・給与の前なら、実施済みからお休みにできる
  await h.ok('schedule/lessons/rest', { auth, id: l.id, version: d.version });
  assert.equal(h.rows('select status from lessons where id = ?', l.id)[0].status, 'rested');
  // 請求に入った実施済みの授業は変えられない
  const m = await lesson(kid.id, '2026-09-15', '17:00', '数学', 60);
  h.clock = at('2026-09-16T09:00:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  await h.db2.prepare("update lessons set invoiceId = 'inv_x' where id = ?").bind(m.id).run();
  const cur = h.rows('select version from lessons where id = ?', m.id)[0];
  assert.equal((await h.call('schedule/lessons/rest', { auth, id: m.id, version: cur.version })).error.code, 'badStatus');
});

// 2026-10-27 本人「どれくらい授業を消費しているのか」: 一覧の行に実施済みの回数（done）
test('the plan list counts done lessons per line', async () => {
  const { h, auth, kid, plan, line, lesson } = await world();
  const a = await plan(kid.id, { count: 3 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  await lesson(kid.id, '2026-09-08'); await lesson(kid.id, '2026-09-15'); await lesson(kid.id, '2026-09-29');
  h.clock = at('2026-09-20T09:00:00');
  const row = (await h.ok('billing/plans/list', { auth, month: '2026-09' })).students.find(s => s.id === kid.id).lines.find(l => l.id === a.id);
  assert.deepEqual([row.assigned, row.done], [3, 2], '9/8・9/15 は実施済み、9/29 は決定');
});

// どこが超えているか（2026-10-27 本人「どこがオーバーでどこがオーバーしていないのか一目でわかりません」）
test('the plan list shows how many lessons each line is over, and lists the lessons outside any plan', async () => {
  const { h, auth, kid, plan, line, lesson } = await world();
  const a = await plan(kid.id, { count: 2 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  await lesson(kid.id, '2026-09-08'); await lesson(kid.id, '2026-09-15'); await lesson(kid.id, '2026-09-22');
  h.clock = at('2026-09-20T09:00:00');
  const st = (await h.ok('billing/plans/list', { auth, month: '2026-09' })).students.find(s => s.id === kid.id);
  const row = st.lines.find(l => l.id === a.id);
  assert.deepEqual([row.planned, row.over], [2, 1], '2回の計画に3回: 超過1回');
  assert.equal(st.unplanned, 0, '超えた授業も合意（塾の確定）があれば請求できる');
});

test('a line waiting for approval counts the lessons that would go into it', async () => {
  const { h, auth, kid, plan, lesson } = await world();
  const a = await plan(kid.id, { count: 2 });
  await lesson(kid.id, '2026-09-08'); await lesson(kid.id, '2026-09-15'); await lesson(kid.id, '2026-09-22');
  const row = (await h.ok('billing/plans/list', { auth, month: '2026-09' })).students.find(s => s.id === kid.id).lines.find(l => l.id === a.id);
  assert.deepEqual([row.status, row.planned, row.over], ['draft', 2, 1]);
});

// 受講計画合意書がなくても、授業ごとの合意があれば請求する（2026-10-27 本人「受講計画書がなかったとしても、それらの合意があれば問題がない」）
test('lessons agreed one by one are billed without a plan; lessons without any agreement record wait, and recording the agreement releases them', async () => {
  const { h, auth, kid, sis, plan, line, lesson, done } = await world();
  const a = await plan(kid.id, { count: 1 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const l1 = await lesson(kid.id, '2026-09-08'), l2 = await lesson(kid.id, '2026-09-15'), s1 = await lesson(sis.id, '2026-09-10', '18:00', '英語'), s2 = await lesson(sis.id, '2026-09-17', '18:00', '英語');
  h.db2._sqlite.prepare("update lessons set decidedBy = '', agreement = '' where id = ?").run(s2.id);
  h.clock = at('2026-10-02T12:00:00');
  for (const l of [l1, l2, s1, s2]) await done(l);
  let p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.deepEqual(p.students.find(s => s.studentId === kid.id).items.map(i => i.amount), [3200, 3200], '計画を超えた授業も、合意があれば同じ科目の計画の単価で');
  const sisRow = p.students.find(s => s.studentId === sis.id);
  assert.deepEqual([sisRow.items.map(i => i.amount), sisRow.pending.length], [[3500], 1], '計画のない授業は基本単価。合意の記録がない授業は待つ');
  // 生徒の授業の計画: 合意の記録がない授業として出る。記録すると請求に入る
  const plan9 = await h.ok('students/plan', { auth, studentId: sis.id, month: '2026-09' });
  assert.deepEqual(plan9.unrecorded.map(l => l.id), [s2.id]);
  assert.deepEqual(plan9.subjects.map(g => [g.subject, g.total, g.done]), [['英語', 2, 2]]);
  assert.deepEqual([plan9.fixedTotal, plan9.estimate, plan9.planTotal], [7000, 7000, 0], '確定・見込み・計画の総額');
  const cur = h.rows('select * from lessons where id = ?', s2.id)[0];
  assert.equal((await h.call('schedule/lessons/agreement', { auth, id: s2.id, version: cur.version, agreement: '' })).error.code, 'needAgreement');
  await h.ok('schedule/lessons/agreement', { auth, id: s2.id, version: cur.version, agreement: '【テスト】LINE 9/16 お母さんと合意' });
  p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.deepEqual(p.students.find(s => s.studentId === sis.id).items.map(i => i.amount), [3500, 3500]);
  assert.equal((await h.ok('students/plan', { auth, studentId: sis.id, month: '2026-09' })).unrecorded.length, 0);
});

// 振込先を項目ごとに決める（2026-10-29 本人「もう少ししっかりと形式的に登録できるように」）。確かめは給与の振込先と同じ
test('the invoice bank account is entered field by field and printed as one line', async () => {
  const h = await createV2(); const auth = await h.owner();
  const f = { bankName: '架空銀行', branchName: '架空支店', branchCode: '001', accountType: 'ordinary', accountNumber: '0000000', holderKana: 'カクウ タロウ', holderName: '架空 太郎' };
  const s = (await h.ok('admin/billing/settings/set', { auth, bankFields: f, note: '' })).settings;
  assert.equal(s.bank, '架空銀行 架空支店（支店番号 001） 普通 0000000 口座名義 架空 太郎（カクウ タロウ）');
  assert.deepEqual(s.bankFields, f);
  assert.equal((await h.ok('admin/billing/settings/set', { auth, bankFields: { ...f, holderName: '' }, note: '' })).settings.bank, '架空銀行 架空支店（支店番号 001） 普通 0000000 口座名義 カクウ タロウ');
  assert.equal((await h.call('admin/billing/settings/set', { auth, bankFields: { ...f, accountNumber: '12345' }, note: '' })).error.code, 'badBank', '口座番号は7桁');
  assert.equal((await h.call('admin/billing/settings/set', { auth, bankFields: { ...f, holderKana: '架空 太郎' }, note: '' })).error.code, 'badBank', '名義はカナ');
  assert.equal((await h.call('admin/billing/settings/set', { auth, bankFields: { ...f, accountType: '' }, note: '' })).error.code, 'badBank', '種別を選ぶ');
  assert.equal((await h.ok('admin/billing/settings', { auth })).settings.bank, '架空銀行 架空支店（支店番号 001） 普通 0000000 口座名義 カクウ タロウ', 'うまくいかなかった保存では変わらない');
  const empty = (await h.ok('admin/billing/settings/set', { auth, bankFields: Object.fromEntries(Object.keys(f).map(k => [k, ''])), note: '' })).settings;
  assert.deepEqual([empty.bank, empty.bankFields], ['', null], '全部空なら振込先を消す');
  assert.equal(JSON.stringify(h.rows("select detail from auditLog where action = 'billingSettings'")).includes('0000000'), false, '記録に口座番号を残さない');
});

test('no charge: a done lesson marked 請求しない leaves the bill but keeps its record; it can be undone; invoiced lessons cannot change', async () => {
  const { h, auth, kid, plan, line, lesson, done } = await world();
  const a = await plan(kid.id, { count: 4 });
  await h.ok('billing/plans/consent', { auth, id: a.id, version: line(a.id).version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  const l1 = await lesson(kid.id, '2026-09-08'), l2 = await lesson(kid.id, '2026-09-15', '17:00', '数学', 30);
  h.clock = at('2026-10-02T12:00:00');
  for (const l of [l1, l2]) await done(l);
  let p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.equal(p.students[0].items.length, 2);
  let cur = h.rows('select * from lessons where id = ?', l2.id)[0];
  const r = await h.ok('schedule/lessons/charge', { auth, id: l2.id, version: cur.version, noCharge: true });
  assert.equal(r.lesson.noCharge, true);
  p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.deepEqual(p.students[0].items.map(i => i.lessonId), [l1.id], '請求しない授業は請求に入らない');
  assert.equal(h.rows('select status from lessons where id = ?', l2.id)[0].status, 'done', '授業の記録はそのまま');
  cur = h.rows('select * from lessons where id = ?', l2.id)[0];
  await h.ok('schedule/lessons/charge', { auth, id: l2.id, version: cur.version, noCharge: false });
  p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-09' })).preview;
  assert.equal(p.students[0].items.length, 2, '請求に戻せる');
  await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: kid.familyId, month: '2026-09' });
  cur = h.rows('select * from lessons where id = ?', l1.id)[0];
  assert.equal((await h.call('schedule/lessons/charge', { auth, id: l1.id, version: cur.version, noCharge: true })).error.code, 'invoiced');
});

test('an invoice confirmed before the bank was set shows the bank set later; one confirmed after keeps the bank it was issued with', async () => {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 2, minutes: 90, fee: 4500 })).line;
  await h.ok('billing/plans/send', { auth, familyId: fam.id });
  h.clock = at('2026-09-01T09:00:00');
  await h.ok('family/plans/decide', { consenterName: '架空 保護者', auth: parent, id: line.id, version: line.version + 1, approvedCount: 2 });
  h.clock = at('2026-10-02T12:00:00');
  const doc = async id => (await (await h.raw('GET', (await h.ok('files/link', { auth: parent, id })).url)).text());
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-10', start: '17:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', done: true });
  const before = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-09' })).invoice;
  const first = (await h.ok('family/money', { auth: parent })).invoices[0];
  assert.equal(first.bank, ''); assert.match(await doc(first.invoiceDocId), /別途ご案内します/);
  await h.ok('admin/billing/settings/set', { auth, bank: '架空銀行 第一支店 普通 0000000', note: '' });
  assert.equal((await h.ok('family/money', { auth: parent })).invoices[0].bank, '架空銀行 第一支店 普通 0000000', '保護者ページは今の振込先');
  assert.match(await doc(first.invoiceDocId), /別途ご案内します/, '作り直すまで書面は発行のまま');
  const rebuilt = (await h.ok('admin/billing/docs/rebuild', { auth, id: before.id })).docs;
  assert.match(await doc(rebuilt.invoiceDocId), /架空銀行 第一支店/);
  h.db2._sqlite.prepare('update invoices set bankSnapshot = ? where id = ?').run('架空銀行 第一支店 普通 0000000', before.id); // 振込先の登録のあとに確定した請求と同じ
  await h.ok('admin/billing/settings/set', { auth, bank: '架空銀行 第二支店 普通 1111111', note: '' });
  assert.equal((await h.ok('family/money', { auth: parent })).invoices[0].bank, '架空銀行 第一支店 普通 0000000', '確定のときの振込先のまま');
  assert.match(await doc((await h.ok('admin/billing/docs/rebuild', { auth, id: before.id })).docs.invoiceDocId), /架空銀行 第一支店/);
});

test('the invoice shows the due date and the bank as rows after the lesson list', async () => {
  const { invoiceDocHtml, invoiceBankText } = await import('../cf/v2/billing-doc.mjs');
  const doc = bank => invoiceDocHtml({ inv: { id: 'iv_0001', month: '2026-11', total: 4500, confirmedAt: '2026-12-02T15:10:00.000Z', dueDate: '2026-12-31', dueNote: '' }, items: [], family: { name: '架空家' }, settings: { bank, note: '' } });
  const html = doc(invoiceBankText({ bankName: '架空銀行', branchName: '架空支店', branchCode: '001', accountType: 'ordinary', accountNumber: '0000000', holderKana: 'カクウ タロウ', holderName: '架空 太郎' }));
  for (const [k, v] of [['お支払期限', '2026年12月31日'], ['銀行名', '架空銀行'], ['支店名', '架空支店（支店番号 001）'], ['口座種別', '普通'], ['口座番号', '0000000'], ['口座名義', '架空 太郎（カクウ タロウ）']]) assert.match(html, new RegExp('<th>' + k + '</th><td[^>]*>' + v.replace(/[()]/g, '\$&')));
  assert.ok(html.indexOf('お支払いについて') > html.indexOf('<th style="width:14%">日付'), '内訳の後ろ');
  assert.match(doc('架空銀行 架空支店 普通 0000000 ステップワイズ'), /<th>お振込先<\/th><td colspan="3">架空銀行 架空支店 普通 0000000 ステップワイズ/, '形の違う行は1行のまま');
  assert.match(doc(''), /<th>お振込先<\/th><td colspan="3">別途ご案内します/);
});

test('invoices and receipts are addressed to the guardian, not to the family label', async () => {
  const { invoiceDocHtml, receiptDocHtml } = await import('../cf/v2/billing-doc.mjs');
  const inv = { id: 'iv_0001', month: '2026-10', total: 4500, confirmedAt: '2026-11-02T15:10:00.000Z', dueDate: '2026-11-30', dueNote: '', paidOn: '2026-11-04', paidMethod: '振込' };
  const family = { name: '架空さん', guardianName: '架空 花子' };
  for (const html of [invoiceDocHtml({ inv, items: [], family, settings: { bank: '', note: '' } }), receiptDocHtml({ inv, family })]) {
    assert.match(html, /<div class="to">架空 花子　様<\/div>/);
    assert.doesNotMatch(html, /架空さん/);
  }
  assert.match(invoiceDocHtml({ inv, items: [], family: { name: '架空家', guardianName: '' }, settings: { bank: '', note: '' } }), /<div class="to">架空家　様<\/div>/, '保護者の氏名がないときだけ');
});
