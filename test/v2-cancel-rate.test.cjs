'use strict';
// 作り直し（v2）: 取消料の自動計算（規約案 第4〜7条、docs/CANCELLATION_POLICY_DESIGN.md 4）。
// assets/v2/cancel-rate.js（画面と共通の式）・cf/v2/plan-calc.mjs（setRateFee）・schedule.mjs（キャンセル・開始を遅らせる・遅刻）・billing.mjs（請求の内訳）
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const rateLib = () => import(pathToFileURL(path.join(__dirname, '..', 'assets', 'v2', 'cancel-rate.js')).href);

// 11月（新しい決まり）の 18:00〜19:30、90分・4,500円の授業
async function world({ agreed = '2026-11' } = {}) {
  const h = await createV2(); const auth = await h.owner(); h.clock = at('2026-10-20T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  if (agreed) h.agreeRule(kid.id, agreed);
  const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 8, minutes: 90, fee: 4500 })).line;
  const cur = h.rows('select * from planLines where id = ?', line.id)[0];
  await h.ok('billing/plans/consent', { auth, id: line.id, version: cur.version, consentDate: '2026-10-20', consenterName: '架空 保護者', consentedAt: '2026-10-20T09:00:00+09:00', via: '保護者ページ' });
  const lesson = async (date, extra = {}) => {
    const keep = h.clock; h.clock = at('2026-10-20T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start: '18:00', minutes: 90, subject: '数学', deliveryMode: 'in_person', force: true, ...extra });
    const l = h.rows('select * from lessons where studentId = ? and date = ? and start = ?', kid.id, date, extra.start || '18:00')[0];
    await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
    h.clock = keep;
    return h.rows('select * from lessons where id = ?', l.id)[0];
  };
  const get = id => h.rows('select * from lessons where id = ?', id)[0];
  const fee = id => { const f = h.rows('select * from cancellationFees where lessonId = ?', id)[0]; return f ? { ...f, parts: JSON.parse(f.parts) } : null; };
  const k = new URL(kid.link).searchParams.get('k');
  return { h, auth, kid, parent, k, lesson, get, fee };
}

test('the rate: free until 23:00 the day before, 25% until 3 hours before, then up by the minute to 100% at the start', async () => {
  const { cancelRate, cancelAmount, ratePct } = await rateLib();
  const r = t => ratePct(cancelRate('2026-11-10', '18:00', at(t)));
  assert.deepEqual([r('2026-11-09T23:00:00'), r('2026-11-09T23:01:00'), r('2026-11-10T15:00:00'), r('2026-11-10T16:00:00'), r('2026-11-10T17:00:00'), r('2026-11-10T17:30:00'), r('2026-11-10T18:00:00'), r('2026-11-10T19:00:00')],
    [0, 25, 25, 50, 75, 87.5, 100, 100]);
  assert.equal(ratePct(cancelRate('2026-11-10', '18:00', null)), 100, '連絡なしは100%');
  assert.ok(cancelRate('2026-11-10', '18:00', at('2026-11-10T15:01:00')) > cancelRate('2026-11-10', '18:00', at('2026-11-10T15:00:00')), '3時間前を過ぎると1分ごとに上がる');
  // 例（規約案 別表1）: 90分・4,500円
  assert.deepEqual([180, 360, 540, 630, 720].map(x => cancelAmount(4500, 90, 90, x)), [1125, 2250, 3375, 3937, 4500], '1円未満は切り捨て（r16）');
  assert.equal(cancelAmount(4500, 90, 30, 540), 1125, '30分だけ取り消すと3分の1');
  assert.equal(cancelAmount(4500, 90, 30, 0), 0);
});

test('cancelling: a family cancel is priced at the time it arrives; staff record the time of a LINE notice or no notice; a notice before 23:00 is a rest', async () => {
  const { h, auth, parent, lesson, get, fee } = await world();
  const a = await lesson('2026-11-10'), b = await lesson('2026-11-11'), c = await lesson('2026-11-12');
  h.clock = at('2026-11-10T17:00:00');
  const r = await h.ok('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'cancel', note: '部活が長引きます' });
  assert.equal(r.fee.amount, 3375, '開始1時間前は75%');
  let f = fee(a.id);
  assert.deepEqual([f.rule, f.decision, f.decidedBy, f.amount, f.baseFee, f.parts.length, f.parts[0].reason, f.parts[0].minutes], ['rate', 'charge', 'system:auto', 3375, 4500, 1, 'cancel', 90], '判断待ちにしない');
  assert.match(h.mails().at(-1).body, /キャンセル料 3,375円/, '教室にも金額を知らせる');
  const rq = h.rows("select id from lessonRequests where lessonId = ? and kind = 'cancel'", a.id)[0];
  await h.ok('family/lessons/withdraw', { auth: parent, requestId: rq.id });
  assert.equal(fee(a.id), null, '取り下げたら取消料も消える');
  // 教室が記録する: LINE で 11/11 17:30 に受けた連絡を、18:10 に記録
  h.clock = at('2026-11-11T18:10:00');
  assert.equal((await h.call('schedule/lessons/cancel', { auth, id: b.id, version: get(b.id).version, receivedAt: '2026-11-11T18:20' })).error.code, 'futureTime');
  assert.equal((await h.call('schedule/lessons/cancel', { auth, id: b.id, version: get(b.id).version, receivedAt: '2026-11-10T22:50' })).error.code, 'useRest', '前日23時までならお休み');
  const cb = await h.ok('schedule/lessons/cancel', { auth, id: b.id, version: get(b.id).version, receivedAt: '2026-11-11T17:30' });
  assert.equal(cb.fee.amount, 3937);
  assert.match(h.mails().at(-1).body, /キャンセル料は 3,937円です（17:30 にご連絡、率 87.5%）/);
  h.clock = at('2026-11-12T19:00:00');
  const cc = await h.ok('schedule/lessons/cancel', { auth, id: c.id, version: get(c.id).version, noNotice: true });
  assert.equal(cc.fee.amount, 4500, '連絡のない欠席は100%');
  assert.match(h.mails().at(-1).body, /ご連絡がなかったため率 100%/);
  assert.equal(fee(c.id).type, 'noshow');
});

// 開始を遅らせる相談（長さを保つ。規約 第13条2項）は LINE のトークで受け、合意したら塾が時刻を直す。連絡を受けた時刻を入れる
// （保護者ページの「開始を遅らせたい」は 2026-11-30 に外した。保護者ページからは遅刻の連絡だけ）
test('a start delayed at the family request costs the delayed minutes at the rate of the request time; moving it again is measured from the first start', async () => {
  const { h, auth, lesson, get, fee } = await world();
  const a = await lesson('2026-11-10');
  h.clock = at('2026-11-10T17:20:00');
  const l = get(a.id);
  const u = await h.ok('schedule/lessons/update', { auth, id: l.id, version: l.version, date: l.date, start: '18:30', minutes: 90, subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId, lateStart: true, receivedAt: '2026-11-10T17:00' });
  assert.equal(u.fee.amount, 1125, '連絡の 17:00（75%）で、30分ぶん');
  assert.deepEqual([fee(a.id).parts[0].reason, fee(a.id).parts[0].start, fee(a.id).parts[0].receivedAt], ['delay', '18:00', new Date(at('2026-11-10T17:00:00')).toISOString()]);
  assert.match(h.mails().at(-1).body, /開始を遅らせた分の取消料は 1,125円です/);
  const l2 = get(a.id);
  await h.ok('schedule/lessons/update', { auth, id: l2.id, version: l2.version, date: l2.date, start: '18:45', minutes: 90, subject: l2.subject, kind: l2.kind, deliveryMode: l2.deliveryMode, staffId: l2.staffId, lateStart: true });
  assert.deepEqual([fee(a.id).amount, fee(a.id).parts.length, fee(a.id).parts[0].minutes], [1687, 1, 45], '最初の 18:00 から45分');
  // 塾の都合で動かす（lateStart なし）なら取消料はかからない
  const b = await lesson('2026-11-11');
  h.clock = at('2026-11-11T12:00:00');
  const lb = get(b.id);
  const ub = await h.ok('schedule/lessons/update', { auth, id: lb.id, version: lb.version, date: lb.date, start: '18:30', minutes: 90, subject: lb.subject, kind: lb.kind, deliveryMode: lb.deliveryMode, staffId: lb.staffId });
  assert.equal(ub.fee, undefined); assert.equal(fee(b.id), null);
});

test('lateness: the lesson ends on time, the lost minutes leave the lesson fee and cost the rate of the notice; the bill shows both', async () => {
  const { h, auth, kid, lesson, get, fee } = await world();
  const a = await lesson('2026-11-10'), b = await lesson('2026-11-12');
  h.clock = at('2026-11-10T17:50:00');
  assert.equal((await h.call('schedule/lessons/tardy', { auth, id: a.id, version: get(a.id).version, lateMinutes: 30 })).error.code, 'notStarted');
  h.clock = at('2026-11-10T18:40:00');
  assert.equal((await h.call('schedule/lessons/tardy', { auth, id: a.id, version: get(a.id).version, lateMinutes: 90 })).error.code, 'badMinutes', '来なかったらキャンセル');
  const t = await h.ok('schedule/lessons/tardy', { auth, id: a.id, version: get(a.id).version, lateMinutes: 30, receivedAt: '2026-11-10T17:30' });
  assert.deepEqual([t.fee.amount, t.lesson.lostMinutes], [1312, 30], '17:30 の連絡（87.5%）');
  await h.ok('schedule/lessons/tardy', { auth, id: a.id, version: get(a.id).version, lateMinutes: 0 });
  assert.deepEqual([fee(a.id), get(a.id).lostMinutes], [null, 0], '0分で取り消し');
  await h.ok('schedule/lessons/tardy', { auth, id: a.id, version: get(a.id).version, lateMinutes: 30, receivedAt: '2026-11-10T17:30' });
  await h.ok('schedule/lessons/done', { auth, id: a.id, version: get(a.id).version });
  h.clock = at('2026-11-12T18:30:00');
  await h.ok('schedule/lessons/tardy', { auth, id: b.id, version: get(b.id).version, lateMinutes: 30, noNotice: true });
  await h.ok('schedule/lessons/done', { auth, id: b.id, version: get(b.id).version });
  h.clock = at('2026-12-02T12:00:00');
  const p = (await h.ok('billing/family', { auth, familyId: kid.familyId, month: '2026-11' })).preview;
  const items = p.students[0].items.map(i => [i.kind, i.amount, i.label]);
  assert.deepEqual(items, [['lesson', 3000, ''], ['cancelFee', 1312, '取消料（遅刻 30分）'], ['lesson', 3000, ''], ['cancelFee', 1500, '取消料（遅刻 30分）']], '連絡なしに30分遅れると合計は予定どおりの 4,500円');
  assert.deepEqual([p.total, p.canConfirm], [3000 + 1312 + 3000 + 1500, true]);
});

test('lessons before the start date of the new rule keep the old fees, and teachers record lateness only for their own lessons', async () => {
  const { h, auth, parent, lesson, get, fee } = await world();
  const old = await lesson('2026-10-28');
  h.clock = at('2026-10-28T17:00:00');
  await h.ok('family/lessons/request', { auth: parent, lessonId: old.id, kind: 'cancel', note: '熱が出ました' });
  assert.deepEqual([fee(old.id).rule, fee(old.id).standardAmount, fee(old.id).decision], ['', 1000, 'pending'], '10月の授業は今までどおり');
  const old2 = await lesson('2026-10-29');
  h.clock = at('2026-10-29T18:30:00');
  assert.equal((await h.call('schedule/lessons/tardy', { auth, id: old2.id, version: get(old2.id).version, lateMinutes: 10 })).error.code, 'oldRule');
  // 講師: 自分の担当だけ
  const teacherAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid');
  const teacher = (await h.ok('staff/me', { auth: teacherAuth })).me;
  const mine = await lesson('2026-11-10', { staffId: teacher.id }), other = await lesson('2026-11-10', { start: '20:00' });
  h.clock = at('2026-11-10T20:30:00');
  assert.equal((await h.call('schedule/lessons/tardy', { auth: teacherAuth, id: other.id, version: get(other.id).version, lateMinutes: 10 })).error.code, 'forbidden');
  await h.ok('schedule/lessons/tardy', { auth: teacherAuth, id: mine.id, version: get(mine.id).version, lateMinutes: 10, noNotice: true });
  assert.equal(fee(mine.id).amount, 500);
});

test('the new rule follows each family: no consent or a later month keeps the old fee and the old screen; the month of the conditions starts the rate', async () => {
  const none = await world({ agreed: '' });
  const n1 = await none.lesson('2026-11-10');
  none.h.clock = at('2026-11-10T17:00:00');
  assert.equal((await none.h.ok('schedule/staff/range', { auth: none.auth, from: '2026-11-01', to: '2026-11-30' })).rateMonths[none.kid.id], undefined);
  const seen = (await none.h.ok('family/schedule', { auth: none.parent, from: '2026-11-01', to: '2026-11-30' })).lessons.find(l => l.id === n1.id);
  assert.equal('feeBase' in seen, false, '金額の見積もりを出さない');
  await none.h.ok('family/lessons/request', { auth: none.parent, lessonId: n1.id, kind: 'cancel', note: '熱が出ました' });
  assert.deepEqual([none.fee(n1.id).rule, none.fee(n1.id).standardAmount, none.fee(n1.id).decision], ['', 1000, 'pending'], '同意のない家族は今までどおり、代表が判断');
  const n2 = await none.lesson('2026-11-11');
  none.h.clock = at('2026-11-11T18:30:00');
  assert.equal((await none.h.call('schedule/lessons/tardy', { auth: none.auth, id: n2.id, version: none.get(n2.id).version, lateMinutes: 10 })).error.code, 'oldRule');

  const later = await world({ agreed: '2026-12' });
  const nov = await later.lesson('2026-11-30'), dec = await later.lesson('2026-12-01');
  assert.equal((await later.h.ok('schedule/staff/range', { auth: later.auth, from: '2026-11-01', to: '2026-12-31' })).rateMonths[later.kid.id], '2026-12');
  later.h.clock = at('2026-11-30T17:00:00');
  const parent = (await later.h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' })).auth;
  await later.h.ok('family/lessons/request', { auth: parent, lessonId: nov.id, kind: 'cancel', note: '熱が出ました' });
  assert.deepEqual([later.fee(nov.id).rule, later.fee(nov.id).decision], ['', 'pending'], '適用の月より前は今までどおり');
  later.h.clock = at('2026-12-01T17:00:00');
  const parent2 = (await later.h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' })).auth;
  await later.h.ok('family/lessons/request', { auth: parent2, lessonId: dec.id, kind: 'cancel', note: '熱が出ました' });
  assert.deepEqual([later.fee(dec.id).rule, later.fee(dec.id).decision], ['rate', 'charge'], '適用の月からは新しい決まり');
});

// 遅刻の連絡（2026-11-30 本人「連絡が届いた時点で自動的に遅らせる設計…人が連絡の確認をするのを待たない」。規約 第15条）
test('a late notice applies the moment it arrives: the lesson ends on time, the late minutes cost the rate of the notice, and only one notice per lesson', async () => {
  const { h, parent, lesson, get, fee } = await world();
  const a = await lesson('2026-11-10');
  h.clock = at('2026-11-10T17:00:00');
  assert.deepEqual((await h.ok('family/schedule', { auth: parent, from: '2026-11-01', to: '2026-11-30' })).lessons.find(l => l.id === a.id).choices, ['late', 'cancel']);
  assert.equal((await h.call('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'late' })).error.code, 'badMinutes', '分数は選ぶ');
  assert.equal((await h.call('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'late', lateMinutes: 25 })).error.code, 'badMinutes', '決まった分数だけ');
  const r = await h.ok('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'late', lateMinutes: 30 });
  assert.equal(r.request.status, 'done', '塾の確認を待たない');
  assert.deepEqual(r.late, { minutes: 30, start: '18:30', end: '19:30' });
  assert.equal(r.fee.amount, 1125, '17:00（75%）の連絡で30分');
  const l = get(a.id);
  assert.deepEqual([l.start, l.minutes, l.lostMinutes, l.status], ['18:00', 90, 30, 'decided'], '予約はそのまま、行わない30分を記録');
  assert.deepEqual([fee(a.id).parts[0].reason, fee(a.id).parts[0].minutes, fee(a.id).decision], ['tardy', 30, 'charge']);
  assert.ok(h.mails().some(m => m.audience === 'staff' && m.subject.includes('【遅刻の連絡】') && m.body.includes('30分遅れます。18:30〜19:30')), '塾に知らせる');
  assert.equal(h.rows("select * from lessonRequests where status = 'open'").length, 0, '塾の対応待ちに残さない');
  assert.deepEqual((await h.ok('family/schedule', { auth: parent, from: '2026-11-01', to: '2026-11-30' })).lessons.find(x => x.id === a.id).choices, ['cancel'], '遅刻の連絡は1回。さらに遅れたら教室に直接');
  assert.equal((await h.call('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'late', lateMinutes: 45 })).error.code, 'notNow');
});

test('a late notice on an old-rule lesson records the late minutes only (no fee)', async () => {
  const { h, parent, lesson, get, fee } = await world({ agreed: '' });
  const a = await lesson('2026-11-10');
  h.clock = at('2026-11-10T17:00:00');
  const r = await h.ok('family/lessons/request', { auth: parent, lessonId: a.id, kind: 'late', lateMinutes: 15, note: '電車が遅れています' });
  assert.equal(r.fee, undefined);
  assert.equal(get(a.id).lostMinutes, 15);
  assert.equal(fee(a.id), null);
  assert.equal(h.rows("select note from lessonRequests where lessonId = ?", a.id)[0].note, '15分遅れる：電車が遅れています');
});

// 取消料がかかる連絡は保護者にも必ず知らせる（規約 第12条4項。2026-12-29 本人「キャンセル料が発生するようなものに関しては連絡が行くように」）
const toParent = h => h.mails().filter(m => m.to === 'parent@example.invalid');
test('a cancel or a late notice sent by the student with a fee mails the parent once; free changes and the parent’s own notices add no mail', async () => {
  const { h, parent, k, lesson, fee } = await world();
  const a = await lesson('2026-11-10'), b = await lesson('2026-11-11'), c = await lesson('2026-11-12'), d = await lesson('2026-11-13');
  h.clock = at('2026-11-09T12:00:00');
  let n = toParent(h).length;
  const free = await h.ok('student/lessons/request', { k, lessonId: d.id, kind: 'rest', note: '合宿' });
  assert.deepEqual([toParent(h).length, free.familyTold], [n, undefined], '取消料のかからないお休みではメールを増やさない');
  h.clock = at('2026-11-10T17:00:00');
  const r = await h.ok('student/lessons/request', { k, lessonId: a.id, kind: 'cancel', note: '部活が長引きます' });
  assert.deepEqual([r.fee.amount, r.familyTold, toParent(h).length], [3375, true, n + 1]);
  const m = toParent(h).at(-1);
  assert.equal(m.subject, '【ステップワイズ】キャンセルの連絡を受け付けました');
  assert.match(m.body, /架空 一郎さんの授業（生徒さん本人からの連絡）[\s\S]*11\/10[\s\S]*部活が長引きます[\s\S]*キャンセル料 3,375円 は、次の請求に入ります。/);
  h.clock = at('2026-11-11T17:00:00');
  await h.ok('student/lessons/request', { k, lessonId: b.id, kind: 'late', lateMinutes: 30 });
  assert.equal(toParent(h).length, n + 2);
  assert.match(toParent(h).at(-1).body, /生徒さん本人からの連絡[\s\S]*遅れる30分の取消料は 1,125円です/);
  h.clock = at('2026-11-12T17:00:00');
  const p = await h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' });
  await h.ok('family/lessons/request', { auth: p.auth, lessonId: c.id, kind: 'cancel', note: '熱が出ました' });
  assert.deepEqual([toParent(h).length, fee(c.id).amount], [n + 2, 3375], '保護者が自分で出した連絡ではメールを増やさない');
  assert.ok(parent);
});

test('on an old-rule lesson the parent hears of the student’s cancel at once, before the classroom decides the amount', async () => {
  const { h, k, lesson, fee } = await world({ agreed: '' });
  const a = await lesson('2026-11-10'), b = await lesson('2026-11-11');
  h.clock = at('2026-11-10T17:00:00');
  const n = toParent(h).length;
  const r = await h.ok('student/lessons/request', { k, lessonId: a.id, kind: 'cancel', note: '頭痛' });
  assert.deepEqual([fee(a.id).decision, r.fee, r.familyTold, toParent(h).length], ['pending', undefined, true, n + 1]);
  assert.match(toParent(h).at(-1).body, /キャンセル料の対象です。金額は塾で確かめてお知らせします。/);
  h.clock = at('2026-11-11T17:00:00');
  await h.ok('student/lessons/request', { k, lessonId: b.id, kind: 'late', lateMinutes: 15 });
  assert.equal(toParent(h).length, n + 1, '取消料のかからない遅刻では送らない');
});

test('the fee mail to the parent is dropped if the student’s cancel was withdrawn before it went out', async () => {
  const { h, k, lesson } = await world();
  const { currentNotice } = await import(pathToFileURL(path.join(__dirname, '..', 'cf', 'v2', 'notice-policy.mjs')).href);
  const a = await lesson('2026-11-10');
  h.clock = at('2026-11-10T16:00:00');
  const r = await h.ok('student/lessons/request', { k, lessonId: a.id, kind: 'cancel', note: '頭痛' });
  const item = { ...toParent(h).at(-1), held: false, testOnly: false };
  assert.equal(await currentNotice(h.db2, item, h.clock), true);
  await h.ok('student/lessons/withdraw', { k, requestId: r.request.id });
  assert.equal(await currentNotice(h.db2, item, h.clock), false);
});

test('lateness recorded by staff mails the parent the fee; the same record again, and a record set back to 0, send nothing', async () => {
  const { h, auth, k, lesson, get } = await world();
  const a = await lesson('2026-11-10'), b = await lesson('2026-11-11');
  h.clock = at('2026-11-10T18:40:00');
  const n = toParent(h).length, rec = (l, lateMinutes, receivedAt) => h.ok('schedule/lessons/tardy', { auth, id: l.id, version: get(l.id).version, lateMinutes, receivedAt });
  await rec(a, 30, '2026-11-10T17:30');
  assert.equal(toParent(h).length, n + 1);
  assert.equal(toParent(h).at(-1).subject, '【ステップワイズ】遅刻の取消料のお知らせ');
  assert.match(toParent(h).at(-1).body, /30分の遅刻のため、18:30〜19:30 の授業になりました。\n遅刻30分の取消料は 1,312円です（17:30 にご連絡、率 87.5%）。次の請求に入ります。/);
  await rec(a, 30, '2026-11-10T17:30');
  assert.equal(toParent(h).length, n + 1, '同じ内容をもう一度は送らない');
  await rec(a, 0);
  assert.equal(toParent(h).length, n + 1, '0分に戻しても送らない');
  // 生徒の連絡で知らせた遅刻を、塾が同じ内容で記録し直しても送らない
  h.clock = at('2026-11-11T17:00:00');
  await h.ok('student/lessons/request', { k, lessonId: b.id, kind: 'late', lateMinutes: 30 });
  h.clock = at('2026-11-11T18:40:00');
  await rec(b, 30, '2026-11-11T17:00');
  assert.equal(toParent(h).length, n + 2);
});
