'use strict';
// 公式 LINE の予約送信（cf/v2/line-booking.mjs、0071_line_bookings.sql。docs/LINE.md 17 章）。人・LINE の ID はすべて架空。LINE の API は差し替える（ネットワークなし）
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createV2 } = require('./helpers/v2-harness.cjs');

const SECRET = 's'.repeat(32), W = 'w'.repeat(40), C = 'c'.repeat(40);
const at = s => Date.parse(s + ':00+09:00'), T = '2027-01-03T08:00', TEXT = '承知しました。お待ちしています。';
async function world() {
  const h = await createV2(); await h.owner(); h.clock = at('2027-01-02T21:00');
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test', LINE_FAMILY_OPEN: '1', V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all', V2_CLERK_KEY: C });
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const fam = (await h.ok('admin/families/create', { auth, guardianFamilyName: '青木', guardianGivenName: '花子', email: 'aoki@example.invalid' })).family;
  await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '青木', givenName: '一郎', grade: '中3', baseRate30: 1500 });
  h.db2._sqlite.prepare("update families set status = 'active' where id = ?").run(fam.id);
  const line = { people: 3, used: 5, limit: 200, push: 200, gone: false }, sent = []; let n = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (/\/message\/(push|multicast)$/.test(u)) { sent.push({ ...JSON.parse(init.body), key: init.headers['X-Line-Retry-Key'] }); return json(line.push === 200 ? {} : { message: 'bad' }, line.push); }
    if (u.endsWith('/summary')) return line.gone ? json({}, 404) : json({ groupName: '青木家と塾' });
    if (u.endsWith('/members/count')) return line.gone ? json({}, 404) : json({ count: line.people });
    if (u.endsWith('/quota')) return json({ type: 'limited', value: line.limit });
    if (u.endsWith('/consumption')) return json({ totalUsage: line.used });
    if (u.includes('/profile/')) return json({ displayName: '花子' + u.slice(-2) });
    return json({});
  };
  const hook = async events => { const raw = JSON.stringify({ destination: 'U0', events }); return (await h.raw('POST', 'line/webhook', Buffer.from(raw), { 'x-line-signature': crypto.createHmac('sha256', SECRET).update(raw).digest('base64'), 'content-type': 'application/json' })).json(); };
  const say = (id, text, type = 'text') => hook([{ type: 'message', replyToken: 'r' + ++n, timestamp: h.clock, source: { type: 'user', userId: id }, message: { type, id: 'm' + n, ...(type === 'text' ? { text } : {}) } }]);
  const contact = id => h.rows('select * from lineContacts where lineId = ?', id)[0];
  await hook([{ type: 'follow', replyToken: 'f1', source: { type: 'user', userId: 'U1' } }]);
  await h.ok('admin/line/link', { auth, contactId: contact('U1').id, familyId: fam.id });
  const { runV2Bookings } = await import('../cf/v2/index.mjs');
  const thread = async (id = fam.id) => (await h.ok('admin/line/messages', { auth })).threads.find(t => t.id === id);
  // 画面と同じ形で予約する（d は選んだ下書き。無ければ自分で書いた文）
  const book = async (over = {}, t = null, pick) => { t = t || await thread(); const d = pick === undefined ? t.drafts[0] : pick, s = d ? d.send : t.write;
    return h.call('admin/line/book', { auth, kind: s.kind, id: s.id, draftId: d ? d.id : '', ...(d ? { draftAt: d.at } : {}), familyId: t.familyId || t.id, contactId: s.contactId, text: d ? d.text : TEXT, confirm: s.confirm, seen: t.done, sendAt: T, ...over }); };
  const sql = (q, ...v) => h.db2._sqlite.prepare(q).run(...v);
  sent.length = 0;
  return { h, auth, fam, line, sent, hook, say, contact, thread, book, sql, run: when => { h.clock = at(when); return runV2Bookings(h.env, at(when)); },
    rows: () => h.rows('select * from lineBookings order by rowid'), last: () => h.rows('select * from lineBookings order by rowid desc limit 1')[0],
    alerts: () => h.mails().filter(m => /予約した LINE を送れませんでした/.test(m.subject)),
    draftReply: async (text = TEXT) => { const list = await h.ok('mcp/line/messages/list', { auth }); return h.ok('mcp/line/messages/draft', { auth, id: list.open.at(-1).id, draft: text }); },
    w: (r, b) => h.call(r, { serviceWriteKey: W, ...b }) };
}

test('返事の予約：時刻まで何も送らず、時刻に 1 回だけ送り、手で送ったときと同じに片づく（定時が同時に走っても 1 通）', async () => {
  const { h, auth, say, draftReply, book, thread, run, sent, last, alerts } = await world();
  await say('U1', '冬期講習について教えてください'); await say('U1', 'お返事は明日で大丈夫です'); await draftReply();
  const r = await book(); assert.equal(r.booking.when, '1月3日（日）8:00', JSON.stringify(r));
  let t = await thread(); assert.deepEqual([t.bookings.map(k => [k.when, k.text, k.status, k.halt]), t.drafts.length, t.draft, t.unread, t.write.kind], [[['1月3日（日）8:00', TEXT, 'waiting', '']], 0, null, 0, 'out']);
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'lineInbox'), undefined, '予約した返事は、代表のすることに数えない');
  assert.equal((await h.ok('home/today', { auth })).line, 0, '予約した返事は、メニューの LINE の丸にも出さない');
  await run('2027-01-03T07:50'); assert.equal(sent.length, 0);
  await Promise.all([run('2027-01-03T08:00'), run('2027-01-03T08:00')]); await run('2027-01-03T08:10');
  assert.deepEqual(sent.map(x => [x.to, x.messages[0].text]), [['U1', TEXT]]);
  assert.deepEqual([last().status, alerts().length], ['sent', 0]);
  t = await thread(); assert.deepEqual([t.bookings.length, t.done.length, t.items.at(-1).text, t.drafts.length], [0, 0, TEXT, 0]);
  assert.deepEqual(h.rows('select status, count(*) n from lineMessages group by status').map(x => ({ ...x })), [{ status: 'replied', n: 2 }]);
});

test('保護者あて：下書きの文を直して予約・自分で書いて予約。取り消すと下書きに戻り、日時を変えても 1 通', async () => {
  const { h, auth, fam, book, thread, run, sent, rows, last } = await world();
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, subject: '面談', draft: '面談のお願い' });
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, subject: '別件', draft: '別の用件' });
  let t = await thread(); const d = t.drafts.find(x => x.subject === '面談');
  assert.equal((await book({ text: '面談のお願い（直した文）' }, t, d)).ok, true);
  t = await thread(); assert.deepEqual([t.bookings[0].text, t.drafts.map(x => x.subject)], ['面談のお願い（直した文）', ['別件']]);
  await h.ok('admin/line/unbook', { auth, bookingId: t.bookings[0].id });
  t = await thread(); assert.deepEqual([t.bookings.length, t.drafts.find(x => x.subject === '面談').text], [0, '面談のお願い（直した文）']);
  assert.equal((await h.call('admin/line/unbook', { auth, bookingId: last().id })).error.code, 'noBooking');
  // 自分で書いた文：同時に二度押しても 1 つ
  const two = await Promise.all([book({}, t, null), book({}, t, null)]); assert.deepEqual(two.map(x => x.ok).sort(), [false, true], JSON.stringify(two));
  assert.equal((await book({}, t, null)).error.code, 'booked');
  assert.equal(rows().filter(x => x.status === 'waiting').length, 1);
  t = await thread(); const k = t.bookings[0];
  const r = await h.ok('admin/line/book', { auth, bookingId: k.id, sendAt: '2027-01-03T09:00', seen: t.done }); assert.equal(r.booking.when, '1月3日（日）9:00');
  assert.equal((await h.call('admin/line/book', { auth, bookingId: k.id, sendAt: '2027-01-03T10:00', seen: [] })).error.code, 'noBooking', '古い画面からは変えられない');
  await run('2027-01-03T08:00'); assert.equal(sent.length, 0);
  await run('2027-01-03T09:00'); await run('2027-01-03T09:10'); assert.deepEqual(sent.map(x => x.messages[0].text), [TEXT]);
  assert.equal((await thread()).drafts.length, 2, 'ほかの用件の下書きは残る');
  // 送ったあとに同じ文をもう一度予約しても、前の行とぶつからない
  assert.equal((await book({ sendAt: '2027-01-04T08:00' }, await thread(), null)).ok, true);
});

test('グループあて：人数を確かめて予約し、送るときに人数が変わった・外れた・通数が足りなければ送らない', async () => {
  for (const [name, change, reason] of [['ok', () => {}, ''], ['人数', l => { l.people = 4; }, /人数が変わりました/], ['外れた', l => { l.gone = true; }, /グループに入っていません/], ['通数', l => { l.used = 198; }, /足りません/]]) {
    const { h, auth, fam, line, hook, contact, thread, book, run, sent, last, alerts } = await world();
    await hook([{ type: 'join', replyToken: 'j', source: { type: 'group', groupId: 'C1' } }]); const g = contact('C1').id;
    await h.ok('admin/line/link', { auth, contactId: g, familyId: fam.id });
    await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, to: 'group', draft: '日程です' });
    const t = await thread(g);
    assert.equal((await book({}, t)).error.code, 'stale', '人数を見せずには予約できない');
    assert.equal((await book({ members: 2 }, t)).error.code, 'stale');
    assert.equal((await book({ members: 3 }, t)).ok, true); assert.equal((await thread(g)).bookings[0].to, 'グループ LINE（青木家と塾・3人）');
    change(line); await run(T);
    assert.deepEqual([sent.map(x => x.to), last().status, alerts().length], name === 'ok' ? [['C1'], 'sent', 0] : [[], 'stopped', 1], name);
    if (reason) { assert.match(last().reason, reason); assert.match(alerts()[0].body, reason); assert.equal((await thread(g)).drafts.length, 1, '文は下書きに残る'); }
  }
});

test('予約のあとで変わったら送らず、代表に 1 回知らせる。文は下書きに残り、理由が画面に出る', async () => {
  for (const [name, change, when, reason] of [
    ['新しい連絡', w => w.say('U1', 'やっぱり別の日でお願いします'), T, /新しい連絡が届きました/],
    ['文', w => w.sql("update lineMessages set draft = '別の文' where status = 'drafted'"), T, /文が変わりました/],
    ['版', w => w.sql("update lineMessages set version = version + 1 where status = 'drafted'"), T, /文が変わりました/],
    ['つながり', w => w.h.ok('admin/line/unlink', { auth: w.auth, id: w.contact('U1').id }), T, /つながりが変わりました/],
    ['ブロック', w => w.hook([{ type: 'unfollow', source: { type: 'user', userId: 'U1' } }]), T, /ブロック/],
    ['通数', w => { w.line.used = 200; }, T, /足りません/],
    ['遅れ', () => {}, '2027-01-03T09:10', /1 時間以上/]]) {
    const w = await world(); await w.say('U1', '相談です'); await w.draftReply(); assert.equal((await w.book()).ok, true, name);
    await change(w); await w.run(when); await w.run('2027-01-03T09:20');
    assert.deepEqual([w.sent.length, w.last().status, w.alerts().length], [0, 'stopped', 1], name);
    assert.match(w.last().reason, reason, name); assert.match(w.alerts()[0].body, reason);
    assert.match((await w.thread()).bookings[0].reason, reason, name);
  }
});

test('新しい連絡が届いたら、止まることが画面に出る。見たうえで日時を決め直せば送る。スタンプだけなら止めず、一緒に済みになる', async () => {
  const { h, auth, say, draftReply, book, thread, run, sent, alerts, last } = await world();
  await say('U1', '相談です'); await draftReply(); await book();
  await say('U1', '追加です'); let t = await thread();
  assert.deepEqual([t.bookings[0].halt, t.unread, t.write.kind], ['予約のあとに新しい連絡が届きました', 1, 'reply']);
  assert.equal((await h.call('admin/line/book', { auth, bookingId: t.bookings[0].id, sendAt: T, seen: [] })).error.code, 'stale', '見ないまま決め直せない');
  await h.ok('admin/line/book', { auth, bookingId: t.bookings[0].id, sendAt: T, seen: t.done }); assert.equal((await thread()).bookings[0].halt, '');
  await say('U1', '', 'sticker'); await run(T);
  assert.deepEqual([sent.length, last().status, alerts().length, (await thread()).done.length], [1, 'sent', 0, 0]);
  // 画面を開いたあとに届いた文があれば、予約のときに止める
  await say('U1', '次の相談'); await draftReply('次の返事'); t = await thread(); await say('U1', '見ていない文');
  assert.equal((await book({ sendAt: '2027-01-04T08:00' }, t)).error.code, 'stale');
});

test('先に手で送った・済みにした・下書きを消したときは、予約は静かに取り消しになる', async () => {
  for (const how of ['reply', 'done', 'drop', 'send']) {
    const { h, auth, fam, say, draftReply, book, thread, run, sent, last, alerts } = await world();
    const reply = ['reply', 'done'].includes(how); let old;
    if (reply) { await say('U1', '相談です'); await draftReply(); } else await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: TEXT });
    old = await thread(); assert.equal((await book({}, old)).ok, true); const s = old.drafts[0].send; let r;
    if (how === 'reply') r = await h.ok('admin/line/messages/reply', { auth, id: s.id, text: TEXT, confirm: s.confirm });
    if (how === 'done') r = await h.ok('admin/line/messages/done', { auth, id: s.id });
    if (how === 'drop') await h.ok('admin/line/outbox/drop', { auth, familyId: fam.id, id: s.id });
    if (how === 'send') r = await h.ok('admin/line/outbox/send', { auth, familyId: fam.id, id: s.id, text: TEXT, confirm: s.confirm });
    if (r) assert.equal(r.unbooked, 1, how);
    assert.equal(last().status, 'cancelled', how); const n = sent.length; await run(T);
    assert.deepEqual([sent.length - n, n, alerts().length, (await thread()).bookings.length], [0, ['reply', 'send'].includes(how) ? 1 : 0, 0, 0], how);
  }
});

test('送信に失敗・途中で止まったものは、送り直さずに知らせる', async () => {
  let w = await world(); await w.say('U1', '相談です'); await w.draftReply(); await w.book(); w.line.push = 400;
  await w.run(T); await w.run('2027-01-03T08:10');
  assert.deepEqual([w.sent.length, w.last().status, w.alerts().length], [1, 'stopped', 1]); assert.match(w.alerts()[0].body, /送信失敗/); assert.equal((await w.thread()).bookings[0].reason, 'LINE を送れませんでした');
  w = await world(); await w.say('U1', '相談です'); await w.draftReply(); await w.book();
  w.sql("update lineBookings set status = 'sending', updatedAt = ?", new Date(at(T)).toISOString());
  await w.run('2027-01-03T08:10'); assert.equal(w.last().status, 'sending');
  await Promise.all([w.run('2027-01-03T08:40'), w.run('2027-01-03T08:40')]); assert.deepEqual([w.sent.length, w.last().status, w.alerts().length], [0, 'stopped', 1]); assert.match(w.alerts()[0].body, /届いているかもしれない/);
});

test('予約中の下書きは、AI・事務員の道具で書き換えられない。取り消せば直せる', async () => {
  const { h, auth, fam, say, draftReply, book, thread } = await world();
  await say('U1', '相談です'); const m = await draftReply(); await book();
  const o = await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, draft: '面談のお願い' }); await book();
  for (const key of [{ clerkKey: C }, { serviceWriteKey: W }]) {
    for (const [route, id] of [['mcp/line/messages/draft', m.id], ['mcp/line/outbox/draft', o.id]]) { const e = (await h.call(route, { ...key, id, draft: '差し替え' })).error; assert.equal(e.code, 'booked'); assert.match(e.message, /1月3日（日）8:00 .*予約を取り消して/); }
  }
  let t = await thread(); assert.deepEqual(t.bookings.map(k => k.text).sort(), ['面談のお願い', TEXT].sort());
  for (const k of t.bookings) await h.ok('admin/line/unbook', { auth, bookingId: k.id });
  await h.ok('mcp/line/messages/draft', { clerkKey: C, id: m.id, draft: '差し替え' }); t = await thread(); assert.ok(t.drafts.some(d => d.text === '差し替え'));
});

test('会話から：下見と確認値で予約・日時の変更・取り消し。事務員の鍵では断る', async () => {
  const { h, say, draftReply, w, run, sent, last, rows } = await world(), B = 'mcp/line/book', U = 'mcp/line/unbook', sendAt = '2027-01-03 08:00';
  await say('U1', '相談です'); const { id: draftId } = await draftReply();
  const dry = await w(B, { draftId, sendAt, dryRun: true });
  assert.deepEqual([dry.to, dry.sendAt, dry.text, dry.unanswered.map(x => x.text), rows().length], ['花子U1', '1月3日（日）8:00', TEXT, ['相談です'], 0], JSON.stringify(dry));
  assert.equal((await w(B, { draftId, sendAt, requestId: 'req-line-01' })).error.code, 'needConfirm');
  assert.equal((await w(B, { draftId, sendAt: '2027-01-03 09:00', requestId: 'req-line-01', confirm: dry.confirm })).error.code, 'needConfirm');
  for (const r of [B, U]) assert.equal((await h.call(r, { clerkKey: C, draftId, sendAt, dryRun: true })).status, 403);
  await say('U1', '追加です'); assert.equal((await w(B, { draftId, sendAt, requestId: 'req-line-01', confirm: dry.confirm })).error.code, 'needConfirm', '見せたあとに届いた連絡があれば、見せ直す');
  const d2 = await w(B, { draftId, sendAt, dryRun: true }), ok = await w(B, { draftId, sendAt, requestId: 'req-line-01', confirm: d2.confirm });
  assert.deepEqual([ok.booked, ok.sent, sent.length], [true, false, 0], JSON.stringify(ok));
  assert.equal((await w(B, { draftId, sendAt, requestId: 'req-line-01', confirm: d2.confirm })).repeated, true); assert.equal(rows().length, 1);
  const list = await w('mcp/line/messages/list', {}); assert.deepEqual([list.open.find(m => m.id === draftId).booking, list.bookings.length], [{ sendAt: '1月3日（日）8:00', status: 'waiting' }, 1]);
  const d3 = await w(B, { draftId, sendAt: '2027-01-03 09:00', dryRun: true }); assert.equal(d3.changesFrom, '1月3日（日）8:00');
  await w(B, { draftId, sendAt: '2027-01-03 09:00', requestId: 'req-line-02', confirm: d3.confirm });
  await run(T); assert.equal(sent.length, 0);
  assert.equal((await w(U, { draftId, dryRun: true })).sendAt, '1月3日（日）9:00'); assert.equal(last().status, 'waiting');
  assert.equal((await w(U, { draftId })).cancelled, true); await run('2027-01-03T09:00'); assert.deepEqual([sent.length, last().status], [0, 'cancelled']);
  assert.equal((await w(U, { draftId })).error.code, 'noBooking');
  // 範囲がテストだけのときは、ほかの家族に予約できない
  h.env.V2_SERVICE_WRITE_SCOPE = 'test'; assert.equal((await w(B, { draftId, sendAt: '2027-01-04 08:00', dryRun: true })).error.code, 'outOfScope');
});

test('日時のきざみ・過去・先すぎる・講師は断る', async () => {
  const { h, auth, say, draftReply, book, thread, rows } = await world(); await say('U1', '相談です'); await draftReply(); const t = await thread();
  for (const sendAt of ['2027-01-03T08:05', '2027-01-02T20:00', '2027-01-20T08:00', '2027-02-30T08:00', '']) assert.equal((await book({ sendAt }, t)).error.code, 'badTime', sendAt);
  const teacher = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid'); assert.equal((await book({ auth: teacher }, t)).ok, false);
  assert.equal(rows().length, 0);
});

test('Kura に出す用件には、いつ送る予約かを付ける', async () => {
  const { h, fam, auth, say, draftReply, book } = await world(); await say('U1', '相談です'); await draftReply(); await book();
  await h.ok('mcp/line/outbox/draft', { auth, familyId: fam.id, subject: '面談', draft: '面談のお願い' }); await book();
  const { openItems } = await import('../cf/v2/open-items.mjs'), items = (await openItems({ env: h.env, db: h.db2, now: h.clock })).items;
  assert.deepEqual(items.filter(x => ['line', 'draft'].includes(x.kind)).map(x => x.title), ['LINE の返事（1月3日（日）8:00 に送る予約）', '送っていない LINE の下書き（面談）（1月3日（日）8:00 に送る予約）']);
});
