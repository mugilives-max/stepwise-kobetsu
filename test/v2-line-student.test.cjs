'use strict';
// 生徒本人と公式 LINE のつなぎ・通数を使い切ったときのメールへの切り替え（docs/LINE.md 14・15 章、0065_line_students.sql）。人・宛先・LINE の ID はすべて架空。LINE の API は差し替える
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + ':00+09:00');
const SECRET = 's'.repeat(32), W = 'w'.repeat(40), C = 'c'.repeat(40);

async function world() {
  const h = await createV2(), auth = await h.owner();
  Object.assign(h.env, { LINE_CHANNEL_SECRET: SECRET, LINE_CHANNEL_ACCESS_TOKEN: 't'.repeat(40), LINE_OA_ID: '@000test', LINE_FAMILY_OPEN: '1', LINE_FOLLOW_LINK: '1', V2_SERVICE_WRITE_KEY: W, V2_SERVICE_WRITE_SCOPE: 'all', V2_CLERK_KEY: C });
  const pushes = [], replies = [], line = { out: false, down: false, used: 0 };
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (/message\/(push|multicast)/.test(url)) {
      if (line.out) return new Response(JSON.stringify({ message: 'You have reached your monthly limit.' }), { status: 429 });
      if (line.down) return new Response('{"message":"bad"}', { status: 400 });
      const b = JSON.parse(init.body); pushes.push({ to: b.to, text: b.messages[0].text });
    }
    if (/message\/reply/.test(url)) replies.push(JSON.parse(init.body).messages[0].text);
    if (/consumption/.test(url)) return new Response(JSON.stringify({ totalUsage: line.used }));
    if (/quota/.test(url)) return new Response(JSON.stringify({ type: 'limited', value: 200 }));
    return new Response(JSON.stringify(url.includes('/profile/') ? { displayName: '架空の友だち' } : {}));
  };
  const hook = async events => {
    const raw = JSON.stringify({ destination: 'U0', events });
    return (await (await h.raw('POST', 'line/webhook', Buffer.from(raw), { 'x-line-signature': crypto.createHmac('sha256', SECRET).update(raw).digest('base64'), 'content-type': 'application/json' })).json()).handled;
  };
  const say = (userId, text) => hook([{ type: 'message', replyToken: 'r', timestamp: h.clock, source: { type: 'user', userId }, message: { id: 'm' + Math.random(), type: 'text', text } }]);
  h.clock = at('2026-10-01T09:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  h.db2._sqlite.prepare("update families set status = 'active' where id = ?").run(fam.id);
  h.db2._sqlite.prepare("insert or replace into settings (key, value, updatedAt) values ('live', '1', '2026-10-01T00:00:00Z')").run();
  const row = (sql, ...a) => { const r = h.rows(sql, ...a)[0]; return r && { ...r }; };
  const lesson = async (date, start = '12:00') => {
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes: 90, subject: '数学', deliveryMode: 'in_person', force: true });
    const l = row('select * from lessons where date = ? and start = ?', date, start);
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
    return row('select * from lessons where id = ?', l.id);
  };
  const code = (over = {}) => h.ok('admin/line/student/code', { auth, studentId: kid.id, consent: '10/1 LINE で了解', ...over });
  const connect = async (user = 'US') => { const k = await code(); assert.deepEqual(await say(user, k.code), ['linkedStudent']); pushes.length = 0; return k; };
  const parent = (id = 'UP') => h.db2._sqlite.prepare("insert into lineContacts (id, kind, lineId, familyId, displayName, status, linkedAt, createdAt, updatedAt) values (?, 'user', ?, ?, '架空の保護者', 'linked', 'x', 'x', 'x')").run('lc_' + id, id, fam.id);
  const news = async () => (await h.ok('line/students/list', { auth })).students;
  const send = async () => { const x = (await news())[0]; return h.ok('line/students/send', { auth, studentId: kid.id, confirm: x.confirm }); };
  const contact = id => row('select * from lineContacts where lineId = ?', id);
  const famAuth = async (id = fam.id) => (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  return { h, auth, famAuth, fam, kid, line, pushes, replies, hook, say, lesson, code, connect, parent, news, send, contact, row };
}

test('了解の記録がないと合言葉を出せない。合言葉は 1 回・24 時間・前のものは無効で、そのままは残さない', async () => {
  const { h, auth, kid, code, say, contact, replies } = await world();
  assert.equal((await h.call('admin/line/student/code', { auth, studentId: kid.id, consent: '' })).error.code, 'needConsent');
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid');
  for (const r of ['admin/line/student', 'admin/line/student/code', 'admin/line/student/unlink', 'line/students/list', 'line/students/send']) assert.equal((await h.call(r, { auth: tAuth, studentId: kid.id, consent: '了解をもらった' })).ok, false, r);
  const a = await code(), b = await code();
  assert.match(b.code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  assert.equal(JSON.stringify(h.rows('select * from lineStudentCodes')).includes(b.code.replace('-', '')), false);
  assert.deepEqual(await say('US', a.code), ['badCode']);
  h.clock += 25 * 3600e3;
  assert.deepEqual(await say('US', b.code), ['badCode']);
  const k = (await h.ok('admin/line/student/code', { auth: (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth, studentId: kid.id, consent: '了解をもらった' })).code;
  assert.deepEqual(await say('US', k.toLowerCase()), ['linkedStudent']);
  assert.match(replies.at(-1), /LINE に書くだけでは、授業は変わりません/);
  assert.deepEqual([contact('US').studentId, contact('US').familyId, contact('US').status], [kid.id, '', 'linked']);
  assert.deepEqual(await say('U2', k), ['badCode']);
  assert.equal(h.rows('select * from lineMessages').length, 0, '合言葉は届いた文に残さない');
});

test('保護者・講師の LINE は生徒とつながらず、生徒の LINE は家族・講師とつながらない。あいさつの保護者用リンクも使えなくなる', async () => {
  const { h, auth, fam, kid, code, say, hook, connect, parent, contact, replies, famAuth } = await world();
  parent(); const k = await code();
  assert.deepEqual(await say('UP', k.code), ['badCode']);
  assert.equal(contact('UP').familyId, fam.id);
  await hook([{ type: 'follow', replyToken: 'r', source: { type: 'user', userId: 'US' } }]);
  const token = replies.at(-1).match(/line-link=([\w-]+)/)[1];
  await connect();
  assert.equal((await h.call('family/line/claim', { auth: await famAuth(), token })).error.code, 'badLink');
  assert.equal((await h.ok('admin/line/list', { auth })).contacts.some(x => x.id === contact('US').id), false);
  assert.equal((await h.call('admin/line/link', { auth, familyId: fam.id, contactId: contact('US').id })).ok, false);
  assert.equal((await h.call('admin/line/unlink', { auth, id: contact('US').id })).ok, false);
  h.db2._sqlite.prepare("insert into lineLinkCodes (code, familyId, expiresAt, createdAt) values ('123456', ?, '2099-01-01T00:00:00.000Z', 'x')").run(fam.id);
  assert.deepEqual(await say('US', '123456'), ['badCode']);
  assert.deepEqual([contact('US').studentId, contact('US').familyId], [kid.id, '']);
  assert.equal((await h.call('admin/line/student/code', { auth, studentId: kid.id, consent: '了解をもらった' })).error.code, 'already');
});

test('だれの LINE か分かっていれば、友だちを選んで合言葉なしでつなげる。了解の記録は要り、本人には何も届かない', async () => {
  const { h, auth, fam, kid, code, say, hook, parent, contact, pushes, replies, famAuth, lesson, news } = await world();
  parent(); await hook([{ type: 'follow', replyToken: 'r', source: { type: 'user', userId: 'US' } }]); await say('U2', 'こんにちは');
  const token = replies.find(t => /line-link=/.test(t)).match(/line-link=([\w-]+)/)[1], old = await code(), sent = [pushes.length, replies.length];
  const R = 'admin/line/student/link', id = contact('US').id, w = { auth, studentId: kid.id, contactId: id, consent: '12/30 LINE で了解' };
  const list = (await h.ok('admin/line/student', { auth, studentId: kid.id })).friends;
  assert.deepEqual(list.map(x => x.id).sort(), [id, contact('U2').id].sort(), 'つながっている保護者は出ない');
  assert.equal(JSON.stringify(list).includes('"US"'), false, 'LINE の ID は返さない');
  assert.equal((await h.call(R, { ...w, consent: '' })).error.code, 'needConsent');
  assert.equal((await h.call(R, { ...w, contactId: contact('UP').id })).error.code, 'badStatus');
  assert.equal((await h.call(R, { ...w, contactId: 'lc_x' })).error.code, 'notFound');
  assert.equal((await h.call(R, { ...w, auth: await h.staffWith(auth, ['teacher'], 'teacher@example.invalid') })).ok, false);
  assert.equal(contact('US').status, 'pending');
  await h.ok(R, w);
  assert.deepEqual([contact('US').studentId, contact('US').familyId, contact('US').status], [kid.id, '', 'linked']);
  assert.deepEqual([pushes.length, replies.length], sent, 'つないだだけでは何も届かない');
  const now = await h.ok('admin/line/student', { auth, studentId: kid.id });
  assert.deepEqual([now.contact.consent, now.friends], ['12/30 LINE で了解', []]);
  assert.equal((await h.call(R, { ...w, contactId: contact('U2').id })).error.code, 'already');
  assert.deepEqual(await say('U2', old.code), ['badCode'], '前に出した合言葉は使えない');
  assert.equal((await h.call('family/line/claim', { auth: await famAuth(), token })).error.code, 'badLink');
  await lesson('2026-10-10'); assert.equal((await news()).length, 1);
});

test('決まった・変わった・なくなった授業を、代表が押したときだけ生徒に送る。保護者には届かず、料金は書かない', async () => {
  const { h, auth, kid, lesson, connect, parent, news, send, pushes, row } = await world();
  parent(); const a = await lesson('2026-10-10'), b = await lesson('2026-10-12');
  assert.deepEqual(await news(), [], 'つながる前は出ない');
  await connect();
  assert.equal(pushes.length, 0, 'つないだだけでは送らない');
  assert.match((await news())[0].text, /決まった授業\n.*10\/10.*\n.*10\/12/);
  assert.equal((await h.call('line/students/send', { auth, studentId: kid.id, confirm: 'x' })).error.code, 'stale');
  await send();
  assert.deepEqual(pushes.map(p => p.to), ['US']); assert.doesNotMatch(pushes[0].text, /円|料金|請求/);
  assert.deepEqual(await news(), []);
  pushes.length = 0;
  h.db2._sqlite.prepare("update lessons set date = '2026-10-11', version = version + 1 where id = ?").run(a.id);
  h.db2._sqlite.prepare("update lessons set status = 'rested', version = version + 1 where id = ?").run(b.id);
  const t = (await news())[0].text;
  assert.match(t, /なくなった授業\n.*10\/12/); assert.match(t, /変わった授業\n.*10\/10.*\n.*→ .*10\/11/); assert.doesNotMatch(t, /決まった授業/);
  await send(); assert.equal(pushes.length, 1); assert.deepEqual(await news(), []);
  assert.equal(row('select date from lineStudentLessons where lessonId = ?', a.id).date, '2026-10-11');
});

test('送れなかった知らせは伝えたことにせず、送り直すと前の控えは止まる', async () => {
  const { h, lesson, connect, news, send, line, pushes } = await world();
  await lesson('2026-10-10'); await connect();
  line.down = true; await send(); assert.equal((await news()).length, 1);
  line.down = false; await send(); assert.equal(pushes.length, 1); assert.equal((await news()).length, 0);
  assert.deepEqual(h.rows("select status from effects where kind = 'line' order by id").map(r => r.status), ['dismissed', 'sent']);
});

test('前の日の夜に 1 回だけ自動で知らせる。お休みにした授業・残りが少ない月は送らない', async () => {
  const { h, lesson, connect, pushes, line } = await world();
  const { runV2Nightly } = await import('../cf/v2/index.mjs');
  await lesson('2026-10-10'); await lesson('2026-10-11'); const z = await lesson('2026-10-12'); await connect();
  await runV2Nightly(h.env, at('2026-10-09T22:00')); await runV2Nightly(h.env, at('2026-10-09T22:05'));
  assert.equal(pushes.length, 1); assert.match(pushes[0].text, /明日の授業[\s\S]*10\/10/); assert.doesNotMatch(pushes[0].text, /10\/11|円/);
  line.used = 185; await runV2Nightly(h.env, at('2026-10-10T22:00')); assert.equal(pushes.length, 1, '9 割を超えたら止める');
  line.used = 10; h.db2._sqlite.prepare("update lessons set status = 'rested' where id = ?").run(z.id);
  await runV2Nightly(h.env, at('2026-10-11T22:00')); assert.equal(pushes.length, 1);
});

test('生徒の文は「生徒」と分けて届き、家族のトークに混ざらない。外すと何も届かない', async () => {
  const { h, auth, fam, kid, connect, parent, say, contact, lesson, news } = await world();
  parent(); await connect();
  await say('US', '明日休みたいです');
  const r = await h.ok('admin/line/messages', { auth }), m = r.open[0], t = r.threads.find(x => x.who === 'student');
  assert.deepEqual([m.who, m.student, m.family || ''], ['student', '架空 一郎', '']);
  assert.equal(t.name, '架空 一郎'); assert.equal(r.threads.find(x => x.id === fam.id).items.length, 0);
  await lesson('2026-10-10'); assert.equal((await news()).length, 1);
  await h.ok('admin/line/student/unlink', { auth, id: contact('US').id, studentId: kid.id });
  assert.deepEqual([contact('US').status, contact('US').studentId], ['pending', '']); assert.equal((await news()).length, 0);
  await connect();
  h.db2._sqlite.prepare("update students set status = 'left' where id = ?").run(kid.id); assert.equal((await news()).length, 0, '退会した生徒には送らない');
});

test('保護者は自分の生徒の LINE だけ止められる', async () => {
  const { h, auth, kid, connect, contact, famAuth } = await world(); await connect();
  const mine = await famAuth(), other = await famAuth((await h.ok('admin/families/create', { auth, name: '別の家', email: 'other@example.invalid' })).family.id);
  assert.deepEqual((await h.ok('family/line', { auth: mine })).students.map(s => s.name), ['架空 一郎']);
  assert.deepEqual((await h.ok('family/line', { auth: other })).students, []);
  for (const a of [undefined, other]) assert.equal((await h.call('family/line/student/unlink', { auth: a, id: contact('US').id, studentId: kid.id })).ok, false);
  assert.equal((await h.call('family/line/student/unlink', { auth, id: contact('US').id, studentId: kid.id })).ok, false, 'スタッフのログインでは通らない');
  assert.equal(contact('US').status, 'linked');
  await h.ok('family/line/student/unlink', { auth: mine, id: contact('US').id, studentId: kid.id });
  assert.equal(contact('US').studentId, '');
});

test('会話から: 下見の確認値がないと送らず、同じ requestId で二重に送らない。事務員の鍵では通らない', async () => {
  const { h, kid, lesson, connect, pushes } = await world(); await lesson('2026-10-10');
  const R = 'mcp/line/students', w = b => ({ serviceWriteKey: W, studentId: kid.id, ...b });
  assert.equal((await h.call(R, w({ dryRun: true }))).error.code, 'noLine');
  await connect();
  assert.deepEqual((await h.ok(R, { serviceWriteKey: W, dryRun: true })).students.map(s => s.count), [1]);
  const p = await h.ok(R, w({ dryRun: true })); assert.match(p.text, /10\/10/); assert.equal(pushes.length, 0);
  assert.equal((await h.call(R, w({ requestId: 'req-line-01' }))).error.code, 'needConfirm');
  await h.ok(R, w({ requestId: 'req-line-01', confirm: p.confirm })); await h.ok(R, w({ requestId: 'req-line-01', confirm: p.confirm }));
  assert.equal(pushes.length, 1);
  assert.equal((await h.call(R, { clerkKey: C, dryRun: true })).ok, false);
});

test('通数を使い切ったら、LINE で送るはずの家族あての知らせをメールで 1 通だけ送る', async () => {
  const { h, kid, parent, line, pushes } = await world(); parent();
  const { familyNotice } = await import('../cf/v2/schedule.mjs'), { recordEffects, deliverEffects } = await import('../cf/v2/effects.mjs');
  const push = async (type, extra) => { const c = { env: h.env, db: h.db2, now: h.clock, effects: [], actor: null }; const l = h.rows('select * from lessons')[0]; await familyNotice(c, kid.id, '授業の日時を変更しました', '新しい日時です', 'schedule', { type, targets: [{ id: l.id, version: l.version }] }, extra); const q = await recordEffects(h.db2, c.effects, c.now); return deliverEffects(h.env, h.db2, q, fetch, c.now); };
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-10', start: '12:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', force: true });
  h.db2._sqlite.prepare("update lessons set status = 'decided'").run(); pushes.length = 0;
  const mails = () => h.mails().filter(m => m.to === 'parent@example.invalid' && /授業の日時を変更/.test(m.subject)).length;
  await push('lesson'); assert.deepEqual([pushes.length, mails()], [1, 0], 'ふだんはメールを増やさない');
  line.out = true; await push('lesson');
  assert.deepEqual([pushes.length, mails()], [1, 1]);
  assert.match(h.rows("select * from effects where kind = 'line' order by id desc limit 1")[0].error, /メールで送ります/);
  assert.equal(h.rows("select * from effects where kind = 'line' and status = 'failed'").length, 0, '送り直しに残さない');
  await push('requestAck', { lineOnly: true }); assert.equal(mails(), 1, 'LINE だけの知らせはメールにしない');
});
