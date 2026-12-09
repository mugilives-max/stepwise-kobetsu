'use strict';
// まとめて日時を直す（schedule/lessons/moveMany、2026-12-09 本人）。同じ家族の授業を 1 回で動かし、確定した授業の日時のお知らせは家族に 1 通。
// 授業ごとの動き（確認待ちは調整中に戻る・メールなし・取消料）は 1 件ずつ直すのと同じ。生徒・宛先はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
// 11月の水曜 18:00 英語・19:30 数学（90分・取消料の新しい決まりに合意済み）
async function world() {
  const h = await createV2(); const auth = await h.owner(); h.clock = at('2026-10-20T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const sib = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '二葉', baseRate30: 1500 })).student;
  await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' });
  h.agreeRule(kid.id, '2026-11');
  const me = (await h.ok('staff/me', { auth })).me;
  const lesson = async (date, start, subject, { studentId = kid.id, decide = true } = {}) => {
    await h.ok('schedule/lessons/create', { auth, studentId, date, start, minutes: 90, subject, deliveryMode: 'in_person', force: true, send: 'show', staffId: me.id });
    const l = h.rows('select * from lessons where studentId = ? and date = ? and start = ?', studentId, date, start)[0];
    if (decide) await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version });
    return h.rows('select * from lessons where id = ?', l.id)[0];
  };
  const get = id => h.rows('select * from lessons where id = ?', id)[0];
  const moved = () => h.mails().filter(m => m.audience === 'family' && /日時を変更/.test(m.subject));
  const item = (l, patch) => ({ id: l.id, version: get(l.id).version, ...patch });
  return { h, auth, fam, kid, sib, lesson, get, moved, item };
}

test('two confirmed lessons moved together send one notice that lists both; the dry run shows that same text and writes nothing', async () => {
  const { h, auth, lesson, get, moved, item } = await world();
  const en = await lesson('2026-11-11', '18:00', '英語'), ma = await lesson('2026-11-11', '19:30', '数学');
  const items = [item(ma, { date: '2026-11-13' }), item(en, { date: '2026-11-13' })];
  const effectsBefore = h.rows('select count(*) n from effects')[0].n;
  const dry = await h.ok('schedule/lessons/moveMany', { auth, items, dryRun: true });
  assert.deepEqual([dry.mails, dry.mail.channel, dry.mail.to, dry.cancelFee, dry.calendar], [1, 'mail', 'parent@example.invalid', 'none', 2]);
  assert.equal(dry.mail.subject, '【ステップワイズ】授業の日時を変更しました');
  assert.equal(dry.mail.body, '架空 一郎さんの授業 2件の日時を変更しました。\n\n英語\n変更前: 2026-11-11 18:00（90分）\n変更後: 2026-11-13 18:00（90分）\n\n数学\n変更前: 2026-11-11 19:30（90分）\n変更後: 2026-11-13 19:30（90分）\n');
  assert.deepEqual(dry.lessons.map(l => [l.subject, l.before.date, l.after.date, l.stage, l.becomes]), [['英語', '2026-11-11', '2026-11-13', 'decided', 'decided'], ['数学', '2026-11-11', '2026-11-13', 'decided', 'decided']]);
  assert.deepEqual([get(en.id).date, get(ma.id).date, h.rows('select count(*) n from effects')[0].n, moved().length], ['2026-11-11', '2026-11-11', effectsBefore, 0], '下見は何も書かない・送らない');

  const r = await h.ok('schedule/lessons/moveMany', { auth, items });
  assert.deepEqual([r.moved, r.mails, get(en.id).date, get(ma.id).date, get(en.id).status], [2, 1, '2026-11-13', '2026-11-13', 'decided']);
  assert.equal(moved().length, 1, '保護者へのお知らせは 1 通');
  assert.ok(moved()[0].body.startsWith(dry.mail.body), '見せた本文がそのまま届く');
  assert.equal(moved()[0].to, 'parent@example.invalid');
  assert.equal(h.rows('select count(*) n from cancellationFees')[0].n, 0, '取消料は付かない');
  // 版が古いままのやり直しは断る（二重に動かさない）
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items })).error.code, 'conflict');
});

test('one lesson through the bulk road gets exactly the same text as the single edit', async () => {
  const { h, auth, lesson, moved, item } = await world();
  const a = await lesson('2026-11-11', '18:00', '英語'), b = await lesson('2026-11-18', '18:00', '英語');
  await h.ok('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' })] });
  await h.ok('schedule/lessons/update', { auth, id: b.id, version: b.version, date: '2026-11-20' });
  const [m1, m2] = moved();
  const shape = (m, a, b) => m.body.split(a).join('D').split(b).join('D').replace(/refs=\S+/, 'refs=R');
  assert.equal(shape(m1, '2026-11-11', '2026-11-13'), shape(m2, '2026-11-18', '2026-11-20'), '1 件なら今までの文と同じ形');
  assert.match(m1.body, /^架空 一郎さん 英語の授業の日時を変更しました。\n変更前: 2026-11-11 18:00（90分）\n変更後: 2026-11-13 18:00（90分）/);
});

test('each lesson keeps its own rule: asking goes back to adjusting, drafts and adjusting stay quiet, and only confirmed ones are in the notice', async () => {
  const { h, auth, kid, lesson, get, moved, item } = await world();
  const dec = await lesson('2026-11-11', '18:00', '英語');
  const adj = await lesson('2026-11-11', '19:30', '数学', { decide: false });
  const ask = await lesson('2026-11-12', '18:00', '国語', { decide: false });
  await h.ok('schedule/lessons/ask', { auth, studentId: kid.id, lessonIds: [ask.id] });
  assert.equal(get(ask.id).askedAt !== '', true);
  const items = [item(dec, { date: '2026-11-13' }), item(adj, { date: '2026-11-13' }), item(ask, { date: '2026-11-14' })];
  const dry = await h.ok('schedule/lessons/moveMany', { auth, items, dryRun: true });
  assert.deepEqual(dry.lessons.map(l => [l.subject, l.stage, l.becomes]), [['英語', 'decided', 'decided'], ['数学', 'adjusting', 'adjusting'], ['国語', 'asking', 'adjusting']]);
  assert.deepEqual([dry.mails, dry.mail.lessonIds, dry.calendar], [1, [dec.id], 1]);
  const r = await h.ok('schedule/lessons/moveMany', { auth, items });
  assert.deepEqual([r.mails, r.backToAdjusting, r.toldLessonIds], [1, 1, [dec.id]]);
  assert.deepEqual([get(ask.id).status, get(ask.id).askedAt, get(ask.id).confirmBy, get(adj.id).status, get(adj.id).date], ['proposed', '', '', 'proposed', '2026-11-13']);
  assert.equal(moved().length, 1);
  assert.match(moved()[0].body, /^架空 一郎さん 英語の授業の日時を変更しました。/, '確定の授業が 1 件なら、その 1 件の文');
  assert.doesNotMatch(moved()[0].body, /数学|国語/);
  // 確定の授業が入っていなければ、何も届かない
  const dry2 = await h.ok('schedule/lessons/moveMany', { auth, items: [item(adj, { date: '2026-11-16' }), item(ask, { date: '2026-11-16' })], dryRun: true });
  assert.deepEqual([dry2.mails, dry2.mail], [0, null]);
  await h.ok('schedule/lessons/moveMany', { auth, items: [item(adj, { date: '2026-11-16' }), item(ask, { date: '2026-11-16' })] });
  assert.equal(moved().length, 1);
});

test('siblings in one family share one notice with a name on each lesson; another family, finished lessons and duplicates are refused before anything changes', async () => {
  const { h, auth, kid, sib, lesson, get, moved, item } = await world();
  const a = await lesson('2026-11-11', '18:00', '英語'), b = await lesson('2026-11-11', '18:00', '算数', { studentId: sib.id });
  const fam2 = (await h.ok('admin/families/create', { auth, name: '別家', email: 'other@example.invalid' })).family;
  const other = (await h.ok('admin/students/create', { auth, familyId: fam2.id, familyName: '別', givenName: '三郎', baseRate30: 1500 })).student;
  const c = await lesson('2026-11-12', '18:00', '英語', { studentId: other.id });
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' }), item(c, { date: '2026-11-13' })] })).error.code, 'otherFamily');
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' }), item(a, { date: '2026-11-14' })] })).error.code, 'duplicate');
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [] })).error.code, 'needIds');
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' }), { ...item(b, { date: '2026-11-13' }), version: 0 }] })).error.code, 'conflict');
  assert.deepEqual([get(a.id).date, get(b.id).date, moved().length], ['2026-11-11', '2026-11-11', 0], '断ったときは何も変わらない');
  await h.ok('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' }), item(b, { date: '2026-11-13' })] });
  assert.equal(moved().length, 1);
  assert.match(moved()[0].body, /^授業 2件の日時を変更しました。\n\n架空 一郎さん 英語\n変更前: 2026-11-11 18:00（90分）\n変更後: 2026-11-13 18:00（90分）\n\n架空 二葉さん 算数\n/);
  void kid;
  h.db2._sqlite.prepare("update lessons set status = 'done' where id = ?").run(a.id);
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-14' })] })).error.code, 'badStatus');
});

test('overlaps are judged on the final layout: lessons moved together may take each other\'s old place, but not a slot that stays taken', async () => {
  const { h, auth, lesson, get, moved, item } = await world();
  const a = await lesson('2026-11-11', '18:00', '英語'), b = await lesson('2026-11-11', '19:30', '数学'), stay = await lesson('2026-11-13', '18:00', '国語');
  // 同じ日のまま 90 分ずつ後ろへ（英語の新しい時刻は、数学の前の時刻）
  await h.ok('schedule/lessons/moveMany', { auth, items: [item(a, { start: '19:30' }), item(b, { start: '21:00' })] });
  assert.deepEqual([get(a.id).start, get(b.id).start, moved().length], ['19:30', '21:00', 1]);
  // 動かない授業（13 日 18:00）に重ねるのは断る。何も変わらない
  const bad = await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13', start: '18:00' }), item(b, { date: '2026-11-13', start: '19:30' })] });
  assert.equal(bad.error.code, 'overlap');
  // 一緒に動かす授業どうしを重ねるのも断る
  assert.equal((await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-14', start: '18:00' }), item(b, { date: '2026-11-14', start: '18:30' })] })).error.code, 'overlap');
  assert.deepEqual([get(a.id).date, get(b.id).date, get(stay.id).start, moved().length], ['2026-11-11', '2026-11-11', '18:00', 1]);
  // 講師の休みに入るときは、1 件ずつ直すのと同じく承知（force）が要る
  await h.ok('schedule/unavailability/add', { auth, date: '2026-11-17' });
  const ask = await h.call('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-17' }), item(b, { date: '2026-11-17' })], dryRun: true });
  assert.equal(ask.error.code, 'needForce');
  assert.equal((await h.ok('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-17' }), item(b, { date: '2026-11-17' })], dryRun: true, force: true })).mails, 1);
});

test('fees are untouched: a late bulk move charges nothing, exactly like the single edit without the delayed-start mark, and that mark still works one by one', async () => {
  const { h, auth, lesson, get, item } = await world();
  const a = await lesson('2026-11-11', '18:00', '英語'), b = await lesson('2026-11-11', '19:30', '数学'), c = await lesson('2026-11-18', '18:00', '英語');
  h.clock = at('2026-11-11T12:00:00'); // 当日（前日23時を過ぎた）
  const dry = await h.ok('schedule/lessons/moveMany', { auth, items: [item(a, { date: '2026-11-13' }), item(b, { date: '2026-11-13' })], dryRun: true });
  assert.deepEqual([dry.cancelFee, dry.lessons.map(l => l.late)], ['none', [true, true]]);
  // まとめての道では「開始を遅らせる」の印を受けない（付けて送っても、取消料も印も付かない）
  await h.ok('schedule/lessons/moveMany', { auth, items: [{ ...item(a, { date: '2026-11-13' }), lateStart: true, receivedAt: '2026-11-11T11:00' }, item(b, { date: '2026-11-13' })] });
  assert.deepEqual([h.rows('select count(*) n from cancellationFees')[0].n, get(a.id).lateStart, get(b.id).lateStart], [0, 0, 0]);
  // 1 件ずつ直す道の取消料は今までどおり
  h.clock = at('2026-11-18T17:20:00');
  const l = get(c.id);
  const u = await h.ok('schedule/lessons/update', { auth, id: l.id, version: l.version, date: l.date, start: '18:30', minutes: 90, subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId, lateStart: true, receivedAt: '2026-11-18T17:00' });
  assert.equal(u.fee.amount, 1125);
});

test('only a manager can use it', async () => {
  const { h, lesson, item } = await world();
  const a = await lesson('2026-11-11', '18:00', '英語');
  assert.equal((await h.call('schedule/lessons/moveMany', { auth: 'nope', items: [item(a, { date: '2026-11-13' })] })).ok, false);
});
