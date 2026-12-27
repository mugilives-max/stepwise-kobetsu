// 直す前（2026-12-27 まで）の月謝の入金の見込みの計算。cf/v2/income.mjs を速くしたときに、返り値が 1 字も変わらないことを確かめる参照用（test/v2-income-same.test.cjs）。
// 家族と月ごとに台帳へ問い合わせる元の形のまま。本番では使わない。中身は直さない（import の場所だけ変えた）
// 月謝の入金の見込み（読むだけ）。Kura（代表の資金の見通し）が、見るたびにここから計算し直す。
// 2026-12-20 本人「情報は常に入ってきているのに up-to-date の内容にならないというのが問題」：Kura は月謝の見込みの写しを持たない。授業と請求の正は塾。
// 呼ぶ道は Worker どうしの内側の線（cf/worker/index.mjs の KuraEntrypoint）だけ。インターネットからは呼べない。
// 返すのは、月・家族（名字と ID）・金額・支払期限・入金待ちかどうかだけ。連絡先・成績・授業の中身は返さない。何も書かない。
//
//  - 確定した請求（まだ入金されていないもの）：その額と支払期限。入金済み・取り消しは出さない
//  - 確定前の月（先月から先）：fixed ＝ 実施済み・確定の授業とキャンセル料（保護者の見込みと同じ計算）、
//    tentative ＝ これからの下書き・調整中・確認待ちの授業と、合意の記録がまだ無い授業。
//    先の月で授業がまだ 1 つも無い生徒は、受講計画書の回数（plan）、それも無ければ最近 3 か月の請求の平均（usual）。平均を伸ばすのは今の年度の 3 月まで（受験学年は 2 月まで）
import { monthPreview, activeInvoice } from '../../cf/v2/billing.mjs';
import { feeFor } from '../../cf/v2/plan-usage.mjs';
import { todayJst } from '../../cf/v2/schedule.mjs';
import { shiftMonth, monthEnd, lineMatches, lineCap, lessonAmount } from '../../cf/v2/plan-calc.mjs';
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

// 1 回の呼び出しの間だけ、同じ問い合わせを 1 回にまとめる（読むだけなので、途中で変わる心配は無い）。
// 請求の計算は授業 1 コマごとに条件書などを引くので、そのままだと月と家族の数だけ同じ問い合わせが並び、本番で 8 秒を超えた（2026-12-20）
function onceDb(db) {
  const seen = new Map();
  const once = (how, sql, args) => {
    const k = JSON.stringify([how, sql, args]);
    if (!seen.has(k)) { const st = db.prepare(sql); seen.set(k, (args.length ? st.bind(...args) : st)[how]()); }
    return seen.get(k);
  };
  const stmt = (sql, args) => ({ bind: (...a) => stmt(sql, a), all: () => once('all', sql, args), first: () => once('first', sql, args) });
  return { prepare: sql => stmt(sql, []) };
}

/** until（YYYY-MM-DD）までに支払期限が来る月謝。c は { db, now } */
export async function incomeOutlook(ctx, { until }) {
  const c = { ...ctx, db: onceDb(ctx.db) };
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
