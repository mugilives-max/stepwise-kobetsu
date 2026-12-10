'use strict';
// チケット（cf/v2/tickets.mjs・ticket-calc.mjs、0061_tickets.sql）：渡す・授業に使う・回数と期限・請求は 1 回の授業料・残りの見せ方。
// 名前・連絡先はすべて架空。保護者にメール・LINE は足さない。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + '+09:00');

async function world() {
  const h = await createV2(); let auth = await h.owner();
  h.clock = at('2026-10-01T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', guardianFamilyName: '架空', guardianGivenName: '花子', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '太郎', baseRate30: 1500 })).student; // 90 分 4,500 円
  const row = id => h.rows('select * from lessons where id = ?', id)[0];
  // 確定で入れる（LINE・対面で合意した）。ticket: true でチケットを使う
  const make = async (date, extra = {}) => {
    const r = await h.call('schedule/lessons/create', { auth, studentId: kid.id, date, start: '17:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', send: 'decide', force: true, ...extra });
    return r.ok ? h.rows('select * from lessons where studentId = ? and date = ? and subject = ? order by createdAt desc', kid.id, date, extra.subject || '数学')[0] : r;
  };
  const done = async l => { const keep = h.clock; h.clock = at(l.date + 'T21:00:00'); const cur = row(l.id); await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version }); h.clock = keep; };
  const preview = async month => (await h.ok('billing/family', { auth, familyId: fam.id, month })).preview;
  const jump = async s => { h.clock = at(s); auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth; return auth; };
  const grant = (extra = {}) => h.call('admin/tickets/grant', { auth, studentId: kid.id, title: '高校準備講座', subjects: ['数学', '英語'], perSubject: 3, fee: 1000, minutes: 90, validUntil: '2026-10-31', ...extra });
  return { h, get auth() { return auth; }, fam, kid, row, make, done, preview, jump, grant };
}

test('ticket: granted within the agreed fee; a lesson that uses it is billed at the ticket fee, per subject and until the date', async () => {
  const w = await world(), { h, kid, fam } = w;
  assert.equal((await w.grant({ fee: 4501 })).error.code, 'overFee', '個別受講条件書の授業料より高くはできない');
  assert.equal((await w.grant({ validUntil: '2026-09-30' })).error.code, 'badDates');
  assert.equal((await w.grant({ perSubject: 0 })).error.code, 'badCount');
  assert.equal((await h.call('admin/tickets/grant', { studentId: kid.id, title: 'x', perSubject: 1, fee: 0, validUntil: '2026-10-31' })).status, 401);
  let r = await w.grant(); assert.equal(r.ok, true);
  assert.deepEqual(r.tickets.map(t => [t.title, t.fee, t.perSubject, t.left, t.validUntil, t.rows.map(x => [x.subject, x.left])]), [['高校準備講座', 1000, 3, 6, '2026-10-31', [['数学', 3], ['英語', 3]]]]);
  const tid = r.tickets[0].id;
  // チケットを使って 3 回。4 回目・ほかの教科・期限のあと・長い授業は入らない（何も作らない）
  const a = await w.make('2026-10-06', { ticket: true }), b = await w.make('2026-10-13', { ticket: true }), c = await w.make('2026-10-20', { ticket: true });
  assert.deepEqual([a, b, c].map(l => l.ticketId), [tid, tid, tid]);
  assert.equal((await w.make('2026-10-27', { ticket: true })).error.code, 'ticket');
  assert.equal((await w.make('2026-10-27', { ticket: true, subject: '国語' })).error.code, 'ticket');
  assert.equal((await w.make('2026-11-03', { ticket: true, subject: '英語' })).error.code, 'ticket');
  assert.equal((await w.make('2026-10-27', { ticket: true, subject: '英語', minutes: 120 })).error.code, 'ticket');
  assert.equal(h.rows('select count(*) n from lessons')[0].n, 3);
  // チケットを使わない授業は今までどおり（4,500 円）。あとから使う・外す
  const d = await w.make('2026-10-27', { subject: '英語' });
  assert.equal(d.ticketId, '');
  for (const l of [a, b, c, d]) await w.done(l);
  let p = await w.preview('2026-10');
  assert.deepEqual(p.students[0].items.map(i => [i.date, i.subject, i.amount, i.label]), [['2026-10-06', '数学', 1000, 'チケット'], ['2026-10-13', '数学', 1000, 'チケット'], ['2026-10-20', '数学', 1000, 'チケット'], ['2026-10-27', '英語', 4500, '']]);
  let cur = w.row(d.id);
  r = await h.ok('schedule/lessons/ticket', { auth: w.auth, id: cur.id, version: cur.version });
  assert.equal(r.lesson.ticket, true); assert.equal(r.ticket.fee, 1000);
  assert.equal((await w.preview('2026-10')).total, 4000);
  // 使った授業の日・科目を、チケットが使えない形には直せない
  cur = w.row(d.id);
  assert.equal((await h.call('schedule/lessons/update', { auth: w.auth, id: cur.id, version: cur.version, subject: '数学' })).error.code, 'ticket', '数学は使い切っている');
  r = await h.ok('schedule/lessons/ticket', { auth: w.auth, id: cur.id, version: cur.version, use: false });
  assert.equal(r.lesson.ticket, undefined);
  assert.equal((await w.preview('2026-10')).total, 7500);
  // 残り：数学 0・英語 3。使っている授業があるチケットは取り消せない
  r = await h.ok('admin/tickets/student', { auth: w.auth, studentId: kid.id });
  assert.deepEqual(r.tickets[0].rows.map(x => [x.subject, x.used, x.left]), [['数学', 3, 0], ['英語', 0, 3]]);
  assert.equal(r.tickets[0].lessons.length, 3);
  assert.equal((await h.call('admin/tickets/void', { auth: w.auth, id: tid })).error.code, 'inUse');
  assert.equal((await h.call('admin/tickets/update', { auth: w.auth, id: tid, validUntil: '2026-10-15' })).error.code, 'inUse');
  // お休みにすると回数が戻る
  cur = w.row(c.id);
  await h.ok('schedule/lessons/rest', { auth: w.auth, id: cur.id, version: cur.version });
  r = await h.ok('admin/tickets/student', { auth: w.auth, studentId: kid.id });
  assert.deepEqual(r.tickets[0].rows.map(x => x.left), [1, 3]);
  // 請求を確定：チケットの授業は 1,000 円の行、確定したら授業のチケットは変えられない
  await w.jump('2026-11-04T09:00:00');
  p = await w.preview('2026-10');
  assert.equal(p.total, 6500);
  const inv = (await h.ok('billing/confirm', { auth: w.auth, dueReviewed: true, familyId: fam.id, month: '2026-10', expectedTotal: 6500 })).invoice;
  assert.deepEqual(h.rows('select subject, label, amount, planLineId from invoiceItems where invoiceId = ? order by sortOrder', inv.id).map(i => [i.subject, i.label, i.amount, i.planLineId]), [['数学', 'チケット', 1000, ''], ['数学', 'チケット', 1000, ''], ['英語', '', 4500, '']]);
  cur = w.row(a.id);
  assert.equal((await h.call('schedule/lessons/ticket', { auth: w.auth, id: cur.id, version: cur.version, use: false })).error.code, 'invoiced');
  assert.equal(h.mails().filter(m => /チケット/.test(m.subject + m.body)).length, 0, 'チケットのことでメールは送らない');
});

test('ticket: lessons that use it do not take a place in the plan; any-subject tickets count per subject; parents see what is left until the date', async () => {
  const w = await world(), { h, kid } = w;
  // 各教科 2 回まで（定期テスト対策）
  let r = await w.grant({ title: '定期テスト対策', subjects: [], perSubject: 2, validUntil: '2026-10-31' });
  assert.equal(r.tickets[0].any, true);
  const a = await w.make('2026-10-06', { ticket: true, subject: '化学' }), b = await w.make('2026-10-07', { ticket: true, subject: '化学' });
  assert.ok(a.ticketId && b.ticketId);
  assert.equal((await w.make('2026-10-08', { ticket: true, subject: '化学' })).error.code, 'ticket');
  assert.ok((await w.make('2026-10-08', { ticket: true, subject: '物理' })).ticketId);
  // 受講計画の使い具合・月の見込みに、チケットの授業は計画の外として出ない
  const plan = await h.ok('students/plan', { auth: w.auth, studentId: kid.id, month: '2026-10' });
  assert.equal(plan.estimate, 3000); assert.deepEqual([plan.outside.length, plan.unrecorded.length], [0, 0]);
  r = await h.ok('admin/tickets/student', { auth: w.auth, studentId: kid.id });
  assert.deepEqual(r.tickets[0].rows.map(x => [x.subject, x.used, x.left]), [['化学', 2, 0], ['物理', 1, 1]]);
  assert.equal((await h.call('family/tickets', {})).status, 401);
  // 使っていないチケットは取り消せる
  r = await w.grant({ title: '高校準備講座' });
  const spare = r.tickets.find(t => t.title === '高校準備講座');
  r = await h.ok('admin/tickets/void', { auth: w.auth, id: spare.id });
  assert.deepEqual(r.tickets.map(t => [t.title, t.status]), [['定期テスト対策', 'open'], ['高校準備講座', 'void']]);
  // 期限を延ばす
  r = await h.ok('admin/tickets/update', { auth: w.auth, id: r.tickets[0].id, validUntil: '2026-11-30' });
  assert.equal(r.tickets[0].validUntil, '2026-11-30');
  assert.ok((await w.make('2026-11-10', { ticket: true, subject: '物理' })).ticketId);
});

test('ticket: the parent and the student see what is left and until when; nothing after the date', async () => {
  const { seed } = await import('../scripts/demo-seed.mjs');
  const { h, k } = await seed({ live: true });
  const parent = (await h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' })).auth;
  const staff = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  const me = (await h.ok('student/me', { k })).student || (await h.ok('student/me', { k }));
  const sid = me.id || h.rows("select id from students where trial = 0 order by createdAt")[0].id;
  assert.deepEqual((await h.ok('family/tickets', { auth: parent })).students, []);
  const today = new Date(h.clock + 9 * 3600e3).toISOString().slice(0, 10), until = new Date(h.clock + 9 * 3600e3 + 30 * 86400e3).toISOString().slice(0, 10);
  await h.ok('admin/tickets/grant', { auth: staff, studentId: sid, title: '高校準備講座', subjects: '数学・英語', perSubject: 3, fee: 1000, validUntil: until, note: '面談でお渡し' });
  const f = await h.ok('family/tickets', { auth: parent }), row = f.students.find(x => x.studentId === sid);
  assert.deepEqual(row.tickets.map(t => [t.title, t.fee, t.validUntil, t.left, t.rows.map(x => [x.subject, x.left]), t.id, t.note]), [['高校準備講座', 1000, until, 6, [['数学', 3], ['英語', 3]], undefined, undefined]]);
  const s = await h.ok('student/tickets', { k });
  assert.deepEqual(s.students.map(x => x.tickets.length), [1]);
  assert.ok(today <= until);
  h.clock += 31 * 86400e3;
  assert.deepEqual((await h.ok('student/tickets', { k })).students, []);
});
