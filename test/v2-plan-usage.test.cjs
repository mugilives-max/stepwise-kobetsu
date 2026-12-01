'use strict';
// 受講計画の使い具合と AI の下書き（cf/v2/plan-usage.mjs、docs/CLERK.md 4-9・4-10。2026-11-27）。生徒・宛先はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const RKEY = 'r'.repeat(40), WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
let seq = 0;
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = RKEY; h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】青木さん', email: 'aoki@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】青木', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const fam2 = (await h.ok('admin/families/create', { auth, name: '【テスト】井上さん', email: 'inoue@example.invalid' })).family;
  const kid2 = (await h.ok('admin/students/create', { auth, familyId: fam2.id, familyName: '【テスト】井上', givenName: '花', grade: '中2' })).student;
  h.clock = Date.parse('2026-11-22T00:00:00Z'); // 11/22 9:00（日本時間）。ここからは鍵で呼ぶ
  h.agreeRule(kid.id, '2026-11'); // 合意済みの個別受講条件書: 90 分 4,500 円
  const lesson = (date, subject, status, o = {}) => {
    const t = '2026-11-01T00:00:00.000Z';
    h.db2._sqlite.prepare("insert into lessons (id, studentId, date, start, minutes, subject, kind, status, askedAt, createdAt, updatedAt) values (?, ?, ?, '18:00', 90, ?, ?, ?, ?, ?, ?)")
      .run('ls_t' + (++seq), kid.id, date, subject, o.kind || '通常', status, o.asked ? t : '', t, t);
  };
  const line = (subject, count, o = {}) => {
    const t = '2026-11-01T00:00:00.000Z';
    h.db2._sqlite.prepare("insert into planLines (id, studentId, subject, kind, startDate, endDate, count, minutes, fee, status, approvedCount, createdAt, updatedAt) values (?, ?, ?, '通常', ?, ?, ?, 90, 4500, ?, ?, ?, ?)")
      .run('pl_t' + (++seq), kid.id, subject, o.from || '2026-11-01', o.to || '2026-11-30', count, o.status || 'draft', o.status === 'approved' ? count : null, t, t);
  };
  const read = (route, body = {}) => h.call(route, { ...body, serviceKey: RKEY });
  const write = (route, body = {}) => h.call(route, { ...body, serviceWriteKey: WKEY });
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  return { h, auth, kid, kid2, lesson, line, read, write, clerk };
}

test('usage: plan vs done+decided+asking+adjusting per subject; drafts apart; a balanced swap is spotted; past months are marked', async () => {
  const { kid, lesson, line, read } = await world();
  line('英語', 4); line('数学', 4);
  lesson('2026-11-03', '英語', 'done'); lesson('2026-11-10', '英語', 'done'); lesson('2026-11-17', '英語', 'done');
  lesson('2026-11-24', '英語', 'decided'); lesson('2026-11-28', '英語', 'proposed', { asked: true });
  lesson('2026-11-05', '数学', 'done'); lesson('2026-11-12', '数学', 'done'); lesson('2026-11-26', '数学', 'proposed');
  lesson('2026-11-29', '数学', 'held');
  lesson('2026-11-14', '理科', 'done');
  lesson('2026-11-15', '英語', 'rested'); lesson('2026-11-16', '英語', 'done', { kind: '体験' });
  const r = await read('plans/usage', { month: '2026-11', studentId: kid.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = r.students[0];
  const by = Object.fromEntries(s.rows.map(x => [x.subject, x]));
  assert.deepEqual([by['英語'].plan, by['英語'].used, by['英語'].diff, by['英語'].flag], [4, 5, 1, 'over'], 'お休み・体験は数えない');
  assert.deepEqual([by['英語'].done, by['英語'].decided, by['英語'].asking], [3, 1, 1]);
  assert.deepEqual([by['数学'].plan, by['数学'].used, by['数学'].held, by['数学'].diff, by['数学'].flag], [4, 3, 1, -1, 'short'], '下書きは別に数え、差には入れない');
  assert.deepEqual([by['理科'].plan, by['理科'].used, by['理科'].flag], [0, 1, 'noPlan']);
  assert.equal(s.swap.suspected, true);
  assert.deepEqual(s.swap.from, ['数学|通常']);
  assert.equal(s.condition.fee, 4500);
  for (const x of s.rows) assert.match(x.gapKey, /^[A-Za-z0-9._:-]{1,80}$/, '実行記録の key に使える');
  assert.notEqual(by['英語'].gapKey, by['数学'].gapKey);
  assert.equal(s.past, false); assert.equal(s.daysLeft, 8);
  const all = await read('plans/usage', { month: '2026-10' });
  assert.equal(all.students[0].past, true, '過ぎた月');
});

test('draft: the clerk creates only missing lines at the agreed rate, never touches sent plans, never past months; no mail', async () => {
  const { h, kid, lesson, line, clerk, write } = await world();
  line('英語', 4, { from: '2026-12-01', to: '2026-12-31', status: 'proposed' });
  lesson('2026-12-02', '数学', 'held'); lesson('2026-12-09', '数学', 'held');
  const look = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true });
  assert.equal(look.ok, true, JSON.stringify(look));
  assert.deepEqual(look.suggested.map(x => [x.subject, x.count, x.from]), [['数学', 2, 'lessons']], '案の材料: その月の授業');
  const lines = [{ subject: '英語', count: 5, minutes: 90 }, { subject: '数学', count: 4, minutes: 60 }];
  const dry = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines, dryRun: true });
  assert.deepEqual(dry.lines.map(x => [x.subject, x.action, x.fee]), [['英語', 'keep', 4500], ['数学', 'create', 3000]], '単価は条件書から按分。お知らせ済みは触らない');
  assert.equal(h.rows("select count(*) n from planLines")[0].n, 1, 'dry_run は何も書かない');
  const saved = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines, requestId: 'plan-draft-0001' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.saved, 1);
  const row = h.rows("select * from planLines where subject = '数学'")[0];
  assert.deepEqual([row.status, row.count, row.minutes, row.fee, row.startDate, row.endDate], ['draft', 4, 60, 3000, '2026-12-01', '2026-12-31']);
  const again = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines, requestId: 'plan-draft-0001' });
  assert.equal(again.repeated, true, '同じ依頼はくり返さない');
  // 事務員は下書きを直さない。会話（書き込みの鍵）は update で直せる
  const up = [{ subject: '数学', count: 6, minutes: 60 }];
  assert.equal((await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines: up, update: true, dryRun: true })).error.code, 'clerkNoUpdate');
  const keep = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines: up, dryRun: true });
  assert.equal(keep.lines[0].action, 'keep');
  const fixed = await write('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines: up, update: true, requestId: 'plan-draft-0002' });
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.equal(h.rows("select count from planLines where subject = '数学'")[0].count, 6);
  // 過ぎた月は作らない
  assert.equal((await write('mcp/plans/draft', { studentId: kid.id, month: '2026-10', lines, dryRun: true })).error.code, 'pastMonth');
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid').length, 0, '保護者にメールは届かない');
});

test('draft: a drill line takes the price the family approved last month, not the regular rate of the conditions', async () => {
  const { h, kid, clerk } = await world();
  const at = '2026-11-01T00:00:00.000Z';
  h.db2._sqlite.prepare("insert into planLines (id, studentId, subject, kind, startDate, endDate, count, minutes, fee, status, approvedCount, createdAt, updatedAt) values ('pl_drill', ?, '数学', '演習', '2026-11-01', '2026-11-30', 6, 90, 2500, 'approved', 6, ?, ?)").run(kid.id, at, at);
  const r = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true, lines: [{ subject: '数学', kind: '演習', count: 3 }, { subject: '理科・社会', kind: '演習', count: 4 }, { subject: '英語', count: 4 }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const by = Object.fromEntries(r.lines.map(l => [l.subject, l]));
  assert.deepEqual([by['数学'].fee, by['数学'].feeFrom], [2500, 'prevPlan'], '同じ科目の演習は前の月に承認された単価');
  assert.deepEqual([by['理科・社会'].fee, by['理科・社会'].feeFrom], [2500, 'prevPlan'], '科目が違っても同じ種類なら前の承認の単価');
  assert.deepEqual([by['英語'].fee, by['英語'].feeFrom], [4500, 'condition'], '通常の授業は今までどおり条件書');
  const half = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true, lines: [{ subject: '数学', kind: '演習', count: 2, minutes: 60 }] });
  assert.equal(half.lines[0].fee, 1666, '長さで按分（1円未満は切り捨て）');
});

test('draft: the clerk cannot write the explanation that parents see once the plan is sent', async () => {
  const { kid, clerk, write } = await world();
  const r = await clerk('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true, lines: [{ subject: '英語', count: 4, comment: '私的なメモ' }] });
  assert.equal(r.lines[0].action, 'invalid', '事務員は説明文を書けない');
  assert.equal((await write('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true, lines: [{ subject: '英語', count: 4, comment: '12月は受験前の総まとめ' }] })).lines[0].action, 'create', '会話の AI（本人がいる）は書ける');
});

test('draft: no agreed rate means no draft; the read key cannot write', async () => {
  const { kid2: kid, read, write } = await world();
  const r = await write('mcp/plans/draft', { studentId: kid.id, month: '2026-12', lines: [{ subject: '英語', count: 4 }], dryRun: true });
  assert.equal(r.lines[0].action, 'invalid');
  assert.match(r.lines[0].problem, /単価が決まりません/);
  assert.equal((await read('mcp/plans/draft', { studentId: kid.id, month: '2026-12', dryRun: true })).error.code, 'service');
});

// 保護者の承諾の記録（mcp/plans/consent。2026-11-27 本人「入力は AI、本人は決めるだけ」）
test('consent: the dry run shows the lines, the copy mail and its address; it needs the confirm; the clerk cannot; the server rules come back as they are', async () => {
  const { h, kid, lesson, line, write, clerk } = await world();
  line('英語', 4, { status: 'proposed' }); line('数学', 2);
  lesson('2026-11-03', '英語', 'done');
  h.db2._sqlite.prepare("update families set status = 'active' where id = ?").run(kid.familyId); // 保護者ページの登録済み（控えが届く）
  const ids = h.rows("select id from planLines order by subject").map(r => r.id);
  const base = { studentId: kid.id, lineIds: ids, consenterName: '架空 保護者', consentedAt: '2026-11-01T20:45:00+09:00', via: 'LINE', proposedAt: '2026-11-01' };
  const n = h.mails().length;
  const dry = await write('mcp/plans/consent', { ...base, dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.deepEqual(dry.lines.map(l => [l.subject, l.status, l.becomes, l.approvedCount, l.fee]), [['英語', 'proposed', 'approved', 4, 4500], ['数学', 'draft', 'approved', 2, 4500]]);
  assert.equal(dry.total, 27000);
  assert.equal(dry.consent.consentedAtJst, '2026-11-01 20:45');
  assert.equal(dry.mail.subject, '【ステップワイズ】受講計画書の控え');
  assert.match(dry.mail.body, /承認：11月1日・LINE・架空 保護者\n\n内容：\n・英語　4回（1回90分・4,500円）\n・数学　2回（1回90分・4,500円）\n予定の合計：27,000円（税込）/);
  assert.match(dry.mail.to, /^ao\*\*\*@example\.invalid$/);
  assert.equal(h.rows("select count(*) n from planLines where status = 'approved'")[0].n, 0, 'dry_run は何も書かない');
  assert.equal((await write('mcp/plans/consent', { ...base, requestId: 'plan-consent-0001' })).error.code, 'needConfirm');
  assert.equal((await clerk('mcp/plans/consent', { ...base, dryRun: true })).error.code, 'service', '事務員の鍵では通らない');
  const r = await write('mcp/plans/consent', { ...base, requestId: 'plan-consent-0001', confirm: dry.confirm });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.lines.map(l => l.status), ['approved', 'approved']);
  const got = h.mails().slice(n).filter(m => m.to === 'aoki@example.invalid');
  assert.equal(dry.mail.willSend, true);
  assert.equal(got.length, 1, '控えは 1 通');
  assert.equal(got[0].subject, dry.mail.subject);
  assert.ok(got[0].body.startsWith(dry.mail.body), '見せた本文がそのまま届く');
  const row = h.rows('select proposedAt, approvedVia, consenterName from planLines where id = ?', ids[0])[0];
  assert.deepEqual([row.proposedAt, row.approvedVia, row.consenterName], ['2026-11-01', 'LINE', '架空 保護者']);
  assert.equal((await write('mcp/plans/consent', { ...base, requestId: 'plan-consent-0001', confirm: dry.confirm })).repeated, true);
  assert.equal((await write('mcp/plans/consent', { ...base, dryRun: true })).error.code, 'badStatus', 'もう承認された');
});

test('consent: lessons before the consent time are refused with the server reason; nothing is written', async () => {
  const { h, kid, lesson, line, write } = await world();
  line('英語', 4); lesson('2026-11-03', '英語', 'done');
  const id = h.rows('select id from planLines')[0].id;
  const r = await write('mcp/plans/consent', { studentId: kid.id, lineIds: [id], consenterName: '架空 保護者', consentedAt: '2026-11-06T20:45:00+09:00', via: 'LINE', dryRun: true });
  assert.equal(r.error.code, 'afterLessonConsent');
  assert.match(r.error.message, /授業開始後の承認/);
  assert.equal((await write('mcp/plans/consent', { studentId: kid.id, lineIds: [id], consenterName: '架空 保護者', consentedAt: '2026-11-01', via: 'LINE', dryRun: true })).error.code, 'needConsentTime', '時刻まで');
  assert.equal(h.rows("select status from planLines")[0].status, 'draft');
});

// 月の計画と消化（students/plan を読み取りの鍵で。2026-11-27）
test('students/plan: the read key gets counts, unit prices, plans with use, totals and lessons outside the plans', async () => {
  const { kid, lesson, line, read } = await world();
  line('英語', 2, { status: 'approved' });
  lesson('2026-11-03', '英語', 'done'); lesson('2026-11-10', '英語', 'done'); lesson('2026-11-24', '英語', 'decided');
  lesson('2026-11-14', '理科', 'proposed');
  const r = await read('students/plan', { studentId: kid.id, month: '2026-11' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const en = r.subjects.find(x => x.subject === '英語');
  assert.deepEqual([en.total, en.done, en.decided, en.fee], [3, 2, 1, 4500]);
  assert.deepEqual(r.plans.map(p => [p.subject, p.status, p.count, p.used]), [['英語', 'approved', 2, 2]]);
  assert.equal(r.planTotal, 9000);
  assert.deepEqual(r.outside.map(l => [l.date, l.subject, l.reason]), [['2026-11-14', '理科', 'noPlan'], ['2026-11-24', '英語', 'overPlan']]);
});

// 下書きを直す・消す・送る（2026-12-01 本人「こういう操作もchromeがなくてもできるべき」→「整えて」）
test('edit and send: the talking AI fixes the note, removes a stray draft, and sends only the chosen lines after a dry run; the clerk cannot', async () => {
  const { h, kid, line, write, clerk } = await world();
  line('英語', 4, { from: '2026-12-01', to: '2026-12-31' }); line('数学', 4, { from: '2026-12-01', to: '2026-12-31' }); line('国語', 2);
  const rows = () => h.rows('select * from planLines where studentId = ? order by subject', kid.id);
  const by = s => rows().find(l => l.subject === s);
  // 直す: dryRun は何も変えない
  const d = await write('mcp/plans/edit', { lineId: by('英語').id, comment: '長文の演習も含みます', dryRun: true });
  assert.equal(d.ok, true); assert.equal(d.after.comment, '長文の演習も含みます'); assert.equal(d.mails, 0);
  assert.equal(by('英語').comment, '');
  assert.equal((await write('mcp/plans/edit', { lineId: by('英語').id, comment: '長文の演習も含みます', requestId: 'edit-eng-1' })).ok, true);
  assert.equal(by('英語').comment, '長文の演習も含みます');
  assert.equal((await clerk('mcp/plans/edit', { lineId: by('英語').id, count: 3, requestId: 'edit-eng-2' })).ok, false, '事務員は直さない');
  // 消す
  const rm = await write('mcp/plans/edit', { lineId: by('国語').id, remove: true, requestId: 'remove-jp-1' });
  assert.equal(rm.ok, true, JSON.stringify(rm.error));
  assert.equal(by('国語'), undefined);
  // 送る: dryRun で届く文と confirm、選んでいない下書きを見せる
  const ids = [by('英語').id];
  const sd = await write('mcp/plans/send', { studentId: kid.id, lineIds: ids, dryRun: true });
  assert.equal(sd.ok, true);
  assert.match(sd.text, /・英語　4回（1回90分・4,500円）\n　【備考】長文の演習も含みます/);
  assert.match(sd.via, /メール（a\*+@example\.invalid）|メール/);
  assert.deepEqual(sd.draftsLeft.map(l => l.subject), ['数学']);
  assert.equal((await write('mcp/plans/send', { studentId: kid.id, lineIds: ids, requestId: 'send-plan-1' })).error.code, 'needConfirm');
  assert.equal((await clerk('mcp/plans/send', { studentId: kid.id, lineIds: ids, confirm: sd.confirm, requestId: 'send-clerk-1' })).ok, false, '事務員は送らない');
  const r = await write('mcp/plans/send', { studentId: kid.id, lineIds: ids, confirm: sd.confirm, requestId: 'send-plan-1' });
  assert.equal(r.ok, true); assert.equal(r.sent, 1);
  assert.deepEqual(rows().map(l => [l.subject, l.status]), [['数学', 'draft'], ['英語', 'proposed']]);
  assert.equal((await write('mcp/plans/edit', { lineId: by('英語').id, comment: 'x', requestId: 'edit-eng-3' })).error.code, 'badStatus', 'お知らせ済みは直さない');
});
