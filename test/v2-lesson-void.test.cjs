'use strict';
// 登録の取り消し（2026-12-05 本人「お休みというよりも、登録自体を取り消す経路を作った方がよさそう」）。
// お休み（生徒が休んだ記録）とは別に、登録そのものを無かったことにする。実施済みも取り消せる。行は消さず、戻せる。
// 請求・受講計画の回数・給与・カレンダー・保護者と生徒のページから外れる。保護者へのメール・LINE は出ない。取消料はかからない。
// 生徒・宛先はすべて架空（example.invalid）。cf/v2/schedule.mjs の schedule/lessons/void・unvoid、cf/v2/mcp-writes.mjs の mcp/lessons/void
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const RKEY = 'r'.repeat(40), WKEY = 'w'.repeat(40);
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = RKEY; h.env.V2_SERVICE_WRITE_KEY = WKEY;
  const me = (await h.ok('staff/me', { auth })).me;
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid'), t = (await h.ok('staff/me', { auth: tAuth })).me; // 担当の講師
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '一郎', baseRate30: 1750 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  // 9月の授業を、9/1 の時点で確定で入れる（LINE・対面で合意した日時）
  const lesson = async (date, start = '17:00', subject = '数学', minutes = 60) => {
    const keep = h.clock; h.clock = at('2026-09-01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes, subject, deliveryMode: 'in_person', staffId: t.id, send: 'decide', force: true });
    h.clock = keep;
    return h.rows('select * from lessons where studentId = ? and date = ? and start = ?', kid.id, date, start)[0];
  };
  const row = id => h.rows('select * from lessons where id = ?', id)[0];
  // 受講計画: 9月・数学・4回・1回 3,200円（電話で承諾）
  const plan = async () => {
    const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 4, minutes: 60, fee: 3200 })).line;
    await h.ok('billing/plans/consent', { auth, id: line.id, version: h.rows('select version from planLines where id = ?', line.id)[0].version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  };
  const bill = async () => (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' })).preview;
  const outside = () => h.rows("select kind from effects where kind in ('mail', 'line') order by id").length; // 人に届くもの
  const calDeletes = () => h.rows("select payload from effects where kind = 'calendarDelete' order by id").map(r => JSON.parse(r.payload).eventId);
  const w = (route, body = {}) => h.call(route, { ...body, serviceWriteKey: WKEY });
  return { h, auth, me, t, tAuth, fam, kid, parent, lesson, row, plan, bill, outside, calDeletes, w };
}

test('実施済みになった授業の登録を取り消す: 請求・回数・給与・カレンダー・保護者のページから外れ、保護者には何も届かない', async () => {
  const { h, auth, me, t, kid, parent, lesson, row, plan, bill, outside, calDeletes } = await world();
  await plan();
  const l1 = await lesson('2026-09-08'), l2 = await lesson('2026-09-15');
  // Google カレンダーに予定がある授業（Apps Script が本物の ID を書き戻したあと）
  h.db2._sqlite.prepare("update lessons set calendarEventId = 'evt15@google.com' where id = ?").run(l2.id);
  h.clock = at('2026-09-15T18:30:00'); // 終わりの時刻を過ぎて、自動で実施済みになる
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  assert.equal(row(l2.id).status, 'done');
  await h.ok('payroll/rates/save', { auth, staffId: t.id, startsOn: '2026-09', lessonHourly: 2000, meetingHourly: 1500 });
  const before = { bill: await bill(), pay: (await h.ok('payroll/staff', { auth, staffId: t.id, month: '2026-09' })).preview, sent: outside() };
  const usage0 = (await h.call('plans/usage', { month: '2026-09', studentId: kid.id, serviceKey: RKEY })).students[0].rows.find(x => x.subject === '数学');
  assert.deepEqual([before.bill.total, usage0.used, before.pay.lessonMinutes], [6400, 2, 120]);

  const cur = row(l2.id);
  const r = await h.ok('schedule/lessons/void', { auth, id: cur.id, version: cur.version, reason: '来られなくなった' });
  assert.deepEqual([r.lesson.voided, r.lesson.status, r.calendar, r.droppedFee], [true, 'rested', 'delete', 0]);
  const v = row(l2.id);
  assert.deepEqual([v.status, v.voidedFrom, v.voidReason, v.voidedBy], ['rested', 'done', '来られなくなった', 'staff:' + me.id], '行は残り、もとの状態・理由・誰がを持つ');
  assert.ok(v.voidedAt, 'いつ');
  const log = h.rows("select * from auditLog where action = 'lessonVoid' and target = ?", l2.id);
  assert.equal(log.length, 1); assert.equal(JSON.parse(log[0].detail).from, 'done');
  assert.equal(outside(), before.sent, '保護者へのメール・LINE は 0');
  assert.deepEqual(calDeletes(), ['evt15@google.com'], 'カレンダーの予定を消す');

  const after = await bill();
  assert.equal(after.total, 3200, '請求は 1 回分だけ');
  assert.deepEqual(after.students[0].items.map(i => i.lessonId || i.date), before.bill.students[0].items.filter(i => (i.lessonId || '') !== l2.id && i.date !== '2026-09-15').map(i => i.lessonId || i.date), '残りの授業の行はそのまま');
  const usage = (await h.call('plans/usage', { month: '2026-09', studentId: kid.id, serviceKey: RKEY })).students[0].rows.find(x => x.subject === '数学');
  assert.equal(usage.used, 1, '月の回数に数えない');
  assert.equal((await h.ok('payroll/staff', { auth, staffId: t.id, month: '2026-09' })).preview.lessonMinutes, 60, '給与にも数えない');
  // 保護者・生徒のページには出ない（お休みは「お休み」と出るが、取り消した登録は無かったことにする）
  const fs = await h.ok('family/schedule', { auth: parent, from: '2026-09-01', to: '2026-09-30' });
  assert.deepEqual(fs.lessons.map(x => x.id), [l1.id]);
  // 塾の予定表には「取り消し」として残る（戻せるように）
  const sr = (await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' })).lessons.find(x => x.id === l2.id);
  assert.deepEqual([sr.voided, sr.voidReason, sr.voidedFrom], [true, '来られなくなった', 'done']);
  // 生徒のページ（塾の画面）の過去の授業にも印が付く
  assert.equal((await h.ok('students/hub', { auth, studentId: kid.id })).past.find(x => x.id === l2.id).voided, true);
});

test('取り消して戻すと、請求の見込みは取り消す前とまったく同じ。カレンダーの予定は作り直す', async () => {
  const { h, auth, lesson, row, plan, bill, outside } = await world();
  await plan();
  await lesson('2026-09-08'); const l2 = await lesson('2026-09-15');
  h.db2._sqlite.prepare("update lessons set calendarEventId = 'evt15@google.com' where id = ?").run(l2.id);
  h.clock = at('2026-10-02T12:00:00');
  const before = await bill(), sent = outside();
  let cur = row(l2.id);
  await h.ok('schedule/lessons/void', { auth, id: cur.id, version: cur.version });
  assert.equal((await bill()).total, 3200);
  cur = row(l2.id);
  assert.equal((await h.call('schedule/lessons/unvoid', { auth, id: cur.id, version: cur.version - 1 })).error.code, 'conflict');
  const back = await h.ok('schedule/lessons/unvoid', { auth, id: cur.id, version: cur.version });
  assert.deepEqual([back.lesson.status, back.lesson.voided], ['done', undefined]);
  const v = row(l2.id);
  assert.deepEqual([v.status, v.voidedAt, v.voidedBy, v.voidReason, v.voidedFrom], ['done', '', '', '', '']);
  assert.notEqual(v.calendarEventId, 'evt15@google.com'); assert.ok(v.calendarEventId, '新しい予定の目印');
  assert.equal(h.rows("select count(*) n from effects where kind = 'calendarCreate' and payload like ?", '%' + v.calendarEventId + '%')[0].n, 1);
  assert.deepEqual(await bill(), before, '請求の見込みは元どおり');
  assert.equal(outside(), sent, '戻すときも保護者には何も届かない');
  assert.equal(h.rows("select count(*) n from auditLog where action = 'lessonUnvoid' and target = ?", l2.id)[0].n, 1, '戻したことも履歴に残る');
  assert.equal((await h.call('schedule/lessons/unvoid', { auth, id: v.id, version: v.version })).error.code, 'badStatus', '取り消していない登録は戻せない');
});

test('確定した請求書の金額は変わらない: 請求書に入った授業は止めて理由を出す。給与・公開した記録・請求した取消料も同じ', async () => {
  const { h, auth, kid, fam, lesson, row, plan, bill } = await world();
  await plan();
  const l1 = await lesson('2026-09-08'), l2 = await lesson('2026-09-15'), l3 = await lesson('2026-09-22'), l4 = await lesson('2026-09-29');
  h.clock = at('2026-10-02T12:00:00');
  const p = await bill();
  const inv = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-09', expectedTotal: p.total })).invoice;
  assert.equal(inv.total, 12800);
  let cur = row(l1.id);
  const no = await h.call('schedule/lessons/void', { auth, id: cur.id, version: cur.version });
  assert.equal(no.error.code, 'invoiced'); assert.match(no.error.message, /請求書に入っている/);
  assert.deepEqual([row(l1.id).status, row(l1.id).voidedAt], ['done', ''], '何も変えていない');
  assert.equal(h.rows('select total from invoices where id = ?', inv.id)[0].total, 12800, '確定した請求書はそのまま');
  assert.equal(h.rows('select count(*) n from invoiceItems where invoiceId = ?', inv.id)[0].n, p.students[0].items.length);
  // 請求を取り消したあとは、取り消せる
  await h.ok('billing/void', { auth, id: inv.id, version: h.rows('select version from invoices where id = ?', inv.id)[0].version, reason: '授業の登録の誤り' });
  cur = row(l1.id);
  await h.ok('schedule/lessons/void', { auth, id: cur.id, version: cur.version });
  assert.equal((await bill()).total, 9600);
  // 給与に入った授業
  h.db2._sqlite.prepare("update lessons set payrollId = 'pr_x' where id = ?").run(l2.id);
  assert.equal((await h.call('schedule/lessons/void', { auth, id: l2.id, version: row(l2.id).version })).error.code, 'paid');
  // 記録を公開した授業（行った授業なので、記録を先に取り消す）
  h.db2._sqlite.prepare("insert into lessonRecords (id, lessonId, studentId, status, createdAt, updatedAt) values ('rc_x', ?, ?, 'published', '', '')").run(l3.id, kid.id);
  assert.equal((await h.call('schedule/lessons/void', { auth, id: l3.id, version: row(l3.id).version })).error.code, 'hasRecord');
  // 取消料を請求した授業
  h.db2._sqlite.prepare("insert into cancellationFees (id, lessonId, studentId, type, standardAmount, amount, invoiceId, createdAt, updatedAt) values ('cf_x', ?, ?, 'late', 1000, 1000, 'inv_y', '', '')").run(l4.id, kid.id);
  assert.equal((await h.call('schedule/lessons/void', { auth, id: l4.id, version: row(l4.id).version })).error.code, 'invoiced');
  // 取り消した登録をもう一度・下書き・お休みにした授業は対象でない
  assert.equal((await h.call('schedule/lessons/void', { auth, id: l1.id, version: row(l1.id).version })).error.code, 'badStatus');
});

test('まだ請求していない取消料（遅刻など）は、取り消すと一緒に外れる。取消料はかからない', async () => {
  const { h, auth, kid, lesson, row, bill } = await world();
  const l = await lesson('2026-09-08');
  h.clock = at('2026-09-08T18:30:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  h.db2._sqlite.prepare("insert into cancellationFees (id, lessonId, studentId, type, standardAmount, amount, decision, createdAt, updatedAt) values ('cf_t', ?, ?, 'late', 800, 800, 'charge', '', '')").run(l.id, kid.id);
  h.db2._sqlite.prepare('update lessons set lostMinutes = 15 where id = ?').run(l.id);
  const r = await h.ok('schedule/lessons/void', { auth, id: l.id, version: row(l.id).version });
  assert.equal(r.droppedFee, 800);
  assert.equal(h.rows('select count(*) n from cancellationFees where lessonId = ?', l.id)[0].n, 0);
  assert.equal(row(l.id).lostMinutes, 0);
  h.clock = at('2026-10-02T12:00:00');
  assert.equal((await bill()).total, 0, '授業料も取消料も請求に入らない');
  assert.equal(JSON.parse(h.rows("select detail from auditLog where action = 'lessonVoid'")[0].detail).droppedFee, 800, '外した取消料は履歴に残る');
});

test('これからの確定・調整中の授業も取り消せる。開いていた連絡と変更の案は閉じ、保護者の「取り下げ」では戻らない。重なるなら戻さない', async () => {
  const { h, auth, me, tAuth, kid, parent, lesson, row, outside, calDeletes } = await world();
  const l = await lesson('2026-09-08');
  h.db2._sqlite.prepare("update lessons set calendarEventId = 'evt08@google.com' where id = ?").run(l.id);
  h.clock = at('2026-09-02T09:00:00');
  // 保護者が日時の変更をお願いしている
  await h.ok('family/lessons/request', { auth: parent, lessonId: l.id, kind: 'move', note: '9日にしたいです' });
  const rq = h.rows("select * from lessonRequests where lessonId = ?", l.id)[0];
  const sent = outside();
  await h.ok('schedule/lessons/void', { auth, id: l.id, version: row(l.id).version, reason: '間違って入れた' });
  assert.deepEqual([row(l.id).status, row(l.id).voidedFrom], ['rested', 'decided']);
  assert.deepEqual(calDeletes(), ['evt08@google.com']);
  assert.equal(h.rows('select status from lessonRequests where id = ?', rq.id)[0].status, 'done', '連絡は済みに');
  assert.equal(outside(), sent, '保護者には何も届かない');
  assert.equal((await h.ok('family/schedule', { auth: parent, from: '2026-09-01', to: '2026-09-30' })).lessons.length, 0);
  assert.equal((await h.call('family/lessons/withdraw', { auth: parent, requestId: rq.id })).error.code, 'closed', '保護者の取り下げでは戻らない');
  assert.equal(row(l.id).status, 'rested');
  // 同じ時刻に別の授業を入れたあとは、戻せない（同じ生徒の重なり）
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-08', start: '17:30', minutes: 60, subject: '英語', deliveryMode: 'in_person', staffId: me.id, send: 'decide', force: true });
  assert.equal((await h.call('schedule/lessons/unvoid', { auth, id: l.id, version: row(l.id).version })).error.code, 'overlap');
  // 調整中の授業
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-10', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'show' });
  const a = h.rows("select * from lessons where date = '2026-09-10'")[0];
  await h.ok('schedule/lessons/void', { auth, id: a.id, version: a.version });
  assert.deepEqual([row(a.id).status, row(a.id).voidedFrom], ['rested', 'proposed']);
  const back = await h.ok('schedule/lessons/unvoid', { auth, id: a.id, version: row(a.id).version });
  assert.equal(back.lesson.status, 'proposed');
  // 下書きは対象でない（削除がある）
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-11', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'hold' });
  const d = h.rows("select * from lessons where date = '2026-09-11'")[0];
  assert.equal((await h.call('schedule/lessons/void', { auth, id: d.id, version: d.version })).error.code, 'badStatus');
  // 講師だけの人は取り消せない
  const m = await lesson('2026-09-20');
  assert.equal((await h.call('schedule/lessons/void', { auth: tAuth, id: m.id, version: m.version })).error.code, 'forbidden');
});

test('MCP: 実施済みの授業も dryRun → confirm と requestId で取り消せる。メール・LINE は 0', async () => {
  const { h, auth, lesson, row, outside, w } = await world();
  const l = await lesson('2026-09-08');
  h.clock = at('2026-09-08T18:30:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  const cur = row(l.id); assert.equal(cur.status, 'done');
  // お休みの道は、実施済みを断る（今までどおり）
  assert.equal((await w('mcp/lessons/rest', { lessonId: l.id, version: cur.version, dryRun: true })).error.code, 'badStatus');
  const sent = outside();
  const dry = await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '保護者から行けないと連絡', dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual([dry.status, dry.becomes, dry.effects.mails, dry.effects.line, dry.effects.billing, dry.effects.planUsage, dry.effects.cancelFee], ['done', 'voided', 0, 0, 'excluded', 'excluded', 'none']);
  assert.equal(row(l.id).status, 'done', '下見では何も変えない');
  assert.equal((await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '保護者から行けないと連絡', requestId: 'req-void-0001' })).error.code, 'needConfirm');
  assert.equal((await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '別の理由', requestId: 'req-void-0002', confirm: dry.confirm })).error.code, 'needConfirm', '下見と違う内容では通らない');
  assert.equal((await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '保護者から行けないと連絡', confirm: dry.confirm })).error.code, 'badRequestId');
  const r = await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '保護者から行けないと連絡', requestId: 'req-void-0003', confirm: dry.confirm });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.voided, r.mails, r.line, r.lesson.status, r.lesson.voided], [true, 0, 0, 'rested', true]);
  assert.deepEqual([row(l.id).voidedFrom, row(l.id).voidReason], ['done', '保護者から行けないと連絡']);
  assert.equal(outside(), sent);
  // 同じ requestId でもう一度: 前の結果を返すだけ
  const again = await w('mcp/lessons/void', { lessonId: l.id, version: cur.version, reason: '保護者から行けないと連絡', requestId: 'req-void-0003', confirm: dry.confirm });
  assert.equal(again.repeated, true);
  assert.equal(h.rows("select count(*) n from auditLog where action = 'lessonVoid'")[0].n, 1);
  // 読み戻しにも印が出る
  const got = await w('mcp/lessons/get', { lessonIds: [l.id] });
  assert.equal(got.lessons[0].voided, true);
});

test('MCP: 請求書に入った授業は下見で止まり、理由が出る。テスト用でない生徒は範囲の外', async () => {
  const { h, auth, fam, lesson, row, w } = await world();
  const l = await lesson('2026-09-08');
  h.clock = at('2026-10-02T12:00:00');
  await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' });
  h.db2._sqlite.prepare("update lessons set invoiceId = 'inv_x' where id = ?").run(l.id);
  const no = await w('mcp/lessons/void', { lessonId: l.id, version: row(l.id).version, dryRun: true });
  assert.equal(no.error.code, 'invoiced'); assert.match(no.error.message, /請求書/);
  h.db2._sqlite.prepare("update lessons set invoiceId = '' where id = ?").run(l.id);
  h.db2._sqlite.prepare("update students set familyName = '架空' where familyId = ?").run(fam.id);
  h.db2._sqlite.prepare("update families set testOnly = 0 where id = ?").run(fam.id);
  assert.equal((await w('mcp/lessons/void', { lessonId: l.id, version: row(l.id).version, dryRun: true })).error.code, 'outOfScope');
});

test('仮置き（調整中）の取り消しは予定表と生徒のページに出ない。承認をお願いした授業の取り消しは「取り消し」で残る', async () => {
  const { h, auth, me, kid, row } = await world();
  const make = async (date, send) => {
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send });
    return h.rows('select * from lessons where date = ?', date)[0];
  };
  h.clock = at('2026-09-01T09:00:00');
  const draft = await make('2026-09-10', 'show'), asked = await make('2026-09-17', 'show');
  h.db2._sqlite.prepare("update lessons set askedAt = '2026-09-01T00:00:00Z' where id = ?").run(asked.id); // 承認をお願いしたあと
  for (const l of [draft, asked]) await h.ok('schedule/lessons/void', { auth, id: l.id, version: row(l.id).version });
  const seen = (await h.ok('schedule/staff/range', { auth, from: '2026-09-01', to: '2026-09-30' })).lessons;
  assert.deepEqual(seen.map(x => [x.id, x.voided]), [[asked.id, true]]);
  assert.deepEqual((await h.ok('students/hub', { auth, studentId: kid.id })).past.map(x => x.id), [asked.id]);
  assert.deepEqual([row(draft.id).voidedFrom, h.rows("select count(*) n from auditLog where action = 'lessonVoid'")[0].n], ['proposed', 2], '行と記録は残る');
});
