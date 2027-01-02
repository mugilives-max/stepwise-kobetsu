'use strict';
// 塾の公式 LINE と家族の結びつけ（docs/LINE.md 段 1、cf/v2/line.mjs、0046_line.sql）。宛先・LINE の ID はすべて架空。LINE の API は差し替える（ネットワークなし）。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createV2 } = require('./helpers/v2-harness.cjs');

const SECRET = 's'.repeat(32);
async function world({ open = true } = {}) {
  const h = await createV2(); const auth = await h.owner();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test', LINE_FAMILY_OPEN: open ? '1' : '' });
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】青木さん', guardianFamilyName: '青木', guardianGivenName: '花子', email: 'aoki@example.invalid' })).family;
  await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '青木', givenName: '一郎', grade: '中3', baseRate30: 1500 });
  const fauth = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const sent = [];
  // 代表あての LINE の知らせ（友だち追加・つながった・ブロック）は、保護者へのメールの数に入れない（最後のテストで確かめる）
  const allMails = h.mails; h.allMails = allMails; h.mails = () => allMails().filter(m => !(m.audience === 'staff' && /【LINE】/.test(m.subject || '')));
  globalThis.fetch = async (url, init = {}) => {
    sent.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).includes('/profile/')) return new Response(JSON.stringify({ displayName: '青木 花子' }));
    if (String(url).includes('/summary')) return new Response(JSON.stringify({ groupName: '青木さんと塾' }));
    if (String(url).endsWith('/members/count')) return new Response(JSON.stringify({ count: 4 }));
    return new Response('{}');
  };
  const hook = async (events, sig) => {
    const raw = JSON.stringify({ destination: 'U0', events });
    const s = sig ?? crypto.createHmac('sha256', SECRET).update(raw).digest('base64');
    const res = await h.raw('POST', 'line/webhook', Buffer.from(raw), { 'x-line-signature': s, 'content-type': 'application/json' });
    return { status: res.status, ...(await res.json()) };
  };
  return { h, auth, fam, fauth, sent, hook };
}

test('webhook: wrong signature and missing secrets are refused; the verify ping (no events) is 200', async () => {
  const { h, hook } = await world();
  assert.equal((await hook([], 'bad')).status, 401);
  assert.equal((await hook([])).status, 200);
  delete h.env.LINE_CHANNEL_SECRET;
  assert.equal((await hook([])).status, 503);
});

test('linking: follow gets the greeting, a 6-digit code from the family page links the LINE user, wrong or old codes do not', async () => {
  const { h, auth, fauth, sent, hook } = await world();
  const page = await h.ok('family/line', { auth: fauth });
  assert.deepEqual([page.open, page.contacts.length, page.addUrl], [true, 0, 'https://line.me/R/ti/p/%40000test']);
  await hook([{ type: 'follow', replyToken: 'r1', source: { type: 'user', userId: 'U1' } }]);
  assert.equal(sent.filter(x => x.url.includes('/message/')).length, 0, '友だち追加には返さない（公式アカウントのあいさつメッセージが出る）。名前だけ読む');
  const { code } = await h.ok('family/line/code', { auth: fauth });
  assert.match(code, /^\d{6}$/);
  // 番号でない文には返事をしない（個別のトークの文は残す。段 4）
  const replies = () => sent.filter(x => x.url.includes('/message/')).length, before = replies();
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r2', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: 'よろしくお願いします' } }])).handled, ['stored']);
  assert.equal(replies(), before, '返事はしない（名前を読むだけ）');
  // 違う番号
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r3', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: '000000' === code ? '111111' : '000000' } }])).handled, ['badCode']);
  // 全角でも通る
  const wide = code.replace(/\d/g, d => String.fromCharCode(d.charCodeAt(0) + 0xFEE0));
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r4', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: wide } }])).handled, ['linked']);
  assert.match(sent.at(-1).body.messages[0].text, /受け取れるようになりました/);
  const linked = await h.ok('family/line', { auth: fauth });
  assert.deepEqual(linked.contacts.map(c => [c.kind, c.displayName, c.status]), [['user', '青木 花子', 'linked']]);
  // 使った番号はもう使えない
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r5', source: { type: 'user', userId: 'U2' }, message: { type: 'text', text: code } }])).handled, ['badCode']);
  // 期限切れ
  const c2 = (await h.ok('family/line/code', { auth: fauth })).code;
  h.clock += 31 * 60e3;
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r6', source: { type: 'user', userId: 'U2' }, message: { type: 'text', text: c2 } }])).handled, ['badCode']);
  // 代表の画面
  const list = await h.ok('admin/line/list', { auth });
  assert.deepEqual(list.contacts.filter(c => c.status === 'linked').map(c => [c.familyName, c.displayName]), [['青木 花子', '青木 花子']]);
  // ブロックされたら left、保護者が外せる
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U1' } }]);
  assert.equal((await h.ok('family/line', { auth: fauth })).contacts.length, 0);
});

test('groups: inviting the official account to the family group and sending the code links the group, not a person', async () => {
  const { h, fauth, hook } = await world();
  await hook([{ type: 'join', replyToken: 'g1', source: { type: 'group', groupId: 'C1', userId: 'U9' } }]);
  const { code } = await h.ok('family/line/code', { auth: fauth });
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'g2', source: { type: 'group', groupId: 'C1', userId: 'U9' }, message: { type: 'text', text: code } }])).handled, ['linked']);
  const page = await h.ok('family/line', { auth: fauth });
  assert.deepEqual(page.contacts.map(c => [c.kind, c.displayName]), [['group', '青木さんと塾']]);
  await h.ok('family/line/unlink', { auth: fauth, id: page.contacts[0].id });
  assert.equal((await h.ok('family/line', { auth: fauth })).contacts.length, 0);
});

test('closed: until LINE_FAMILY_OPEN, families do not see it (test families do), and no codes are issued', async () => {
  const { h, fam, fauth } = await world({ open: false });
  h.db2._sqlite.prepare('update families set testOnly = 0 where id = ?').run(fam.id);
  assert.equal((await h.ok('family/line', { auth: fauth })).open, false);
  assert.equal((await h.call('family/line/code', { auth: fauth })).error.code, 'lineClosed');
  h.db2._sqlite.prepare('update families set testOnly = 1 where id = ?').run(fam.id);
  assert.equal((await h.ok('family/line', { auth: fauth })).open, true, 'テスト用の家族には見せる（代表が試せる）');
  h.db2._sqlite.prepare('update families set testOnly = 0 where id = ?').run(fam.id);
  h.env.LINE_FAMILY_OPEN_IDS = 'fa_other, ' + fam.id;
  assert.equal((await h.ok('family/line', { auth: fauth })).open, true, '先に案内する家族には見せる');
  assert.match((await h.ok('family/line/code', { auth: fauth })).code, /^\d{6}$/);
  h.env.LINE_FAMILY_OPEN_IDS = 'fa_other';
  assert.equal((await h.ok('family/line', { auth: fauth })).open, false, 'ほかの家族の ID では開かない');
});

// 段 2（docs/LINE.md）：日程の確認のお願いは、LINE でつながった保護者に LINE で送り、メールは止める
test('stage 2: the schedule ask goes by LINE to linked parents (no mail), shows LINE in the owner confirm, and stops when unlinked', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const me = (await h.ok('staff/me', { auth })).me;
  const L = { auth, studentId: kid.id, start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'online', staffId: me.id, force: true };
  const mailsBefore = h.mails().length;
  // つながる前はメール
  await h.ok('schedule/lessons/create', { ...L, date: '2026-10-20', send: 'ask' });
  assert.equal(h.mails().length, mailsBefore + 1);
  assert.equal(sent.filter(x => x.url.includes('/message/')).length, 0);
  // つなぐ
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'r1', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  // 代表の画面の確認の一言に出す印
  const range = await h.ok('schedule/staff/range', { auth, from: '2026-10-01', to: '2026-10-31' });
  assert.equal(range.students.find(s => s.id === kid.id).notifyVia, 'LINE（青木 花子）');
  assert.equal((await h.ok('students/hub', { auth, studentId: kid.id })).student.notifyVia, 'LINE（青木 花子）');
  // 会話の AI のプレビュー
  await h.ok('schedule/lessons/create', { ...L, date: '2026-10-22', send: 'hold' });
  const held = h.rows("select id from lessons where studentId = ? and status = 'held'", kid.id).map(r => r.id);
  const pv = await h.ok('mcp/notices/preview', { auth, lessonIds: held, studentIds: [kid.id] });
  assert.deepEqual([pv.mails[0].to, pv.mails[0].via, pv.mails[0].willSend], ['LINE（青木 花子）', 'line', true]);
  // 確認をお願いする → LINE（push、再送の鍵つき）。メールは増えない
  await h.ok('schedule/lessons/create', { ...L, date: '2026-10-27', send: 'ask' });
  assert.equal(h.mails().length, mailsBefore + 1, 'メールは止める');
  const push = sent.filter(x => x.url.endsWith('/message/push'));
  assert.equal(push.length, 1);
  assert.equal(push[0].body.to, 'U1');
  assert.match(push[0].body.messages[0].text, /^【ステップワイズ】授業の日程の承認のお願い[\s\S]*#confirm/);
  const eff = h.rows("select status, deliveryState from effects where kind = 'line'");
  assert.deepEqual(eff.map(e => [e.status, e.deliveryState]), [['sent', 'sent']]);
  const asked = h.rows("select noticeState from lessons where studentId = ? and date = '2026-10-27'", kid.id)[0];
  assert.equal(asked.noticeState, 'sent');
  // 外したら、またメール
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U1' } }]);
  await h.ok('schedule/lessons/create', { ...L, date: '2026-10-29', send: 'ask' });
  assert.equal(h.mails().length, mailsBefore + 2);
  assert.equal(sent.filter(x => x.url.endsWith('/message/push')).length, 1);
});

test('stage 2: the LINE retry key is stable per delivery and shaped like a UUID', async () => {
  const { retryKey } = await import('../cf/v2/line-send.mjs');
  assert.equal(retryKey('delivery_a'), retryKey('delivery_a'));
  assert.notEqual(retryKey('delivery_a'), retryKey('delivery_b'));
  assert.match(retryKey('delivery_a'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

// 段 3（docs/LINE.md）：明日の授業の知らせ。グループがあればグループへ、家族ごとに見て押す。二度は送らない
test('stage 3: tomorrow reminder goes to the family group (preferred over the parent), once, after the owner checks it', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const me = (await h.ok('staff/me', { auth })).me;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-03', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'decide', force: true });
  // LINE なし
  let list = await h.ok('line/remind/list', { auth });
  assert.deepEqual([list.day, list.families.length, list.families[0].via], ['明日', 1, '']);
  assert.equal((await h.call('line/remind/send', { auth, familyId: fam.id, confirm: list.families[0].confirm })).error.code, 'noLine');
  // 保護者とグループの両方がつながる → グループへ
  for (const [src, tok] of [[{ type: 'user', userId: 'U1' }, 'a'], [{ type: 'group', groupId: 'C1', userId: 'U1' }, 'b']]) {
    const { code } = await h.ok('family/line/code', { auth: fauth });
    await hook([{ type: 'message', replyToken: tok, source: src, message: { type: 'text', text: code } }]);
  }
  const home = await h.ok('home/today', { auth });
  assert.equal(home.todo.find(x => x.key === 'remind').count, 1);
  // つないだだけのグループには送らない（保護者 1 人へ）。代表が「授業のお知らせも送る」にしたらグループへ
  assert.equal((await h.ok('line/remind/list', { auth })).families[0].via, 'user');
  await h.ok('admin/line/group/notice', { auth, contactId: h.rows("select id from lineContacts where kind = 'group'")[0].id, on: true });
  list = await h.ok('line/remind/list', { auth });
  const f = list.families[0];
  assert.deepEqual([f.via, f.to, f.sent], ['group', 'グループ LINE（青木さんと塾）', false]);
  assert.match(f.text, /^【ステップワイズ】明日（10\/3\(土\)）の授業のお知らせです。[\s\S]*青木 一郎さん\n・10\/3\(土\) 17:00〜18:00 数学/);
  assert.equal((await h.call('line/remind/send', { auth, familyId: fam.id, confirm: 'x'.repeat(32) })).error.code, 'stale');
  const before = sent.length;
  const r = await h.ok('line/remind/send', { auth, familyId: fam.id, confirm: f.confirm });
  assert.equal(r.to, 'グループ LINE（青木さんと塾）');
  const push = sent.slice(before).filter(x => x.url.endsWith('/message/push'));
  assert.deepEqual(push.map(x => x.body.to), ['C1']);
  assert.equal(h.rows("select status from effects where id = ?", r.effectId)[0].status, 'sent');
  list = await h.ok('line/remind/list', { auth });
  assert.equal(list.families[0].sent, true);
  assert.equal((await h.call('line/remind/send', { auth, familyId: fam.id, confirm: list.families[0].confirm })).error.code, 'already');
  assert.equal((await h.ok('home/today', { auth })).todo.some(x => x.key === 'remind'), false);
  // 明後日の授業は送れない
  assert.equal((await h.call('line/remind/list', { auth, date: '2026-10-04' })).error.code, 'badDate');
});

// 当日の朝の自動の知らせ（2026-12-02 本人「授業がある日のリマインド」→ 当日の朝・毎朝自動で）。グループ LINE がつながった家族だけ、朝の定時で 1 回
test('morning: on a lesson day the morning job sends that day\'s notice to a linked family group once; parent-only families are left to the owner', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const me = (await h.ok('staff/me', { auth })).me;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-03', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'decide', force: true });
  const { runV2Scheduled } = await import('../cf/v2/index.mjs');
  const morning = Date.parse('2026-10-03T08:10:00+09:00');
  // 保護者 1 人だけ → 自動では送らない
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  let before = sent.length;
  let r = await runV2Scheduled(h.env, morning);
  assert.deepEqual(r.lineRemind, []);
  assert.equal(sent.slice(before).filter(x => x.url.endsWith('/message/push')).length, 0);
  // グループがつながる → その日の朝に 1 回
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'b', source: { type: 'group', groupId: 'C1', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  // つないだだけでは自動で送らない。代表が「授業のお知らせも送る」にした家族だけ
  before = sent.length;
  assert.deepEqual((await runV2Scheduled(h.env, morning)).lineRemind, []);
  assert.equal(sent.slice(before).filter(x => x.url.endsWith('/message/push')).length, 0);
  await h.ok('admin/line/group/notice', { auth, contactId: h.rows("select id from lineContacts where kind = 'group'")[0].id, on: true });
  before = sent.length;
  r = await runV2Scheduled(h.env, morning);
  assert.deepEqual(r.lineRemind.map(x => x.sent), [true]);
  const push = sent.slice(before).filter(x => x.url.endsWith('/message/push'));
  assert.deepEqual(push.map(x => x.body.to), ['C1']);
  assert.match(push[0].body.messages[0].text, /^【ステップワイズ】今日（10\/3\(土\)）の授業のお知らせです。[\s\S]*青木 一郎さん\n・10\/3\(土\) 17:00〜18:00 数学/);
  before = sent.length;
  r = await runV2Scheduled(h.env, morning + 60e3);
  assert.deepEqual(r.lineRemind, [], '二度は送らない');
  assert.equal(sent.slice(before).filter(x => x.url.endsWith('/message/push')).length, 0);
});

test('stage 3: invoice notices go by LINE to the linked parent only (not to the group); schedule-unrelated notices stay mail', async () => {
  const { h, auth, fam, fauth, hook } = await world();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  for (const [src, tok] of [[{ type: 'user', userId: 'U1' }, 'a'], [{ type: 'group', groupId: 'C1', userId: 'U1' }, 'b']]) {
    const { code } = await h.ok('family/line/code', { auth: fauth });
    await hook([{ type: 'message', replyToken: tok, source: src, message: { type: 'text', text: code } }]);
  }
  const { familyNotice } = await import('../cf/v2/schedule.mjs');
  const c = { db: h.db2, env: h.env, effects: [], now: h.clock };
  await familyNotice(c, kid.id, '9月分の授業料のお知らせ', '合計 8,000円', 'money', { type: 'invoice', targets: [{ id: 'inv1' }] });
  await familyNotice(c, kid.id, '個別受講条件書の控え', '控えです', 'contracts', null);
  assert.deepEqual(c.effects.map(e => [e.kind, e.kind === 'line' ? e.to.join() : '']), [['line', 'U1'], ['mail', '']]);
  assert.match(c.effects[0].text, /^【ステップワイズ】9月分の授業料のお知らせ\n\n合計 8,000円\n\n▼ 確認する\n[\s\S]*#money$/);
  // 事務の連絡を公式 LINE に寄せる（2026-11-29）: 日程の変更・キャンセル・計画書・条件書・特別単価・キャンセル料・請求の取消しも LINE。控えは LINE とメールの両方
  const d = { db: h.db2, env: h.env, effects: [], now: h.clock };
  for (const type of ['lesson', 'plan', 'condition', 'special', 'fee', 'invoiceVoid']) await familyNotice(d, kid.id, type, '本文', 'money', { type, targets: [{ id: 'x' }] });
  assert.deepEqual(d.effects.map(e => e.kind), ['line', 'line', 'line', 'line', 'line', 'line']);
  const { copyMail } = await import('../cf/v2/consent-evidence.mjs');
  const m = await copyMail(h.db2, '');
  d.effects = [];
  await familyNotice(d, kid.id, '個別受講条件書の控え', '控えです', 'contracts', null, m.extra);
  assert.deepEqual(d.effects.map(e => [e.kind, e.notice]), [['line', null], ['mail', null]]);
  assert.equal('alsoLine' in d.effects[1], false, 'メールの控えに印を持ち込まない');
  // 代表の確認の一言に出す届け先
  assert.equal((await h.ok('admin/line/via', { auth, kind: 'student', id: kid.id })).notifyVia, 'LINE（青木 花子）');
  assert.equal((await h.ok('admin/families/get', { auth, id: fam.id })).family.notifyVia, 'LINE（青木 花子）');
});

// 段 4（docs/LINE.md）：個別のトークの文だけ残し、AI が下書き、代表が見て送る。グループの会話は残さない
test('stage 4: one-to-one messages are kept (group talk is not), the AI drafts, and the owner sends the reply', async () => {
  const { h, auth, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const msg = (src, text, id) => ({ type: 'message', replyToken: 'r' + id, timestamp: h.clock, source: src, message: { type: 'text', id, text } });
  // まだ結びついていない方（体験の相談）
  assert.deepEqual((await hook([msg({ type: 'user', userId: 'U1' }, '体験授業について聞きたいです', 'm1')])).handled, ['stored']);
  // 同じ知らせが二度届いても 1 行
  await hook([msg({ type: 'user', userId: 'U1' }, '体験授業について聞きたいです', 'm1')]);
  // グループの会話は残さない
  assert.deepEqual((await hook([msg({ type: 'group', groupId: 'C1', userId: 'U9' }, '明日よろしくね', 'm2')])).handled, ['skip']);
  // スタンプも「届いた」ことは残す
  await hook([{ type: 'message', replyToken: 'r3', timestamp: h.clock, source: { type: 'user', userId: 'U1' }, message: { type: 'sticker', id: 'm3' } }]);
  let list = await h.ok('admin/line/messages', { auth });
  assert.deepEqual(list.open.map(m => [m.from, m.who, m.text]), [['青木 花子', 'inquiry', '体験授業について聞きたいです'], ['青木 花子', 'inquiry', '［スタンプ］']]);
  assert.equal(h.rows('select count(*) n from lineMessages')[0].n, 2);
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox').count, 2);
  { const unread = (await h.ok('admin/line/messages', { auth })).threads.reduce((n, t) => n + t.unread, 0); assert.equal(unread, 2); assert.equal((await h.ok('home/today', { auth })).line, unread, 'メニューの LINE の丸は、一覧の赤い数の合計と同じ'); }
  // 結びついたあとの文は家族つき
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([msg({ type: 'user', userId: 'U1' }, code, 'm4')]);
  await hook([msg({ type: 'user', userId: 'U1' }, '明日は 10 分遅れます', 'm5')]);
  list = await h.ok('admin/line/messages', { auth });
  const last = list.open.at(-1);
  assert.deepEqual([list.open.length, last.who, last.family], [3, 'family', '青木 花子']);
  // 会話の AI が下書き（送らない）
  const pushes = () => sent.filter(x => x.url.endsWith('/message/push')).length;
  const p0 = pushes();
  await h.ok('mcp/line/messages/draft', { auth, id: last.id, draft: '承知しました。お気をつけてお越しください。' });
  assert.equal(pushes(), p0);
  list = await h.ok('admin/line/messages', { auth });
  assert.deepEqual([list.open.at(-1).status, list.open.at(-1).draft], ['drafted', '承知しました。お気をつけてお越しください。']);
  // 代表が送る：確認値が古いと止まる。送ると同じ人の前の文も済む
  assert.equal((await h.call('admin/line/messages/reply', { auth, id: last.id, text: 'x', confirm: 'old' })).error.code, 'stale');
  const r = await h.ok('admin/line/messages/reply', { auth, id: last.id, text: '承知しました。お気をつけてお越しください。', confirm: list.open.at(-1).confirm });
  assert.equal(pushes(), p0 + 1);
  assert.deepEqual(sent.filter(x => x.url.endsWith('/message/push')).at(-1).body, { to: 'U1', messages: [{ type: 'text', text: '承知しました。お気をつけてお越しください。' }] });
  assert.equal(h.rows('select status from effects where id = ?', r.effectId)[0].status, 'sent');
  list = await h.ok('admin/line/messages', { auth });
  assert.equal(list.open.length, 0);
  assert.equal(list.recent[0].replyText, '承知しました。お気をつけてお越しください。');
  assert.equal((await h.call('admin/line/messages/reply', { auth, id: last.id, text: 'もう一度', confirm: list.recent[0].confirm })).error.code, 'already');
  // チャットで返したものは「済み」
  await hook([msg({ type: 'user', userId: 'U1' }, 'ありがとうございます', 'm6')]);
  const m6 = (await h.ok('admin/line/messages', { auth })).open[0];
  await h.ok('admin/line/messages/done', { auth, id: m6.id });
  assert.equal((await h.ok('admin/line/messages', { auth })).open.length, 0);
  assert.equal(pushes(), p0 + 1);
});

// 10 章（docs/LINE.md）：面談も前日の知らせに入る（名前は出さない）。入金確認は LINE だけ（つながっていなければ何も送らない）
test('meetings join the tomorrow notice without their internal title; a cancelled meeting is not sent', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const me = (await h.ok('staff/me', { auth })).me;
  const mt = await h.ok('schedule/meetings/create', { auth, familyId: fam.id, date: '2026-10-03', start: '17:00', minutes: 30, title: '面談（志望校・中のメモ）', staffId: me.id });
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  let f = (await h.ok('line/remind/list', { auth })).families[0];
  assert.deepEqual([f.meetingCount, f.lessonCount, f.via], [1, 0, 'user']);
  assert.match(f.text, /^【ステップワイズ】明日（10\/3\(土\)）の面談のお知らせです。\n\n面談\n・10\/3\(土\) 17:00〜17:30\n\nご都合が悪くなったときは/);
  assert.doesNotMatch(f.text, /志望校/, '面談の名前（塾の中のメモ）は出さない');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'remind').count, 1);
  // 同じ日に授業もあれば 1 通にまとめる
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-03', start: '15:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'decide', force: true });
  f = (await h.ok('line/remind/list', { auth })).families[0];
  assert.match(f.text, /授業と面談のお知らせです。[\s\S]*数学[\s\S]*\n\n面談\n・10\/3\(土\) 17:00〜17:30\n\nお休み・遅れるときは/);
  const before = sent.length;
  const r = await h.ok('line/remind/send', { auth, familyId: fam.id, confirm: f.confirm });
  assert.equal(sent.slice(before).filter(x => x.url.endsWith('/message/push')).length, 1);
  assert.equal(h.rows('select status from effects where id = ?', r.effectId)[0].status, 'sent');
  assert.equal(h.rows('select count(*) n from lineReminds where lessonId = ?', mt.id)[0].n, 1);
  assert.equal((await h.ok('line/remind/list', { auth })).families[0].sent, true);
  // 送る直前に面談が取り消されていたら送らない
  const { currentNotice } = await import('../cf/v2/notice-policy.mjs');
  const item = { kind: 'line', to: ['U1'], familyId: fam.id, audience: 'family', notice: { type: 'remind', targets: [{ id: mt.id, version: 1, meeting: true }] } };
  assert.equal(await currentNotice(h.db2, item, h.clock), true);
  h.db2._sqlite.prepare("update meetings set status = 'cancelled' where id = ?").run(mt.id);
  assert.equal(await currentNotice(h.db2, item, h.clock), false);
});

test('recording a payment sends the receipt notice by LINE only to linked parents, never by mail', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  h.db2._sqlite.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, createdAt, updatedAt) values ('inv_t1', ?, '2026-09', 'confirmed', 8000, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')").run(fam.id);
  const ver = () => h.rows('select version from invoices where id = ?', 'inv_t1')[0].version;
  const mails = h.mails().length, pushes = () => sent.filter(x => x.url.endsWith('/message/push')).length, p0 = pushes();
  await h.ok('billing/paid', { auth, id: 'inv_t1', version: ver(), paidOn: '2026-10-02' });
  assert.deepEqual([h.mails().length, pushes()], [mails, p0], 'LINE がつながっていなければ何も送らない（メールは増やさない）');
  await h.ok('billing/paid', { auth, id: 'inv_t1', version: ver(), undo: true, reason: '試し' });
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  assert.equal((await h.ok('admin/line/via', { auth, kind: 'invoice', id: 'inv_t1' })).notifyVia, 'LINE（青木 花子）');
  const p1 = pushes();
  await h.ok('billing/paid', { auth, id: 'inv_t1', version: ver(), paidOn: '2026-10-02' });
  assert.equal(h.mails().length, mails);
  assert.equal(pushes(), p1 + 1);
  assert.match(sent.filter(x => x.url.endsWith('/message/push')).at(-1).body.messages[0].text, /^【ステップワイズ】入金確認のお知らせ\n\n9月分の授業料（8,000円）の入金を確認しました。[\s\S]*領収書は、保護者ページの「お支払い」から開けます/);
});

// 代表がつなぐ（2026-11-29 本人「保護者ページで番号を出すのは…保護者の手間」）：保護者は友だち追加するだけ。名前を見て契約者の画面からつなぐ
test('the owner links a followed LINE to a family by name; the parent only adds the friend', async () => {
  const { h, auth, fam, sent, hook } = await world({ open: false });
  h.db2._sqlite.prepare('update families set testOnly = 0 where id = ?').run(fam.id);
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  await hook([{ type: 'follow', replyToken: 'r1', source: { type: 'user', userId: 'U7' } }]);
  let list = await h.ok('admin/line/list', { auth });
  const c = list.contacts.find(x => x.status === 'pending');
  assert.deepEqual([c.kind, c.displayName, c.familyId], ['user', '青木 花子', ''], '友だち追加のときに名前を読んでおく');
  assert.equal((await h.call('admin/line/link', { auth, contactId: c.id, familyId: 'fa_none' })).error.code, 'notFound');
  const before = sent.length;
  const r = await h.ok('admin/line/link', { auth, contactId: c.id, familyId: fam.id });
  assert.equal(r.notified, true);
  const push = sent.slice(before).filter(x => x.url.endsWith('/message/push'));
  assert.deepEqual(push.map(x => x.body.to), ['U7']);
  assert.match(push[0].body.messages[0].text, /受け取れるようになりました/);
  assert.equal((await h.ok('admin/line/via', { auth, familyId: fam.id })).notifyVia, 'LINE（青木 花子）');
  assert.equal((await h.call('admin/line/link', { auth, contactId: c.id, familyId: fam.id })).error.code, 'badStatus', '二度はつながない');
  // ブロックされた LINE はつながない
  await hook([{ type: 'follow', replyToken: 'r2', source: { type: 'user', userId: 'U8' } }]);
  const c2 = (await h.ok('admin/line/list', { auth })).contacts.find(x => x.status === 'pending');
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U8' } }]);
  assert.equal((await h.call('admin/line/link', { auth, contactId: c2.id, familyId: fam.id })).error.code, 'badStatus');
});

// 保護者が自分でつなぐ（専用リンク。2026-11-29 本人「作る」）：友だち追加 → Stepwise があいさつと専用リンク → ログインして開くとつながる
test('self-service: following gets a welcome with a personal link; opening it while signed in links that LINE to the family', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world({ open: false });
  h.db2._sqlite.prepare('update families set testOnly = 0 where id = ?').run(fam.id);
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const replies = () => sent.filter(x => x.url.endsWith('/message/reply'));
  // 切り替える前（LINE_FOLLOW_LINK なし）は返さない（公式アカウントのあいさつメッセージだけ）
  await hook([{ type: 'follow', replyToken: 'r0', source: { type: 'user', userId: 'U5' } }]);
  assert.equal(replies().length, 0);
  h.env.LINE_FOLLOW_LINK = '1';
  await hook([{ type: 'follow', replyToken: 'r1', source: { type: 'user', userId: 'U6' } }]);
  const text = replies().at(-1).body.messages[0].text;
  assert.match(text, /^ステップワイズ個別指導です。[\s\S]*在籍中の保護者の方は[\s\S]*体験・ご相談の方は/);
  const token = text.match(/#line-link=([0-9a-f]+)/)[1];
  assert.equal(h.rows('select count(*) n from lineClaims where tokenHash = ?', token)[0].n, 0, '鍵そのものは残さない');
  assert.equal((await h.call('family/line/claim', { auth: fauth, token: 'f'.repeat(48) })).error.code, 'badLink');
  const before = sent.length;
  const r = await h.ok('family/line/claim', { auth: fauth, token });
  assert.equal(r.displayName, '青木 花子');
  const push = sent.slice(before).filter(x => x.url.endsWith('/message/push'));
  assert.deepEqual(push.map(x => x.body.to), ['U6']);
  assert.match(push[0].body.messages[0].text, /受け取れるようになりました/);
  assert.equal((await h.ok('admin/line/via', { auth, familyId: fam.id })).notifyVia, 'LINE（青木 花子）');
  assert.equal((await h.call('family/line/claim', { auth: fauth, token })).error.code, 'badLink', '1 回だけ');
  // つながった LINE が友だち追加し直しても、あいさつ（リンク）は返さない
  const n = replies().length;
  await hook([{ type: 'follow', replyToken: 'r2', source: { type: 'user', userId: 'U6' } }]);
  assert.equal(replies().length, n);
  // 期限切れ → 「リンク」で出し直す。ほかの文は残すだけ
  await hook([{ type: 'follow', replyToken: 'r3', source: { type: 'user', userId: 'U9' } }]);
  const old = replies().at(-1).body.messages[0].text.match(/#line-link=([0-9a-f]+)/)[1];
  h.clock += 8 * 86400e3;
  assert.equal((await h.call('family/line/claim', { auth: fauth, token: old })).error.code, 'badLink');
  assert.deepEqual((await hook([{ type: 'message', replyToken: 'r4', source: { type: 'user', userId: 'U9' }, message: { type: 'text', text: 'リンク' } }])).handled, ['claimLink']);
  const again = replies().at(-1).body.messages[0].text.match(/#line-link=([0-9a-f]+)/)[1];
  assert.notEqual(again, old);
  await h.ok('family/line/claim', { auth: fauth, token: again });
  assert.equal(h.rows("select count(*) n from lineContacts where familyId = ? and status = 'linked'", fam.id)[0].n, 2);
});

// 振込の連絡を受けたら、LINE でも受け付けたことを返す（2026-11-30 本人）。つながっていなければ何も送らない
test('reporting a transfer gets a LINE acknowledgement for linked parents only', async () => {
  const { h, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  for (const [id, m] of [['inv_r1', '2026-08'], ['inv_r2', '2026-09']]) h.db2._sqlite.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, createdAt, updatedAt) values (?, ?, ?, 'confirmed', 8000, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')").run(id, fam.id, m);
  const pushes = () => sent.filter(x => x.url.endsWith('/message/push'));
  const ver = id => h.rows('select version from invoices where id = ?', id)[0].version;
  const p0 = pushes().length;
  await h.ok('family/invoices/report', { auth: fauth, id: 'inv_r1', version: ver('inv_r1') });
  assert.equal(pushes().length, p0, 'LINE がつながっていなければ送らない');
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  const mails = h.mails().length, p1 = pushes().length;
  await h.ok('family/invoices/report', { auth: fauth, id: 'inv_r2', version: ver('inv_r2') });
  assert.equal(pushes().length, p1 + 1);
  assert.match(pushes().at(-1).body.messages[0].text, /^【ステップワイズ】振込のご連絡を受け付けました\n\n9月分の授業料（8,000円）の振込のご連絡を受け付けました。[\s\S]*改めてこの LINE でお知らせします/);
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid').length, h.mails().slice(0, mails).filter(m => m.to === 'aoki@example.invalid').length, '保護者へのメールは増やさない');
});

// 受講計画書のお知らせの下見（契約者ごとのページ。何も書かない）：届け先と届く文
test('plan send preview shows the recipient and the message without writing anything', async () => {
  const { h, auth, fam, fauth, hook } = await world();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 4, minutes: 90, fee: 4500 })).line;
  let p = await h.ok('billing/plans/sendPreview', { auth, familyId: fam.id, ids: [line.id] });
  assert.equal(p.via, 'メール（aoki@example.invalid）');
  assert.match(p.subject, /受講計画書/);
  assert.match(p.text, /数学/);
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  p = await h.ok('billing/plans/sendPreview', { auth, familyId: fam.id, ids: [line.id] });
  assert.equal(p.via, 'LINE（青木 花子）');
  assert.equal(h.rows('select status from planLines where id = ?', line.id)[0].status, 'draft', '下見では何も変えない');
});

// 日程の承認のお願いの下見（代表の「承認のお願い」のページ。何も書かない）
test('schedule ask preview shows the recipient and the message without asking', async () => {
  const { h, auth, fam, fauth, hook } = await world();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const me = (await h.ok('staff/me', { auth })).me;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-10', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'hold', force: true });
  const id = h.rows("select id from lessons where studentId = ? and date = '2026-10-10'", kid.id)[0].id;
  let p = await h.ok('schedule/lessons/askPreview', { auth, studentId: kid.id, lessonIds: [id] });
  assert.equal(p.via, 'メール（aoki@example.invalid）');
  assert.match(p.text, /^青木 一郎さんの授業の日程です。ご確認のうえ、承認をお願いします。\n\n・10\/10\(土\) 17:00〜18:00 数学[^\n]*\n\n[\s\S]*下のリンクから「承認する」を押すと/);
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  p = await h.ok('schedule/lessons/askPreview', { auth, studentId: kid.id, lessonIds: [id] });
  assert.equal(p.via, 'LINE（青木 花子）');
  assert.equal(h.rows('select status from lessons where id = ?', id)[0].status, 'held', '下見では何も変えない');
});

// お休み・変更の連絡を受けたら、LINE でつながった保護者に受け付けを返す（2026-11-30 本人「両方作る」）。メールは増やさない
test('a lesson request from the family gets a LINE acknowledgement for linked parents only', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const kid = h.rows('select id from students where familyId = ?', fam.id)[0];
  const me = (await h.ok('staff/me', { auth })).me;
  for (const d of ['2026-10-20', '2026-10-27']) await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: d, start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: me.id, send: 'decide', force: true });
  const [a, b] = h.rows("select id from lessons where studentId = ? order by date", kid.id).map(r => r.id);
  const pushes = () => sent.filter(x => x.url.endsWith('/message/push'));
  const p0 = pushes().length;
  await h.ok('family/lessons/request', { auth: fauth, lessonId: a, kind: 'rest', note: 'test' });
  assert.equal(pushes().length, p0, 'LINE がつながっていなければ送らない');
  const { code } = await h.ok('family/line/code', { auth: fauth });
  await hook([{ type: 'message', replyToken: 'x', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]);
  const mails = h.mails().filter(m => m.to === 'aoki@example.invalid').length, p1 = pushes().length;
  await h.ok('family/lessons/request', { auth: fauth, lessonId: b, kind: 'move', note: '11/1 の同じ時間にできますか' });
  assert.equal(pushes().length, p1 + 1);
  assert.match(pushes().at(-1).body.messages[0].text, /^【ステップワイズ】日時の変更のお願いを受け付けました\n\n青木 一郎さんの授業\n・10\/27\(火\) 17:00〜18:00 数学\n内容：11\/1 の同じ時間にできますか\n\n塾から代わりの日時をお知らせします。/);
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid').length, mails, '保護者へのメールは増やさない');
});

// リッチメニュー（2026-11-30 本人。cf/v2/line-richmenu.mjs）: 代表が出すと、画像を読み、作り、上げ、全員の既定にし、前のものを消す
test('rich menu: the owner publishes 3 shortcut buttons to the family page, sets it as default and removes the previous one', async () => {
  const { h, auth } = await world();
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); calls.push([init.method || 'GET', u, init.headers && init.headers['Content-Type'] || '']);
    if (u.endsWith('/assets/line/richmenu.png')) return new Response(new Uint8Array([137, 80, 78, 71]));
    if (u.endsWith('/richmenu/list')) return new Response(JSON.stringify({ richmenus: [{ richMenuId: 'old1', name: 'stepwise-main' }, { richMenuId: 'other', name: 'manual' }] }));
    if (u.endsWith('/v2/bot/richmenu')) return new Response(JSON.stringify({ richMenuId: 'new1' }));
    return new Response('{}');
  };
  const r = await h.ok('admin/line/richmenu', { auth });
  assert.deepEqual([r.richMenuId, r.removed, r.buttons], ['new1', 1, ['遅刻の連絡', 'お休み・変更', '保護者ページ']]);
  const create = calls.find(c => c[1].endsWith('/v2/bot/richmenu'));
  assert.equal(create[0], 'POST');
  assert.deepEqual(calls.filter(c => c[1].includes('api-data.line.me')).map(c => [c[0], c[2]]), [['POST', 'image/png']], '画像は api-data に PNG で');
  assert.ok(calls.some(c => c[0] === 'POST' && c[1].endsWith('/user/all/richmenu/new1')), '全員の既定');
  assert.deepEqual(calls.filter(c => c[0] === 'DELETE').map(c => c[1].split('/').pop()), ['old1'], '前に出した同じ名前のものだけ消す');
  const { richMenuBody } = await import('../cf/v2/line-richmenu.mjs');
  assert.deepEqual(richMenuBody().areas.map(a => a.action.uri), ['https://www.stepwise-education.jp/family/#schedule?do=late', 'https://www.stepwise-education.jp/family/#schedule?do=change', 'https://www.stepwise-education.jp/family/']);
  delete h.env.LINE_CHANNEL_ACCESS_TOKEN;
  assert.equal((await h.call('admin/line/richmenu', { auth })).error.code, 'notReady');
});

// 2026-12-01 本人「友だち追加したタイミングとかでこちらに通知が届くとありがたい」: 友だち追加・つながった・ブロックを教室管理者にメールで知らせる
test('the owner gets a mail when someone follows, links (with the waiting invoice), or blocks', async () => {
  const { h, fam, fauth, sent, hook } = await world({ open: false });
  h.env.LINE_FOLLOW_LINK = '1';
  const staffMails = () => h.allMails().filter(m => m.audience === 'staff' && /【LINE】/.test(m.subject));
  await hook([{ type: 'follow', replyToken: 'r1', source: { type: 'user', userId: 'U6' } }]);
  let m = staffMails().at(-1);
  assert.match(m.subject, /友だち追加：青木 花子さん/);
  assert.match(m.body, /ログインするリンクを返事で送りました/);
  // 「LINE がつながってから」の請求の依頼が待っていれば、そのことも添える
  h.db2._sqlite.prepare("insert into clerkWork (id, title, body, dueDate, action, createdBy, createdAt, updatedAt) values ('cw_x', '青木さんの 11月分の請求を確定（9,000円・LINE がつながってから）', '', '', ?, 'staff:x', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')")
    .run(JSON.stringify({ type: 'confirmInvoice', familyId: fam.id, month: '2026-11', total: 9000, waitLine: true }));
  const token = sent.filter(x => x.url.endsWith('/message/reply')).at(-1).body.messages[0].text.match(/#line-link=([0-9a-f]+)/)[1];
  await h.ok('family/line/claim', { auth: fauth, token });
  m = staffMails().at(-1);
  assert.match(m.subject, /青木 花子さんがつながりました/);
  assert.match(m.body, /青木.*さんの家族とつながりました（保護者ページのリンクから）/);
  assert.match(m.body, /次の朝 7:00 に事務員が確定し/);
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U6' } }]);
  m = staffMails().at(-1);
  assert.match(m.subject, /ブロック・友だち解除：青木 花子さん/);
  assert.match(m.body, /この LINE には届かなくなります/);
  const n = staffMails().length;
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U6' } }]);
  assert.equal(staffMails().length, n, '同じ知らせを 2 度出さない');
});

// こちらから送る（docs/LINE.md 12 章。0054_line_outbox.sql）。2026-12-04 本人「面談のお願いを公式ラインから送れるように準備しておきたい」
test('outbox: the AI drafts for a linked family (nothing is delivered), and the owner sends it once after seeing who gets what', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const sid = h.rows('select id from students where familyId = ?', fam.id)[0].id;
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const mails = h.mails().length;
  // つながっていない家族には下書きも置かない（LINE なし）。送る道も同じ
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, studentId: sid, draft: '面談のお願いです' })).error.code, 'noLine');
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: 'x', confirm: 'x' })).error.code, 'noLine');
  assert.deepEqual((await h.ok('admin/line/messages', { auth })).families, []);
  // グループだけがつながった家族も「LINE なし」（保護者 1 人ずつにだけ送る）
  await hook([{ type: 'join', replyToken: 'g1', source: { type: 'group', groupId: 'C1', userId: 'U9' } }]);
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'g2', source: { type: 'group', groupId: 'C1', userId: 'U9' }, message: { type: 'text', text: code } }]); }
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '面談のお願いです' })).error.code, 'noLine');
  // 保護者がつながる
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  let list = await h.ok('admin/line/messages', { auth });
  assert.deepEqual(list.families.map(f => [f.family, f.students, f.to, f.drafts]), [['青木 花子', ['青木 一郎'], 'LINE（青木 花子）', []]]);
  assert.equal(list.open.length, 0, '届いた文は無い');
  const p0 = pushes().length;
  // 会話の AI が下書きを置く（生徒からでも家族からでも）。何も届かない。ホームの数に入る
  const d = await h.ok('mcp/line/outbox/draft', { auth, studentId: sid, draft: '面談のお願いです。' });
  assert.deepEqual([d.to, d.state, d.added, d.key], ['LINE（青木 花子）', 'draft', true, 'draft:' + d.id]);
  const fixed = await h.ok('mcp/line/outbox/draft', { auth, id: d.id, draft: '面談のお時間をいただけないでしょうか。' });
  assert.deepEqual([fixed.id, fixed.added, fixed.replaced, fixed.before], [d.id, false, true, '面談のお願いです。']);
  assert.equal(pushes().length, p0);
  assert.equal(h.rows("select count(*) n from lineOutbox where status = 'draft'")[0].n, 1, '直したときは増えない');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox').count, 1);
  list = await h.ok('admin/line/messages', { auth });
  assert.deepEqual([list.families[0].drafts[0].draft, list.families[0].drafts[0].draftBy], ['面談のお時間をいただけないでしょうか。', 'ai']);
  // 代表が直して送る：確認値が古いと止まる。保護者 1 人にだけ届く（グループには送らない）。メールは増えない
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: 'x', confirm: 'old' })).error.code, 'stale');
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: ' ', confirm: list.families[0].drafts[0].confirm })).error.code, 'needText');
  const r = await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, text: '面談のお時間をいただけないでしょうか。塾より', confirm: list.families[0].drafts[0].confirm });
  assert.equal(r.to, 'LINE（青木 花子）');
  assert.equal(pushes().length, p0 + 1);
  assert.deepEqual([pushes().at(-1).url.split('/').pop(), pushes().at(-1).body], ['push', { to: 'U1', messages: [{ type: 'text', text: '面談のお時間をいただけないでしょうか。塾より' }] }]);
  assert.equal(h.rows('select status from effects where id = ?', r.effectId)[0].status, 'sent');
  assert.equal(h.mails().length, mails);
  // 同じ画面からもう一度押しても二重に届かない
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: '面談のお時間をいただけないでしょうか。塾より', confirm: list.families[0].drafts[0].confirm })).error.code, 'stale');
  assert.equal(pushes().length, p0 + 1);
  list = await h.ok('admin/line/messages', { auth });
  assert.deepEqual([list.families[0].drafts.length, list.sent[0].text, list.sent[0].to], [0, '面談のお時間をいただけないでしょうか。塾より', 'LINE（青木 花子）']);
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox'), undefined);
  // 送信の記録の画面に、届け先と本文が残る
  const eff = (await h.ok('admin/effects/list', { auth })).recent.find(e => e.id === r.effectId);
  assert.deepEqual([eff.to, eff.body], ['LINE（青木 花子）', '面談のお時間をいただけないでしょうか。塾より']);
  // 下書きが無くても、代表が自分で書いて送れる
  await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, text: '日程が決まりました。', confirm: list.families[0].fresh });
  assert.equal(pushes().length, p0 + 2);
  // 下書きは代表が消せる（何も送らない）。会話の AI からは置いた下書きが読める
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: 'やめる下書き' });
  await h.ok('admin/line/outbox/drop', { auth, familyId: fam.id });
  assert.equal((await h.ok('admin/line/messages', { auth })).families[0].drafts.length, 0);
  assert.equal((await h.call('admin/line/outbox/drop', { auth, familyId: fam.id })).error.code, 'already');
  // 切り替え前は送らない（下書きは残る）
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '残る下書き' });
  h.db2._sqlite.prepare("update settings set value = '0' where key = 'live'").run();
  list = await h.ok('admin/line/messages', { auth });
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: '残る下書き', confirm: list.families[0].drafts[0].confirm })).error.code, 'notLive');
  assert.equal((await h.ok('admin/line/messages', { auth })).families[0].drafts[0].draft, '残る下書き');
  assert.equal(pushes().length, p0 + 2);
  // ブロックされたら（つながりが外れたら）送れない
  await hook([{ type: 'unfollow', source: { type: 'user', userId: 'U1' } }]);
  assert.deepEqual((await h.ok('admin/line/messages', { auth })).families, []);
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: '残る下書き', confirm: list.families[0].drafts[0].confirm })).error.code, 'noLine');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox'), undefined, 'つながりが外れた家族の下書きは数えない');
});

// 相手ごとのトーク（docs/LINE.md 8 章。2026-12-04 本人「もっと使いやすい表示にならないかな。一般的なメッセージアプリみたいに」）
test('threads: one talk per person, received and sent in time order, and the send path keeps its confirm', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const msg = (uid, text, id) => { h.clock += 60000; return { type: 'message', replyToken: 'r' + id, timestamp: h.clock, source: { type: 'user', userId: uid }, message: { type: 'text', id, text } }; };
  const threads = async () => (await h.ok('admin/line/messages', { auth })).threads;
  // 体験・相談の方（まだ結びついていない）: 届いた文への返事だけ送れる
  await hook([msg('U7', '体験授業について聞きたいです', 't1')]);
  let list = await threads();
  assert.deepEqual(list.map(t => [t.who, t.name, t.unread, t.send.kind, t.items.map(m => [m.dir, m.text])]), [['inquiry', '青木 花子', 1, 'reply', [['in', '体験授業について聞きたいです']]]]);
  // グループの会話は出ない
  await hook([{ type: 'message', replyToken: 'g', timestamp: h.clock, source: { type: 'group', groupId: 'C1', userId: 'U9' }, message: { type: 'text', id: 't2', text: '明日よろしくね' } }]);
  assert.equal((await threads()).length, 1);
  // 家族とつながった保護者: やり取りが無くても相手に並び、こちらから送れる
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  list = await threads();
  const mine = () => list.find(t => t.id === fam.id);
  assert.deepEqual([list[0].who, mine().who, mine().name, mine().students, mine().to, mine().send.kind, mine().done, mine().draft], ['inquiry', 'family', '青木 花子', ['青木 一郎'], 'LINE（青木 花子）', 'out', [], null]);
  // こちらから送る下書き → 送る。全文がトークに残る
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '面談のお時間をいただけないでしょうか。' });
  list = await threads();
  assert.deepEqual([mine().draft.kind, mine().draft.text, mine().draft.by], ['out', '面談のお時間をいただけないでしょうか。', 'ai']);
  const long = '面談のお時間をいただけないでしょうか。\n' + '候補の日時は次のとおりです。'.repeat(12) + '\n塾より';
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: long, confirm: 'old' })).error.code, 'stale');
  h.clock += 60000;
  await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, text: long, confirm: mine().send.confirm });
  const p1 = pushes().length;
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: long, confirm: mine().send.confirm })).error.code, 'stale', '同じ画面から二度押しても 1 通');
  assert.equal(pushes().length, p1);
  // 保護者から返事が届く → 同じトークの続きに。済んでいない印が付き、送る道は返事になる
  await hook([msg('U1', '土曜の午後なら大丈夫です', 't3')]);
  await hook([msg('U1', 'よろしくお願いします', 't4')]);
  list = await threads();
  assert.equal(list[0].id, fam.id, '新しく届いた相手が上');
  assert.deepEqual(mine().items.map(m => [m.dir, m.text]).slice(-3), [['out', long], ['in', '土曜の午後なら大丈夫です'], ['in', 'よろしくお願いします']]);
  assert.deepEqual([mine().unread, mine().send.kind, mine().send.to, mine().done.length, mine().draft], [2, 'reply', '青木 花子', 1, null]);
  // 返事の下書き（AI）が書く欄に入る。送ると右側に並び、印が消える
  const last = (await h.ok('admin/line/messages', { auth })).open.at(-1);
  await h.ok('mcp/line/messages/draft', { auth, id: last.id, draft: 'では土曜 14 時でお願いします。' });
  list = await threads();
  assert.deepEqual([mine().draft.kind, mine().draft.text], ['reply', 'では土曜 14 時でお願いします。']);
  h.clock += 60000;
  await h.ok('admin/line/messages/reply', { auth, id: mine().send.id, text: 'では土曜 14 時でお願いします。塾より', confirm: mine().send.confirm });
  assert.equal(pushes().length, p1 + 1);
  list = await threads();
  assert.deepEqual([mine().unread, mine().send.kind, mine().done, mine().items.at(-1).dir, mine().items.at(-1).text], [0, 'out', [], 'out', 'では土曜 14 時でお願いします。塾より']);
  assert.ok(mine().items.every((m, i, a) => !i || a[i - 1].at <= m.at), '時刻の順');
  // 済みにする（公式アカウントのチャットで返したとき）: 何も送らず、印だけ消える
  await hook([msg('U1', 'ありがとうございます', 't5')]);
  list = await threads();
  await h.ok('admin/line/messages/done', { auth, id: mine().done[0] });
  list = await threads();
  assert.deepEqual([mine().unread, mine().done], [0, []]);
  assert.equal(pushes().length, p1 + 1);
  // Stepwise が保護者の LINE に送った知らせ（つながったときの 1 通など）も同じ流れに出る。会話の AI・事務員の読む道には threads を出さない
  await hook([{ type: 'follow', replyToken: 'f5', timestamp: h.clock, source: { type: 'user', userId: 'U5' } }]);
  h.clock += 60000;
  await h.ok('admin/line/link', { auth, familyId: fam.id, contactId: h.rows("select id from lineContacts where lineId = 'U5'")[0].id });
  list = await threads();
  assert.match(mine().items.at(-1).text, /受け取れるようになりました/);
  assert.equal(mine().items.at(-1).dir, 'out');
  h.env.V2_SERVICE_WRITE_KEY = 'w'.repeat(40);
  const svc = await h.call('mcp/line/messages/list', { serviceWriteKey: h.env.V2_SERVICE_WRITE_KEY });
  if (svc.ok) assert.equal(svc.threads, undefined);
});

// 画面（staff/home.js）: 書く欄は相手ごとに 1 つで、書きかけを覚える。送る前の確認は v2-staff-mail-confirm.test.cjs が見張る
test('threads: the staff screen keeps what was typed and sends only through the two confirmed paths', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'staff/home.js'), 'utf8');
  assert.match(src, /export function captureLineInputs\(\) \{ keepTyped\(\); \}/);
  assert.match(src, /textarea class="ln-reply grow" rows="1" data-id="\$\{id\}"/);
  // 空の書きかけ・前の下書きの上の書きかけが、あとから置かれた下書きを隠さない
  assert.match(src, /data-draft="\$\{esc\(d \? d\.id : ''\)\}" data-sig="\$\{esc\(draftSig\(d\)\)\}"/);
  assert.match(src, /k\.sig === draftSig\(d\) && \(k\.text\.trim\(\) \|\| !text\) \? k\.text : text/);
  assert.equal((src.match(/call\('admin\/line\/(messages\/reply|outbox\/send)'/g) || []).length, 2);
  assert.match(src, /confirm: s\.confirm \}\);/);
});

// 2026-12-05：届いた連絡が済んでいない家族に、こちらから送る下書きを置いても書く欄に出なかった（返事の古い下書きの印だけが出た）
test('threads: an outbox draft shows in the composer even while a received message is still open (the newer draft wins)', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const mine = async () => (await h.ok('admin/line/messages', { auth })).threads.find(t => t.id === fam.id);
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  // 保護者のスタンプに、事務員が返事の下書きを置いたまま（済んでいない）
  h.clock += 60000;
  await hook([{ type: 'message', replyToken: 's', timestamp: h.clock, source: { type: 'user', userId: 'U1' }, message: { type: 'sticker', id: 'd1' } }]);
  const open = (await h.ok('admin/line/messages', { auth })).open.at(-1);
  h.clock += 60000;
  await h.ok('mcp/line/messages/draft', { auth, id: open.id, draft: 'ご連絡ありがとうございます。' });
  let t = await mine();
  assert.deepEqual([t.draft.kind, t.draft.text, t.send.kind], ['reply', 'ご連絡ありがとうございます。', 'reply']);
  // あとから、こちらから送る下書きを置く → 新しい方が欄に出て、送る道もこちらから送る連絡になる
  h.clock += 86400000;
  const od = await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '検定の件、あらためてお知らせします。' });
  t = await mine();
  assert.deepEqual([t.draft.kind, t.draft.text, t.draft.by, t.send.kind, t.send.to, t.unread], ['out', '検定の件、あらためてお知らせします。', 'ai', 'out', 'LINE（青木 花子）', 1]);
  // 返事の下書きがあとから置き直されたら、そちらが新しい
  h.clock += 60000;
  await h.ok('mcp/line/messages/draft', { auth, id: open.id, draft: 'スタンプありがとうございます。' });
  t = await mine();
  assert.deepEqual([t.draft.kind, t.send.kind], ['reply', 'reply']);
  h.clock += 60000;
  await h.ok('mcp/line/outbox/draft', { auth, id: od.id, draft: '検定の件、あらためてお知らせします。塾より' });
  t = await mine();
  assert.equal(t.draft.kind, 'out');
  // 送る（1 通だけ）。別の用件の返事の下書きと、その返事を待つ文は残る
  const p0 = pushes().length;
  h.clock += 60000;
  await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, text: t.draft.text, confirm: t.send.confirm });
  assert.equal(pushes().length, p0 + 1);
  t = await mine();
  assert.deepEqual([t.drafts.map(x => x.text), t.unread, t.send.kind, t.items.at(-1).text], [['スタンプありがとうございます。'], 1, 'reply', '検定の件、あらためてお知らせします。塾より']);
  assert.equal(t.write.kind, 'out', '返事の下書きがあるとき、新しく書く文は別の連絡');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox').count, 1);
});

// 2026-12-05 本人「送信したら下書きは自動で消されるようにするといいと思います」。2027-01-02 から、消すのは送った 1 通と、同じ文の下書きだけ（別の用件は残す）
test('sending clears the same text left as another draft (reply or outbox), and a failed send keeps every draft', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  const live = v => h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', ?, '2026-10-01T00:00:00Z')").run(v);
  live('1');
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const mine = async () => (await h.ok('admin/line/messages', { auth })).threads.find(t => t.id === fam.id);
  const msg = (text, id) => { h.clock += 60000; return { type: 'message', replyToken: 'r' + id, timestamp: h.clock, source: { type: 'user', userId: 'U1' }, message: { type: 'text', id, text } }; };
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  // 届いた文に返事の下書き（古い）、あとから こちらから送る下書き（新しい）。代表は欄の文を返事として送り直すこともある
  await hook([msg('ありがとうございます', 'c1')]);
  const open = (await h.ok('admin/line/messages', { auth })).open.at(-1);
  h.clock += 60000; await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '検定の件のお知らせです。' });
  h.clock += 60000; await h.ok('mcp/line/messages/draft', { auth, id: open.id, draft: 'こちらこそありがとうございます。' });
  let t = await mine();
  assert.deepEqual([t.draft.kind, t.send.kind], ['reply', 'reply']);
  // 切り替え前で送れなかったときは、どちらの下書きも残る
  live('0');
  assert.equal((await h.call('admin/line/messages/reply', { auth, id: t.send.id, text: '検定の件のお知らせです。', confirm: t.send.confirm })).error.code, 'notLive');
  assert.equal(h.rows("select count(*) n from lineOutbox where status = 'draft'")[0].n, 1);
  assert.equal(h.rows("select draft from lineMessages where id = ?", open.id)[0].draft, 'こちらこそありがとうございます。');
  live('1');
  // 返事として送る（欄の文を直して）→ こちらから送る下書きも消える。もう欄に出ない
  t = await mine();
  const p0 = pushes().length;
  const r = await h.ok('admin/line/messages/reply', { auth, id: t.send.id, text: '検定の件のお知らせです。', confirm: t.send.confirm });
  assert.equal(r.droppedDrafts, 1);
  assert.equal(pushes().length, p0 + 1);
  t = await mine();
  assert.deepEqual([t.draft, t.unread, t.send.kind], [null, 0, 'out']);
  assert.deepEqual(h.rows('select status from lineOutbox').map(x => x.status), ['dropped']);
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox'), undefined);
  assert.deepEqual((await h.ok('mcp/line/messages/list', { auth })).families.map(f => f.drafts.length), [0]);
  // こちらから送る → 済んでいない文に残っていた返事の下書きも消える（数が返る）
  await hook([msg('日程はいつでしょうか', 'c2')]);
  const m2 = (await h.ok('admin/line/messages', { auth })).open.at(-1);
  h.clock += 60000; await h.ok('mcp/line/messages/draft', { auth, id: m2.id, draft: '日程は 12/12 です。' });
  h.clock += 60000; await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '日程は 12/12 です。' });
  t = await mine();
  assert.deepEqual([t.draft.kind, t.send.kind], ['out', 'out']);
  const r2 = await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, text: '日程は 12/12 です。', confirm: t.send.confirm });
  assert.equal(r2.droppedDrafts, 1);
  assert.equal(pushes().length, p0 + 2);
  t = await mine();
  assert.deepEqual([t.draft, t.unread], [null, 0]);
  assert.equal(h.rows("select count(*) n from lineMessages where draft <> '' and status in ('new', 'drafted')")[0].n, 0);
  // 返事の下書きをそのまま送ったとき（ほかに下書きが無い）は 0
  await hook([msg('承知しました', 'c3')]);
  const m3 = (await h.ok('admin/line/messages', { auth })).open.at(-1);
  await h.ok('mcp/line/messages/draft', { auth, id: m3.id, draft: 'よろしくお願いいたします。' });
  t = await mine();
  assert.equal((await h.ok('admin/line/messages/reply', { auth, id: t.send.id, text: t.draft.text, confirm: t.send.confirm })).droppedDrafts, 0);
});

// 2027-01-02 本人「下書きを一つしか持っておけない状態を改めた方がいい」（別の用件の下書きを置いたら、前の下書きが黙って入れ替わった）
test('outbox: a family can hold several drafts; each one is fixed, sent and dropped on its own', async () => {
  const { h, auth, fam, fauth, sent, hook } = await world();
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const mine = async () => (await h.ok('admin/line/messages', { auth })).threads.find(t => t.id === fam.id);
  const draft = async (body, tick = 60000) => { h.clock += tick; return h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, ...body }); };
  { const { code } = await h.ok('family/line/code', { auth: fauth }); await hook([{ type: 'message', replyToken: 'a', source: { type: 'user', userId: 'U1' }, message: { type: 'text', text: code } }]); }
  // 前の仕組みで置いた行（用件の名前なし）も、そのまま 1 通として残る
  h.db2._sqlite.prepare("insert into lineOutbox (id, familyId, status, draft, draftBy, draftAt, version, createdAt) values ('lo_old', ?, 'draft', '年内の授業の件です。', 'ai', '2026-10-01T00:00:00.000Z', 3, '2026-10-01T00:00:00.000Z')").run(fam.id);
  const a = await draft({ draft: '面談のお願いです。', subject: '面談のお願い' }), b = await draft({ draft: '1 月の日程です。', subject: '1 月の日程' });
  assert.deepEqual([b.added, b.replaced, b.others.map(x => [x.id, x.subject])], [true, false, [[a.id, '面談のお願い'], ['lo_old', '']]]);
  // まったく同じ文をもう一度置いても増えない（同じ呼び出しの繰り返し）
  const again = await draft({ draft: '1 月の日程です。' });
  assert.deepEqual([again.id, again.added, again.subject], [b.id, false, '1 月の日程']);
  let t = await mine();
  assert.deepEqual(t.drafts.map(x => x.subject || x.text), ['1 月の日程', '面談のお願い', '年内の授業の件です。']);
  assert.equal(new Set([...t.drafts.map(x => x.send.confirm), t.write.confirm]).size, 4, '確認の鍵は 1 通ごと');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox').count, 3);
  // 会話の AI・事務員には 1 通 1 件で、番号つき
  h.env.V2_SERVICE_WRITE_KEY = 'w'.repeat(40);
  const svc = await h.ok('mcp/line/messages/list', { serviceWriteKey: h.env.V2_SERVICE_WRITE_KEY });
  assert.deepEqual(svc.outbox.map(x => [x.id, x.familyId, x.draft, x.confirm]), [[b.id, fam.id, '1 月の日程です。', undefined], [a.id, fam.id, '面談のお願いです。', undefined], ['lo_old', fam.id, '年内の授業の件です。', undefined]]);
  // 1 通だけ直す。ほかは変わらず、ほかの 1 通の確認の鍵もそのまま使える。直した 1 通は古い鍵では送れない・消せない
  const before = Object.fromEntries(t.drafts.map(x => [x.id, x.send.confirm]));
  await draft({ id: a.id, draft: '面談のお願いです。土曜はいかがでしょうか。' });
  t = await mine();
  assert.deepEqual(t.drafts.map(x => [x.subject, x.text]), [['面談のお願い', '面談のお願いです。土曜はいかがでしょうか。'], ['1 月の日程', '1 月の日程です。'], ['', '年内の授業の件です。']]);
  assert.equal(t.drafts[1].send.confirm, before[b.id]);
  const send = (id, text, confirm) => h.call('admin/line/outbox/send', { auth, familyId: fam.id, id, text, confirm });
  assert.equal((await send(a.id, 'x', before[a.id])).error.code, 'stale');
  assert.equal((await send(a.id, 'x', before[b.id])).error.code, 'stale', '別の下書きの鍵では送れない');
  assert.equal((await h.call('admin/line/outbox/drop', { auth, familyId: fam.id, id: a.id, confirm: before[a.id] })).error.code, 'stale');
  assert.equal((await h.call('admin/line/outbox/drop', { auth, familyId: fam.id })).error.code, 'stale', 'どれか分からないまま消さない');
  // 1 通を送る：届くのは 1 通、ほかの下書きは残る。二度押しても 1 通
  const p0 = pushes().length, r = await send(b.id, '1 月の日程です。塾より', before[b.id]);
  assert.deepEqual([r.sent, r.droppedDrafts, pushes().length], [true, 0, p0 + 1]);
  assert.equal((await send(b.id, '1 月の日程です。塾より', before[b.id])).error.code, 'stale');
  assert.equal(pushes().length, p0 + 1);
  assert.deepEqual((await mine()).drafts.map(x => x.id), [a.id, 'lo_old']);
  // 送ったもの・無いもの・別の家族のものは直せない（新しく足しもしない）
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, id: b.id, draft: 'x' })).error.code, 'already');
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, id: 'lo_none', draft: 'x' })).error.code, 'notFound');
  const other = (await h.ok('admin/families/create', { auth, name: '【テスト】別の家', guardianFamilyName: '別', guardianGivenName: '家', email: 'other@example.invalid' })).family;
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, familyId: other.id, id: a.id, draft: 'x' })).error.code, 'otherFamily');
  // 1 通を消す：ほかは残る
  await h.ok('admin/line/outbox/drop', { auth, familyId: fam.id, id: 'lo_old' });
  assert.deepEqual((await mine()).drafts.map(x => x.id), [a.id]);
  // 下書きを残したまま、自分で書いた文を送れる。同時に二度押しても 1 通
  const fresh = (await mine()).write.confirm, two = await Promise.all([1, 2].map(() => h.call('admin/line/outbox/send', { auth, familyId: fam.id, text: '本日は 10 分遅れます。', confirm: fresh })));
  assert.deepEqual([two.filter(x => x.ok).length, pushes().length], [1, p0 + 2]);
  assert.deepEqual((await mine()).drafts.map(x => x.id), [a.id]);
  assert.equal(pushes().filter(x => /下書き|面談/.test(JSON.stringify(x.body))).length, 0);
});
