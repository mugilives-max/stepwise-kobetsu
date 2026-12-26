'use strict';
// 紹介制度の 2 段目（cf/v2/referral.mjs、0060_referral_rewards.sql）：紹介を結ぶ・体験の回数と期限の目印・紹介した家族の割引の行。
// 名前・連絡先はすべて架空。保護者にメール・LINE は足さない（請求のお知らせの合計が変わるだけ）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createV2 } = require('./helpers/v2-harness.cjs');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const at = s => Date.parse(s + '+09:00');

async function world() {
  const h = await createV2(); let auth = await h.owner();
  h.clock = at('2026-10-01T09:00:00');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', guardianFamilyName: '架空', guardianGivenName: '花子', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '太郎', baseRate30: 1500 })).student;
  // 授業を作って確定し、合意を記録して実施済みにする（受講計画書なしでも、授業ごとの合意があれば請求に入る。90 分 4,500 円）
  const lesson = async (studentId, date, start = '17:00', kind = '通常') => {
    const keep = h.clock; h.clock = at(date.slice(0, 8) + '01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId, date, start, minutes: 90, subject: '数学', kind, deliveryMode: 'in_person', force: true });
    let l = h.rows('select * from lessons where studentId = ? and date = ? and start = ?', studentId, date, start)[0];
    if (l.status !== 'decided' && l.status !== 'done') { await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version, force: true }); l = h.rows('select * from lessons where id = ?', l.id)[0]; }
    h.clock = keep;
    return l;
  };
  const paid = async l => {
    const keep = h.clock; h.clock = at(l.date + 'T21:00:00');
    let cur = h.rows('select * from lessons where id = ?', l.id)[0];
    await h.ok('schedule/lessons/agreement', { auth, id: cur.id, version: cur.version, agreement: 'LINE でお母さんと合意' });
    cur = h.rows('select * from lessons where id = ?', l.id)[0];
    if (cur.status !== 'done') await h.ok('schedule/lessons/done', { auth, id: cur.id, version: cur.version });
    h.clock = keep;
  };
  const preview = async (familyId, month) => (await h.ok('billing/family', { auth, familyId, month })).preview;
  // 紹介された家族の「最初の有料の月の請求」（ここでは台帳に直接置く）
  const firstInvoice = (familyId, month, total = 4500, status = 'confirmed') => {
    const t = new Date(h.clock).toISOString(), id = 'iv_' + familyId.slice(-4) + month.replace('-', '');
    h.db2._sqlite.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, 'staff:test', ?, ?)").run(id, familyId, month, status, total, t, t, t);
    return id;
  };
  // 日を進める（ログインし直す）
  const jump = async s => { h.clock = at(s); auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth; return auth; };
  return { h, auth, fam, kid, lesson, paid, preview, firstInvoice, jump };
}

test('referral link: the manager ties a trial family to who referred; trial marks say 4 lessons within 6 weeks; nothing is billed for trials', async () => {
  let { h, auth, fam, lesson, jump } = await world();
  const tr = await h.ok('admin/trials/create', { auth, familyName: '佐藤', givenName: '紹介', grade: '中1' });
  const plain = await h.ok('admin/trials/create', { auth, familyName: '田中', givenName: '体験', grade: '中1' });
  let r = await h.ok('admin/referrals/family', { auth, familyId: tr.familyId });
  assert.equal(r.referredBy, null); assert.deepEqual(r.candidates.map(x => x.familyId), [fam.id], '選べる紹介元は、在籍の生徒がいる家族だけ');
  assert.deepEqual(r.trials.map(t => [t.count, t.limit, t.until]), [[0, 2, '']], '紹介でなければ体験は 2 回まで');
  assert.equal((await h.call('admin/referrals/set', { auth, familyId: tr.familyId, referrerFamilyId: tr.familyId })).error.code, 'same');
  r = await h.ok('admin/referrals/set', { auth, familyId: tr.familyId, referrerFamilyId: fam.id });
  assert.equal(r.referredBy.name, '架空 花子'); assert.deepEqual(r.referredBy.students, ['架空 太郎']);
  assert.equal((await h.call('admin/referrals/set', { auth, familyId: fam.id, referrerFamilyId: tr.familyId })).error.code, 'loop');
  // 体験の授業 2 回（10/6・10/13）→ 2 / 4、初回から 6 週間（11/17 まで）
  await lesson(tr.studentId, '2026-10-06', '17:00', '体験'); await lesson(tr.studentId, '2026-10-13', '17:00', '体験');
  assert.deepEqual(h.rows('select kind from lessons where studentId = ?', tr.studentId).map(l => l.kind), ['体験', '体験']);
  r = await h.ok('admin/referrals/family', { auth, familyId: tr.familyId });
  assert.deepEqual(r.trials.map(t => [t.count, t.limit, t.first, t.until, t.why]), [[2, 4, '2026-10-06', '2026-11-17', 'referral']]);
  // きょうだい（在籍の生徒がいる家族の体験生）も 4 回
  const t = new Date(h.clock).toISOString();
  h.db2._sqlite.prepare("insert into students (id, familyId, familyName, givenName, grade, school, note, status, linkCode, trial, createdAt, updatedAt) values ('su_sib', ?, '架空', '次郎', '中1', '', '', 'enrolled', 'sibling-link-code', 1, ?, ?)").run(fam.id, t, t);
  r = await h.ok('admin/referrals/family', { auth, familyId: fam.id });
  assert.deepEqual(r.trials.map(x => [x.studentId, x.limit, x.why]), [['su_sib', 4, 'sibling']]);
  assert.deepEqual(r.made.map(m => [m.familyId, m.joinedMonth, m.rewardMonth]), [[tr.familyId, '', '']], '紹介した家族：入会前');
  // 体験は請求に入らない。紹介された側の請求は何も変えていない
  auth = await jump('2026-11-04T09:00:00');
  const p = (await h.ok('billing/family', { auth, familyId: tr.familyId, month: '2026-10' })).preview;
  assert.deepEqual([p.total, p.students.length, p.rewards.length], [0, 0, 0]);
  // 紹介元を外す → 体験は 2 回までの目印に戻る。外した紹介は残す（void）
  r = await h.ok('admin/referrals/set', { auth, familyId: tr.familyId, referrerFamilyId: '' });
  assert.equal(r.referredBy, null); assert.equal(r.trials[0].limit, 2);
  assert.deepEqual(h.rows('select status from referrals').map(x => x.status), ['void']);
  assert.equal((await h.call('admin/referrals/family', { familyId: plain.familyId })).status, 401);
});

test('referral reward: one lesson fee comes off the month after the referred family first pays, only when the manager confirms; hold and void put it back', async () => {
  let { h, auth, fam, kid, lesson, paid, preview, firstInvoice, jump } = await world();
  const b = await h.ok('admin/trials/create', { auth, familyName: '佐藤', givenName: '紹介', grade: '中1' });
  const c2 = await h.ok('admin/trials/create', { auth, familyName: '高橋', givenName: '紹介', grade: '中2' });
  await h.ok('admin/referrals/set', { auth, familyId: b.familyId, referrerFamilyId: fam.id });
  await h.ok('admin/referrals/set', { auth, familyId: c2.familyId, referrerFamilyId: fam.id });
  // 紹介した家族の授業：10 月に 2 回、11 月に 1 回（1 回 4,500 円）
  for (const d of ['2026-10-07', '2026-10-14', '2026-11-04']) await paid(await lesson(kid.id, d));
  auth = await jump('2026-12-04T09:00:00');
  // 入会前は何も出ない
  let p = await preview(fam.id, '2026-10');
  assert.deepEqual([p.total, p.rewards.length], [9000, 0]);
  // 佐藤さんが 10 月分を初めて払う（＝入会）。同じ月の請求には入らず、次の月（11 月分）から
  firstInvoice(b.familyId, '2026-10');
  firstInvoice(c2.familyId, '2026-10', 0); // 0 円の請求は入会に数えない
  p = await preview(fam.id, '2026-10');
  assert.deepEqual([p.total, p.rewards.length], [9000, 0]);
  p = await preview(fam.id, '2026-11');
  assert.deepEqual(p.rewards.map(r => [r.amount, r.label, r.applied, r.hold]), [[-4500, '10月ご入会', true, false]]);
  // 11 月分を見るときは 10 月の授業（まだ請求していない）も入る：4,500 × 3 − 4,500
  assert.equal(p.total, 9000);
  const rows = p.students.flatMap(s => s.items);
  assert.deepEqual(rows.at(-1), { kind: 'referralReward', feeId: p.rewards[0].referralId, lessonId: '', planLineId: '', date: '', start: '', minutes: 0, subject: 'ご紹介のお礼', lessonKind: '', label: '10月ご入会', amount: -4500 });
  assert.ok(!JSON.stringify(rows).includes('佐藤'), '請求の行に、紹介された家族の名前は出さない');
  // 代表が「今は入れない」→ 行が消えて合計が戻る。「請求に入れる」で戻る
  await h.ok('admin/referrals/hold', { auth, id: p.rewards[0].referralId, hold: true });
  p = await preview(fam.id, '2026-11');
  assert.deepEqual([p.total, p.rewards[0].applied, p.rewards[0].hold], [13500, false, true]);
  await h.ok('admin/referrals/hold', { auth, id: p.rewards[0].referralId, hold: false });
  // 10 月分を先に確定（お礼は入らない）→ 11 月分を確定（お礼が入る）
  const mails = h.mails().length;
  const oct = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-10', expectedTotal: 9000 })).invoice;
  assert.equal(h.rows("select count(*) n from invoiceItems where invoiceId = ? and kind = 'referralReward'", oct.id)[0].n, 0);
  p = await preview(fam.id, '2026-11');
  assert.deepEqual([p.total, p.rewards[0].applied], [0, true], '11 月の 1 回分がちょうど無料になる（合計は 0 円を下回らない）');
  const nov = (await h.ok('billing/confirm', { auth, dueReviewed: true, familyId: fam.id, month: '2026-11', expectedTotal: 0 })).invoice;
  assert.equal(nov.total, 0);
  assert.deepEqual(h.rows("select kind, subject, label, amount, feeId from invoiceItems where invoiceId = ? order by sortOrder", nov.id).map(i => [i.kind, i.subject, i.amount]), [['lesson', '数学', 4500], ['referralReward', 'ご紹介のお礼', -4500]]);
  const ref = h.rows('select * from referrals where referredFamilyId = ?', b.familyId)[0];
  assert.equal(ref.rewardInvoiceId, nov.id);
  assert.ok(h.mails().slice(mails).every(m => !/紹介/.test(String(m.subject) + String(m.body))), '紹介のための知らせは足さない（届くのは、いつもの請求のお知らせだけ）');
  // 入れたあとは、紹介元を変えられない・外せない。1 つの紹介で引くのは 1 回だけ
  assert.equal((await h.call('admin/referrals/set', { auth, familyId: b.familyId, referrerFamilyId: '' })).error.code, 'rewarded');
  assert.equal((await h.call('admin/referrals/hold', { auth, id: ref.id, hold: true })).error.code, 'rewarded');
  const made = (await h.ok('admin/referrals/family', { auth, familyId: fam.id })).made;
  assert.deepEqual(made.map(m => [m.joinedMonth, m.rewardMonth]).sort().reverse(), [['2026-10', '2026-11'], ['', '']]);
  // 請求書の書面にも行が出る（日付は空）
  const html = (await import('../cf/v2/billing-doc.mjs')).invoiceDocHtml({ inv: { ...h.rows('select * from invoices where id = ?', nov.id)[0] }, items: h.rows('select * from invoiceItems where invoiceId = ? order by sortOrder', nov.id).map(i => ({ ...i, studentName: '架空 太郎' })), family: {}, settings: { bank: '', note: '' } });
  assert.match(html, /ご紹介のお礼/); assert.match(html, /-4,500/);
  // 請求を取り消すと、お礼も請求前に戻る
  const cur = h.rows('select * from invoices where id = ?', nov.id)[0];
  await h.ok('billing/void', { auth, id: nov.id, version: cur.version, reason: '金額の確認' });
  assert.equal(h.rows('select rewardInvoiceId from referrals where id = ?', ref.id)[0].rewardInvoiceId, '');
  p = await preview(fam.id, '2026-11');
  assert.deepEqual([p.total, p.rewards[0].applied], [0, true]);
});

test('referral reward: several referrals each take one fee; what does not fit waits for the next month', async () => {
  let { h, auth, fam, kid, lesson, paid, preview, firstInvoice, jump } = await world();
  const ids = [];
  for (const n of ['佐藤', '高橋', '鈴木']) { const t = await h.ok('admin/trials/create', { auth, familyName: n, givenName: '紹介', grade: '中1' }); await h.ok('admin/referrals/set', { auth, familyId: t.familyId, referrerFamilyId: fam.id }); firstInvoice(t.familyId, '2026-10'); ids.push(t.familyId); }
  for (const d of ['2026-11-04', '2026-11-11']) await paid(await lesson(kid.id, d));
  auth = await jump('2026-12-04T09:00:00');
  const p = await preview(fam.id, '2026-11');
  assert.deepEqual(p.rewards.map(r => r.applied), [true, true, false], '2 回分の請求には 2 件まで。3 件目は次の月へ');
  assert.equal(p.total, 0);
  // 授業のない月には出さない（マイナスの請求は作らない）
  assert.deepEqual((await preview(fam.id, '2026-09')).rewards, []);
});

test('referral stage 2: the screens and the table', () => {
  const sql = read('cf/migrations-v2/0060_referral_rewards.sql');
  assert.match(sql, /CREATE TABLE referrals/); assert.match(sql, /'lesson', 'cancelFee', 'legacy', 'referralReward'/);
  assert.match(sql, /INSERT INTO invoiceItems_new[\s\S]+FROM invoiceItems;/); // 行は写してから作り直す
  const stu = read('staff/students.js'), bill = read('staff/billing.js');
  for (const s of ['admin/referrals/family', 'admin/referrals/set', '紹介元を保存', '紹介元を変える', '体験 ${t.count} / ${t.limit}']) assert.ok(stu.includes(s), s);
  for (const s of ['admin/referrals/hold', '今は入れない', '請求に入れる', 'ご紹介のお礼']) assert.ok(bill.includes(s), s);
  // 代表の画面の部品は、同じ版で読む（別の URL だと状態が分かれる）
  const v = (f, name) => [...read(f).matchAll(new RegExp(name + '\\.js\\?v=([0-9a-z-]+)', 'g'))].map(m => m[1]);
  assert.equal(new Set([...v('staff/app.js', 'billing'), ...v('staff/families.js', 'billing')]).size, 1);
  assert.equal(new Set([...v('staff/app.js', 'families'), ...v('staff/students.js', 'families')]).size, 1);
});
