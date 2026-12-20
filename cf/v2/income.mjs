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

/** until（YYYY-MM-DD）までに支払期限が来る月謝。c は { db, now } */
export async function incomeOutlook(c, { until }) {
  const today = todayJst(c.now), cur = today.slice(0, 7), bills = [];
  const fiscalEnd = `${Number(cur.slice(0, 4)) + (Number(cur.slice(5)) >= 4 ? 1 : 0)}-03`;
  const families = (await c.db.prepare('select id from families where testOnly = 0 order by id').all()).results;
  for (const f of families) {
    const students = (await c.db.prepare('select * from students where familyId = ? order by createdAt').bind(f.id).all()).results;
    if (!students.length) continue;
    const base = { familyId: f.id, family: students[0].familyName };
    const unpaid = (await c.db.prepare("select * from invoices where familyId = ? and status not in ('void', 'paid') order by month").bind(f.id).all()).results;
    for (const v of unpaid) bills.push({ ...base, month: v.month, status: 'confirmed', due: v.dueDate || legacyDue(v.month), amount: Number(v.total), fixed: Number(v.total), tentative: 0, plan: 0, usual: 0, reported: !!v.reportedAt });
    const work = [];
    for (const s of students) work.push({ s, usual: null, lines: (await c.db.prepare("select * from planLines where studentId = ? and status <> 'declined'").bind(s.id).all()).results });
    let earlierOpen = false;
    for (let month = shiftMonth(cur, -1); normalDueDate(month) <= until; month = shiftMonth(month, 1)) {
      if (await activeInvoice(c, f.id, month)) continue;
      const p = await monthPreview(c, f.id, month, { planned: true });
      // 前の月がまだ確定していなければ、その分はそちらで出している
      const mine = x => !(earlierOpen && x.carried);
      const sum = { fixed: 0, tentative: 0, plan: 0, usual: 0 };
      for (const w of work) {
        const { s, lines } = w, row = p.students.find(x => x.studentId === s.id);
        const items = row ? row.items.filter(mine) : [], pending = row ? row.pending.filter(mine) : [];
        const fixed = items.reduce((n, i) => n + i.amount, 0);
        let tentative = pending.reduce((n, i) => n + Number(i.estimate || 0), 0);
        const open = (await c.db.prepare("select * from lessons where studentId = ? and date between ? and ? and date >= ? and status in ('held', 'proposed') and kind <> '体験' and noCharge = 0").bind(s.id, month + '-01', monthEnd(month), today).all()).results;
        for (const l of open) tentative += await tentativeFee(c.db, s, lines, l);
        sum.fixed += fixed; sum.tentative += tentative;
        if (month <= cur || items.length || pending.length || open.length || s.status !== 'enrolled' || s.trial) continue;
        const plan = lines.filter(l => l.startDate >= month + '-01' && l.endDate <= monthEnd(month)).reduce((n, l) => n + lineCap(l) * Number(l.fee), 0);
        if (plan) { sum.plan += plan; continue; }
        if (month > fiscalEnd || (month === fiscalEnd && FINAL_GRADES.has(s.grade))) continue;
        if (w.usual === null) w.usual = await usualOf(c.db, s.id);
        sum.usual += w.usual;
      }
      const amount = sum.fixed + sum.tentative + sum.plan + sum.usual;
      if (!amount) continue;
      earlierOpen = true;
      bills.push({ ...base, month, status: 'open', due: p.dueDate, amount, ...sum, reported: false });
    }
  }
  bills.sort((a, b) => a.due.localeCompare(b.due) || a.familyId.localeCompare(b.familyId));
  return { asOf: new Date(c.now).toISOString(), today, until, bills };
}
