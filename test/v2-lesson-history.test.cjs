'use strict';
// 授業の履歴と、お休みを元に戻す（2027-01-02 本人「実施済みにしちゃってるけど、間違えて取り消すみたいな時に、やっぱりそのログが残るような仕組みを」）。
// いつ・だれが・何から何へ・なぜ が残り、代表の予定の画面で読める。請求・給与の計算は変わらない。
// 生徒・宛先はすべて架空（example.invalid）。cf/v2/lesson-history.mjs、cf/v2/schedule.mjs の schedule/lessons/unrest・reason
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
async function world() {
  const h = await createV2(), auth = await h.owner();
  const me = (await h.ok('staff/me', { auth })).me;
  const tAuth = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid'), t = (await h.ok('staff/me', { auth: tAuth })).me;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '一郎', baseRate30: 1750 })).student;
  const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
  const lesson = async (date, start = '17:00') => {
    const keep = h.clock; h.clock = at('2026-09-01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: t.id, send: 'decide', force: true });
    h.clock = keep;
    return h.rows('select * from lessons where studentId = ? and date = ? and start = ?', kid.id, date, start)[0];
  };
  const row = id => h.rows('select * from lessons where id = ?', id)[0];
  const range = async (a = auth) => (await h.ok('schedule/staff/range', { auth: a, from: '2026-09-01', to: '2026-09-30' })).lessons;
  const view = async id => (await range()).find(x => x.id === id);
  const act = (route, id, more = {}) => h.call('schedule/lessons/' + route, { auth, id, version: row(id).version, ...more });
  const ok = async (...a) => { const r = await act(...a); assert.equal(r.ok, true, JSON.stringify(r.error)); return r; };
  const money = async () => ({ bill: (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' })).preview, pay: (await h.ok('payroll/staff', { auth, staffId: t.id, month: '2026-09' })).preview });
  const outside = () => h.rows("select kind from effects where kind in ('mail', 'line')").length;
  const plan = async () => {
    await h.ok('payroll/rates/save', { auth, staffId: t.id, startsOn: '2026-09', lessonHourly: 2000, meetingHourly: 1500 });
    const line = (await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-09-01', endDate: '2026-09-30', count: 4, minutes: 60, fee: 3200 })).line;
    await h.ok('billing/plans/consent', { auth, id: line.id, version: h.rows('select version from planLines where id = ?', line.id)[0].version, consenterName: '架空 保護者', consentedAt: '2026-09-01T09:00:00+09:00', consentDate: '2026-09-01', via: '電話' });
  };
  return { h, auth, me, t, tAuth, fam, kid, parent, lesson, row, range, view, act, ok, money, outside, plan };
}
const steps = l => l.history.map(e => e.changes.map(c => [c.from, c.to]).flat());

test('実施済み（自動）→ お休み → 元に戻す: いつ・だれが・何から何へ・なぜが画面に出る。請求と給与は元とまったく同じ', async () => {
  const w = await world(), { h, me, view, ok, money } = w;
  await w.plan();
  await w.lesson('2026-09-08'); const l = await w.lesson('2026-09-15');
  h.db2._sqlite.prepare("update lessons set calendarEventId = 'evt15@google.com' where id = ?").run(l.id);
  h.clock = at('2026-09-16T10:00:00');
  let v = await view(l.id);
  assert.deepEqual([v.status, v.autoDone, v.history], ['done', true, undefined], '自動の印だけ。直していない授業に履歴は出さない');
  const before = await money(), sent = w.outside();
  assert.deepEqual([before.bill.total, before.pay.lessonMinutes], [6400, 120]);

  h.clock = at('2026-09-16T10:05:00');
  await ok('rest', l.id);
  v = await view(l.id);
  assert.deepEqual(steps(v), [['decided', 'done'], ['done', 'rested']]);
  assert.deepEqual(v.history.map(e => [e.who, e.auto]), [['自動', true], [me.name, false]]);
  assert.equal(v.history[1].at, new Date(h.clock).toISOString());
  assert.deepEqual([v.history[1].reason, v.history[1].ask, v.undoTo], ['', 'rest', 'done']);
  const mid = await money();
  assert.deepEqual([mid.bill.total, mid.pay.lessonMinutes], [3200, 60]);
  // 理由はあとから選ぶ。付け直せる。授業の版は変わらない
  const ver = w.row(l.id).version;
  for (const reason of ['体調不良', '行っていなかった']) await h.ok('schedule/lessons/reason', { auth: w.auth, id: l.id, eventId: v.history[1].id, reason });
  v = await view(l.id);
  assert.deepEqual([v.history[1].reason, v.version], ['行っていなかった', ver]);
  assert.deepEqual(await money(), mid, '理由を付けてもお金は変わらない');

  await ok('unrest', l.id);
  v = await view(l.id);
  assert.deepEqual(steps(v), [['decided', 'done'], ['done', 'rested'], ['rested', 'done']]);
  assert.deepEqual([v.history[1].reason, v.undoTo, v.autoDone], ['行っていなかった', undefined, undefined], '戻したのは人');
  const after = await money();
  assert.deepEqual([after.bill.total, after.bill.students, after.pay.lessonMinutes, after.pay.total], [before.bill.total, before.bill.students, before.pay.lessonMinutes, before.pay.total], '請求・給与は元どおり');
  assert.equal(w.outside(), sent, 'メール・LINE は増えない');
  assert.equal(h.rows("select count(*) n from effects where kind like 'calendar%' and payload like '%evt15%'")[0].n, 0, '実施済みからのお休みは、カレンダーを動かさない');
  assert.equal((await w.act('unrest', l.id)).error.code, 'badStatus');
});

test('前の状態を残していなかったころのお休みも、前の記録から読めて元に戻せる', async () => {
  const w = await world(), { h, view, ok } = w;
  const l = await w.lesson('2026-09-15');
  h.clock = at('2026-09-16T10:00:00'); await view(l.id);
  await ok('rest', l.id);
  h.db2._sqlite.prepare("update auditLog set detail = '{}' where action = 'lessonRest'").run();
  // 同時の操作で、自動の実施済みが二重に残っていても 1 行にする
  h.db2._sqlite.prepare("update auditLog set id = id + 1000 where action = 'lessonRest'").run();
  h.db2._sqlite.prepare("insert into auditLog (id, at, actorKind, actorId, action, target, detail) select id + 500, at, actorKind, actorId, action, target, detail from auditLog where action = 'lessonAutoDone'").run();
  const v = await view(l.id);
  assert.deepEqual([steps(v), v.undoTo], [[['decided', 'done'], ['done', 'rested']], 'done']);
  await ok('unrest', l.id); assert.equal(w.row(l.id).status, 'done');
});

test('確定 → お休み → 元に戻す: 始まる前なら確定に戻りカレンダーを作り直す。終わりの時刻を過ぎていれば実施済みに戻る', async () => {
  const w = await world(), { h, ok, row } = w;
  const l = await w.lesson('2026-09-15'), m = await w.lesson('2026-09-22');
  h.db2._sqlite.prepare("update lessons set calendarEventId = id || '@google.com'").run();
  h.clock = at('2026-09-10T10:00:00');
  await ok('rest', l.id); await ok('rest', m.id);
  await ok('unrest', l.id);
  assert.equal(row(l.id).status, 'decided');
  assert.equal(h.rows("select count(*) n from effects where kind = 'calendarCreate' and payload like ?", '%' + row(l.id).calendarEventId + '%')[0].n, 1);
  h.clock = at('2026-09-23T10:00:00');
  await ok('unrest', m.id); assert.equal(row(m.id).status, 'done');
});

test('戻せないとき: 重なる授業がある・代わりの授業を入れてある・請求や給与に入っている・登録の取り消し', async () => {
  const w = await world(), { h, auth, ok, act, view } = w;
  const a = await w.lesson('2026-09-15'), b = await w.lesson('2026-09-22'), c = await w.lesson('2026-09-29');
  h.clock = at('2026-09-10T18:00:00');
  await ok('rest', a.id); await w.lesson('2026-09-15', '17:30');
  assert.equal((await act('unrest', a.id)).error.code, 'overlap');
  const sw = await ok('swap', b.id, { date: '2026-09-10', start: '16:00' });
  assert.equal((await view(b.id)).undoTo, undefined);
  assert.equal((await act('unrest', b.id)).error.code, 'swapped');
  await ok('void', sw.done);
  assert.equal((await view(b.id)).undoTo, 'decided', '代わりの授業を取り消したあとは戻せる');
  await ok('rest', c.id);
  h.db2._sqlite.prepare("update lessons set payrollId = 'pr_x' where id = ?").run(c.id);
  assert.equal((await act('unrest', c.id)).error.code, 'paid');
  h.db2._sqlite.prepare("update lessons set payrollId = '', invoiceId = 'iv_x' where id = ?").run(c.id);
  assert.equal((await act('unrest', c.id)).error.code, 'invoiced');
  assert.equal((await act('unrest', sw.done)).error.code, 'badStatus', '取り消した登録は「登録に戻す」で');
  // 請求に入った実施済みは、今までどおりお休みにできない
  const d = await w.lesson('2026-09-08'); await view(d.id);
  h.db2._sqlite.prepare("update lessons set invoiceId = 'iv_x' where id = ?").run(d.id);
  assert.equal((await act('rest', d.id)).error.code, 'badStatus');
  assert.equal((await h.call('schedule/lessons/unrest', { auth: w.tAuth, id: a.id, version: w.row(a.id).version })).ok, false, '講師はできない');
});

test('日時の変更・請求しない・キャンセル・登録の取り消しと戻しも、何から何へが残る', async () => {
  const w = await world(), { h, view, ok } = w;
  const l = await w.lesson('2026-09-15');
  h.clock = at('2026-09-10T10:00:00');
  await ok('update', l.id, { date: '2026-09-16', start: '18:00', subject: '英語', force: true });
  await ok('update', l.id, { note: 'メモだけ' });
  let v = await view(l.id);
  assert.deepEqual(v.history.map(e => e.changes), [[{ k: 'when', from: { date: '2026-09-15', start: '17:00', minutes: 60 }, to: { date: '2026-09-16', start: '18:00', minutes: 60 } }, { k: 'subject', from: '数学', to: '英語' }]], 'メモだけの直しは出さない');
  h.clock = at('2026-09-17T10:00:00'); await view(l.id);
  await ok('charge', l.id, { noCharge: true }); await ok('charge', l.id, { noCharge: false });
  await ok('void', l.id, { reason: '入力の間違い' }); await ok('unvoid', l.id);
  await ok('cancel', l.id, { feeType: 'noshow' });
  v = await view(l.id);
  assert.deepEqual(v.history.slice(1).map(e => [e.changes[0].from, e.changes[0].to, e.reason]), [['decided', 'done', ''], [undefined, false, ''], [undefined, true, ''], ['done', 'voided', '入力の間違い'], ['voided', 'done', ''], ['done', 'cancelled', '']]);
  assert.deepEqual(v.history.filter(e => e.ask).map(e => e.action), ['lessonCancel'], '理由を選ぶ所は、いちばん新しい直しだけ');
  assert.equal((await h.call('schedule/lessons/reason', { auth: w.auth, id: l.id, eventId: v.history[1].id, reason: 'x' })).error.code, 'notFound', '自動の記録に理由は付けない');
});

test('人が押した実施済みは自動と出ない。保護者のお休みは連絡の文が理由になる。講師・保護者には履歴を返さない', async () => {
  const w = await world(), { h, view, ok } = w;
  const a = await w.lesson('2026-09-15'), b = await w.lesson('2026-09-22');
  h.clock = at('2026-09-15T17:30:00'); await ok('done', a.id);
  h.clock = at('2026-09-16T10:00:00');
  assert.deepEqual([(await view(a.id)).status, (await view(a.id)).autoDone], ['done', undefined]);
  await h.ok('family/lessons/request', { auth: w.parent, lessonId: b.id, kind: 'rest', note: '学校の行事' });
  const v = await view(b.id), e = v.history.at(-1);
  assert.deepEqual([e.who, e.reason, e.changes[0].from, e.ask, v.undoTo, v.restByFamily], ['保護者', '学校の行事', 'decided', undefined, 'decided', true]);
  assert.ok((await w.range(w.tAuth)).every(x => x.history === undefined && x.autoDone === undefined));
  const fs = await h.ok('family/schedule', { auth: w.parent, from: '2026-09-01', to: '2026-09-30' });
  assert.ok(fs.lessons.every(x => x.history === undefined));
});
