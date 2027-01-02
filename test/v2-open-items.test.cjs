'use strict';
// まだ終わっていない用件（cf/v2/open-items.mjs）。Kura の「連絡」が見るたびに読む
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + '+09:00');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const { openItems } = await import('../cf/v2/open-items.mjs');
  const run = (sql, ...v) => h.db2._sqlite.prepare(sql).run(...v);
  h.clock = at('2026-09-01T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  run("update students set grade = '中2', status = 'enrolled' where id = ?", kid.id);
  const lesson = async (date, start) => { await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes: 90, subject: '数学', deliveryMode: 'in_person', force: true }); return h.rows('select * from lessons where date = ? and start = ?', date, start)[0]; };
  const look = async () => (await openItems({ env: h.env, db: h.db2, now: h.clock })).items;
  return { h, auth, fam, kid, lesson, look, run };
}
const one = (items, kind) => { const xs = items.filter(x => x.kind === kind); assert.equal(xs.length, 1, kind); return xs[0]; };

test('同じ家の同じ日の調整中 2 コマは 1 件。確定すると消え、key は何度読んでも同じ', async () => {
  const { h, fam, lesson, look, run } = await world();
  const a = await lesson('2026-10-21', '17:00'), b = await lesson('2026-10-21', '18:30'); await lesson('2026-11-20', '17:00');
  run("update lessons set status = 'proposed'"); h.clock = at('2026-10-20T12:00:00');
  const x = one(await look(), 'lesson');
  assert.deepEqual([x.key, x.turn, x.family, x.student, x.title, x.since, x.due, x.detail, x.count], [`lesson:${fam.id}:2026-10-21`, 'owner', '架空', '一郎', '10/21 の授業 2 コマの確定', '2026-09-01', '2026-10-21', '17:00 数学、18:30 数学', 2]);
  assert.equal(one(await look(), 'lesson').key, x.key);
  run("update lessons set status = 'decided' where id = ?", a.id); assert.equal(one(await look(), 'lesson').count, 1);
  run("update lessons set status = 'decided' where id = ?", b.id); assert.equal((await look()).length, 0);
});

test('LINE は相手ごとに 1 件。返事をすると消える。日付は日本時間。問い合わせと授業の連絡も出る', async () => {
  const { h, fam, kid, lesson, look, run } = await world();
  run("insert into lineContacts (id, kind, lineId, displayName, status, familyId, createdAt, updatedAt) values ('lc_1', 'user', 'U1', '架空の母', 'linked', ?, '', '')", fam.id);
  for (const [i, t] of [['1', '今日は休みます'], ['2', 'お願いします']]) run("insert into lineMessages (id, contactId, lineId, familyId, text, receivedAt) values (?, 'lc_1', 'U1', ?, ?, '2026-10-18T23:10:00.000Z')", 'lm_' + i, fam.id, t);
  run("insert into webInquiries (id, name, grade, contact, message, receivedAt) values ('wi_1', '見本', '中学3年', 'x@example.invalid', '体験を希望します', '2026-10-19T01:00:00.000Z')");
  const l = await lesson('2026-10-22', '17:00');
  run("update lessons set status = 'decided' where id = ?", l.id);
  run("insert into lessonRequests (id, lessonId, studentId, kind, note, fromKind, receivedAt, createdAt, updatedAt) values ('lr_1', ?, ?, 'rest', '学校の行事', 'family', '2026-10-19T03:00:00.000Z', '', '')", l.id, kid.id);
  h.clock = at('2026-10-20T12:00:00');
  const items = await look(), line = one(items, 'line'), web = one(items, 'web'), req = one(items, 'request');
  assert.deepEqual([line.key, line.family, line.since, line.count, line.detail], ['line:lc_1', '架空', '2026-10-19', 2, '今日は休みます\nお願いします']);
  assert.deepEqual([web.family, web.title, web.detail], ['見本', 'ホームページの問い合わせ（中学3年）', '体験を希望します']);
  assert.deepEqual([req.title, req.due, req.detail], ['授業のお休み（10/22 17:00 数学）', '2026-10-22', '学校の行事']);
  assert.ok(!JSON.stringify(items).includes('example.invalid'), '連絡先は返さない');
  run("update lineMessages set status = 'replied'"); run("update webInquiries set status = 'done'"); run("update lessonRequests set status = 'done'");
  assert.equal((await look()).length, 0);
});

test('受講計画は、送る前は代表の番、送ったあとは家族の番。事務員のメモは台帳から出している話を重ねない。何も書かない。テスト用の家族は出さない', async () => {
  const { h, auth, fam, kid, look, run } = await world();
  h.clock = at('2026-10-20T12:00:00');
  await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 3, minutes: 90, fee: 4000 });
  for (const [id, key] of [['cn_1', 'plan-draft:x'], ['cn_2', 'absent:y']]) run("insert into clerkNotes (id, kind, noteKey, title, recommend, studentId, status, createdAt, updatedAt) values (?, 'ask', ?, 'お休みにしますか？', 'お休みにする', ?, 'open', '2026-10-19T00:00:00.000Z', '')", id, key, kid.id);
  const before = h.rows('select * from planLines').length + h.mails().length;
  let items = await look();
  assert.deepEqual([one(items, 'plan').turn, one(items, 'plan').title, one(items, 'plan').due], ['owner', '11 月の受講計画の送信', '2026-11-01']);
  assert.equal(one(items, 'ask').key, 'ask:cn_2');
  assert.ok(!JSON.stringify(items).includes('4000'), '金額は返さない');
  run("update planLines set status = 'proposed', proposedAt = '2026-10-20T00:00:00.000Z'");
  assert.deepEqual([one(await look(), 'plan').turn, one(await look(), 'plan').title], ['family', '11 月の受講計画の承認']);
  assert.equal(h.rows('select * from planLines').length + h.mails().length, before);
  run('update families set testOnly = 1 where id = ?', fam.id);
  assert.equal((await look()).length, 0);
});

test('送っていない LINE の下書きは 1 通 1 件（同じ家族に 2 通あれば 2 件）。送るか消すと、その 1 件だけ消える', async () => {
  const { h, fam, look, run } = await world();
  h.clock = at('2026-10-20T12:00:00');
  for (const [id, subject, day] of [['lo_1', '面談のお願い', '18'], ['lo_2', '', '19']]) run("insert into lineOutbox (id, familyId, status, draft, subject, draftAt, createdAt) values (?, ?, 'draft', '文', ?, ?, '')", id, fam.id, subject, `2026-10-${day}T03:00:00.000Z`);
  const drafts = async () => (await look()).filter(x => x.kind === 'draft').map(x => [x.key, x.title, x.since]);
  assert.deepEqual(await drafts(), [['draft:lo_1', '送っていない LINE の下書き（面談のお願い）', '2026-10-18'], ['draft:lo_2', '送っていない LINE の下書き', '2026-10-19']]);
  run("update lineOutbox set status = 'sent' where id = 'lo_1'");
  assert.deepEqual((await drafts()).map(x => x[0]), ['draft:lo_2']);
});
