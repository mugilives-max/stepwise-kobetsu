'use strict';
// 確定した授業の日時の変更の案（2026-11-30 本人「こちらが一方的に日時を変える形になってしまいましたね」→ 案 1）。
// 塾が案を出し、保護者が承認したら授業が動く。承認されるまでは、もとの日時のまま確定。時計は 2026-10-02 12:00（日本時間）から
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500, deliveryMode: 'online' })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const me = (await h.ok('staff/me', { auth })).me;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-09', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'online', staffId: me.id });
  const l0 = h.rows('select * from lessons')[0];
  await h.ok('schedule/lessons/decide', { auth, id: l0.id, version: l0.version });
  const req = (await h.ok('family/lessons/request', { auth: parent, lessonId: l0.id, kind: 'move', note: '16日の同じ時間にできますか' })).request;
  return { h, auth, kid, parent, id: l0.id, req };
}
const lessonOf = (h, id) => h.rows('select * from lessons').find(l => l.id === id);
const famLesson = async (h, parent, id) => (await h.ok('family/schedule', { auth: parent, to: '2026-10-31' })).lessons.find(l => l.id === id);

test('案を出しても授業はもとの日時のまま。保護者に案が届き、承認すると授業が動いて連絡が済む', async () => {
  const { h, auth, parent, id } = await world();
  const before = lessonOf(h, id);
  const r = await h.ok('schedule/lessons/offerMove', { auth, id, version: before.version, date: '2026-10-16', start: '17:00', minutes: 60, note: '16日で大丈夫です' });
  assert.equal(r.offer.status, 'open'); assert.equal(r.sent, true);
  const now = lessonOf(h, id);
  assert.deepEqual([now.date, now.start, now.status, now.version], ['2026-10-09', '17:00', 'decided', before.version], '承認までは動かない');
  const mail = h.mails().at(-1);
  assert.match(mail.subject, /授業の日時の変更の案/);
  assert.match(mail.body, /今の予定\n・10\/9\(金\) 17:00〜18:00 数学/);
  assert.match(mail.body, /変更の案\n・10\/16\(金\) 17:00〜18:00 数学/);
  assert.match(mail.body, /塾から：16日で大丈夫です/);
  const fl = await famLesson(h, parent, id);
  assert.equal(fl.offer.date, '2026-10-16');
  const staff = (await h.ok('schedule/staff/range', { auth })).openRequests;
  assert.equal(staff[0].offer.status, 'open', '連絡の一覧にも返事待ちが出る');

  const ok = await h.ok('family/lessons/answerMove', { auth: parent, offerId: r.offer.id, accept: true });
  assert.equal(ok.accepted, true);
  const moved = lessonOf(h, id);
  assert.deepEqual([moved.date, moved.start, moved.status], ['2026-10-16', '17:00', 'decided']);
  assert.equal((await h.ok('schedule/staff/range', { auth })).openRequests.length, 0, '日時の変更のお願いは済み');
  assert.equal(h.rows("select status from lessonMoves")[0].status, 'accepted');
  assert.equal(h.rows("select kind from effects where kind in ('calendarCreate', 'calendarPatch')").length, 2, 'カレンダーを直す（確定で 1、動かして 1）');
  assert.ok(h.mails().some(m => m.audience === 'staff' && m.subject.includes('【日時の変更】')), '塾に知らせる');
  assert.ok(!h.mails().some(m => m.audience === 'family' && m.subject.includes('授業の日時を変更しました')), 'LINE でつながっていなければ、承認のあとのメールは出さない（完了の画面で足りる）');
  assert.equal((await famLesson(h, parent, id)).offer, undefined);
  assert.equal((await h.call('family/lessons/answerMove', { auth: parent, offerId: r.offer.id, accept: true })).error.code, 'stale');
});

test('見送るときは都合を添える。連絡は開いたまま、塾には見送りと一言が見え、次の案を出せる', async () => {
  const { h, auth, parent, id } = await world();
  const l = lessonOf(h, id);
  const r = await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-17', start: '10:00', minutes: 60 });
  assert.equal((await h.call('family/lessons/answerMove', { auth: parent, offerId: r.offer.id, accept: false })).error.code, 'needNote');
  await h.ok('family/lessons/answerMove', { auth: parent, offerId: r.offer.id, accept: false, note: '17日は部活です。16日の夕方なら' });
  assert.equal(lessonOf(h, id).date, '2026-10-09', '授業は動かない');
  const range = await h.ok('schedule/staff/range', { auth });
  assert.equal(range.openRequests.length, 1, '連絡は開いたまま');
  assert.equal(range.openRequests[0].offer.status, 'declined');
  assert.equal(range.lessons.find(x => x.id === id).offer.answerNote, '17日は部活です。16日の夕方なら');
  assert.ok(h.mails().some(m => m.audience === 'staff' && m.subject.includes('【日時の変更の案】')));
  assert.equal((await famLesson(h, parent, id)).offer, undefined, '見送った案は保護者には出さない');
  const r2 = await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-16', start: '18:00', minutes: 60 });
  assert.equal((await famLesson(h, parent, id)).offer.id, r2.offer.id);
});

test('新しい案を出すと前の案は取り下げ。授業がほかの操作で変わった案・取り下げた案は使えず、届く前なら送らない', async () => {
  const { h, auth, parent, id } = await world();
  const l = lessonOf(h, id);
  const a = await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-16', start: '17:00', minutes: 60 });
  const b = await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-16', start: '18:00', minutes: 60 });
  assert.deepEqual(h.rows('select status from lessonMoves order by createdAt, id').map(x => x.status).sort(), ['open', 'withdrawn']);
  assert.equal((await h.call('family/lessons/answerMove', { auth: parent, offerId: a.offer.id, accept: true })).error.code, 'stale');
  const { currentNotice } = await import('../cf/v2/notice-policy.mjs');
  const item = { kind: 'mail', audience: 'family', to: 'parent@example.invalid', notice: { type: 'moveOffer', targets: [{ id: b.offer.id }] } };
  assert.equal(await currentNotice(h.db2, item, h.clock), true);
  // 塾が LINE などで合意して、直接直した
  await h.ok('schedule/lessons/update', { auth, id, version: l.version, date: '2026-10-15' });
  assert.equal(await currentNotice(h.db2, item, h.clock), false, '授業が変わったら、案のお知らせは送らない');
  assert.equal((await famLesson(h, parent, id)).offer, undefined);
  assert.equal((await h.call('family/lessons/answerMove', { auth: parent, offerId: b.offer.id, accept: true })).error.code, 'stale');
  const l2 = lessonOf(h, id);
  const c = await h.ok('schedule/lessons/offerMove', { auth, id, version: l2.version, date: '2026-10-22', start: '17:00', minutes: 60 });
  await h.ok('schedule/lessons/withdrawMove', { auth, offerId: c.offer.id });
  assert.equal((await h.call('family/lessons/answerMove', { auth: parent, offerId: c.offer.id, accept: true })).error.code, 'stale');
});

test('案は確定した授業だけ・これからの日時だけ・今と違う日時だけ。ほかの家族は答えられない', async () => {
  const { h, auth, kid, id } = await world();
  const l = lessonOf(h, id);
  assert.equal((await h.call('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-09', start: '17:00', minutes: 60 })).error.code, 'same');
  assert.equal((await h.call('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-01', start: '17:00', minutes: 60 })).error.code, 'past');
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-20', start: '17:00', minutes: 60, subject: '英語', deliveryMode: 'online' });
  const p = h.rows("select * from lessons where status = 'proposed'")[0];
  assert.equal((await h.call('schedule/lessons/offerMove', { auth, id: p.id, version: p.version, date: '2026-10-21', start: '17:00', minutes: 60 })).error.code, 'badStatus');
  const r = await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-16', start: '17:00', minutes: 60 });
  const fam2 = (await h.ok('admin/families/create', { auth, name: '別家', email: 'other@example.invalid' })).family;
  const other = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam2.id }), h.mails().at(-1))), password: 'family password 2' })).auth;
  assert.equal((await h.call('family/lessons/answerMove', { auth: other, offerId: r.offer.id, accept: true })).error.code, 'notFound');
});

test('delete removes the lesson together with its offers (lessonMoves points at lessons)', async () => {
  const { h, auth, id } = await world();
  const l = lessonOf(h, id);
  await h.ok('schedule/lessons/offerMove', { auth, id, version: l.version, date: '2026-10-16', start: '17:00', minutes: 60 });
  await h.ok('schedule/lessons/delete', { auth, id, version: l.version });
  assert.equal(h.rows('select * from lessons').filter(x => x.id === id).length, 0);
  assert.equal(h.rows('select * from lessonMoves').length, 0);
});
