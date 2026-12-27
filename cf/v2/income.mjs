// 月謝の入金の見込み（読むだけ）。Kura（代表の資金の見通し）が、見るたびにここから計算し直す。
// 2026-12-20 本人「情報は常に入ってきているのに up-to-date の内容にならないというのが問題」：Kura は月謝の見込みの写しを持たない。授業と請求の正は塾。
// 呼ぶ道は Worker どうしの内側の線（cf/worker/index.mjs の KuraEntrypoint）だけ。インターネットからは呼べない。
// 返すのは、月・家族（名字と ID）・金額・支払期限・入金待ちかどうかだけ。連絡先・成績・授業の中身は返さない。何も書かない。
//
//  - 確定した請求（まだ入金されていないもの）：その額と支払期限。入金済み・取り消しは出さない
//  - 確定前の月（先月から先）：fixed ＝ 実施済み・確定の授業とキャンセル料（保護者の見込みと同じ計算）、
//    tentative ＝ これからの下書き・調整中・確認待ちの授業と、合意の記録がまだ無い授業。
//    先の月で授業がまだ 1 つも無い生徒は、受講計画書の回数（plan）、それも無ければ最近 3 か月の請求の平均（usual）。平均を伸ばすのは今の年度の 3 月まで（受験学年は 2 月まで）
import { monthPreview, activeInvoice } from './billing.mjs';
import { feeFor } from './plan-usage.mjs';
import { todayJst } from './schedule.mjs';
import { shiftMonth, monthEnd, lineMatches, lineCap, lessonAmount } from './plan-calc.mjs';
import { normalDueDate } from '../../assets/v2/invoice-due.js';

const RANK = { approved: 0, proposed: 1, draft: 2 };
const FINAL_GRADES = new Set(['小6', '中3', '高3', '既卒']);
const legacyDue = month => shiftMonth(month, 1) + '-15';

// まだ決まっていない授業 1 コマの授業料：チケット → 合う受講計画書（承認済み → お知らせ中 → 下書き） → 特別単価・条件書・基本単価
async function tentativeFee(db, s, lines, l) {
  if (l.ticketId) { const t = await db.prepare("select fee from tickets where id = ? and status = 'open'").bind(l.ticketId).first(); if (t) return Number(t.fee); }
  const line = lines.filter(x => x.status in RANK && lineMatches(x, l)).sort((a, b) => RANK[a.status] - RANK[b.status])[0];
  if (line) return lessonAmount(line, l);
  return (await feeFor(db, s, String(l.kind || '') || '通常', Number(l.minutes) - Number(l.lostMinutes || 0), l.date.slice(0, 7), l.subject)).fee;
}

async function usualOf(db, studentId) {
  const rows = (await db.prepare("select v.month, sum(i.amount) total from invoiceItems i join invoices v on v.id = i.invoiceId where i.studentId = ? and v.status <> 'void' group by v.month order by v.month desc limit 3").bind(studentId).all()).results;
  return rows.length ? Math.round(rows.reduce((n, r) => n + Number(r.total), 0) / rows.length) : 0;
}

// ---- 台帳の読み方 ----
// 見るたびに、要る表を 1 回の往復（batch）でまとめて読み、下の計算（請求の本体と同じ関数）にはその行から答える。
// 2026-12-20 に「同じ問い合わせを 1 回にまとめる」形にしたが、問い合わせの数は 家族 × 月 × 生徒 で増える（架空の教室・家族 8・生徒 12 で、今月末まで 60〜110 回、1 年先まで 630〜730 回）。
// Kura の予測は 1 年先までで約 5 秒かかっていた（2026-12-27。本番の台帳は 1 回ごとに往復がかかる）。数を、家族にも月にもよらない 11 本・1 往復にした。
// 請求の計算（billing.mjs・plan-calc.mjs・lesson-plan.mjs・plan-usage.mjs・specials.mjs）は 1 字も変えていない。そこが出す問い合わせの文を ANSWERS の見出しに写し、
// 同じ文・同じ引数に、同じ行を同じ並びで返す。文が合わない問い合わせ（請求の側で文を直したとき）は、そのまま台帳へ出す（結果は正しいまま、遅くなるだけ）。
// そのときは test/v2-income-same.test.cjs が「台帳へ直接出た問い合わせ」を数えて知らせるので、ここの文を合わせる。
const LOAD = {
  families: 'select id from families where testOnly = 0 order by id',
  students: 'select * from students order by createdAt, rowid',
  invoices: "select * from invoices where status <> 'void' order by month, rowid",
  usual: "select i.studentId, v.month, sum(i.amount) total from invoiceItems i join invoices v on v.id = i.invoiceId where v.status <> 'void' group by i.studentId, v.month order by v.month desc",
  lines: 'select * from planLines order by studentId, startDate, rowid',
  lessons: "select * from lessons where status in ('held', 'proposed', 'decided', 'done') and kind <> '体験' and noCharge = 0 order by date, start, rowid",
  items: "select i.studentId, i.lessonId, i.planLineId, i.invoiceId from invoiceItems i join invoices v on v.id = i.invoiceId where i.kind = 'lesson' and v.status <> 'void' order by i.rowid",
  tickets: "select * from tickets where status = 'open'",
  specials: "select * from specials where status = 'agreed' order by studentId, no, rowid",
  conditions: "select * from conditions where status in ('agreed', 'proposed') order by studentId, no, rowid",
  fees: "select f.*, l.date, l.start, l.minutes, l.subject from cancellationFees f join lessons l on l.id = f.lessonId where f.invoiceId = '' or f.invoiceId = '-' order by l.date, l.start",
};
async function loadAll(db) {
  const names = Object.keys(LOAD), stmts = names.map(n => db.prepare(LOAD[n]));
  const out = typeof db.batch === 'function' ? await db.batch(stmts) : await Promise.all(stmts.map(s => s.all()));
  const t = Object.fromEntries(names.map((n, i) => [n, out[i].results]));
  const by = (rows, key) => { const m = new Map(); for (const r of rows) (m.get(r[key]) || m.set(r[key], []).get(r[key])).push(r); return m; };
  const of = m => k => m.get(k) || [];
  const lessons = by(t.lessons, 'studentId'), conditions = by(t.conditions, 'studentId');
  const part = (m, keep) => { const p = new Map(); for (const [k, rows] of m) p.set(k, rows.filter(keep)); return of(p); };
  return {
    families: t.families,
    students: of(by(t.students, 'familyId')), invoices: of(by(t.invoices, 'familyId')), usual: of(by(t.usual, 'studentId')), lines: of(by(t.lines, 'studentId')),
    done: part(lessons, l => l.status === 'decided' || l.status === 'done'), open: part(lessons, l => l.status === 'held' || l.status === 'proposed'),
    items: of(by(t.items, 'studentId')), tickets: of(by(t.tickets, 'studentId')), ticket: new Map(t.tickets.map(x => [x.id, x])),
    specials: of(by(t.specials, 'studentId')), agreed: part(conditions, x => x.status === 'agreed'), asked: part(conditions, x => x.status === 'proposed'),
    fees: of(by(t.fees, 'studentId')),
  };
}
// 問い合わせの文 → 先に読んだ行からの答え（t は loadAll の結果、a は bind の引数）。行の並びは、台帳がその文に返す並びに合わせる：
// 並びの指定が無い・同じ値が並ぶときは、台帳が使う索引の順（planLines は 開始日 → 入れた順、conditions・specials は no → 入れた順）。
const last = rows => rows.slice(-1);
const byStartId = (x, y) => (x.startDate < y.startDate ? -1 : x.startDate > y.startDate ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const ANSWERS = {
  // income.mjs（このファイル）
  'select id from families where testOnly = 0 order by id': t => t.families,
  'select * from students where familyId = ? order by createdAt': (t, [f]) => t.students(f), // billing.mjs の monthPreview も同じ文
  "select * from invoices where familyId = ? and status not in ('void', 'paid') order by month": (t, [f]) => t.invoices(f).filter(v => v.status !== 'paid'),
  "select v.month, sum(i.amount) total from invoiceItems i join invoices v on v.id = i.invoiceId where i.studentId = ? and v.status <> 'void' group by v.month order by v.month desc limit 3": (t, [s]) => t.usual(s).slice(0, 3).map(r => ({ month: r.month, total: r.total })),
  "select * from planLines where studentId = ? and status <> 'declined'": (t, [s]) => t.lines(s).filter(l => l.status !== 'declined'),
  "select * from lessons where studentId = ? and date between ? and ? and date >= ? and status in ('held', 'proposed') and kind <> '体験' and noCharge = 0": (t, [s, from, to, today]) => t.open(s).filter(l => l.date >= from && l.date <= to && l.date >= today),
  "select fee from tickets where id = ? and status = 'open'": (t, [id]) => (t.ticket.has(id) ? [{ fee: t.ticket.get(id).fee }] : []),
  // billing.mjs の activeInvoice（取り消していない請求は家族と月に 1 つ。索引 invoices_family_month）と monthPreview のキャンセル料
  "select * from invoices where familyId = ? and month = ? and status <> 'void'": (t, [f, month]) => t.invoices(f).filter(v => v.month === month).slice(0, 1),
  "select f.*, l.date, l.start, l.minutes, l.subject from cancellationFees f join lessons l on l.id = f.lessonId where f.studentId = ? and l.date <= ? and (f.invoiceId = '' or f.invoiceId = ?) order by l.date, l.start": (t, [s, end, ignore]) => (ignore === '-' ? t.fees(s).filter(x => x.date <= end) : null),
  // plan-calc.mjs の studentBilling
  'select * from planLines where studentId = ? order by startDate, id': (t, [s]) => t.lines(s).slice().sort(byStartId),
  "select * from lessons where studentId = ? and status in ('decided', 'done') and kind <> '体験' and noCharge = 0 order by date, start": (t, [s]) => t.done(s),
  "select i.lessonId, i.planLineId, i.invoiceId from invoiceItems i join invoices v on v.id = i.invoiceId where i.studentId = ? and i.kind = 'lesson' and v.status <> 'void'": (t, [s]) => t.items(s).map(i => ({ lessonId: i.lessonId, planLineId: i.planLineId, invoiceId: i.invoiceId })),
  "select * from tickets where studentId = ? and status = 'open'": (t, [s]) => t.tickets(s),
  // specials.mjs の agreedSpecialFor、lesson-plan.mjs の feeOutsidePlan と plan-usage.mjs の feeFor・conditionFor
  "select * from specials where studentId = ? and title = ? and status = 'agreed' and fromDate <= ? and toDate >= ? order by no desc limit 1": (t, [s, title, from, to]) => last(t.specials(s).filter(x => x.title === title && x.fromDate <= from && x.toDate >= to)),
  "select * from conditions where studentId = ? and status = 'agreed' and fromMonth <= ? order by fromMonth desc, no desc limit 1": (t, [s, month]) => {
    let best = null;
    for (const x of t.agreed(s)) if (x.fromMonth <= month && (!best || x.fromMonth > best.fromMonth || (x.fromMonth === best.fromMonth && x.no > best.no))) best = x;
    return best ? [best] : [];
  },
  "select minutes, fee from conditions where studentId = ? and status = 'proposed' and fromMonth <= ? order by no desc limit 1": (t, [s, month]) => last(t.asked(s).filter(x => x.fromMonth <= month)).map(x => ({ minutes: x.minutes, fee: x.fee })),
  "select subject, kind, minutes, fee, startDate from planLines where studentId = ? and parentId = '' and status = 'approved' and startDate < ? order by startDate desc": (t, [s, before]) => t.lines(s).filter(l => l.parentId === '' && l.status === 'approved' && l.startDate < before).reverse().map(l => ({ subject: l.subject, kind: l.kind, minutes: l.minutes, fee: l.fee, startDate: l.startDate })),
};
// 引数が文字でないもの（請求の側の呼び方が変わったとき）は、比べ方が台帳と違いうるので答えずに台帳へ出す
const answer = (t, sql, args) => (Object.hasOwn(ANSWERS, sql) && args.every(x => typeof x === 'string') ? ANSWERS[sql](t, args) : null);

// 1 回の呼び出しの間だけの読み口。先に読んだ行から答え、答えられない問い合わせは台帳へ出して、同じ問い合わせは 1 回にまとめる（読むだけなので、途中で変わる心配は無い）
async function readDb(db) {
  const t = await loadAll(db), seen = new Map();
  const once = (how, sql, args) => {
    const k = JSON.stringify([how, sql, args]);
    if (!seen.has(k)) {
      const rows = answer(t, sql, args);
      if (rows) seen.set(k, Promise.resolve(how === 'all' ? { results: rows } : rows[0] || null));
      else { const st = db.prepare(sql); seen.set(k, (args.length ? st.bind(...args) : st)[how]()); }
    }
    return seen.get(k);
  };
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), all: () => once('all', sql, args), first: () => once('first', sql, args) });
  return { prepare: sql => stmt(sql, []) };
}

/** until（YYYY-MM-DD）までに支払期限が来る月謝。c は { db, now } */
export async function incomeOutlook(ctx, { until }) {
  const c = { ...ctx, db: await readDb(ctx.db) };
  const today = todayJst(c.now), cur = today.slice(0, 7);
  const months = [];
  for (let m = shiftMonth(cur, -1); normalDueDate(m) <= until; m = shiftMonth(m, 1)) months.push(m);
  const families = (await c.db.prepare('select id from families where testOnly = 0 order by id').all()).results;
  const bills = (await Promise.all(families.map(f => familyBills(c, f.id, months, today)))).flat();
  bills.sort((a, b) => a.due.localeCompare(b.due) || a.familyId.localeCompare(b.familyId));
  return { asOf: new Date(c.now).toISOString(), today, until, bills };
}

async function familyBills(c, familyId, months, today) {
  const cur = today.slice(0, 7), fiscalEnd = `${Number(cur.slice(0, 4)) + (Number(cur.slice(5)) >= 4 ? 1 : 0)}-03`;
  const students = (await c.db.prepare('select * from students where familyId = ? order by createdAt').bind(familyId).all()).results;
  if (!students.length) return [];
  const base = { familyId, family: students[0].familyName }, bills = [];
  const unpaid = (await c.db.prepare("select * from invoices where familyId = ? and status not in ('void', 'paid') order by month").bind(familyId).all()).results;
  for (const v of unpaid) bills.push({ ...base, month: v.month, status: 'confirmed', due: v.dueDate || legacyDue(v.month), amount: Number(v.total), fixed: Number(v.total), tentative: 0, plan: 0, usual: 0, reported: !!v.reportedAt });
  const work = await Promise.all(students.map(async s => ({ s, usual: await usualOf(c.db, s.id), lines: (await c.db.prepare("select * from planLines where studentId = ? and status <> 'declined'").bind(s.id).all()).results })));
  const read = await Promise.all(months.map(async month => {
    if (await activeInvoice(c, familyId, month)) return null;
    const [p, open] = await Promise.all([monthPreview(c, familyId, month, { planned: true }), Promise.all(work.map(async ({ s, lines }) => {
      const rows = (await c.db.prepare("select * from lessons where studentId = ? and date between ? and ? and date >= ? and status in ('held', 'proposed') and kind <> '体験' and noCharge = 0").bind(s.id, month + '-01', monthEnd(month), today).all()).results;
      const fees = await Promise.all(rows.map(l => tentativeFee(c.db, s, lines, l)));
      return { count: rows.length, total: fees.reduce((n, x) => n + x, 0) };
    }))]);
    return { month, p, open };
  }));
  let earlierOpen = false;
  for (const r of read) {
    if (!r) continue;
    const { month, p } = r;
    // 前の月がまだ確定していなければ、その分はそちらで出している
    const mine = x => !(earlierOpen && x.carried);
    const sum = { fixed: 0, tentative: 0, plan: 0, usual: 0 };
    work.forEach(({ s, lines, usual }, i) => {
      const row = p.students.find(x => x.studentId === s.id), open = r.open[i];
      const items = row ? row.items.filter(mine) : [], pending = row ? row.pending.filter(mine) : [];
      sum.fixed += items.reduce((n, x) => n + x.amount, 0);
      sum.tentative += pending.reduce((n, x) => n + Number(x.estimate || 0), 0) + open.total;
      if (month <= cur || items.length || pending.length || open.count || s.status !== 'enrolled' || s.trial) return;
      const plan = lines.filter(l => l.startDate >= month + '-01' && l.endDate <= monthEnd(month)).reduce((n, l) => n + lineCap(l) * Number(l.fee), 0);
      if (plan) sum.plan += plan;
      else if (month < fiscalEnd || (month === fiscalEnd && !FINAL_GRADES.has(s.grade))) sum.usual += usual;
    });
    const amount = sum.fixed + sum.tentative + sum.plan + sum.usual;
    if (!amount) continue;
    earlierOpen = true;
    bills.push({ ...base, month, status: 'open', due: p.dueDate, amount, ...sum, reported: false });
  }
  return bills;
}
