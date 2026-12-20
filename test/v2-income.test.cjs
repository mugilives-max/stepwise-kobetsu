'use strict';
// 月謝の入金の見込み（cf/v2/income.mjs）。Kura の資金の見通しが見るたびに読む
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');
const at = s => Date.parse(s + '+09:00');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const { incomeOutlook } = await import('../cf/v2/income.mjs');
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  h.db2._sqlite.prepare("update students set grade = '中2', status = 'enrolled' where id = ?").run(kid.id);
  const lesson = async (date, status, start = '17:00', minutes = 90) => {
    const keep = h.clock; h.clock = at('2026-09-01T09:00:00');
    await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date, start, minutes, subject: '数学', deliveryMode: 'in_person', force: true });
    const l = h.rows('select * from lessons where date = ? and start = ?', date, start)[0];
    if (status === 'decided' || status === 'done') await h.ok('schedule/lessons/decide', { auth, id: l.id, version: l.version, force: true });
    h.db2._sqlite.prepare('update lessons set status = ? where id = ?').run(status, l.id);
    h.clock = keep;
    return l;
  };
  const look = until => incomeOutlook({ env: h.env, db: h.db2, now: h.clock }, { until });
  return { h, auth, fam, kid, lesson, look };
}
const brief = r => r.bills.map(b => [b.month, b.status, b.due, b.amount, b.fixed, b.tentative, b.plan, b.usual]);

test('授業が動くと、同じ月の見込みがその場で変わる（確定・調整中・下書き・お休み・体験）', async () => {
  const { h, lesson, look } = await world();
  h.clock = at('2026-10-20T12:00:00');
  await lesson('2026-10-06', 'done'); await lesson('2026-10-27', 'decided'); await lesson('2026-10-28', 'proposed');
  const draft = await lesson('2026-10-29', 'held'); await lesson('2026-10-30', 'rested');
  assert.deepEqual(brief(await look('2026-11-30')), [['2026-10', 'open', '2026-11-30', 18000, 9000, 9000, 0, 0]]);
  h.db2._sqlite.prepare("update lessons set date = '2026-11-05' where id = ?").run(draft.id); // 翌月へ動かす
  assert.deepEqual(brief(await look('2026-12-31')), [['2026-10', 'open', '2026-11-30', 13500, 9000, 4500, 0, 0], ['2026-11', 'open', '2026-12-31', 4500, 0, 4500, 0, 0]]);
  h.db2._sqlite.prepare("update lessons set kind = '体験' where id = ?").run(draft.id);
  assert.equal((await look('2026-12-31')).bills.length, 1);
});

test('先の月は、授業が無ければ受講計画書、それも無ければふだんの請求。年度の終わりから先へは伸ばさない', async () => {
  const { h, auth, fam, kid, lesson, look } = await world();
  h.clock = at('2026-10-20T12:00:00');
  await lesson('2026-09-08', 'done'); await lesson('2026-09-15', 'done');
  const p = (await h.ok('billing/family', { auth, familyId: fam.id, month: '2026-09' })).preview;
  await h.ok('billing/confirm', { auth, familyId: fam.id, month: '2026-09', expectedTotal: p.total, dueReviewed: true });
  await h.ok('billing/plans/save', { auth, studentId: kid.id, subject: '数学', kind: '通常', startDate: '2026-11-01', endDate: '2026-11-30', count: 3, minutes: 90, fee: 4000 });
  const r = await look('2027-06-30');
  assert.deepEqual(r.bills.map(b => [b.month, b.status, b.amount]), [['2026-09', 'confirmed', 9000], ['2026-11', 'open', 12000], ['2026-12', 'open', 9000], ['2027-01', 'open', 9000], ['2027-02', 'open', 9000], ['2027-03', 'open', 9000]]);
  h.db2._sqlite.prepare("update students set grade = '中3' where id = ?").run(kid.id);
  assert.equal((await look('2027-06-30')).bills.at(-1).month, '2027-02');
  // 入金されたら消える
  const v = h.rows('select * from invoices')[0];
  await h.ok('billing/paid', { auth, id: v.id, version: v.version, paidOn: '2026-10-20', method: '振込' });
  assert.ok((await look('2026-11-30')).bills.every(b => b.status !== 'confirmed'));
});

test('先月をまだ確定していないとき、先月の授業を今月の分に重ねない。テスト用の家族は出さない。何も書かない', async () => {
  const { h, fam, lesson, look } = await world();
  h.clock = at('2026-10-02T12:00:00');
  await lesson('2026-09-08', 'done'); await lesson('2026-10-06', 'decided');
  const before = JSON.stringify(h.rows('select * from lessons')) + JSON.stringify(h.rows('select * from invoices')) + h.mails().length;
  const r = await look('2026-11-30');
  assert.deepEqual(r.bills.map(b => [b.month, b.amount]), [['2026-09', 4500], ['2026-10', 4500]]);
  assert.deepEqual(Object.keys(r.bills[0]).sort(), ['amount', 'due', 'family', 'familyId', 'fixed', 'month', 'plan', 'reported', 'status', 'tentative', 'usual']);
  assert.equal(JSON.stringify(h.rows('select * from lessons')) + JSON.stringify(h.rows('select * from invoices')) + h.mails().length, before);
  h.db2._sqlite.prepare('update families set testOnly = 1 where id = ?').run(fam.id);
  assert.equal((await look('2026-11-30')).bills.length, 0);
});

test('授業と月が多くても、台帳への問い合わせを重ねない（1 回 40 ミリ秒の遠い台帳でも 8 秒に収まる）', async () => {
  const { h, lesson, look } = await world();
  h.clock = at('2026-10-20T12:00:00');
  for (let d = 1; d <= 28; d++) await lesson(`2026-10-${String(d).padStart(2, '0')}`, d < 20 ? 'done' : d < 25 ? 'decided' : 'held');
  for (let d = 1; d <= 16; d++) await lesson(`2026-11-${String(d).padStart(2, '0')}`, 'held');
  const want = await look('2027-01-31'), real = h.db2, seen = []; let n = 0;
  const slow = st => ({ bind: (...a) => slow(st.bind(...a)), all: async () => { n++; await new Promise(r => setTimeout(r, 40)); return st.all(); }, first: async () => { n++; await new Promise(r => setTimeout(r, 40)); return st.first(); } });
  h.db2 = { prepare: sql => { seen.push(sql); return slow(real.prepare(sql)); } };
  const t0 = performance.now(), got = await look('2027-01-31'), ms = performance.now() - t0;
  h.db2 = real;
  assert.deepEqual(got.bills, want.bills);
  assert.deepEqual(got.bills.map(b => [b.month, b.amount]).slice(0, 2), [['2026-10', 28 * 4500], ['2026-11', 16 * 4500]]);
  assert.ok(ms < 4000, `${Math.round(ms)}ms・${n} 回`);
  console.log(`問い合わせ ${n} 回・${Math.round(ms)}ms`);
});
