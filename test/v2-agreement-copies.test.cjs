'use strict';
// 合意した書面の控えを保護者にメールで送る（2026-10-29 本人「個別受講条件書と受講計画書は合意したら控えを送ってほしい」）。
// 保護者ページで同意・承認したときも、教室が LINE などでもらった同意を記録したときも送る。受講計画書の見送りは送らない
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const SPECIAL = { title: '英検準1級対策', purpose: '試験対策', content: '過去問の長文とライティングの添削', reason: '毎回の答案の添削に時間がかかる', prep: '過去問の解答作成、添削', minutes: 90, fee: 7000, fromDate: '2026-11-01', toDate: '2027-01-31', note: '' };

async function world() {
  const h = await createV2(); const auth = await h.owner(); h.clock = at('2026-10-20T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const toParent = since => h.mails().slice(since).filter(m => m.audience === 'family' && m.to === 'parent@example.invalid');
  return { h, auth, kid, parent, toParent };
}

test('a copy is mailed when the parent agrees to a condition and when the classroom records a consent', async () => {
  const { h, auth, kid, parent, toParent } = await world();
  const c1 = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-11' })).condition;
  let n = h.mails().length;
  await h.ok('family/conditions/agree', { consenterName: '架空 保護者', auth: parent, id: c1.id, agree: true });
  let m = toParent(n);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /個別受講条件書の控え/);
  assert.match(m[0].body, /架空 一郎さんの個別受講条件書（第1版）に同意いただきました。ありがとうございます。\n\n同意：10月20日・保護者ページ・架空 保護者\n\n主な条件：\n・2026年11月から\n・1回90分・4,500円（税込）\n・教室/);
  assert.match(m[0].body, /#contracts/);
  const c2 = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 5000, deliveryMode: 'online', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-12' })).condition;
  n = h.mails().length;
  await h.ok('admin/conditions/record', { auth, id: c2.id, consenterName: '架空 保護者', consentedAt: '2026-10-19T20:00:00+09:00', via: 'LINE' });
  m = toParent(n);
  assert.equal(m.length, 1, '教室が記録したときも控えを送る');
  assert.match(m[0].body, /第2版）に同意いただきました。ありがとうございます。\n\n同意：10月19日・LINE・架空 保護者/);
});

test('a copy is mailed for an approved special rate and an approved plan, but not for a declined plan', async () => {
  const { h, auth, kid, parent, toParent } = await world();
  const c1 = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-11' })).condition;
  await h.ok('admin/conditions/record', { auth, id: c1.id, consenterName: '架空 保護者', consentedAt: '2026-10-19T20:00:00+09:00', via: 'LINE' });
  const sp = (await h.ok('admin/specials/propose', { auth, studentId: kid.id, ...SPECIAL })).special;
  let n = h.mails().length;
  await h.ok('family/specials/agree', { consenterName: '架空 保護者', auth: parent, id: sp.id, agree: true });
  let m = toParent(n);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /特別単価合意書の控え/);
  assert.match(m[0].body, /「英検準1級対策」を承認いただきました。ありがとうございます。\n\n承認：10月20日・保護者ページ・架空 保護者\n\n主な条件：\n・11\/1〜1\/31\n・1回90分・7,000円（税込）/);
  // 受講計画書: 保護者の承認は控えを送る。見送りは送らない。教室が記録した承諾も送る
  const line = async subject => (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject, kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 4, minutes: 90, fee: 4500 })).line;
  const a = await line('数学'), b = await line('英語'), d = await line('国語');
  await h.ok('billing/plans/send', { auth, familyId: kid.familyId });
  const cur = id => h.rows('select * from planLines where id = ?', id)[0];
  n = h.mails().length;
  await h.ok('family/plans/decide', { consenterName: '架空 保護者', auth: parent, id: a.id, version: cur(a.id).version, approvedCount: 3 });
  m = toParent(n);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /受講計画書の控え/);
  assert.match(m[0].body, /受講計画書（数学・11\/1〜11\/30）を承認いただきました。ありがとうございます。\n\n承認：10月20日・保護者ページ・架空 保護者\n\n内容：\n・数学　3回（1回90分・4,500円）\n予定の合計：13,500円（税込）/);
  n = h.mails().length;
  await h.ok('family/plans/decide', { consenterName: '架空 保護者', auth: parent, id: b.id, version: cur(b.id).version, approvedCount: 0 });
  assert.equal(toParent(n).length, 0, '見送りは控えを送らない');
  n = h.mails().length;
  await h.ok('billing/plans/consent', { auth, id: d.id, version: cur(d.id).version, consenterName: '架空 保護者', consentedAt: '2026-10-19T21:00:00+09:00', via: '電話' });
  m = toParent(n);
  assert.equal(m.length, 1, '教室が記録した承諾も控えを送る');
  assert.match(m[0].body, /国語・11\/1〜11\/30）を承認いただきました。ありがとうございます。\n\n承認：10月19日・電話・架空 保護者\n\n内容：\n・国語　4回/);
});

// 月の計画をまとめて承認すると、控えは 1 通・代表への知らせも 1 通（2026-12-01 本人「メールが各教科ごとに届いていました…かなり煩雑じゃないですか」）
test('approving the month at once mails one copy for all the approved subjects and one notice to the owner', async () => {
  const { h, auth, kid, parent, toParent } = await world();
  const c1 = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-11' })).condition;
  await h.ok('admin/conditions/record', { auth, id: c1.id, consenterName: '架空 保護者', consentedAt: '2026-10-19T20:00:00+09:00', via: 'LINE' });
  const line = async subject => (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject, kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 4, minutes: 90, fee: 4500 })).line;
  const a = await line('数学'), b = await line('英語'), d = await line('国語');
  await h.ok('billing/plans/send', { auth, familyId: kid.familyId });
  const cur = id => h.rows('select * from planLines where id = ?', id)[0];
  // 1 行でも通らなければ、どれも書かない
  const bad = await h.call('family/plans/decideMany', { consenterName: '架空 保護者', auth: parent, items: [{ id: a.id, version: cur(a.id).version, approvedCount: 4 }, { id: b.id, version: cur(b.id).version, approvedCount: 9 }] });
  assert.equal(bad.error.code, 'badCount');
  assert.equal(cur(a.id).status, 'proposed', '途中まで承認しない');
  const n = h.mails().length;
  const r = await h.ok('family/plans/decideMany', { consenterName: '架空 保護者', auth: parent, items: [a, b, d].map((l, i) => ({ id: l.id, version: cur(l.id).version, approvedCount: [4, 3, 0][i] })) });
  assert.deepEqual(r.lines.map(l => l.status), ['approved', 'approved', 'declined']);
  const m = toParent(n);
  assert.equal(m.length, 1, '控えは 1 通');
  assert.match(m[0].body, /受講計画書（11\/1〜11\/30）を承認いただきました。ありがとうございます。\n\n承認：10月20日・保護者ページ・架空 保護者\n\n内容：\n・数学　4回（1回90分・4,500円）\n・英語　3回（1回90分・4,500円）\n予定の合計：31,500円（税込）/);
  const staff = h.mails().slice(n).filter(x => /【計画の/.test(x.subject));
  assert.equal(staff.length, 1, '代表への知らせも 1 通');
  assert.match(staff[0].subject, /【計画の承認・見送り】架空 一郎さん/);
});

// 書面そのものを付ける（2026-10-29 本人「その形で進めましょう」）。記録には書面の id だけ、送るときに中身を Apps Script に渡す
test('the copy mail carries the agreed document; the relay receives its content; the wording says attached only after the switch', async () => {
  const { h, auth, kid, parent, toParent } = await world();
  const c1 = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-11' })).condition;
  let n = h.mails().length;
  await h.ok('family/conditions/agree', { consenterName: '架空 保護者', auth: parent, id: c1.id, agree: true });
  let m = toParent(n)[0];
  const doc = h.rows("select id, name from files where refType = 'condition' and refId = ? and status = 'ready' order by createdAt desc, rowid desc", c1.id)[0];
  assert.deepEqual(m.attachFiles, [doc.id], '同意した版の書面を付ける');
  assert.doesNotMatch(m.body, /添付しています/, '入れ替えを確かめるまでは「添付」と書かない');
  const row = h.rows("select id, payload from effects where kind = 'mail' order by id desc")[0];
  assert.doesNotMatch(row.payload, /base64/, '記録には中身を残さない');
  // 送るときに中身を読んで渡す（手元のテストは切り替え前の扱いなので held を外して送る）
  const { deliverEffects } = await import('../cf/v2/effects.mjs');
  h.db2._sqlite.prepare("update effects set status = 'pending', deliveryState = '', error = '' where id = ?").run(row.id);
  let sent = null;
  await deliverEffects({ ...h.env, GAS_URL: 'https://example.invalid/relay', SYNC_KEY: 'synthetic-only' }, h.db2, [{ id: row.id, item: { ...JSON.parse(row.payload), held: false } }], async (_u, init) => { const items = JSON.parse(init.body).items; sent = items[0]; return { ok: true, status: 200, json: async () => ({ ok: true, results: [{ id: items[0].deliveryId, status: 'sent' }] }) }; }, h.clock);
  assert.equal(sent.attachFiles, undefined);
  assert.equal(sent.attachments.length, 1);
  assert.equal(sent.attachments[0].name, doc.name);
  assert.match(sent.attachments[0].mimeType, /^text\/html/);
  assert.match(Buffer.from(sent.attachments[0].base64, 'base64').toString('utf8'), /個別受講条件書/);
  // 入れ替えを確かめたら「添付しています」。受講計画書は承認した版の書面を作って付ける
  h.db2._sqlite.prepare("insert into settings (key, value, updatedAt) values ('mailAttachments', 'on', '2026-10-29T00:00:00Z')").run();
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 4, minutes: 90, fee: 4500 })).line;
  await h.ok('billing/plans/send', { auth, familyId: kid.familyId });
  const cur = h.rows('select * from planLines where id = ?', line.id)[0];
  n = h.mails().length;
  await h.ok('family/plans/decide', { consenterName: '架空 保護者', auth: parent, id: line.id, version: cur.version, approvedCount: 4 });
  m = toParent(n)[0];
  assert.match(m.body, /承認した書面の控えを、このメールに添付しています/);
  const pf = h.rows("select id, name, refId from files where refType = 'plan' order by createdAt desc")[0];
  assert.deepEqual([m.attachFiles, pf.refId], [[pf.id], line.id + ':' + h.rows('select version from planLines where id = ?', line.id)[0].version]);
  assert.match(pf.name, /^受講計画書_2026-11_架空 一郎_数学\.html$/);
});

// 一緒に承諾をもらった行は 1 つの書面・1 通の控え（2026-11-06 本人）。提案した日は、提示日が承認日より後にならないよう、実際の日で残す
test('lines agreed together become one document and one copy mail with the total, and keep the real proposal date', async () => {
  const { h, kid, toParent } = await world();
  h.clock = Date.parse('2026-10-27T09:00:00+09:00'); // 今の様式の書面になる時期
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  const save = async (subject, kind, count, fee) => (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject, kind, startDate: '2026-11-01', endDate: '2026-11-30', count, minutes: 90, fee })).line;
  const a = await save('英語', '通常', 17, 4500), b = await save('数学', '通常', 5, 4500), d = await save('数学', '演習', 6, 2500);
  const ref = l => ({ id: l.id, version: h.rows('select version from planLines where id = ?', l.id)[0].version });
  const n = h.mails().length;
  const body = { auth, lines: [a, b, d].map(ref), consenterName: '架空 保護者', consentedAt: '2026-10-19T23:59:00+09:00', via: 'LINE', proposedAt: '2026-10-17' };
  const r = await h.ok('billing/plans/consentGroup', body);
  assert.equal(r.lines.length, 3);
  assert.ok(r.lines.every(l => l.status === 'approved'));
  const m = toParent(n);
  assert.equal(m.length, 1, '控えは 1 通');
  assert.match(m[0].body, /受講計画書（11\/1〜11\/30）を承認いただきました。ありがとうございます。\n\n承認：10月19日・LINE・架空 保護者\n\n内容：\n・英語　17回（1回90分・4,500円）\n・数学　5回（1回90分・4,500円）\n・数学（演習）　6回（1回90分・2,500円）\n予定の合計：114,000円（税込）/);
  assert.equal(m[0].attachFiles.length, 1, '書面も 1 つ');
  const file = h.rows("select name from files where id = ?", m[0].attachFiles[0])[0];
  assert.doesNotMatch(file.name, /数学|英語/);
  const rows = h.rows('select proposedAt, approvalNote from planLines where id = ?', a.id)[0];
  assert.equal(rows.proposedAt, '2026-10-17');
  assert.equal(rows.approvalNote, '');
  const doc = await h.ok('billing/plans/document', { auth, refs: [a, b, d].map(ref) });
  assert.match(doc.html, /提示日 2026年10月17日<br>承認日 2026年10月19日/);
  assert.match(doc.html, /114,000円/);
  assert.doesNotMatch(doc.html, /承認のメモ/);
});

test('a group is all or nothing, and only joins one student and one period', async () => {
  const { h, auth, kid, toParent } = await world();
  const save = async (subject, startDate, endDate) => (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject, kind: '通常', startDate, endDate, count: 4, minutes: 90, fee: 4500 })).line;
  const a = await save('英語', '2026-11-01', '2026-11-30'), b = await save('数学', '2026-11-01', '2026-11-30'), d = await save('国語', '2026-12-01', '2026-12-31');
  const ref = l => ({ id: l.id, version: h.rows('select version from planLines where id = ?', l.id)[0].version });
  const base = { auth, consenterName: '架空 保護者', consentedAt: '2026-10-19T23:59:00+09:00', via: 'LINE' };
  const n = h.mails().length;
  assert.equal((await h.call('billing/plans/consentGroup', { ...base, lines: [ref(a), ref(d)] })).error.code, 'mixedLines');
  assert.equal((await h.call('billing/plans/consentGroup', { ...base, lines: [ref(a)] })).error.code, 'badLines');
  assert.equal((await h.call('billing/plans/consentGroup', { ...base, lines: [ref(a), ref(b)], proposedAt: '2026-10-20' })).error.code, 'badProposed');
  assert.equal((await h.call('billing/plans/consentGroup', { ...base, lines: [ref(a), { id: b.id, version: 99 }] })).ok, false);
  assert.equal(h.rows("select count(*) n from planLines where id in (?, ?) and status = 'approved'", a.id, b.id)[0].n, 0, 'どの行も書かない');
  assert.equal(toParent(n).length, 0, '控えも送らない');
});
