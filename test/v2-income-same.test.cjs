'use strict';
// 月謝の入金の見込み（cf/v2/income.mjs）を速くした（2026-12-27）。
//  1. 返り値は、直す前の計算（test/helpers/income-reference.mjs）と 1 字も違わない
//  2. 台帳への問い合わせは、家族の数にも月の数にもよらず、1 回の往復で 11 本
// 見本の教室は架空（名前・金額・日付は乱数から。実在の家族・生徒・金額は使わない）
const test = require('node:test');
const assert = require('node:assert/strict');
const { createD1 } = require('./helpers/d1-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const pad = n => String(n).padStart(2, '0');
const shift = (m, n) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const endOf = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const jst = now => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);

// 種から決まる乱数（同じ種なら同じ教室）
function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  return { next, int, pick: list => list[int(0, list.length - 1)], chance: p => next() < p };
}

// 架空の教室を 1 つ作る。today（YYYY-MM-DD）を「今日」として、過ぎた授業は実施済み、先の授業は確定・調整中・下書きにする
function world(seed, today) {
  const d1 = createD1({ dir: 'migrations-v2' }), db = d1._sqlite, r = rng(seed), cur = today.slice(0, 7), T = '2026-01-01T00:00:00.000Z';
  const ins = (table, row) => { const k = Object.keys(row); db.prepare(`insert into ${table} (${k.join(', ')}) values (${k.map(() => '?').join(', ')})`).run(...k.map(x => row[x])); };
  let n = 0; const id = p => p + '_' + pad(++n) + r.int(100, 999);
  const SUBJECTS = ['数学', '英語', '国語', '理科'], GRADES = ['小5', '小6', '中1', '中2', '中3', '高1', '高2', '高3'];
  const families = [], students = [];
  const famCount = r.int(8, 12);
  for (let i = 0; i < famCount + 1; i++) {
    const f = { id: id('fa'), name: '見本' + pad(i + 1) + '家', testOnly: i === famCount ? 1 : 0, createdAt: T, updatedAt: T };
    ins('families', f); families.push(f);
  }
  // 生徒は 10〜15 人。きょうだいは同じ時刻に登録したことにして、名字が違う組も混ぜる（並びの確かめ）
  const kids = Math.max(famCount, r.int(10, 15));
  for (let i = 0; i < kids + 1; i++) {
    const fam = i < famCount ? families[i] : i === kids ? families[famCount] : families[r.int(0, famCount - 1)];
    const s = { id: id('st'), familyId: fam.id, familyName: '見本' + pad(families.indexOf(fam) + 1) + (i >= famCount && r.chance(0.3) ? '乙' : ''), givenName: '生徒' + pad(i + 1), grade: r.pick(GRADES),
      linkCode: 'link' + i, status: r.chance(0.08) ? 'paused' : r.chance(0.06) ? 'left' : 'enrolled', trial: r.chance(0.08) ? 1 : 0,
      baseRate30: r.chance(0.3) ? r.pick([1200, 1500, 1800]) : 0, baseFee90: r.chance(0.6) ? r.pick([4200, 4500, 5100]) : 0, createdAt: r.chance(0.5) ? T : '2026-0' + r.int(1, 9) + '-01T00:00:00.000Z', updatedAt: T };
    ins('students', s); students.push({ ...s, subjects: [r.pick(SUBJECTS), r.pick(SUBJECTS)], lines: [], tickets: [] });
  }
  for (const s of students) {
    // 個別受講条件書（同意済み・案内中）と特別単価
    if (r.chance(0.75)) ins('conditions', { id: id('cd'), studentId: s.id, no: 1, minutes: 90, fee: r.pick([4500, 4800, 5400]), fromMonth: shift(cur, -r.int(2, 6)), status: s.trial ? 'proposed' : 'agreed', proposedAt: T, agreedAt: s.trial ? '' : T, createdAt: T, updatedAt: T });
    if (r.chance(0.3)) ins('conditions', { id: id('cd'), studentId: s.id, no: 2, minutes: r.pick([60, 90]), fee: r.pick([3300, 5000, 5700]), fromMonth: shift(cur, r.int(-1, 3)), status: r.pick(['agreed', 'agreed', 'proposed', 'replaced']), proposedAt: T, agreedAt: T, createdAt: T, updatedAt: T });
    // 同じ月から効く同意済みの条件書が 2 つ（no の大きい方が先に入っている）
    if (r.chance(0.25)) { const fromMonth = shift(cur, r.int(-3, 1)); for (const [no, fee] of [[4, 5200], [3, 4100]]) ins('conditions', { id: id('cd'), studentId: s.id, no, minutes: 90, fee, fromMonth, status: 'agreed', proposedAt: T, agreedAt: T, createdAt: T, updatedAt: T }); }
    if (r.chance(0.3)) ins('specials', { id: id('sp'), studentId: s.id, no: 1, title: r.pick(['演習', '演習', '英検対策']), minutes: 60, fee: r.pick([2500, 3000]), fromDate: shift(cur, -r.int(0, 3)) + '-01', toDate: endOf(shift(cur, r.int(0, 4))), status: r.pick(['agreed', 'agreed', 'ended']), proposedAt: T, createdAt: T, updatedAt: T });
    if (r.chance(0.4)) ins('specials', { id: id('sp'), studentId: s.id, no: r.int(1, 2), title: r.pick(['演習', '英検対策']), minutes: 90, fee: 3900, fromDate: shift(cur, -1) + '-10', toDate: shift(cur, 2) + '-20', status: 'agreed', proposedAt: T, createdAt: T, updatedAt: T });
    // チケット
    if (r.chance(0.2)) for (const status of r.chance(0.5) ? ['open'] : ['open', 'void']) {
      const t = { id: id('tk'), studentId: s.id, title: '見本のチケット', perSubject: 4, fee: r.pick([3000, 3600]), validFrom: shift(cur, -2) + '-01', validUntil: endOf(shift(cur, 3)), status, createdAt: T, updatedAt: T };
      ins('tickets', t); s.tickets.push(t);
    }
    // 受講計画書（月ごと。無い月・下書き・お知らせ中・見送り・追加の行・月をまたぐ行・60 分の行）
    for (let k = -5; k <= 4; k++) {
      const month = shift(cur, k);
      for (const subject of new Set(s.subjects)) {
        if (r.chance(0.3)) continue;
        const status = k < 0 ? r.pick(['approved', 'approved', 'approved', 'proposed', 'declined']) : r.pick(['approved', 'approved', 'proposed', 'draft', 'declined']);
        const count = r.int(2, 6), kind = r.chance(0.15) ? '演習' : '通常';
        const line = { id: id('pl'), studentId: s.id, parentId: '', subject, kind, startDate: month + '-01', endDate: r.chance(0.1) ? endOf(shift(month, 1)) : endOf(month), count, minutes: r.pick([90, 90, 90, 60]), fee: r.pick([3000, 4500, 4800, 5400]),
          status, approvedCount: status === 'approved' ? count - (r.chance(0.2) ? 1 : 0) : status === 'declined' ? 0 : null, createdAt: T, updatedAt: T };
        ins('planLines', line); s.lines.push(line);
        if (r.chance(0.2)) { const more = { ...line, id: id('pl'), parentId: line.id, count: 2, fee: line.fee + r.pick([0, 300]), minutes: r.pick([line.minutes, 120]), status: r.pick([status, 'approved', 'proposed']) }; more.approvedCount = more.status === 'approved' ? 2 : null; ins('planLines', more); s.lines.push(more); }
      }
    }
    // 授業（月に 4〜8 コマ）
    s.lessons = [];
    for (let k = -5; k <= 3; k++) {
      const month = shift(cur, k), last = Number(endOf(month).slice(8));
      for (let i = r.int(4, 8); i > 0; i--) {
        const date = month + '-' + pad(r.int(1, last)), past = date < today;
        const status = past ? r.pick(['done', 'done', 'done', 'done', 'done', 'done', 'done', 'decided', 'cancelled', 'rested']) : r.pick(['decided', 'decided', 'proposed', 'held', 'held', 'cancelled']);
        const kind = r.chance(0.04) ? '体験' : r.chance(0.15) ? '演習' : r.chance(0.05) ? '英検対策' : '通常';
        const l = { id: id('le'), studentId: s.id, date, start: r.pick(['16:00', '17:00', '18:30', '20:00']), minutes: r.pick([90, 90, 90, 60, 120]), subject: r.chance(0.9) ? r.pick(s.subjects) : '社会', kind, status,
          decidedBy: ['decided', 'done'].includes(status) && r.chance(0.6) ? r.pick(['family', 'staff:x']) : '', agreement: r.chance(0.1) ? '見本の合意の記録' : '', lostMinutes: status === 'done' && r.chance(0.08) ? 15 : 0,
          noCharge: r.chance(0.04) ? 1 : 0, askedAt: status === 'proposed' && r.chance(0.5) ? T : '', ticketId: s.tickets.length && r.chance(0.3) ? r.pick(s.tickets).id : '', invoiceId: '', createdAt: T, updatedAt: T };
        ins('lessons', l); s.lessons.push(l);
        if (status === 'cancelled' && r.chance(0.6)) {
          const rate = r.chance(0.5);
          ins('cancellationFees', { id: id('cf'), lessonId: l.id, studentId: s.id, type: r.pick(['late', 'noshow']), standardAmount: 4500, amount: r.pick([0, 1000, 2250, 4500]), decision: r.pick(['pending', 'charge', 'charge', 'adjust', 'waive']),
            reliefStatus: r.pick(['', '', '', 'pending', 'reduced']), rule: rate ? 'rate' : '', parts: rate ? JSON.stringify([{ reason: r.pick(['cancel', 'delay']), minutes: 90, of: 90, rate: 50, amount: 2250 }]) : '[]', invoiceId: '', createdAt: T, updatedAt: T });
        }
      }
    }
  }
  // 請求（過ぎた月。入金済み・確定・振込の連絡あり・取り消し・まだ確定していない、が混ざる）
  for (const f of families) {
    const mine = students.filter(s => s.familyId === f.id);
    for (let k = -5; k <= (r.chance(0.05) ? 0 : -1); k++) {
      const month = shift(cur, k);
      const status = k === -1 ? r.pick(['', '', '', 'confirmed', 'confirmed', 'reported', 'paid']) : k === -2 ? r.pick(['paid', 'paid', 'confirmed', 'reported', 'void', '']) : r.pick(['paid', 'paid', 'paid', 'paid', 'paid', 'confirmed', 'void', '']);
      if (!status) continue;
      const v = { id: id('iv'), familyId: f.id, month, status, total: 0, confirmedAt: T, reportedAt: status === 'reported' || (status === 'paid' && r.chance(0.5)) ? T : '', paidOn: status === 'paid' ? endOf(month) : '',
        dueDate: r.chance(0.85) ? r.pick([endOf(shift(month, 1)), endOf(shift(month, 1)), shift(month, 2) + '-10']) : '', createdAt: T, updatedAt: T };
      const items = [];
      for (const s of mine) for (const l of s.lessons.filter(l => l.date.slice(0, 7) === month && l.status === 'done' && l.kind !== '体験' && !l.noCharge && r.chance(0.9))) {
        const line = s.lines.find(x => x.status === 'approved' && x.subject === l.subject && x.kind === l.kind && x.startDate <= l.date && l.date <= x.endDate);
        items.push({ id: id('ii'), invoiceId: v.id, studentId: s.id, kind: 'lesson', lessonId: l.id, planLineId: line && r.chance(0.9) ? line.id : '', amount: line ? line.fee : r.pick([4500, 4800]) });
      }
      if (mine.length && r.chance(0.1)) items.push({ id: id('ii'), invoiceId: v.id, studentId: mine[0].id, kind: 'legacy', lessonId: '', planLineId: '', amount: r.pick([9000, 13500]) });
      v.total = items.reduce((a, i) => a + i.amount, 0);
      ins('invoices', v);
      for (const i of items) { ins('invoiceItems', i); if (status !== 'void' && i.lessonId) db.prepare('update lessons set invoiceId = ? where id = ?').run(v.id, i.lessonId); }
    }
  }
  return d1;
}

// 台帳への問い合わせを数える。batch は 1 往復、ほかは 1 本ごとに 1 往復
function counting(real) {
  const log = { trips: 0, direct: [], batched: [] };
  const wrap = (sql, st) => ({ _st: st, _sql: sql, bind: (...a) => wrap(sql, st.bind(...a)), all: () => { log.trips++; log.direct.push(sql); return st.all(); }, first: () => { log.trips++; log.direct.push(sql); return st.first(); } });
  return { log, db: { prepare: sql => wrap(sql, real.prepare(sql)), batch: stmts => { log.trips++; for (const s of stmts) log.batched.push(s._sql); return real.batch(stmts.map(s => s._st)); } } };
}

let mods;
const load = async () => mods || (mods = { now: (await import('../cf/v2/income.mjs')).incomeOutlook, before: (await import('./helpers/income-reference.mjs')).incomeOutlook });
const untils = today => { const cur = today.slice(0, 7); return [endOf(cur), endOf(shift(cur, 2)), new Date(Date.parse(today + 'T00:00:00Z') + 365 * 86400e3).toISOString().slice(0, 10)]; };

// 今日：ふだんの日・月初・月末・日付の変わり目・支払期限が「確定から 14 日」に切り替わる前後（17 日と 18 日）・年度の変わり目（3 月と 4 月）
const NOWS = ['2026-12-27T10:00:00', '2026-12-01T00:00:00', '2026-12-31T23:59:59', '2027-01-01T00:00:00', '2026-12-17T12:00:00', '2026-12-18T12:00:00', '2027-01-31T09:00:00', '2027-02-28T21:00:00', '2027-03-01T08:00:00', '2027-03-31T23:00:00', '2027-04-01T07:00:00', '2027-04-17T15:00:00'];

test('返り値は、直す前の計算と 1 字も違わない（架空の教室 36 通り（種 3 つ × 今日 12 通り）× until 3 通り、今日だけずらした 2 通り）', async () => {
  const { now, before } = await load();
  let compared = 0; const seen = { confirmed: 0, open: 0, fixed: 0, tentative: 0, plan: 0, usual: 0, reported: 0, bills: 0 };
  for (const seed of [1, 2, 3]) for (const t of NOWS) {
    const clock = at(t), today = jst(clock), d1 = world(seed * 100 + NOWS.indexOf(t), today);
    const dump = () => JSON.stringify(['lessons', 'invoices', 'invoiceItems', 'planLines', 'students', 'effects'].map(x => d1._sqlite.prepare('select count(*) n, max(rowid) m from ' + x).get()));
    const state = dump();
    const same = async (c, until) => {
      const want = JSON.stringify(await before({ env: {}, db: d1, now: c }, { until })), got = JSON.stringify(await now({ env: {}, db: d1, now: c }, { until }));
      assert.equal(got, want, `種 ${seed}・今日 ${jst(c)}・until ${until}`);
      compared++;
      for (const b of JSON.parse(got).bills) { seen.bills++; seen[b.status]++; for (const k of ['fixed', 'tentative', 'plan', 'usual']) if (b[k]) seen[k]++; if (b.reported) seen.reported++; }
    };
    for (const until of untils(today)) await same(clock, until);
    // 同じ教室を、今日だけずらして見る（過ぎた日に下書きが残る・先の日に実施済みがある、という崩れた状態でも同じ）
    for (const days of [-40, 20]) { const c = clock + days * 86400e3; await same(c, untils(jst(c))[2]); }
    assert.equal(dump(), state, '何も書かない');
  }
  assert.equal(compared, 3 * NOWS.length * 5);
  // 比べた中身が空でないこと（確定した請求・確定前の月・4 つの内訳のどれもが出ている）
  for (const k of Object.keys(seen)) assert.ok(seen[k] > 50, `${k} が ${seen[k]} 件しか出ていない`);
  console.log(`比べた回数 ${compared}・請求の行 ${seen.bills}（確定 ${seen.confirmed}・確定前 ${seen.open}／fixed ${seen.fixed}・tentative ${seen.tentative}・plan ${seen.plan}・usual ${seen.usual}・振込の連絡あり ${seen.reported}）`);
});

// 直す前の問い合わせの出どころ（文の頭で見分ける）
const ORIGIN = [
  ['select id from families', 'incomeOutlook 家族の一覧'],
  ['select * from students where familyId', 'familyBills・monthPreview 家族の生徒'],
  ["select * from invoices where familyId = ? and status not in", 'familyBills 入金待ちの請求'],
  ['select v.month, sum(i.amount)', 'usualOf ふだんの請求'],
  ["select * from planLines where studentId = ? and status <> 'declined'", 'familyBills 受講計画書'],
  ['select * from invoices where familyId = ? and month = ?', 'activeInvoice 月の請求'],
  ['select * from planLines where studentId = ? order by', 'studentBilling 受講計画書'],
  ["select * from lessons where studentId = ? and status in ('decided', 'done')", 'studentBilling 授業'],
  ['select i.lessonId, i.planLineId', 'studentBilling 請求済みの内訳'],
  ['select * from tickets where studentId', 'studentBilling チケット'],
  ['select f.*, l.date', 'monthPreview キャンセル料'],
  ['select * from lessons where studentId = ? and date between', 'familyBills これからの授業'],
  ['select fee from tickets', 'tentativeFee チケット'],
  ['select * from specials', 'feeOutsidePlan・feeFor 特別単価'],
  ['select * from conditions', 'feeOutsidePlan・feeFor 条件書'],
  ['select minutes, fee from conditions', 'feeFor 案内中の条件書'],
  ['select subject, kind, minutes, fee, startDate from planLines', 'feeFor 前の計画の単価'],
];
const originOf = sql => (ORIGIN.find(([head]) => sql.startsWith(head)) || [, 'そのほか'])[1];

test('台帳への問い合わせは 1 回の往復・11 本。家族・月・授業が増えても増えない', async () => {
  const { now, before } = await load();
  const clock = at('2026-12-27T10:00:00'), today = jst(clock), table = {}, heads = [];
  for (const [seed, label] of [[7, ''], [8, '（別の教室）']]) {
    const d1 = world(seed, today);
    const size = d1._sqlite.prepare("select (select count(*) from families where testOnly = 0) f, (select count(*) from students) s, (select count(*) from lessons) l").get();
    for (const until of untils(today)) {
      const a = counting(d1), b = counting(d1);
      const want = await before({ env: {}, db: a.db, now: clock }, { until }), got = await now({ env: {}, db: b.db, now: clock }, { until });
      assert.equal(JSON.stringify(got), JSON.stringify(want));
      assert.deepEqual([b.log.trips, b.log.batched.length, b.log.direct], [1, 11, []], `until ${until}：先に読んだ行から答えられない問い合わせがある（請求の側の文が変わったら cf/v2/income.mjs の ANSWERS を合わせる）`);
      assert.ok(b.log.batched.every(sql => /^select /.test(sql)), '読むだけ');
      const head = `until ${until}${label}`; heads.push(head);
      for (const sql of a.log.direct) { const k = originOf(sql); (table[k] || (table[k] = {}))[head] = ((table[k] || {})[head] || 0) + 1; }
      (table['直す前の合計'] = table['直す前の合計'] || {})[head] = a.log.direct.length;
      (table['直したあと（1 往復）'] = table['直したあと（1 往復）'] || {})[head] = b.log.batched.length;
      if (!label && until === untils(today)[0]) console.log(`見本：家族 ${size.f}・生徒 ${size.s}・授業 ${size.l}`);
    }
  }
  assert.ok(!table['そのほか'], '出どころの分からない問い合わせ');
  console.log(['出どころ', ...heads].join(' | '));
  for (const [k, row] of Object.entries(table)) console.log([k, ...heads.map(h => row[h] || 0)].join(' | '));
});

test('batch の無い読み口でも同じ答え（1 本ずつ 11 回）。知らない文は台帳へそのまま出す', async () => {
  const { now, before } = await load();
  const clock = at('2026-12-27T10:00:00'), d1 = world(9, jst(clock)), until = untils(jst(clock))[1];
  const c = counting(d1); delete c.db.batch;
  assert.equal(JSON.stringify(await now({ env: {}, db: c.db, now: clock }, { until })), JSON.stringify(await before({ env: {}, db: d1, now: clock }, { until })));
  assert.equal(c.log.direct.length, 11);
});
