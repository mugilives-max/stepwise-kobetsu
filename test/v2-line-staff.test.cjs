'use strict';
// 講師と公式 LINE のつなぎ・給与のお知らせ（docs/LINE.md 13 章、0064_line_staff.sql）。人・宛先・LINE の ID はすべて架空。LINE の API は差し替える
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + '+09:00');
const SECRET = 's'.repeat(32), W = 'w'.repeat(40), M = '2026-09';

async function world() {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test', LINE_FAMILY_OPEN: '1', V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all' });
  const pushes = [];
  globalThis.fetch = async (url, init = {}) => {
    if (/message\/(push|multicast)/.test(url)) { const b = JSON.parse(init.body); pushes.push({ to: b.to, text: b.messages[0].text }); }
    return new Response(JSON.stringify(String(url).includes('/profile/') ? { displayName: '架空 先生' } : {}));
  };
  const hook = async events => {
    const raw = JSON.stringify({ destination: 'U0', events });
    return (await h.raw('POST', 'line/webhook', Buffer.from(raw), { 'x-line-signature': crypto.createHmac('sha256', SECRET).update(raw).digest('base64'), 'content-type': 'application/json' })).json();
  };
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid'), t = (await h.ok('staff/me', { auth: tAuth })).me;
  await h.ok('payroll/rates/save', { auth, staffId: t.id, startsOn: M, lessonHourly: 1500, meetingHourly: 1500 });
  h.clock = at('2026-09-01T09:00:00');
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-09-12', start: '12:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', staffId: t.id, force: true });
  const l = h.rows('select * from lessons')[0];
  await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
  h.clock = at('2026-10-02T12:00:00');
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  await hook([{ type: 'follow', replyToken: 'r', source: { type: 'user', userId: 'UT' } }]);
  const contact = () => ({ ...h.rows("select * from lineContacts where lineId = 'UT'")[0] });
  const link = () => h.ok('admin/line/staff/link', { auth, staffId: t.id, contactId: contact().id });
  const payMails = () => h.mails().filter(m => /給与明細/.test(m.subject || ''));
  pushes.length = 0;
  return { h, auth, tAuth, t, fam, hook, contact, link, pushes, payMails };
}

test('つなぐのは代表だけ。つなぐと 1 通知らせ、家族の一覧には出ない', async () => {
  const { h, auth, tAuth, t, fam, contact, link, pushes } = await world();
  const mgr = await h.staffWith(auth, ['manager', 'sysadmin'], 'manager@example.invalid');
  for (const a of [tAuth, mgr]) for (const r of ['admin/line/staff', 'admin/line/staff/link', 'admin/line/staff/unlink'])
    assert.equal((await h.call(r, { auth: a, staffId: t.id, contactId: contact().id, id: contact().id })).ok, false, r);
  assert.equal(contact().status, 'pending');
  assert.equal((await h.call('admin/line/staff/link', { auth, staffId: 'st_none', contactId: contact().id })).error.code, 'notFound');
  assert.equal((await link()).notified, true);
  assert.deepEqual(pushes.map(p => p.to), ['UT']);
  assert.match(pushes[0].text, /給与のお知らせを受け取れるようになりました/);
  assert.deepEqual((await h.ok('admin/line/staff', { auth })).contacts.map(c => [c.displayName, c.staffId]), [['架空 先生', t.id]]);
  assert.equal((await h.ok('admin/line/list', { auth })).contacts.length, 0);
  assert.equal((await h.call('admin/line/link', { auth, familyId: fam.id, contactId: contact().id })).error.code, 'badStatus');
  assert.equal((await h.call('admin/line/unlink', { auth, id: contact().id })).ok, false, '家族の道では外せない');
  assert.equal((await h.call('admin/line/staff/link', { auth, staffId: t.id, contactId: contact().id })).error.code, 'already');
});

test('給与を確定すると、メールと LINE に同じ知らせが 1 通ずつ。下見（会話の AI）と画面に届け先が出る', async () => {
  const { h, auth, t, link, pushes, payMails } = await world();
  const w = body => h.ok('mcp/payroll/confirm', { serviceWriteKey: W, staffId: t.id, month: M, ...body });
  const before = await w({ dryRun: true });
  assert.equal(before.line, null);
  await link(); pushes.length = 0;
  assert.equal((await h.call('mcp/payroll/confirm', { serviceWriteKey: W, staffId: t.id, month: M, requestId: 'req-line-0001', confirm: before.confirm })).error.code, 'needConfirm', '届け先が変わったら、見せ直す');
  const d = await w({ dryRun: true });
  assert.equal(d.line.to, 'LINE（架空 先生）'); assert.match(d.note, /LINE（架空 先生）/);
  assert.equal((await h.ok('payroll/staff', { auth, staffId: t.id, month: M })).notifyLine, 'LINE（架空 先生）');
  assert.equal(pushes.length, 0, '下見では送らない');
  await w({ requestId: 'req-line-0002', confirm: d.confirm });
  assert.equal(payMails().length, 1);
  assert.deepEqual(pushes, [{ to: 'UT', text: d.line.text }], '見せた文がそのまま届く');
  assert.match(pushes[0].text, /^【ステップワイズ】9月分の給与明細\n/);
  const sent = (await h.ok('admin/notices/sent', { auth, from: '2026-10-01', to: '2026-10-02', includeStaff: true })).notices.filter(n => n.channel === 'line' && n.type === 'payroll');
  assert.deepEqual(sent.map(n => [n.audience, n.toName, n.result]), [['staff', t.name, 'sent']]);
  // 給与の額は、教室管理者も見る LINE の連絡の画面に出さない
  assert.doesNotMatch(JSON.stringify(await h.ok('admin/line/messages', { auth })), /差引支給額/);
});

test('つながっていない・外した・ブロックした・停止した講師にはメールだけ', async () => {
  for (const how of ['none', 'unlink', 'block', 'stop']) {
    const { h, auth, t, hook, contact, link, pushes, payMails } = await world();
    if (how !== 'none') await link();
    if (how === 'unlink') await h.ok('admin/line/staff/unlink', { auth, id: contact().id });
    if (how === 'block') await hook([{ type: 'unfollow', source: { type: 'user', userId: 'UT' } }]);
    if (how === 'stop') h.db2._sqlite.prepare("update staff set status = 'stopped' where id = ?").run(t.id);
    pushes.length = 0;
    await h.ok('payroll/confirm', { auth, staffId: t.id, month: M });
    assert.deepEqual([payMails().length, pushes.length], [1, 0], how);
    if (how === 'block') await hook([{ type: 'follow', replyToken: 'r2', source: { type: 'user', userId: 'UT' } }]);
    if (how === 'unlink' || how === 'block') { assert.deepEqual([contact().status, contact().staffId], ['pending', '']); await link(); }
  }
});

test('送る前に明細が取り消されたら LINE は送らない。講師の LINE は家族の番号ではつながらない', async () => {
  const { h, auth, t, fam, hook, contact, link } = await world();
  await link();
  const { payroll } = await h.ok('payroll/confirm', { auth, staffId: t.id, month: M });
  const { currentNotice } = await import('../cf/v2/notice-policy.mjs');
  const item = JSON.parse(h.rows("select payload from effects where kind = 'line' order by id desc limit 1")[0].payload);
  assert.equal(await currentNotice(h.db2, item, h.clock), true);
  assert.equal(await currentNotice(h.db2, { ...item, staffId: 'st_other' }, h.clock), false);
  await h.ok('payroll/void', { auth, id: payroll.id, version: payroll.version, reason: '時給の入力の誤り' });
  assert.equal(await currentNotice(h.db2, item, h.clock), false);
  h.db2._sqlite.prepare("insert into lineLinkCodes (code, familyId, expiresAt, createdAt) values ('123456', ?, '2099-01-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')").run(fam.id);
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r3', source: { type: 'user', userId: 'UT' }, message: { type: 'text', id: 'm1', text: '123456' } }])).handled, ['badCode']);
  assert.deepEqual([contact().staffId, contact().familyId], [t.id, '']);
  await hook([{ type: 'message', replyToken: 'r4', source: { type: 'user', userId: 'UT' }, message: { type: 'text', id: 'm2', text: '了解です' } }]);
  const box = await h.ok('admin/line/messages', { auth });
  assert.deepEqual([box.open[0].who, box.threads[0].who, box.threads[0].name], ['staff', 'staff', t.name]);
});

// run() は先に画面を描き直すので、つなぐ相手はその前に読む（2026-12-25。選んだ人でなく一覧の先頭の人になっていた）
test('つなぐ相手は、描き直す前に選んだ値を使う', () => {
  const read = f => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8'), app = read('staff/app.js');
  assert.ok(app.indexOf("b.dataset.pick = ") > 0 && app.indexOf("b.dataset.pick = ") < app.indexOf('await testsClick(ctx, a, b)'));
  assert.match(app, /x\.id === b\.dataset\.pick/);
  assert.match(read('staff/families.js'), /x\.id === b\.dataset\.pick/);
});

const codeIn = body => (String(body).match(/合言葉：([0-9A-Z]{4}-[0-9A-Z]{4})/) || [])[1];
const msg = (userId, text, id) => ({ type: 'message', replyToken: 'rr' + id, source: { type: 'user', userId }, message: { type: 'text', id, text } });

test('合言葉：案内のメール → トークに送るとつながる。代表だけが送れ、控えでは伏せ、2 回目・古い合言葉・期限切れは通らない', async () => {
  const { h, auth, tAuth, t, fam, hook, contact } = await world();
  const guide = async () => { await h.ok('admin/line/staff/invite', { auth, staffId: t.id, email: t.email }); return h.mails().filter(m => /連携のご案内/.test(m.subject)).at(-1); };
  const mgr = await h.staffWith(auth, ['manager', 'sysadmin'], 'manager@example.invalid');
  for (const a of [tAuth, mgr]) assert.equal((await h.call('admin/line/staff/invite', { auth: a, staffId: t.id, email: t.email })).ok, false);
  assert.equal((await h.call('admin/line/staff/invite', { auth, staffId: t.id, email: 'old@example.invalid' })).error.code, 'conflict');
  const old = codeIn((await guide()).body), mail = await guide(), code = codeIn(mail.body);
  assert.equal(mail.to, 'teacher@example.invalid');
  const { currentNotice } = await import('../cf/v2/notice-policy.mjs');
  const guides = h.mails().filter(m => /連携のご案内/.test(m.subject));
  assert.deepEqual([await currentNotice(h.db2, guides[0], h.clock), await currentNotice(h.db2, guides[1], h.clock)], [false, true], '古い合言葉のメールは、送り直しでも送らない');
  assert.ok(code && code !== old); assert.match(mail.body, /line\.me\/R\/ti\/p\/%40000test/);
  // 教室管理者が見る控え・台帳・AI の道に合言葉が出ない
  h.db2._sqlite.prepare("update effects set status = 'sent' where kind = 'mail'").run();
  const shown = JSON.stringify([await h.ok('admin/effects/list', { auth: mgr }), h.rows('select * from lineStaffCodes'), await h.ok('admin/line/staff', { auth })]);
  for (const x of [old, code]) assert.ok(!shown.includes(x) && !shown.includes(x.replace('-', '')));
  assert.match(shown, /合言葉：…/);
  assert.deepEqual((await hook([msg('UT', old, 'a1')])).handled, ['badCode'], '出し直すと前の合言葉は使えない');
  // グループでは受け付けない
  assert.deepEqual((await hook([{ ...msg('UT', code, 'a2'), source: { type: 'group', groupId: 'G1', userId: 'UT' } }])).handled, ['skip']);
  const wide = '合言葉：' + code.toLowerCase().replace(/[0-9a-z]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0xFEE0));
  assert.deepEqual((await hook([msg('UT', wide, 'a3')])).handled, ['linkedStaff'], '全角・小文字でも通る');
  assert.deepEqual([contact().staffId, contact().familyId, contact().status], [t.id, '', 'linked']);
  assert.match(h.mails().at(-1).subject, /【LINE】講師の.*つながりました/);
  assert.deepEqual((await hook([msg('U9', code, 'a4')])).handled, ['badCode'], '1 回だけ');
  assert.equal(h.rows('select count(*) n from lineMessages')[0].n, 0, '合言葉は届いた文に残さない');
  assert.equal((await h.call('admin/line/staff/invite', { auth, staffId: t.id, email: t.email })).error.code, 'already');
  // 期限切れ・停止した講師・家族とつながった LINE
  await h.ok('admin/line/staff/unlink', { auth, id: contact().id });
  let c2 = codeIn((await guide()).body); h.clock += 7 * 86400e3 + 1;
  assert.deepEqual((await hook([msg('UT', c2, 'a5')])).handled, ['badCode']);
  c2 = codeIn((await guide()).body);
  h.db2._sqlite.prepare("update staff set status = 'stopped' where id = ?").run(t.id);
  assert.deepEqual((await hook([msg('UT', c2, 'a6')])).handled, ['badCode']);
  h.db2._sqlite.prepare("update staff set status = 'active' where id = ?").run(t.id);
  h.db2._sqlite.prepare("update lineContacts set status = 'linked', familyId = ? where lineId = 'UT'").run(fam.id);
  assert.deepEqual((await hook([msg('UT', c2, 'a7')])).handled, ['badCode']);
  assert.equal(contact().familyId, fam.id);
});

test('合言葉：招待メールにも入り、パスワードを決める前でもつながる。公式 LINE が使えないときは入れない。ふつうの文は合言葉と見なさない', async () => {
  const { h, auth, hook } = await world();
  const { staff } = await h.ok('admin/staff/invite', { auth, familyName: '架空', givenName: '次郎', email: 'jiro@example.invalid', roles: ['teacher'] });
  const mail = h.mails().at(-1), code = codeIn(mail.body);
  assert.match(mail.body, /#invite=/); assert.ok(code);
  assert.deepEqual((await hook([msg('U7', code, 'b1')])).handled, ['linkedStaff']);
  assert.equal(h.rows("select staffId from lineContacts where lineId = 'U7'")[0].staffId, staff.id);
  await h.ok('admin/staff/reinvite', { auth, id: staff.id });
  assert.equal(codeIn(h.mails().at(-1).body), undefined, 'もうつながっていれば入れない');
  await h.ok('staff/invite/accept', { token: h.linkFrom(h.mails().at(-1)), password: 'staff password 123' });
  delete h.env.LINE_CHANNEL_SECRET;
  await h.ok('admin/staff/invite', { auth, familyName: '架空', givenName: '三郎', email: 'saburo@example.invalid', roles: ['teacher'] });
  assert.equal(codeIn(h.mails().at(-1).body), undefined);
  const { staffCodeOf } = await import('../cf/v2/line-staff-code.mjs');
  for (const s of ['よろしくお願いします', '123456', '23456789', 'THANKYXU', 'リンク', '合言葉', '090-1234-5678', '']) assert.equal(staffCodeOf(s), '', s);
  assert.equal(staffCodeOf(' abcd 2345 '), 'ABCD2345');
});

test('合言葉：雇用の画面の招待メールにも入る', async () => {
  const { employmentWorld } = require('./helpers/employment-fixture.cjs'), { h, auth, staff } = await employmentWorld();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test' });
  await h.ok('employment/invite', { auth, staffId: staff.id, confirm: true });
  const m = h.mails().at(-1);
  assert.match(m.subject, /雇用契約の確認/); assert.match(m.body, /#invite=/); assert.ok(codeIn(m.body));
});
