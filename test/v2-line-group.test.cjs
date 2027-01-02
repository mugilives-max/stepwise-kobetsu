'use strict';
// 家族のグループ LINE に、代表が管理画面から連絡を送る（docs/LINE.md 16 章、cf/v2/line-group.mjs・line-inbox.mjs、0070_line_group_send.sql）。宛先・LINE の ID はすべて架空。LINE の API は差し替える（ネットワークなし）。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createV2 } = require('./helpers/v2-harness.cjs');

const SECRET = 's'.repeat(32);
async function world() {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test', LINE_FAMILY_OPEN: '1' });
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const family = async (name, email) => {
    const fam = (await h.ok('admin/families/create', { auth, guardianFamilyName: name, guardianGivenName: '花子', email })).family;
    await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: name, givenName: '一郎', grade: '中3', baseRate30: 1500 });
    h.db2._sqlite.prepare("update families set status = 'active' where id = ?").run(fam.id);
    return fam;
  };
  const a = await family('青木', 'aoki@example.invalid'), b = await family('井上', 'inoue@example.invalid');
  // LINE の側の今の姿：グループごとの名前と、いる人
  const groups = { C1: { name: '青木家と塾', people: ['U1', 'U8', 'U9'] }, C2: { name: '勉強の相談', people: ['U2', 'U9'] } }, sent = [], line = { groups, used: 5, limit: 200, fail: false };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    sent.push({ url: u, body: init.body ? JSON.parse(init.body) : null, key: (init.headers || {})['X-Line-Retry-Key'] });
    const m = u.match(/\/bot\/group\/([^/]+)\/(.+)$/);
    if (m) {
      const g = groups[m[1]]; if (line.fail) return json({}, 500); if (!g) return json({ message: 'Not found' }, 404);
      if (m[2] === 'summary') return json({ groupId: m[1], groupName: g.name });
      if (m[2] === 'members/count') return json({ count: g.people.length });
      const who = m[2].replace('member/', ''); return g.people.includes(who) ? json({ userId: who, displayName: who }) : json({ message: 'Not found' }, 404);
    }
    if (u.endsWith('/quota')) return json({ type: 'limited', value: line.limit });
    if (u.endsWith('/consumption')) return json({ totalUsage: line.used });
    if (u.includes('/profile/')) return json({ displayName: '花子' + u.slice(-2) });
    return json({});
  };
  const hook = async events => {
    const raw = JSON.stringify({ destination: 'U0', events });
    return (await h.raw('POST', 'line/webhook', Buffer.from(raw), { 'x-line-signature': crypto.createHmac('sha256', SECRET).update(raw).digest('base64'), 'content-type': 'application/json' })).json();
  };
  const join = id => hook([{ type: 'join', replyToken: 'j' + id, source: { type: 'group', groupId: id } }]);
  const follow = id => hook([{ type: 'follow', replyToken: 'f' + id, source: { type: 'user', userId: id } }]);
  const contact = id => h.rows('select * from lineContacts where lineId = ?', id)[0];
  const pushes = () => sent.filter(x => /\/message\/(push|multicast)$/.test(x.url));
  const thread = async id => (await h.ok('admin/line/messages', { auth })).threads.find(t => t.id === id);
  return { h, auth, a, b, line, sent, hook, join, follow, contact, pushes, thread };
}

test('linking a group: the owner sees its name, size and who is inside first; linking and unlinking deliver nothing', async () => {
  const { h, auth, a, b, line, join, follow, contact, pushes } = await world();
  await follow('U1'); await follow('U2');
  await h.ok('admin/line/link', { auth, contactId: contact('U1').id, familyId: a.id });
  await h.ok('admin/line/link', { auth, contactId: contact('U2').id, familyId: b.id });
  await join('C1'); await join('C2');
  const p0 = pushes().length, c1 = contact('C1').id, c2 = contact('C2').id;
  // この家族の保護者がいる / 別の家族の人がいる
  let g = await h.ok('admin/line/group', { auth, contactId: c1, familyId: a.id, check: true });
  assert.deepEqual([g.name, g.members, g.to, g.known, g.mine, g.others], ['青木家と塾', 3, 'グループ LINE（青木家と塾・3人）', 1, ['花子U1'], []]);
  g = await h.ok('admin/line/group', { auth, contactId: c2, familyId: a.id, check: true });
  assert.deepEqual([g.mine, g.others], [[], ['井上 花子']]);
  // つなぐ前は、下書きも送信もできない
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, familyId: a.id, to: 'group', draft: 'x' })).error.code, 'noGroup');
  assert.equal((await h.call('admin/line/outbox/send', { auth, familyId: a.id, contactId: c1, text: 'x', confirm: 'x', members: 3 })).error.code, 'noLine');
  // つないでも何も届かない。授業のお知らせも、はじめは送らない
  const r = await h.ok('admin/line/link', { auth, contactId: c1, familyId: a.id });
  assert.deepEqual([r.notified, r.contact.lessonNotice, pushes().length], [false, false, p0]);
  assert.equal((await h.call('admin/line/link', { auth, contactId: c1, familyId: b.id })).error.code, 'badStatus', 'もうつながったグループは、別の家族につなげない');
  // 外すと送れなくなり、正しい家族につなぎ直せる。前の家族の下書き・連絡は、別の家族に出ない
  await h.ok('mcp/line/outbox/draft', { auth, familyId: a.id, to: 'group', draft: '青木家あての下書き' });
  await h.ok('admin/line/unlink', { auth, id: c1 });
  assert.deepEqual([contact('C1').status, contact('C1').familyId], ['pending', '']);
  await h.ok('admin/line/link', { auth, contactId: c1, familyId: b.id });
  const t = (await h.ok('admin/line/messages', { auth })).threads.find(x => x.id === c1);
  assert.deepEqual([t.name, t.drafts.length, t.items.length], ['井上 花子', 0, 0]);
  // グループから外されたら、招き直されても、つなぎ直すまで送れない
  delete line.groups.C2;
  assert.equal((await h.call('admin/line/group', { auth, contactId: c2, familyId: a.id })).error.code, 'groupGone');
  assert.equal(pushes().length, p0);
});

test('a group that was left and invited again must be linked again by the owner', async () => {
  const { h, auth, a, hook, join, contact } = await world();
  await join('C1'); await h.ok('admin/line/link', { auth, contactId: contact('C1').id, familyId: a.id });
  await h.ok('admin/line/group/notice', { auth, contactId: contact('C1').id, on: true });
  await hook([{ type: 'leave', source: { type: 'group', groupId: 'C1' } }]);
  assert.equal(contact('C1').status, 'left');
  await join('C1');
  assert.deepEqual([contact('C1').status, contact('C1').familyId, contact('C1').lessonNotice], ['pending', '', 0]);
});

test('sending to the group: a separate thread and drafts, sent once to the group only, recorded with the head count', async () => {
  const { h, auth, a, line, hook, join, follow, contact, pushes, thread } = await world();
  await join('C1'); const c1 = contact('C1').id;
  await h.ok('admin/line/link', { auth, contactId: c1, familyId: a.id });
  // グループだけの家族：届け先を言わない下書きは置かない（家族みんなに見えるものを、気づかずに置かない）
  { const e = (await h.call('mcp/line/outbox/draft', { auth, familyId: a.id, draft: '日程です' })).error; assert.equal(e.code, 'noLine'); assert.match(e.message, /to を group/); }
  await follow('U1'); await h.ok('admin/line/link', { auth, contactId: contact('U1').id, familyId: a.id });
  const p0 = pushes().length;
  // AI の下書き：グループあてと保護者あてで別。同じ文でも別の 1 通
  const dg = await h.ok('mcp/line/outbox/draft', { auth, familyId: a.id, to: 'group', subject: '1 月の授業', draft: '1 月の日程です' });
  const du = await h.ok('mcp/line/outbox/draft', { auth, familyId: a.id, draft: '1 月の日程です' });
  assert.deepEqual([dg.to, dg.contactId, du.to, du.contactId, du.added], ['グループ LINE（青木家と塾）', c1, 'LINE（花子U1）', '', true]);
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, id: dg.id, to: 'guardians', draft: 'x' })).error.code, 'otherTo');
  assert.equal((await h.call('mcp/line/outbox/draft', { auth, familyId: a.id, to: 'all', draft: 'x' })).error.code, 'badTo');
  assert.equal(pushes().length, p0, '下書きでは何も届かない');
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox').count, 2);
  let t = await thread(c1), u = await thread(a.id);
  assert.deepEqual([t.who, t.name, t.group, t.familyId, t.drafts.map(d => d.id), t.write.contactId], ['group', '青木 花子', '青木家と塾', a.id, [dg.id], c1]);
  assert.deepEqual([u.who, u.drafts.map(d => d.id)], ['family', [du.id]]);
  // 確認で見た人数と合うときだけ。届け先を取り違えた confirm では送れない
  const s = t.drafts[0].send, send = x => h.call('admin/line/outbox/send', { auth, familyId: a.id, contactId: c1, id: s.id, text: '1 月の日程です', confirm: s.confirm, members: 3, ...x });
  assert.equal((await send({ members: undefined })).error.code, 'stale');
  assert.equal((await send({ members: 2 })).error.code, 'stale');
  assert.equal((await send({ contactId: '' })).error.code, 'stale');
  assert.equal((await send({ confirm: u.drafts[0].send.confirm, id: du.id })).error.code, 'stale');
  line.groups.C1.people.push('U7');
  assert.equal((await send()).error.code, 'stale', '人が増えたら、もう一度確かめてから');
  line.groups.C1.people.pop();
  // 通数が足りなければ送らない
  line.used = 198; await h.ok('admin/line/quota', { auth });
  assert.equal((await send()).error.code, 'quota');
  line.used = 5; await h.ok('admin/line/quota', { auth });
  assert.equal(pushes().length, p0);
  const r = await send();
  assert.deepEqual([r.ok, r.to], [true, 'グループ LINE（青木家と塾・3人）']);
  assert.deepEqual(pushes().slice(p0).map(x => x.body), [{ to: 'C1', messages: [{ type: 'text', text: '1 月の日程です' }] }]);
  assert.match(pushes().at(-1).key, /^[0-9a-f]{8}-/);
  assert.equal((await send()).error.code, 'stale', '二度押しでは送らない');
  assert.equal(pushes().length, p0 + 1);
  // 記録：グループのトーク・送信履歴・通数（人数分）。保護者あての同じ文の下書きは残る
  t = await thread(c1); u = await thread(a.id);
  assert.deepEqual([t.items.map(x => x.text), t.drafts.length, u.items.some(x => x.text === '1 月の日程です'), u.drafts.length], [['1 月の日程です'], 0, false, 1]);
  const eff = (await h.ok('admin/effects/list', { auth })).recent.find(e => e.id === r.effectId);
  assert.deepEqual([eff.to, eff.status], ['グループ LINE（青木家と塾・3人）', 'sent']);
  assert.equal((await h.ok('admin/line/quota', { auth })).quota.byType.find(x => x.label === 'こちらから送った連絡').count, 3);
  // 自分で書く文も、同じ画面からの二度押しでは 1 通
  const w = t.write, own = () => h.call('admin/line/outbox/send', { auth, familyId: a.id, contactId: c1, text: 'ありがとうございます', confirm: w.confirm, members: 3 });
  assert.equal((await own()).ok, true); assert.equal((await own()).error.code, 'stale');
  assert.equal(pushes().length, p0 + 2);
  // グループの会話は残さない
  await hook([{ type: 'message', replyToken: 'g', source: { type: 'group', groupId: 'C1', userId: 'U9' }, message: { type: 'text', id: 'm1', text: '了解です' } }]);
  assert.equal(h.rows('select count(*) n from lineMessages')[0].n, 0);
});

test('the group is checked again right before sending; an unreadable head count is shown as unknown, not guessed', async () => {
  const { h, auth, a, line, join, contact, pushes, thread } = await world();
  await join('C1'); const c1 = contact('C1').id;
  await h.ok('admin/line/link', { auth, contactId: c1, familyId: a.id });
  const s = (await thread(c1)).write, send = members => h.call('admin/line/outbox/send', { auth, familyId: a.id, contactId: c1, text: 'x', confirm: s.confirm, members });
  line.fail = true;
  assert.deepEqual([(await h.ok('admin/line/group', { auth, contactId: c1 })).members, (await send(3)).error.code], [null, 'stale']);
  line.fail = false; const g = line.groups.C1; delete line.groups.C1;
  assert.equal((await send(3)).error.code, 'groupGone');
  assert.equal(pushes().length, 0);
  line.groups.C1 = g;
  assert.equal((await send(3)).ok, true);
  assert.equal(pushes().length, 1);
});
