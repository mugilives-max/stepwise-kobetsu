'use strict';
// 調整中・確認待ちの授業を、毎晩 22 時に代表のカレンダーへ写す（2026-11-14 本人「調整中の授業も１日の終わりとかにカレンダーに反映してほしい」）。cf/v2/tentative-calendar.mjs
// - 調整中・確認待ちが【調整中】【確認待ち】の題名で入る（下書きは設定で選んだときだけ）。【塾】は付けない（Kura が授業として数えるため）
// - 日時が変われば作り直し、お休み・キャンセル・削除で消え、確定するとその場で消えて【塾】の予定に替わる
// - 保護者・生徒へのメールは 1 通も増えない
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const GOOGLE_ID = /^[a-v0-9]{5,1024}$/;
const GAS = { GAS_URL: 'https://gas.example.invalid', SYNC_KEY: 'x'.repeat(30) };
// Apps Script（gas-effects/Code.gs）の代わり。カレンダーを Map で持つ（予定 ID の規則と、消えた ID を使い回せないことも Google と同じに確かめる）
function fakeCalendar() {
  const events = new Map(), used = new Set(), calls = [];
  const fetcher = async (url, init) => {
    const req = JSON.parse(init.body), writebacks = [], results = [];
    for (const it of req.items) {
      calls.push(it.kind);
      let status = 'sent', error = '';
      if (it.kind === 'calendarCreate') {
        if (!GOOGLE_ID.test(String(it.body.id || '')) || used.has(it.body.id)) { status = 'failed'; error = 'Invalid or duplicate id'; }
        else { used.add(it.body.id); events.set(it.body.id, it.body); writebacks.push({ marker: it.marker, eventId: it.body.id + '@google.com', meetUrl: '' }); }
      } else if (it.kind === 'calendarDelete') events.delete(String(it.eventId).split('@')[0]);
      else if (it.kind === 'mail') calls.push('MAIL:' + it.to);
      results.push({ id: it.deliveryId, status, error });
    }
    return { ok: true, json: async () => ({ ok: true, done: results.filter(r => r.status === 'sent').length, writebacks, failed: [], results }) };
  };
  return { events, calls, fetcher, titles: () => [...events.values()].map(e => e.summary).sort() };
}

async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.db2._sqlite.prepare("insert into settings (key, value, updatedAt) values ('live', '1', '')").run();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500, deliveryMode: 'in_person' })).student;
  const me = (await h.ok('staff/me', { auth })).me;
  const base = { auth, studentId: kid.id, minutes: 90, subject: '数学', deliveryMode: 'in_person', staffId: me.id };
  const { syncTentativeCalendar } = await import('../cf/v2/tentative-calendar.mjs');
  const cal = fakeCalendar();
  const sync = () => syncTentativeCalendar(GAS, h.env.DB2, h.clock, cal.fetcher);
  const lessonAt = (date, start) => h.rows('select * from lessons where date = ? and start = ?', date, start)[0];
  const mailCount = () => h.rows("select count(*) n from effects where kind = 'mail'")[0].n;
  return { h, auth, kid, base, cal, sync, lessonAt, mailCount };
}

test('調整中・確認待ちが入り、下書きは入らない。題名・色・予定なしで確定と見分けられ、メールは増えない', async () => {
  const { h, base, cal, sync, mailCount } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-10', start: '18:00', send: 'ask' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-11', start: '18:00', send: 'hold' });
  const mails = mailCount();
  const r = await sync();
  assert.deepEqual([r.created, r.sent, r.failed], [2, 2, 0]);
  assert.deepEqual(cal.titles(), ['【確認待ち】架空 一郎さん 数学 (対面)', '【調整中】架空 一郎さん 数学 (対面)']);
  for (const e of cal.events.values()) {
    assert.equal(e.transparency, 'transparent');
    assert.equal(e.colorId, '8');
    assert.deepEqual(e.reminders, { useDefault: false, overrides: [] });
    assert.doesNotMatch(e.summary, /【塾】/);
    assert.ok(!e.conferenceData);
  }
  const one = [...cal.events.values()].find(e => e.summary.startsWith('【調整中】'));
  assert.equal(one.start.dateTime, '2026-10-09T09:00:00.000Z');
  assert.equal(one.end.dateTime, '2026-10-09T10:30:00.000Z');
  assert.equal(mailCount(), mails, 'メールは増えない');
  assert.ok(!cal.calls.some(k => k.startsWith('MAIL')));
  // 2 回目は何もしない
  const again = await sync();
  assert.deepEqual([again.kept, again.created, again.recreated, again.deleted], [2, 0, 0, 0]);
  assert.equal(cal.events.size, 2);
});

test('日時を変えると作り直し、お休み・削除で消え、確定するとその場で消えて【塾】に替わる', async () => {
  const { h, auth, base, cal, sync, lessonAt } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-10', start: '18:00', send: 'show' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-12', start: '18:00', send: 'show' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-13', start: '18:00', send: 'show' });
  await sync();
  assert.equal(cal.events.size, 4);
  // 日時の変更
  let l = lessonAt('2026-10-09', '18:00');
  await h.ok('schedule/lessons/update', { ...base, id: l.id, version: l.version, date: '2026-10-09', start: '19:00' });
  // お休み
  l = lessonAt('2026-10-12', '18:00');
  await h.ok('schedule/lessons/rest', { auth, id: l.id, version: l.version });
  // 入力ミスの削除
  l = lessonAt('2026-10-13', '18:00');
  await h.ok('schedule/lessons/delete', { auth, id: l.id, version: l.version });
  const r = await sync();
  assert.deepEqual([r.recreated, r.deleted, r.kept], [1, 2, 1]);
  assert.equal(cal.events.size, 2);
  assert.ok([...cal.events.values()].some(e => e.start.dateTime === '2026-10-09T10:00:00.000Z'));
  // 確定: その場で調整中の予定を消し、【塾】の予定を作る（次の晩を待たない）
  l = lessonAt('2026-10-10', '18:00');
  const tent = h.rows('select eventId from tentativeEvents where lessonId = ?', l.id)[0].eventId;
  await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
  const queued = h.rows("select payload from effects where status = 'pending' and kind like 'calendar%' order by id").map(x => JSON.parse(x.payload));
  assert.deepEqual(queued.map(x => x.kind), ['calendarDelete', 'calendarCreate']);
  assert.equal(queued[0].eventId, tent);
  assert.match(queued[1].body.summary, /^【塾】/);
  assert.equal(h.rows('select count(*) n from tentativeEvents where lessonId = ?', l.id)[0].n, 0);
  const after = await sync();
  assert.deepEqual([after.created, after.deleted, after.kept], [0, 0, 1]);
});

test('設定で下書きも入れる・止める。テスト用の家族の授業と、過ぎた授業には触らない', async () => {
  const { h, auth, base, cal, sync } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-11', start: '18:00', send: 'hold' });
  const tf = (await h.ok('admin/families/create', { auth, name: 'テスト家', email: 'test@example.invalid' })).family;
  h.db2._sqlite.prepare('update families set testOnly = 1 where id = ?').run(tf.id);
  const tk = (await h.ok('admin/students/create', { auth, familyId: tf.id, familyName: '【テスト】', givenName: '花子', baseRate30: 1500, deliveryMode: 'in_person' })).student;
  await h.ok('schedule/lessons/create', { ...base, studentId: tk.id, date: '2026-10-09', start: '20:00', send: 'show' });
  await sync();
  assert.deepEqual(cal.titles(), ['【調整中】架空 一郎さん 数学 (対面)']);
  h.db2._sqlite.prepare("insert into settings (key, value, updatedAt) values ('calendarTentative', 'held', '')").run();
  await sync();
  assert.deepEqual(cal.titles(), ['【下書き】架空 一郎さん 数学 (対面)', '【調整中】架空 一郎さん 数学 (対面)']);
  // 10/9 の授業が過ぎたあと（10/10 の夜）: 過ぎた予定は残し、表から外すだけ
  h.clock = Date.parse('2026-10-10T13:00:00Z');
  const r = await sync();
  assert.deepEqual([r.forgotten, r.deleted, r.kept], [1, 0, 1]);
  assert.equal(cal.events.size, 2);
  h.db2._sqlite.prepare("update settings set value = 'off' where key = 'calendarTentative'").run();
  const off = await sync();
  assert.deepEqual([off.mode, off.deleted], ['off', 1]);
  assert.deepEqual(cal.titles(), ['【調整中】架空 一郎さん 数学 (対面)']); // 過ぎた 10/9 の予定だけが残る
});

test('作成が送れなかった予定は、次の晩に新しい ID で作り直す（前の頼みは取り下げ、二重にしない）', async () => {
  const { h, base, cal, sync } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  const { syncTentativeCalendar } = await import('../cf/v2/tentative-calendar.mjs');
  const down = async () => { throw new Error('network down'); };
  const r = await syncTentativeCalendar(GAS, h.env.DB2, h.clock, down);
  assert.equal(r.sent, 0);
  const first = h.rows('select * from tentativeEvents')[0];
  assert.equal(h.rows('select status from effects where id = ?', first.effectId)[0].status, 'failed');
  h.db2._sqlite.prepare("update effects set deliveryState = 'failed' where id = ?").run(first.effectId); // 未送信と確かめられたもの
  const again = await sync();
  assert.deepEqual([again.recreated, again.sent], [1, 2]); // 前の ID の削除（無ければそのまま）と、新しい作成
  assert.equal(cal.events.size, 1);
  assert.equal(h.rows('select status from effects where id = ?', first.effectId)[0].status, 'dismissed');
  assert.notEqual(h.rows('select eventId from tentativeEvents')[0].eventId, first.eventId);
});

test('調整中の授業を動かすと、毎晩を待たずにその場で写しも動く（2026-11-27 本人「カレンダーに調整中のやつが残ってるので二重で登録されちゃう」）', async () => {
  const { h, base, cal, sync, lessonAt } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  await sync();
  assert.deepEqual([...cal.events.values()].map(e => e.start.dateTime), ['2026-10-09T09:00:00.000Z']);
  const l = lessonAt('2026-10-09', '18:00');
  // 本物の Worker と同じに、応答のあとの仕事（ctx.waitUntil）を待つ
  const { handleV2 } = await import('../cf/v2/index.mjs');
  const waits = [], ctx = { waitUntil: p => waits.push(p) };
  const realNow = Date.now, realFetch = globalThis.fetch; Date.now = () => h.clock; globalThis.fetch = cal.fetcher;
  try {
    const body = { auth: base.auth, id: l.id, version: l.version, date: l.date, start: '19:30', minutes: l.minutes, subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId };
    const res = await handleV2(new Request('https://api.example.invalid/v2/schedule/lessons/update', { method: 'POST', body: JSON.stringify(body) }), { ...h.env, ...GAS }, ctx);
    assert.equal((await res.json()).ok, true);
    await Promise.all(waits);
  } finally { Date.now = realNow; globalThis.fetch = realFetch; }
  assert.deepEqual([...cal.events.values()].map(e => e.start.dateTime), ['2026-10-09T10:30:00.000Z'], '前の時刻の写しは消え、新しい時刻だけが残る');
});

test('生徒のテストは【テスト】の終日の予定で写り、行事・授業ができない日は写らない。消すと消え、終わったテストは残す（2026-11-27 本人）', async () => {
  const { h, auth, kid, cal, sync } = await world();
  const add = (kind, title, date, dateTo = date) => h.ok('schedule/events/add', { auth, studentId: kid.id, kind, title, date, dateTo });
  await add('test', '期末テスト', '2026-10-15', '2026-10-16');
  await add('event', '修学旅行', '2026-10-20');
  await add('unavailable', '高校説明会', '2026-10-21');
  const r = await sync();
  assert.equal(r.failed, 0);
  const tests = [...cal.events.values()].filter(e => e.summary.startsWith('【テスト】'));
  assert.deepEqual(tests.map(e => [e.summary, e.start.date, e.end.date, e.transparency]), [['【テスト】期末テスト（架空 一郎さん）', '2026-10-15', '2026-10-17', 'transparent']]);
  assert.equal(cal.titles().filter(t => /修学旅行|高校説明会/.test(t)).length, 0, '行事・授業ができない日は写さない');
  assert.equal((await sync()).kept, 1, '同じなら触らない');
  // 終わったテストは消さずに表から外す
  h.clock = Date.parse('2026-10-18T00:00:00+09:00');
  const later = await sync();
  assert.deepEqual([later.forgotten, later.deleted], [1, 0]);
  assert.equal([...cal.events.values()].filter(e => e.summary.startsWith('【テスト】')).length, 1);
  // 消すと消える
  await add('test', '北辰テスト', '2026-11-08');
  await sync();
  const ev = h.rows("select id from sharedEvents where title = '北辰テスト'")[0];
  await h.ok('schedule/events/delete', { auth, id: ev.id });
  const gone = await sync();
  assert.equal(gone.deleted, 1);
  assert.equal([...cal.events.values()].filter(e => e.summary.includes('北辰')).length, 0);
});

test('同じテスト（題名・日付が同じ）を受ける生徒は 1 つの予定にまとまり、名前は説明欄に。1 人増えると作り直す（2026-11-27 本人）', async () => {
  const { h, auth, kid, cal, sync } = await world();
  const fam = h.rows(`select familyId from students where id = '${kid.id}'`)[0].familyId;
  const sib = (await h.ok('admin/students/create', { auth, familyId: fam, familyName: '架空', givenName: '花子', baseRate30: 1500 })).student;
  const add = (s, title, date) => h.ok('schedule/events/add', { auth, studentId: s.id, kind: 'test', title, date, dateTo: date });
  await add(kid, '北辰テスト（3年7回）', '2026-12-06');
  await sync();
  assert.deepEqual(cal.titles().filter(t => t.startsWith('【テスト】')), ['【テスト】北辰テスト（3年7回）（架空 一郎さん）']);
  await add(sib, '北辰テスト（3年7回）', '2026-12-06');
  const r = await sync();
  assert.equal(r.recreated + r.created + r.deleted >= 1, true);
  const tests = [...cal.events.values()].filter(e => e.summary.startsWith('【テスト】'));
  assert.deepEqual(tests.map(e => e.summary), ['【テスト】北辰テスト（3年7回）（2人）'], '三重にしない');
  assert.match(tests[0].description, /受ける生徒: 架空 一郎さん・架空 花子さん/);
});

test('写しが 2 つ同時に走っても、予定は 1 つだけできる（2026-11-27 同じテストの予定が 2 つできたことから）', async () => {
  const { h, base, cal, sync } = await world();
  await h.ok('schedule/lessons/create', { ...base, date: '2026-10-09', start: '18:00', send: 'show' });
  await Promise.all([sync(), sync()]);
  assert.equal(cal.events.size, 1);
});
