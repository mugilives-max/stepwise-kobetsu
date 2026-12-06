'use strict';
// 外の AI（MCP の閲覧）が読む道（cf/v2/service-reads.mjs）: 同意・条件書の状態と、送信の記録。読むだけで、何も書かない。
// 生徒・宛先はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const KEY = 'k'.repeat(40);
async function setup() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = KEY;
  const mk = async (name, email, given) => {
    const fam = (await h.ok('admin/families/create', { auth, name, email })).family;
    const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: name.replace('家', ''), givenName: given, baseRate30: 1500 })).student;
    return { fam, kid };
  };
  return { h, auth, a: await mk('架空家', 'a@example.invalid', '一郎'), b: await mk('見本家', 'b@example.invalid', '二葉') };
}
const snapshot = h => JSON.stringify(['effects', 'termsConsents', 'termsRequests', 'conditions', 'auditLog'].map(t => h.rows(`select * from ${t} order by 1`)));

test('admin/consents/list は、家族ごとに規約と条件書の 無い・お願い中・同意済み を返す', async () => {
  const { h, auth, a, b } = await setup();
  let r = await h.ok('admin/consents/list', { serviceKey: KEY });
  assert.equal(r.terms.version, '', '規約をまだ使い始めていない');
  assert.deepEqual(r.families.map(f => [f.terms.state, f.students[0].condition.state]), [['none', 'none'], ['none', 'none']]);

  await h.ok('admin/terms/set', { auth, version: 'r-test', title: '共通規約（テスト）', url: 'https://example.invalid/terms', from: '2026-11-01' });
  await h.ok('admin/terms/request', { auth, familyIds: [a.fam.id] });
  await h.ok('admin/conditions/propose', { auth, studentId: a.kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', studentContact: true, subjects: '数学', note: '', fromMonth: '2026-11' });
  r = await h.ok('admin/consents/list', { serviceKey: KEY });
  assert.deepEqual(r.terms, { version: 'r-test', title: '共通規約（テスト）', from: '2026-11-01' });
  const fa = r.families.find(f => f.familyId === a.fam.id), fb = r.families.find(f => f.familyId === b.fam.id);
  assert.equal(fa.terms.state, 'requested'); assert.equal(fa.terms.request.version, 'r-test'); assert.equal(fa.terms.current, false);
  assert.equal(fa.students[0].condition.state, 'requested'); assert.equal(fa.students[0].condition.no, 1); assert.equal(fa.students[0].condition.fromMonth, '2026-11');
  assert.equal(fa.students[0].name, '架空 一郎');
  assert.deepEqual([fb.terms.state, fb.terms.request, fb.students[0].condition.state], ['none', null, 'none'], 'お願いしていない家族は無いのまま');
  assert.ok(!JSON.stringify(r.families).includes('@example.invalid'), 'メールアドレスは返さない');

  // 書面でもらった同意と承諾を記録すると、同意済みになる
  await h.ok('admin/families/terms', { auth, id: a.fam.id, via: '書面', note: '', consenterName: '架空 花子', consentedAt: '2026-10-02T10:00:00+09:00' });
  h.db2._sqlite.prepare("update conditions set status = 'agreed', agreedAt = '2026-10-02T03:00:00.000Z', agreedVia = '書面' where studentId = ?").run(a.kid.id);
  r = await h.ok('admin/consents/list', { serviceKey: KEY, studentId: a.kid.id });
  assert.equal(r.families.length, 1, '生徒を指定するとその家族だけ');
  const t = r.families[0].terms;
  assert.deepEqual([t.state, t.current, t.version, t.via, t.request], ['agreed', true, 'r-test', '書面', null]);
  assert.ok(t.agreedAt);
  assert.deepEqual([r.families[0].students[0].condition.state, r.families[0].students[0].condition.agreedVia], ['agreed', '書面']);

  // 新しい版が出て、前の版に同意したままの家族
  await h.ok('admin/terms/set', { auth, version: 'r-test2', title: '共通規約（テスト 2）', url: 'https://example.invalid/terms2', from: '2026-12-01' });
  r = await h.ok('admin/consents/list', { serviceKey: KEY, familyId: a.fam.id });
  assert.deepEqual([r.families[0].terms.state, r.families[0].terms.current, r.families[0].terms.version], ['agreed', false, 'r-test'], '前の版の同意は同意済みで、今の版ではない');

  assert.equal((await h.call('admin/consents/list', { serviceKey: KEY, studentId: 'nobody' })).error.code, 'notFound');
  assert.equal((await h.call('admin/consents/list', { serviceKey: 'x'.repeat(40) })).error.code, 'badKey');
  assert.equal((await h.call('admin/terms/request', { serviceKey: KEY, familyIds: [b.fam.id] })).error.code, 'service', '読み取りの鍵でお願いは出せない');
  const s2 = snapshot(h); await h.ok('admin/consents/list', { serviceKey: KEY }); assert.equal(snapshot(h), s2, '読んでも何も書かない');
});

test('admin/notices/sent は、送ったメールと LINE を 種類・宛先の名前・日時・成否 で返し、アドレスと本文は返さない', async () => {
  const { h, a, b } = await setup();
  h.db2._sqlite.prepare('delete from effects').run(); // 準備で出た招待のメールなどを除き、下の行だけにする
  const put = (createdAt, kind, payload, status, error = '', deliveryState = '') => h.db2._sqlite.prepare('insert into effects (createdAt, kind, payload, status, error, sentAt, deliveryState, deliveryKey) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(createdAt, kind, JSON.stringify(payload), status, error, status === 'sent' ? createdAt : '', deliveryState || (status === 'sent' ? 'sent' : ''), 'd' + createdAt + kind + Math.random());
  const SECRET = 'ここは本文です。金額 45,000 円';
  put('2026-09-30T01:00:00.000Z', 'mail', { to: 'a@example.invalid', subject: '【ステップワイズ】9月分の授業料のお知らせ', body: SECRET, audience: 'family', notice: { type: 'invoice', targets: [{ id: 'inv1' }] } }, 'sent');
  put('2026-10-01T01:00:00.000Z', 'mail', { to: 'a@example.invalid', subject: '【ステップワイズ】10月の受講計画書のご確認のお願い', body: SECRET, audience: 'family', notice: { type: 'plan', targets: [{ id: 'pl1', version: 1 }] } }, 'sent');
  put('2026-10-01T02:00:00.000Z', 'line', { to: ['Uxxxx'], names: ['見本'], familyId: b.fam.id, text: '【ステップワイズ】明日（10/2(金)）の授業のお知らせです。\n\n' + SECRET, audience: 'family', notice: { type: 'remind', targets: [{ id: 'l1' }] } }, 'sent');
  put('2026-10-01T03:00:00.000Z', 'line', { to: ['Uxxxx'], names: ['見本'], familyId: b.fam.id, text: 'ご連絡ありがとうございます。' + SECRET, audience: 'line', notice: { type: 'lineReply', targets: [{ id: 'm1' }] } }, 'sent');
  put('2026-10-01T04:00:00.000Z', 'mail', { to: 'b@example.invalid', subject: '【ステップワイズ】共通規約への同意のお願い', body: SECRET, audience: 'family', notice: null }, 'failed', '送れませんでした', 'failed');
  put('2026-10-01T05:00:00.000Z', 'mail', { to: 'b@example.invalid', subject: '【ステップワイズ】受講計画書の控え', body: SECRET, audience: 'family', notice: null, testOnly: true }, 'dismissed', 'テスト用のため送らない');
  put('2026-10-01T06:00:00.000Z', 'mail', { to: 'TEACHER', subject: '[ステップワイズ] 【計画の承認】架空 一郎さん', body: SECRET, audience: 'staff' }, 'sent');
  put('2026-10-01T07:00:00.000Z', 'calendarCreate', { marker: 'x', body: {} }, 'sent');
  const before = snapshot(h);

  let r = await h.ok('admin/notices/sent', { serviceKey: KEY }); // 既定: 今日（2026-10-02）までの 14 日
  assert.deepEqual([r.from, r.to], ['2026-09-19', '2026-10-02']);
  assert.deepEqual(r.notices.map(n => [n.channel, n.type, n.result, n.toName]), [
    ['mail', 'consentCopy', 'notSent', '見本 二葉さんの保護者'], ['mail', 'terms', 'failed', '見本 二葉さんの保護者'], ['line', 'lineReply', 'sent', '見本 二葉さんの保護者'],
    ['line', 'remind', 'sent', '見本 二葉さんの保護者'], ['mail', 'plan', 'sent', '架空 一郎さんの保護者'], ['mail', 'invoice', 'sent', '架空 一郎さんの保護者']], '新しい順。カレンダーと代表あては入らない');
  assert.deepEqual([r.count, r.sent, r.failed, r.notSent, r.truncated], [6, 4, 1, 1, false]);
  assert.equal(r.notices[2].subject, '', 'LINE の自由な文は件名にしない'); assert.equal(r.notices[3].subject, '【ステップワイズ】明日（10/2(金)）の授業のお知らせです。');
  assert.equal(r.notices[1].error, '送れませんでした'); assert.equal(r.notices[0].testOnly, true); assert.equal(r.notices[4].typeLabel, '受講計画書');
  const all = JSON.stringify(r);
  assert.ok(!all.includes('@example.invalid') && !all.includes('本文です') && !all.includes('Uxxxx'), 'アドレス・LINE の ID・本文は返さない');

  r = await h.ok('admin/notices/sent', { serviceKey: KEY, studentId: a.kid.id, from: '2026-10-01', to: '2026-10-01' });
  assert.deepEqual(r.notices.map(n => n.type), ['plan'], '生徒の家族あてだけ。期間は日本時間の日付（9/30 10:00 JST の請求は入らない）');
  r = await h.ok('admin/notices/sent', { serviceKey: KEY, includeStaff: true });
  assert.deepEqual(r.notices.filter(n => n.audience !== 'family').map(n => [n.audience, n.toName, n.type]), [['owner', '代表', 'other']]);

  assert.equal((await h.call('admin/notices/sent', { serviceKey: KEY, from: '2026-01-01', to: '2026-10-01' })).error.code, 'tooLong');
  assert.equal((await h.call('admin/notices/sent', { serviceKey: KEY, from: '10/1' })).error.code, 'badDate');
  assert.equal((await h.call('admin/notices/sent', { serviceKey: KEY, studentId: 'nobody' })).error.code, 'notFound');
  assert.equal((await h.call('admin/effects/retry', { serviceKey: KEY, ids: [1] })).error.code, 'service', '読み取りの鍵で送り直しはできない');
  assert.equal(snapshot(h), before, '読んでも何も書かない（送り直しも片付けもしない）');
});
