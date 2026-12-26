import { familyTarget, targetRefs } from '../../assets/v2/family-target.js';
import { invoiceDueText, normalDueDate } from '../../assets/v2/invoice-due.js';
// 受講計画書・キャンセル料・請求（5段目）。migrations-v2/0006_billing.sql。規約の正本は docs/terms-restructure-2026-11/TERMS.md
// - 教室管理者: 計画を作る・お知らせする・LINE などの承諾を記録する・先月と同じ内容で下書き、授業の種類と標準料金、
//              キャンセル料の判断・減額や免除の申請への回答、月ごとの請求（確かめる・確定・取消・入金）
// - 保護者: 計画の承認（回数を減らす・見送るも）・先生が記録した承諾の確認、請求の確認・振込の連絡、キャンセル料の減額・免除の申請
// - 請求は代表が「確定」を押す（2026-11-24 に自動確定をやめた）。目安は翌月 3 日 15 時ごろで、それまでに締め作業を済ませる（規約第19条2項。2026-11-29 本人）
// 料金は承認した計画の行で決まる。計画の承認がない授業は請求しない（承認されたら、その月か次の月の請求に入る）。
import { consentEvidence, evidenceView, consentLine, copyMail } from './consent-evidence.mjs';
import { planDocument } from './agreement-documents.mjs';
import { putGenerated } from './files.mjs';
import { assertPlanReady, fail, newId, iso, audit, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { requireFamily } from './family.mjs';
import { isLive } from './accounts.mjs';
import { familyTerms } from './terms.mjs';
import { familyConditions, familyNeedsConditions } from './conditions.mjs';
import { storeInvoiceDoc, storeReceiptDoc, billingDocIds, billingSettings } from './billing-doc.mjs';
import { agreedSpecialFor, familySpecials } from './specials.mjs';
import { todayJst, addDays, familyNotice, staffNotice } from './schedule.mjs';
import { validMonth, monthEnd, shiftMonth, lineCap, lessonAmount, lineMatches, studentBilling, estimateFor, assignLines, parseParts, PART_LABEL, base90 } from './plan-calc.mjs';
import { partsOf } from '../../assets/v2/plan-view.js';
import { agreedByLesson, feeOutsidePlan } from './lesson-plan.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
import { PAYNO_FROM, ensurePayNo, payNoLine, payNoExample } from './pay-no.mjs';
import { payRemindDays } from './pay-remind.mjs';
import { rewardsFor, rewardStmts, rewardVoidStmt } from './referral.mjs';

const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
// 請求のお知らせが LINE で届く家族（確定の確認の一言に出す。docs/LINE.md 段 3）
const lineVia = async (c, familyId) => { const l = await lineRecipients(c, familyId); return l.length ? { notifyVia: lineLabel(l) } : {}; };
const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';

// 入金の記録（請求の画面の「入金を記録」と、通帳の入金の候補の「入金済みにする」。cf/v2/bank-credits.mjs）
export async function markPaid(c, v, paidOn, method) {
  if (!['confirmed', 'reported'].includes(v.status)) fail('badStatus', 'この請求には入金を記録できません', 409);
  method = String(method || '振込').trim().slice(0, 20) || '振込';
  if (!validDate(paidOn) || paidOn > todayJst(c.now)) fail('badDate', '入金日を確かめてください');
  const now = iso(c.now);
  const r = await c.db.prepare("update invoices set status = 'paid', paidOn = ?, paidMethod = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?").bind(paidOn, method, now, v.id, v.version).run();
  if (r.meta && r.meta.changes === 0) fail('conflict', 'ほかの操作で変わりました。読み直してください', 409);
  // この請求に向いていた通帳の入金の候補は済みにする（手で記録したときも、候補が残らないように）
  await c.db.prepare("update bankCredits set status = 'applied', decidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where invoiceId = ? and status = 'open'").bind(now, c.actor ? 'staff:' + c.actor.id : 'system', now, v.id).run();
  await storeReceiptDoc(c, v.id); // 領収書の書面
  // 入金確認と領収書の場所を LINE で（つながっている家族だけ。メールは送らない。docs/LINE.md 10 章）
  const st = await c.db.prepare('select id from students where familyId = ? order by createdAt limit 1').bind(v.familyId).first();
  if (st) await familyNotice(c, st.id, '入金確認のお知らせ', receiptText(v), familyTarget('money', { kind: 'invoice', refs: v.id + '.' + (v.version + 1) }), { type: 'receipt', targets: [{ id: v.id }] }, { lineOnly: true });
  await audit(c, 'invoicePaid', v.id, { paidOn, method });
}
// 入金日だけを直す（2026-12-26 本人「12/14か正しい値ですね」）。領収書を作り直す。保護者には何も届かない（戻して記録し直すと、入金確認の LINE がもう 1 通届いてしまう）
export async function fixPaidDate(c, v, paidOn) {
  if (v.status !== 'paid') fail('notPaid', '入金済みではありません', 409);
  if (!validDate(paidOn) || paidOn > todayJst(c.now)) fail('badDate', '入金日を確かめてください');
  if (paidOn === v.paidOn) fail('same', '入金日はもう ' + paidOn + ' です', 409);
  const r = await c.db.prepare('update invoices set paidOn = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?').bind(paidOn, iso(c.now), v.id, v.version).run();
  if (r.meta && r.meta.changes === 0) fail('conflict', 'ほかの操作で変わりました。読み直してください', 409);
  await storeReceiptDoc(c, v.id);
  await audit(c, 'invoicePaidDate', v.id, { from: v.paidOn, to: paidOn });
}
// 入金確認のお知らせ（LINE だけ）。領収書は保護者ページのお支払いから開ける（billing-doc.mjs）
export const receiptText = v => `${Number(String(v.month).slice(5, 7))}月分の授業料（${yen(v.total)}）の入金を確認しました。ありがとうございました。\n\n領収書は、保護者ページの「お支払い」から開けます（印刷すると PDF に保存できます）。`;
const md = d => d.slice(5).replace('-', '/');
const sameVersion = (row, b) => { if (Number(b.version) !== Number(row.version)) fail('conflict', 'ほかの操作で変わりました。画面を更新してください', 409); };
const DAY = 86400e3;

// 受講計画書のお知らせ（LINE・メール）。生徒ごとにまとめ、1 科目 1 行、合計と案内は段落を分ける（2026-11-30 本人「改行とかほしいかな」）
const monthsOf = lines => [...new Set(lines.map(l => l.startDate.slice(0, 7)))].map(m => Number(m.slice(5)) + '月').join('・');
export const planSubject = (lines, suffix = 'のご確認のお願い') => `${monthsOf(lines)}の受講計画書${suffix}`;
const lastDay = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const periodNote = l => l.startDate.endsWith('-01') && l.endDate === lastDay(l.startDate.slice(0, 7)) ? '' : `（${Number(l.startDate.slice(5, 7))}/${Number(l.startDate.slice(8))}〜${Number(l.endDate.slice(5, 7))}/${Number(l.endDate.slice(8))}）`;
export function planNoticeText(lines, names) {
  const by = new Map(); for (const l of lines) (by.get(l.studentId) || by.set(l.studentId, []).get(l.studentId)).push(l);
  // 保護者への説明（行の comment。書面の「授業の内容」）があれば、その行の下に【備考】として添える（2026-12-01 本人「連絡の時」に一言を添えたい。料金が変わる月の理由など。「【備考欄】って感じに」）
  const blocks = [...by].map(([sid, ls]) => `${names[sid]}さん\n` + ls.map(l => `・${l.subject}${l.kind && l.kind !== '通常' ? '（' + l.kind + '）' : ''}　${l.count}回（1回${l.minutes}分・${yen(l.fee)}）${periodNote(l)}${l.comment ? '\n　【備考】' + String(l.comment).trim().replace(/\s*\n\s*/g, '\n　') : ''}`).join('\n'));
  return `${monthsOf(lines)}の授業の内容・回数・料金です。ご確認ください。\n\n${blocks.join('\n\n')}\n\n予定の合計：${yen(lines.reduce((n, l) => n + l.count * l.fee, 0))}（税込。請求額ではありません）\n\n内容がよければ、下のリンクから「承認する」を押してください。\n変更のご希望は、教室へご連絡ください。\n※ 既読だけでは承認になりません。承認のあとは控えを PDF で保存できます。`;
}
// ---- 見せ方 ----
export function lineView(l, extra = {}) {
  return { ...evidenceView(l), conditionId: l.conditionId || '', specialId: l.specialId || '', instructionType: l.instructionType || '', id: l.id, studentId: l.studentId, parentId: l.parentId, subject: l.subject, kind: l.kind, startDate: l.startDate, endDate: l.endDate, count: l.count, minutes: l.minutes, fee: l.fee,
    comment: l.comment, status: l.status, approvedCount: l.approvedCount, proposedAt: l.proposedAt, approvedAt: l.approvedAt, approvedBy: l.approvedBy ? (l.approvedBy === 'family' ? 'family' : 'staff') : '',
    approvedVia: l.approvedVia, consentDate: l.consentDate, approvalNote: l.approvalNote, termsVersion: l.termsVersion || '', familyAck: l.familyAck, familyAckAt: l.familyAckAt, familyAckNote: l.familyAckNote, remindedAt: l.remindedAt || '', version: l.version, parts: partsOf(l), ...extra };
}
const feeView = f => ({ id: f.id, lessonId: f.lessonId, studentId: f.studentId, type: f.type, receivedAt: f.receivedAt, standardAmount: f.standardAmount, amount: f.amount, decision: f.decision, note: f.note,
  reliefStatus: f.reliefStatus, reliefReason: f.reliefReason, reliefResponse: f.reliefResponse, invoiceId: f.invoiceId, date: f.date, start: f.start, minutes: f.minutes, subject: f.subject, version: f.version,
  rule: f.rule || '', baseFee: f.baseFee || 0, parts: parseParts(f) });
// 請求の内訳の名前。新しい決まりは内訳（キャンセル・開始を遅らせた分・遅刻）と分数を出す
const feeLabel = f => { const parts = f.rule === 'rate' ? parseParts(f) : [];
  const base = parts.length && !parts.some(p => p.reason === 'cancel') ? '取消料（' + parts.map(p => `${PART_LABEL[p.reason] || p.reason} ${p.minutes}分`).join('・') + '）' : 'キャンセル料';
  return base + (f.decision === 'adjust' || f.reliefStatus === 'reduced' ? '（減額）' : ''); };
const invoiceView = v => ({ dueDate:v.dueDate || '', dueNote:v.dueNote || '', dueText:invoiceDueText(v), id: v.id, familyId: v.familyId, month: v.month, status: v.status, total: v.total, confirmedAt: v.confirmedAt, confirmedBy: v.confirmedBy === 'system:auto' ? 'auto' : v.confirmedBy === 'legacy' ? 'legacy' : 'staff',
  reportedAt: v.reportedAt, paidOn: v.paidOn, paidMethod: v.paidMethod, voidedAt: v.voidedAt, voidReason: v.voidReason, payNo: v.payNo || '', version: v.version });
const itemView = i => ({ id: i.id, studentId: i.studentId, kind: i.kind, lessonId: i.lessonId, date: i.date, start: i.start, minutes: i.minutes, subject: i.subject, lessonKind: i.lessonKind, label: i.label, amount: i.amount });

// ---- 計画の行の中身 ----
function lineFields(b, base = {}) {
  const out = { ...base };
  for (const k of ['subject', 'kind', 'startDate', 'endDate', 'count', 'minutes', 'fee', 'comment', 'parentId']) if (b[k] !== undefined) out[k] = b[k];
  out.subject = String(out.subject || '').trim(); if (!out.subject || out.subject.length > 30) fail('badSubject', '科目を入れてください');
  out.kind = String(out.kind || '通常').trim().slice(0, 20) || '通常';
  if (!validDate(out.startDate) || !validDate(out.endDate) || out.endDate < out.startDate) fail('badPeriod', '期間を確かめてください');
  if (Date.parse(out.endDate) - Date.parse(out.startDate) > 366 * DAY) fail('badPeriod', '期間は1年以内にしてください');
  for (const [k, lo, hi, label] of [['count', 1, 60, '回数は1〜60回'], ['minutes', 15, 300, '1回の時間は15〜300分'], ['fee', 0, 100000, '1回の授業料は0〜100,000円']]) {
    out[k] = Number(out[k]); if (!Number.isInteger(out[k]) || out[k] < lo || out[k] > hi) fail('bad_' + k, label + 'にしてください');
  }
  out.comment = String(out.comment || '').trim(); if (out.comment.length > 500) fail('tooLong', '説明は500文字以内にしてください');
  out.parentId = String(out.parentId || '');
  // 目的・教材ごとの回数（任意。見せ方だけ）。名前 1〜40 文字・回数 1 以上・8 つまで・同じ名前は 1 つ・合計は計画の回数まで
  delete out.parts; // 元の行の値は持ち越さない（送られたときだけ書く）
  if (b.parts !== undefined) {
    const raw = Array.isArray(b.parts) ? b.parts : [];
    if (raw.length > 8) fail('badParts', '目的・教材の内訳は8つまでにしてください');
    const parts = raw.map(p => ({ label: String((p && p.label) || '').trim(), count: Number(p && p.count) })).filter(p => p.label || p.count);
    if (parts.some(p => !p.label || p.label.length > 40)) fail('badParts', '目的・教材の名前を40文字以内で入れてください');
    if (parts.some(p => !Number.isInteger(p.count) || p.count < 1)) fail('badParts', '目的・教材ごとの回数を1回以上で入れてください');
    if (new Set(parts.map(p => p.label)).size !== parts.length) fail('badParts', '同じ目的・教材が2つあります');
    const sum = parts.reduce((n, p) => n + p.count, 0);
    if (sum > out.count) fail('badParts', `目的・教材ごとの回数の合計（${sum}回）が、計画の回数（${out.count}回）を超えています`);
    out.parts = parts.length ? JSON.stringify(parts) : '';
  }
  return out;
}
async function checkLine(c, studentId, n, selfId = '') {
  const others = (await c.db.prepare("select * from planLines where studentId = ? and id <> ? and status <> 'declined'").bind(studentId, selfId).all()).results;
  if (n.parentId) {
    const p = await c.db.prepare('select * from planLines where id = ?').bind(n.parentId).first();
    if (!p || p.studentId !== studentId || p.parentId) fail('badParent', '追加する元の計画が見つかりません');
    if (p.status === 'declined') fail('badParent', '見送りになった計画には追加できません');
    if (p.subject !== n.subject || p.kind !== n.kind) fail('badParent', '追加の計画は、元の計画と同じ科目・種類にしてください');
    if (n.startDate < p.startDate || n.endDate > p.endDate) fail('badParent', '追加の計画の期間は、元の計画の期間の中にしてください');
    return;
  }
  const hit = others.find(o => !o.parentId && o.subject === n.subject && o.kind === n.kind && o.startDate <= n.endDate && n.startDate <= o.endDate);
  if (hit) fail('overlap', `同じ科目・種類の計画（${md(hit.startDate)}〜${md(hit.endDate)}）と期間が重なっています。回数を足すときは「追加の計画」にしてください`, 409);
}
async function lineLocked(c, id) {
  return !!(await c.db.prepare("select 1 from invoiceItems i join invoices v on v.id = i.invoiceId where i.planLineId = ? and v.status <> 'void'").bind(id).first());
}
async function getLine(c, id) { const l = await c.db.prepare('select * from planLines where id = ?').bind(String(id || '')).first(); if (!l) fail('notFound', '計画が見つかりません', 404); return l; }
async function getStudent(c, id) { const s = await c.db.prepare('select * from students where id = ?').bind(String(id || '')).first(); if (!s) fail('notFound', '生徒が見つかりません', 404); return s; }

// Do not turn first-time approval after a lesson into prior authorization.
// 授業ごとの合意の記録がある授業は、その合意が根拠なので止めない（2026-11-07 本人「その案でok」。受講計画書は補助で、授業ごとの合意があれば授業はできる）
async function assertPriorConsent(c, line, at) {
  const cutoff = Date.parse(line.endDate + 'T23:59:59+09:00');
  if (Date.parse(at) > cutoff) fail('afterLessonConsent', '対象期間の終了後に初めて承認することはできません。授業前に承認済みの場合は、その日時と承認者を塾が記録してください', 409);
  const rows = (await c.db.prepare("select id,date,start,decidedBy,agreement from lessons where studentId = ? and subject = ? and coalesce(nullif(kind,''),'通常') = ? and date between ? and ? and status in ('decided','done','cancelled')").bind(line.studentId,line.subject,line.kind,line.startDate,line.endDate).all()).results;
  const sb = await studentBilling(c.db, line.studentId);
  const rest = assignLines(sb.lines.filter(x => x.id !== line.id), sb.lessons, Object.fromEntries(Object.entries(sb.invoicedLine).filter(([, id]) => id !== line.id)));
  if (rows.filter(ls => !rest.line[ls.id] && !agreedByLesson(ls)).some(ls => Date.parse(ls.date + 'T' + ls.start.slice(0,5) + ':00+09:00') <= Date.parse(at)))
    fail('afterLessonConsent', '授業開始後の承認は、授業前の承認として登録できません。授業前に承認済みで入力だけが後になった場合は、実際の承認日時を記録してください', 409);
}

// この行を外したときに、ほかの承認済みの行に入りきらない授業の数（回数をこれより減らせない）
async function minCountFor(c, line) {
  const sb = await studentBilling(c.db, line.studentId);
  const rest = assignLines(sb.lines.filter(l => l.id !== line.id), sb.lessons, Object.fromEntries(Object.entries(sb.invoicedLine).filter(([, v]) => v !== line.id)));
  return sb.lessons.filter(ls => !rest.line[ls.id] && lineMatches(line, ls)).length;
}

// 行ごとの使い方: 割り当てた授業（決定・実施済み）と、まだ仮予定の授業
function usageOf(sb, pendingLessons) {
  const out = {};
  // done: 実施済み（受講計画書をどれだけ使ったか。2026-10-27 本人「どれくらい授業を消費しているのか…後どれくらい授業を実施すればいいのか」）
  for (const l of sb.lines) out[l.id] = { assigned: sb.used[l.id] || 0, done: sb.lessons.filter(ls => ls.status === 'done' && sb.line[ls.id] && sb.line[ls.id].id === l.id).length, tentative: pendingLessons.filter(ls => lineMatches(l, ls)).length };
  return out;
}

// ---- 月の請求の計算（家族ごと） ----
// 対象: その月の末日までに実施済みで、まだ請求していない授業（前の月で承認待ちだった分も入る）と、判断済みのキャンセル料。
// 確かめること（決定のまま実施済みにしていない授業・判断待ちのキャンセル料・減額や免除の申請の回答待ち）は、その授業・料金だけを外して次の月へ回す。
// 家族の請求ごとは止めない（2026-11-24 本人「請求額の件から直していこう」。点検の 1）。代表が手で確定するときは、外すものを見せてから押す。
// 請求の確定は代表が押す（2026-11-24 本人「請求の自動確定も代表が押す形にして」。毎月 3 日の自動の確定はやめた）。auto は「確かめることも承認のない授業もない」の目印だけ。
// planned: 保護者の見込み用。決定した授業（まだ実施済みでない）も「予定」の行として入れる（確かめることにしない）
export async function monthPreview(c, familyId, month, { ignoreInvoiceId = '', planned = false } = {}) {
  const end = monthEnd(month), from = month + '-01', today = todayJst(c.now);
  const students = (await c.db.prepare('select * from students where familyId = ? order by createdAt').bind(familyId).all()).results;
  const out = { familyId, month, students: [], total: 0, issues: [], held: [], pendingCount: 0 };
  for (const s of students) {
    const sb = await studentBilling(c.db, s.id, { ignoreInvoiceId });
    const open = ls => !ls.invoiceId || ls.invoiceId === ignoreInvoiceId;
    const row = { studentId: s.id, name: fullName(s), items: [], pending: [], total: 0 };
    for (const ls of sb.lessons.filter(ls => ls.date <= end && open(ls))) {
      if (ls.status === 'decided' && !planned) { if (ls.date <= today) { out.issues.push(`${row.name}さん ${md(ls.date)} ${ls.subject} が実施済みになっていません`); out.held.push({ kind: 'lesson', lessonId: ls.id, studentName: row.name, date: ls.date, start: ls.start, subject: ls.subject, reason: 'notDone' }); } continue; }
      const line = sb.line[ls.id], base = { lessonId: ls.id, date: ls.date, start: ls.start, minutes: ls.minutes, subject: ls.subject, lessonKind: ls.kind, carried: ls.date < from, ...(ls.status === 'decided' ? { planned: true } : {}) };
      // チケットを使う授業（cf/v2/tickets.mjs）: チケットの 1 回の授業料。受講計画書・授業ごとの合意より先に見る（チケットを渡したことが合意）
      const tk = sb.ticketOf(ls);
      if (tk) row.items.push({ kind: 'lesson', ...base, planLineId: '', amount: Number(tk.fee), label: 'チケット' });
      else if (line) row.items.push({ kind: 'lesson', ...base, planLineId: line.id, amount: lessonAmount(line, ls), label: '' });
      // 受講計画書に入らなくても、授業ごとの合意の記録があれば請求する（2026-10-27 本人「受講計画書がなかったとしても、それらの合意があれば問題がない」）。
      // 単価は同じ科目の受講計画書 → 特別単価合意書 → 個別受講条件書（cf/v2/lesson-plan.mjs feeOutsidePlan）。記録がない授業は確かめるまで待つ
      else if (agreedByLesson(ls)) row.items.push({ kind: 'lesson', ...base, planLineId: '', amount: await feeOutsidePlan(c.db, s, sb.lines, ls), label: '' });
      else row.pending.push({ ...base, estimate: estimateFor(sb.lines, s, ls) });
    }
    const fees = (await c.db.prepare("select f.*, l.date, l.start, l.minutes, l.subject from cancellationFees f join lessons l on l.id = f.lessonId where f.studentId = ? and l.date <= ? and (f.invoiceId = '' or f.invoiceId = ?) order by l.date, l.start").bind(s.id, end, ignoreInvoiceId || '-').all()).results;
    for (const f of fees) {
      if (f.decision === 'pending') { if (!planned) { out.issues.push(`${row.name}さん ${md(f.date)} ${f.subject} のキャンセル料が判断待ちです`); out.held.push({ kind: 'cancelFee', feeId: f.id, studentName: row.name, date: f.date, start: f.start, subject: f.subject, reason: 'feePending' }); } continue; }
      if (f.reliefStatus === 'pending') { if (!planned) { out.issues.push(`${row.name}さん ${md(f.date)} ${f.subject} のキャンセル料に減額・免除の申請があります`); out.held.push({ kind: 'cancelFee', feeId: f.id, studentName: row.name, date: f.date, start: f.start, subject: f.subject, reason: 'relief' }); } continue; }
      if (f.amount > 0) row.items.push({ kind: 'cancelFee', feeId: f.id, lessonId: f.lessonId, date: f.date, start: f.start, minutes: 0, subject: f.subject, lessonKind: '', planLineId: '', amount: f.amount,
        label: feeLabel(f), carried: f.date < from });
    }
    row.items.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    row.total = row.items.reduce((n, i) => n + i.amount, 0);
    out.total += row.total; out.pendingCount += row.pending.length;
    if (row.items.length || row.pending.length) out.students.push(row);
  }
  const items = out.students.reduce((n, s) => n + s.items.length, 0);
  // ご紹介のお礼（紹介制度の 2 段目。cf/v2/referral.mjs）: 紹介した家族の請求に −4,500 円の行。請求するものがある月だけ、合計が 0 円を下回らない分だけ。
  // 確定は代表が押すので、行になるのは代表が見て押したときだけ。外した分（hold）と足りない分は rewards に残して次の月へ
  out.rewards = items > 0 && !planned ? await rewardsFor(c, familyId, month, out.total, ignoreInvoiceId) : [];
  { const row = out.students.find(s => s.items.length);
    for (const r of out.rewards.filter(r => r.applied)) { row.items.push({ kind: 'referralReward', feeId: r.referralId, lessonId: '', planLineId: '', date: '', start: '', minutes: 0, subject: 'ご紹介のお礼', lessonKind: '', label: r.label, amount: r.amount }); row.total += r.amount; out.total += r.amount; } }
  out.canConfirm = items > 0; // 確かめることは外して次の月へ（上）
  out.auto = out.canConfirm && !out.issues.length && !out.pendingCount;
  out.normalDue = normalDueDate(month);
  { const floor = addDays(today, DUE_MIN_DAYS); out.dueDate = out.normalDue < floor ? floor : out.normalDue; } // 今日確定したときの支払期限
  return out;
}

// 保護者の見込み（点検の 1）: 前の月と今月のうち、まだ請求を確定していない月。実施済みの授業と判断済みのキャンセル料に、決定した授業（予定）を足す。
// 承認・合意のない授業と判断待ちのキャンセル料は入れない（請求しないかもしれないので）。前の月を出すときは、今月には前の月の分を重ねない
async function familyEstimates(c, familyId, names) {
  const cur = todayJst(c.now).slice(0, 7), out = [];
  for (const month of [shiftMonth(cur, -1), cur]) {
    if (await activeInvoice(c, familyId, month)) continue;
    const p = await monthPreview(c, familyId, month, { planned: true });
    const shownBefore = out.length > 0;
    const students = p.students.map(s => ({ studentId: s.studentId, name: names[s.studentId] || s.name, items: s.items.filter(i => !(shownBefore && i.carried)).map(i => ({ kind: i.kind, date: i.date, start: i.start, minutes: i.minutes, subject: i.subject, label: i.label || '', amount: i.amount, planned: !!i.planned, carried: !!i.carried })) })).filter(s => s.items.length);
    const total = students.reduce((n, s) => n + s.items.reduce((m, i) => m + i.amount, 0), 0);
    if (students.length) out.push({ month, total, planned: students.reduce((n, s) => n + s.items.filter(i => i.planned).length, 0), students });
  }
  return out.reverse(); // 新しい月が上（請求の並びと同じ）
}
export async function activeInvoice(c, familyId, month) {
  return c.db.prepare("select * from invoices where familyId = ? and month = ? and status <> 'void'").bind(familyId, month).first();
}
export async function confirmInvoice(c, familyId, month, by, expectedTotal, due = {}) {
  if (await activeInvoice(c, familyId, month)) fail('already', 'この月の請求はもう確定しています', 409);
  const p = await monthPreview(c, familyId, month);
  if (!p.canConfirm) fail('notReady', '請求するものがありません', 409);
  if (expectedTotal !== undefined && expectedTotal !== null && Number(expectedTotal) !== p.total) fail('changed', '金額が変わりました。画面を更新して確かめてください', 409);
  // 支払期限: 通常は授業の月の翌月末日。確定が遅れて期限まで ${DUE_MIN_DAYS} 日ないときは、確定の日から ${DUE_MIN_DAYS} 日後（保護者に不利にしない。2026-11-24）
  const today=todayJst(c.now), normal=p.normalDue, floor=addDays(today, DUE_MIN_DAYS), standard=normal<floor?floor:normal;
  const dueDate=String(due.date||standard), dueNote=String(due.note||'').trim();
  if(due.date && (!validDate(dueDate)||new Date(dueDate+'T00:00:00Z').toISOString().slice(0,10)!==dueDate||dueDate<=today||!dueNote)) fail('needDueAgreement','保護者と合意した支払期限と、合意の日時・方法を記録してください');
  if(due.date && dueDate<standard) fail('needDueAgreement','合意した支払期限が、通常の期限（'+standard+'）より前です。通常の期限なら空欄にしてください');
  if(!due.reviewed) fail('needDueReview','期限までに支払える期間があるか確認し、難しい場合は保護者と具体的な期日を合意してください');
  const id = newId('iv'), now = iso(c.now), db = c.db, bank=(await billingSettings(db)).bank;
  // 振込番号（12 月分から。cf/v2/pay-no.mjs）: 家族の番号を決めて請求に写す
  const payNo = month >= PAYNO_FROM ? await ensurePayNo(db, familyId) : '';
  const stmts = [db.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt, dueDate, dueNote, bankSnapshot, payNo) values (?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, familyId, month, p.total, now, by, now, now, dueDate, dueNote, bank, payNo)];
  let order = 0;
  for (const s of p.students) for (const i of s.items) {
    stmts.push(db.prepare('insert into invoiceItems (id, invoiceId, studentId, kind, lessonId, feeId, planLineId, date, start, minutes, subject, lessonKind, label, amount, sortOrder) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(newId('ii'), id, s.studentId, i.kind, i.lessonId || '', i.feeId || '', i.planLineId || '', i.date, i.start, i.minutes, i.subject, i.lessonKind || '', i.label || '', i.amount, order++));
    if (i.kind === 'lesson') stmts.push(db.prepare("update lessons set invoiceId = ?, updatedAt = ?, version = version + 1 where id = ? and invoiceId = ''").bind(id, now, i.lessonId));
    else if (i.kind === 'referralReward') stmts.push(...rewardStmts(db, id, [i.feeId], now));
    else stmts.push(db.prepare("update cancellationFees set invoiceId = ?, updatedAt = ?, version = version + 1 where id = ? and invoiceId = ''").bind(id, now, i.feeId));
  }
  await db.batch(stmts);
  await storeInvoiceDoc(c, id); // 請求書の書面（保護者ページから開ける）
  const [y, m] = month.split('-');
  const first = p.students[0];
  const payNote = payNo ? '\n' + payNoLine(payNo, payNoExample(await db.prepare('select guardianKana from families where id = ?').bind(familyId).first())) : ''; // 振込番号（12 月分から）
  if (first) await familyNotice(c, first.studentId, `${Number(m)}月分の授業料のお知らせ`, `${y}年${Number(m)}月分の授業料が確定しました。\n\n合計：${yen(p.total)}\n支払期限：${invoiceDueText({month,dueDate,dueNote})}\n\n請求の内容と振込先は、下のリンクからご確認ください。${payNote}\nお振込みのあとは「振り込みました」を押してお知らせください。`, familyTarget('money',{kind:'invoice',refs:id+'.1'}),{type:'invoice',targets:[{id}]});
  await audit(c, 'invoiceConfirm', id, { familyId, month, total: p.total, by });
  return { invoice: invoiceView(await db.prepare('select * from invoices where id = ?').bind(id).first()) };
}

// 確定が遅れたときの支払期限の下限（確定の日から何日。2026-11-24。PR に選択肢と理由）
export const DUE_MIN_DAYS = 14;

async function staffFees(c, where, ...args) {
  return (await c.db.prepare(`select f.*, l.date, l.start, l.minutes, l.subject from cancellationFees f join lessons l on l.id = f.lessonId where ${where} order by l.date, l.start`).bind(...args).all()).results;
}
async function familyStudentIds(c, familyId) { return (await c.db.prepare('select id from students where familyId = ?').bind(familyId).all()).results.map(r => r.id); }

// 承認した受講計画書の控えを保護者にメールで送る（保護者ページで承認したときも、教室が LINE などの承諾を記録したときも）
const mdn = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
async function sendPlanCopy(c, id) {
  const l = await c.db.prepare('select * from planLines where id = ?').bind(id).first();
  if (!l || l.status !== 'approved') return;
  const s = await getStudent(c, l.studentId);
  // 承認した版の受講計画書を書面にして置き、控えのメールに付ける（置けなかったときは付けずに送る）
  let fileId = '';
  try { const d = await planDocument(c, { refs: [{ id: l.id, version: l.version }] }); fileId = await putGenerated(c, { category: 'contract', familyId: s.familyId, studentId: s.id, refType: 'plan', refId: l.id + ':' + l.version, name: `受講計画書_${l.startDate.slice(0, 7)}_${fullName(s)}_${l.subject}.html`, mime: 'text/html; charset=utf-8', bytes: new TextEncoder().encode(d.html), note: '承認の控え' }); } catch { fileId = ''; }
  const m = await copyMail(c.db, fileId);
  await familyNotice(c, s.id, PLAN_COPY_SUBJECT, planCopyText(fullName(s), l, m.place), 'contracts', null, m.extra);
}
// 控えの件名と本文（会話の AI の dry_run でも同じ文を見せる。mcp/plans/consent）
export const PLAN_COPY_SUBJECT = '受講計画書の控え';
export function planCopyText(name, l, place) {
  return `${name}さんの受講計画書（${l.subject}${l.kind && l.kind !== '通常' ? '・' + l.kind : ''}・${mdn(l.startDate)}〜${mdn(l.endDate)}）を承認いただきました。ありがとうございます。\n\n承認：${consentLine(l.consentedAt || l.approvedAt, l.approvedVia, l.consenterName)}\n\n内容：\n・${l.subject}　${l.approvedCount}回（1回${l.minutes}分・${Number(l.fee).toLocaleString('ja-JP')}円）\n予定の合計：${(Number(l.approvedCount) * Number(l.fee)).toLocaleString('ja-JP')}円（税込）\n\n${place.replace('同意した', '承認した')}`;
}
export function planCopyGroupText(name, lines, place) {
  const l = lines[0], total = lines.reduce((n, x) => n + Number(x.approvedCount) * Number(x.fee), 0);
  const rows = lines.map(x => `・${x.subject}${x.kind && x.kind !== '通常' ? '（' + x.kind + '）' : ''}　${x.approvedCount}回（1回${x.minutes}分・${Number(x.fee).toLocaleString('ja-JP')}円）`).join('\n');
  return `${name}さんの受講計画書（${mdn(l.startDate)}〜${mdn(l.endDate)}）を承認いただきました。ありがとうございます。\n\n承認：${consentLine(l.consentedAt || l.approvedAt, l.approvedVia, l.consenterName)}\n\n内容：\n${rows}\n予定の合計：${total.toLocaleString('ja-JP')}円（税込）\n\n${place.replace('同意した', '承認した')}`;
}
// 同じ月に一緒に承諾をもらった行は、1 つの書面と 1 通の控えにする（2026-11-06 本人。合意した合計が書面に出るように）
async function sendPlanCopyGroup(c, ids) {
  const lines = []; for (const id of ids) lines.push(await getLine(c, id));
  const l = lines[0], s = await getStudent(c, l.studentId);
  let fileId = '';
  try { const d = await planDocument(c, { refs: lines.map(x => ({ id: x.id, version: x.version })) }); fileId = await putGenerated(c, { category: 'contract', familyId: s.familyId, studentId: s.id, refType: 'plan', refId: lines.map(x => x.id + ':' + x.version).join(','), name: `受講計画書_${l.startDate.slice(0, 7)}_${fullName(s)}.html`, mime: 'text/html; charset=utf-8', bytes: new TextEncoder().encode(d.html), note: '承認の控え' }); } catch { fileId = ''; }
  const m = await copyMail(c.db, fileId);
  await familyNotice(c, s.id, PLAN_COPY_SUBJECT, planCopyGroupText(fullName(s), lines, m.place), 'contracts', null, m.extra);
}
// 保護者ページでの承認・見送り（回数を減らして承認・0回で見送り）。確かめる・書く・知らせるを分け、まとめて承認するときは全部確かめてから書く
async function checkFamilyDecide(c, me, b) {
  const l = await getLine(c, b.id);
  if (!(await familyStudentIds(c, me.id)).includes(l.studentId) || l.status === 'draft') fail('notFound', '計画が見つかりません', 404);
  sameVersion(l, b);
  if (l.status !== 'proposed') fail('closed', 'この計画はもう承認・見送りが済んでいます', 409);
  const count = Number(b.approvedCount), min = await minCountFor(c, l);
  if (!Number.isInteger(count) || count < 0 || count > l.count) fail('badCount', `回数は0〜${l.count}回で選んでください`);
  if (count < min) fail('badCount', `すでに決まっている授業が${min}回あるため、${min}回より少なくはできません。教室にご相談ください`);
  // 共通規約の今の版に同意していなければ、承認できない（統合3 D07。見送りは同意がなくてもよい）
  const terms = await familyTerms(c.db, me);
  if (count > 0 && terms.needs) fail('needTerms', '共通規約への同意が必要です。「お支払い」の画面で規約を確かめて、同意してから承認してください', 409);
  if (count > 0 && await familyNeedsConditions(c.db, me.id)) fail('needConditions', '個別受講条件書への同意が必要です。「お支払い」の画面で条件を確かめて、同意してから承認してください', 409);
  const evidence = consentEvidence(c, b, me, me);
  if (count > 0) await assertPriorConsent(c, l, evidence.consentedAt);
  return { l, count, terms, evidence };
}
async function saveFamilyDecide(c, { l, count, terms, evidence }) {
  const now = iso(c.now);
  const saved = await c.db.prepare("update planLines set status = ?, approvedCount = ?, approvedAt = ?, approvedBy = 'family', approvedVia = '保護者ページ', consentDate = ?, termsVersion = ?, consenterName = ?, consentedAt = ?, recordedAt = ?, recordedByName = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?")
    .bind(count > 0 ? 'approved' : 'declined', count, now, todayJst(c.now), terms.agreed.version, evidence.consenterName, evidence.consentedAt, evidence.recordedAt, evidence.recordedByName, now, l.id, l.version).run();
  // 本番の D1 は、planLines の履歴を書くトリガーの行も changes に数える（2026-10-29 検証環境で、承認は保存されたのに 409 になった）。id と版で 1 行に絞っているので、1 行以上なら書けている
  if (!(saved.meta.changes >= 1)) fail('conflict', 'ほかの操作で内容が変わりました。画面を更新して確認してください', 409);
  await audit(c, 'planDecide', l.id, { count });
}
// 代表への知らせは 1 通、控えは生徒・期間ごとに 1 通
async function noticeFamilyDecide(c, xs) {
  const names = {}; for (const x of xs) if (!names[x.l.studentId]) names[x.l.studentId] = fullName(await getStudent(c, x.l.studentId));
  const who = [...new Set(xs.map(x => names[x.l.studentId]))].join('・');
  const head = xs.every(x => x.count > 0) ? '承認' : xs.every(x => x.count === 0) ? '見送り' : '承認・見送り';
  await staffNotice(c, `【計画の${head}】${who}さん`, xs.map(x => `${names[x.l.studentId]}さん ${x.l.subject}（${md(x.l.startDate)}〜${md(x.l.endDate)}）\n${x.count > 0 ? `${x.count}回で承認されました（お知らせは${x.l.count}回）` : '見送りになりました'}`).join('\n\n'));
  const groups = new Map();
  for (const x of xs.filter(x => x.count > 0)) { const k = x.l.studentId + '|' + x.l.startDate + '|' + x.l.endDate; (groups.get(k) || groups.set(k, []).get(k)).push(x.l.id); }
  for (const ids of groups.values()) { if (ids.length === 1) await sendPlanCopy(c, ids[0]); else await sendPlanCopyGroup(c, ids); }
}
// 送る前の確かめ: 入塾前の生徒の下書きは送れない。入塾前に作った下書き（受講条件書と結びついていない）は、合意済みの条件と結び直し、授業料が条件を超えていれば止める
async function readyDrafts(c, drafts) {
  const fixes = [], seen = new Map();
  for (const l of drafts) { if (!seen.has(l.studentId)) seen.set(l.studentId, await getStudent(c, l.studentId)); assertPlanReady(seen.get(l.studentId)); }
  for (const l of drafts.filter(l => !l.conditionId)) {
    const k = await c.db.prepare("select * from conditions where studentId = ? and status = 'agreed' and fromMonth <= ? order by fromMonth desc, no desc limit 1").bind(l.studentId, l.startDate.slice(0, 7)).first();
    if (!k) continue;
    if (!l.specialId && Number(l.fee) > Math.floor(k.fee * l.minutes / k.minutes)) fail('needSpecial', `${l.subject}の下書きの授業料が、合意済みの個別受講条件書より高くなっています。下書きを開いて直してから送ってください`, 409);
    fixes.push({ id: l.id, conditionId: k.id });
  }
  return fixes;
}
// LINE・電話・対面での承諾の記録。確かめる（checkConsent）と書く（saveConsent）を分ける（複数の行は、全部確かめてから書く）
export async function checkConsent(c, me, l, b) {
  assertPlanReady(await getStudent(c, l.studentId));
  if (l.status === 'approved') fail('already', 'もう承認されています', 409);
  const consentDate = String(b.consentedAt || b.consentDate || '').slice(0, 10), via = String(b.via || '').trim(), note = String(b.note || '').trim();
  if (!validDate(consentDate) || consentDate > todayJst(c.now)) fail('badDate', '承諾をもらった日（今日まで）を入れてください');
  if (!via || via.length > 40) fail('needVia', '承諾の方法（LINE・電話など）を入れてください');
  if (note.length > 300) fail('tooLong', 'メモは300文字以内にしてください');
  const count = b.approvedCount === undefined || b.approvedCount === '' ? l.count : Number(b.approvedCount);
  if (!Number.isInteger(count) || count < 1 || count > l.count) fail('badCount', `承認の回数は1〜${l.count}回にしてください`);
  const evidence = consentEvidence(c, b, me);
  await assertPriorConsent(c, l, evidence.consentedAt);
  // 実際に提案した日（画面の外で提案して、記録があとになったとき。書面の提示日が承認日より後にならないように）
  const proposedAt = b.proposedAt === undefined ? '' : String(b.proposedAt);
  if (proposedAt && (!validDate(proposedAt) || proposedAt > todayJst(Date.parse(evidence.consentedAt)))) fail('badProposed', '提案した日は、承諾をもらった日までにしてください');
  const student = await getStudent(c, l.studentId);
  const family = await c.db.prepare('select * from families where id = ?').bind(student.familyId).first();
  const consents = (await c.db.prepare('select version,acceptedAt from termsConsents where familyId = ? order by id desc').bind(family.id).all()).results;
  const knownBy = r => Date.parse(r.acceptedAt.length === 10 ? r.acceptedAt + 'T23:59:59+09:00' : r.acceptedAt) <= Date.parse(evidence.consentedAt);
  const prior = consents.filter(knownBy).sort((a,b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt))[0];
  const termsVersion = prior?.version || (family.termsAcceptedAt && knownBy({acceptedAt:family.termsAcceptedAt}) ? family.termsVersion : '') || '';
  return { via, note, count, evidence, proposedAt, termsVersion, consentDate };
}
async function saveConsent(c, me, l, v) {
  const now = iso(c.now), { via, note, count, evidence, proposedAt, termsVersion, consentDate } = v;
  const saved = await c.db.prepare("update planLines set status = 'approved', approvedCount = ?, approvedAt = ?, approvedBy = ?, approvedVia = ?, consentDate = ?, approvalNote = ?, termsVersion = ?, consenterName = ?, consentedAt = ?, recordedAt = ?, recordedByName = ?, familyAck = '', familyAckAt = '', familyAckNote = '', proposedAt = case when ? <> '' then ? when proposedAt = '' then ? else proposedAt end, updatedAt = ?, version = version + 1 where id = ? and version = ?")
    .bind(count, now, 'staff:' + me.id, via, todayJst(Date.parse(evidence.consentedAt)), note, termsVersion, evidence.consenterName, evidence.consentedAt, evidence.recordedAt, evidence.recordedByName, proposedAt, proposedAt, now, now, l.id, l.version).run();
  // 本番の D1 は、planLines の履歴を書くトリガーの行も changes に数える（2026-10-29 検証環境で、承認は保存されたのに 409 になった）。id と版で 1 行に絞っているので、1 行以上なら書けている
  if (!(saved.meta.changes >= 1)) fail('conflict', 'ほかの操作で内容が変わりました。画面を更新して確認してください', 409);
  await audit(c, 'planConsent', l.id, { via, consentDate, count });
}
export const billingRoutes = {
  // ---- 計画（教室管理者） ----
  // 月の計画の一覧: 在籍・休会の生徒ごとに、その月にかかる計画の行と、授業の入り具合
  'billing/plans/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const month = validMonth(b.month) ? b.month : todayJst(c.now).slice(0, 7), from = month + '-01', to = monthEnd(month);
    const students = (await c.db.prepare(`select s.*, ${CONTRACTOR('f')} familyLabel from students s join families f on f.id = s.familyId where s.status <> 'left' order by s.familyKana, s.familyName, s.givenName`).all()).results;
    const kinds = (await c.db.prepare('select * from lessonKinds order by sortOrder, name').all()).results;
    const rows = [];
    for (const s of students) {
      const sb = await studentBilling(c.db, s.id);
      const tentative = (await c.db.prepare("select * from lessons where studentId = ? and status in ('held', 'proposed') and kind <> '体験' and date between ? and ?").bind(s.id, from, to).all()).results;
      const usage = usageOf(sb, tentative);
      const lines = sb.lines.filter(l => l.startDate <= to && from <= l.endDate);
      const lessonsInMonth = sb.lessons.filter(l => l.date >= from && l.date <= to);
      // 種類の選択肢: 「通常」・この生徒の特別単価合意書・この月の授業で使っている種類（前からの「演習」なども、その授業の受講計画書は作れる）
      const specials = (await c.db.prepare("select title, minutes, fee from specials where studentId = ? and status in ('proposed', 'agreed') order by fromDate").bind(s.id).all()).results;
      const usedKinds = [...new Set(lessonsInMonth.concat(tentative).map(ls => ls.kind).filter(k => k && k !== '体験'))];
      // 超えている・ない（2026-10-27 本人「どこがオーバーでどこがオーバーしていないのか一目でわかりません」）:
      // 調整中・承認待ちの授業も決まったものとして行に入れてみて、入らない授業を、同じ科目の承認済みの行の「超過」か「受講計画書にない授業」に分ける
      const hyp = assignLines(sb.lines, sb.lessons.concat(tentative.map(ls => ({ ...ls, status: 'decided' }))), sb.invoicedLine);
      const planned = {}; for (const [lid, line] of Object.entries(hyp.line)) if (line) planned[line.id] = (planned[line.id] || 0) + 1;
      // 承認待ち・下書きの行は、当たる授業の数（承認すればその行に入る）。回数を超える分は超過
      const pendOver = {};
      for (const l of lines.filter(x => ['draft', 'proposed'].includes(x.status))) { const n = lessonsInMonth.concat(tentative).filter(ls => !hyp.line[ls.id] && lineMatches(l, ls)).length; planned[l.id] = Math.min(n, Number(l.count)); if (n > Number(l.count)) pendOver[l.id] = n - Number(l.count); }
      const over = {}, unplannedList = [];
      for (const ls of lessonsInMonth.concat(tentative).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))) {
        if (hyp.line[ls.id]) continue;
        if (lines.some(l => ['draft', 'proposed'].includes(l.status) && lineMatches(l, ls))) continue; // 承認待ち・下書きの受講計画書に入る
        const home = lines.find(l => l.status === 'approved' && !l.parentId && lineMatches(l, ls));
        if (home) over[home.id] = (over[home.id] || 0) + 1;
        // 請求を止めるのは、確定・実施済みなのに合意の記録がない授業だけ（合意があれば受講計画書がなくても請求する。合意待ちは保護者の承認で決まる）
        if (['decided', 'done'].includes(ls.status) && !agreedByLesson(ls)) unplannedList.push({ id: ls.id, date: ls.date, start: ls.start, subject: ls.subject, kind: ls.kind || '通常', status: ls.status, over: !!home });
      }
      rows.push({ id: s.id, name: fullName(s), familyId: s.familyId, familyLabel: s.familyLabel, status: s.status, baseFee90: base90(s), baseRate30: s.baseRate30, specials, usedKinds,
        lines: await Promise.all(lines.map(async l => lineView(l, { ...usage[l.id], planned: planned[l.id] || 0, over: (over[l.id] || 0) + (pendOver[l.id] || 0), locked: await lineLocked(c, l.id) }))),
        unplanned: unplannedList.length, unplannedList });
    }
    return { month, students: rows, kinds: kinds.map(k => ({ name: k.name, standardMinutes: k.standardMinutes, standardFee: k.standardFee, active: !!k.active, sortOrder: k.sortOrder, version: k.version })) };
  },
  // 作る・直す。直すと承認は消えて下書きに戻る（もう一度お知らせする）。請求に入った授業がある行は直せない
  'billing/plans/save': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const old = b.id ? await getLine(c, b.id) : null;
    if (old) { sameVersion(old, b); if (await lineLocked(c, old.id)) fail('locked', '請求に入った授業がある計画は直せません。回数を足すときは「追加の計画」を作ってください', 409); }
    const s = await getStudent(c, old ? old.studentId : b.studentId);
    const n = lineFields(b, old || {});
    if (n.parts === undefined && old && partsOf(old).reduce((k, p) => k + p.count, 0) > n.count) fail('badParts', '目的・教材ごとの回数の合計が、計画の回数を超えます。内訳も直してください');
    await checkLine(c, s.id, n, old ? old.id : '');
    const condition = await c.db.prepare("select * from conditions where studentId = ? and status = 'agreed' and fromMonth <= ? order by fromMonth desc, no desc limit 1").bind(s.id,n.startDate.slice(0,7)).first();
    const base = base90(s);
    const ceiling = condition ? Math.floor(condition.fee * n.minutes / condition.minutes) : Math.floor(base * n.minutes / 90);
    const sp = await agreedSpecialFor(c.db, s.id, n.kind, n.startDate);
    if (sp && n.endDate > sp.toDate) fail('needSpecial', '計画の対象期間全体が、承認済みの特別単価の対象期間に含まれる必要があります');
    if ((sp && n.fee > Math.floor(sp.fee * n.minutes / sp.minutes)) || ((condition || base > 0) && n.fee > ceiling && !sp))
      fail('needSpecial', '個別受講条件書の授業料を超える授業料は、対象期間全体の特別単価合意書について事前に承認を得て、その特別単価以内で設定してください');
    n.conditionId = condition ? condition.id : ''; n.specialId = sp ? sp.id : ''; n.instructionType = sp ? 'special' : 'regular';
    const now = iso(c.now);
    if (old) {
      await c.db.prepare(`update planLines set parentId = ?, subject = ?, kind = ?, startDate = ?, endDate = ?, count = ?, minutes = ?, fee = ?, comment = ?, parts = ?, status = 'draft', approvedCount = null, proposedAt = '', approvedAt = '', approvedBy = '', approvedVia = '', consentDate = '', approvalNote = '', familyAck = '', familyAckAt = '', familyAckNote = '', termsVersion = '', consenterName = '', consentedAt = '', recordedAt = '', recordedByName = '', proposedByName = ?, conditionId = ?, specialId = ?, instructionType = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?`)
        .bind(n.parentId, n.subject, n.kind, n.startDate, n.endDate, n.count, n.minutes, n.fee, n.comment, n.parts === undefined ? old.parts || '' : n.parts, me.name || '', n.conditionId, n.specialId, n.instructionType, now, old.id, old.version).run();
    } else {
      b.id = newId('pl');
      await c.db.prepare('insert into planLines (id, studentId, parentId, subject, kind, startDate, endDate, count, minutes, fee, comment, parts, proposedByName, conditionId, specialId, instructionType, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(b.id, s.id, n.parentId, n.subject, n.kind, n.startDate, n.endDate, n.count, n.minutes, n.fee, n.comment, n.parts || '', me.name || '', n.conditionId, n.specialId, n.instructionType, now, now).run();
    }
    await audit(c, old ? 'planUpdate' : 'planCreate', b.id, { count: n.count, fee: n.fee, minutes: n.minutes, wasStatus: old ? old.status : '' });
    return { line: lineView(await getLine(c, b.id)) };
  },
  'billing/plans/delete': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLine(c, b.id); sameVersion(l, b);
    if (await lineLocked(c, l.id)) fail('locked', '請求に入った授業がある計画は消せません', 409);
    if ((await c.db.prepare('select 1 from planLines where parentId = ?').bind(l.id).first())) fail('hasAddon', '追加の計画を先に消してください', 409);
    await c.db.prepare('delete from planLines where id = ?').bind(l.id).run();
    await audit(c, 'planDelete', l.id, { status: l.status, subject: l.subject, startDate: l.startDate });
    return {};
  },
  // 下書きをまとめてお知らせする（家族に1通）。studentId か familyId
  'billing/plans/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const ids = b.familyId ? await familyStudentIds(c, String(b.familyId)) : [(await getStudent(c, b.studentId)).id];
    if (!ids.length) fail('notFound', '生徒が見つかりません', 404);
    // 選んだ行だけ送れる（ids。2026-10-11 本人「チェックボックスを付けて選択したものだけ一括送信」）。無ければ家族の下書き全部
    const pick = Array.isArray(b.ids) ? new Set(b.ids.map(String)) : null;
    const drafts = (await c.db.prepare(`select * from planLines where status = 'draft' and studentId in (${ids.map(() => '?').join(', ')}) order by startDate`).bind(...ids).all()).results.filter(l => !pick || pick.has(l.id));
    if (!drafts.length) fail('nothing', 'お知らせする下書きがありません');
    const now = iso(c.now), fixes = await readyDrafts(c, drafts);
    if (fixes.length) await c.db.batch(fixes.map(x => c.db.prepare("update planLines set conditionId = ? where id = ? and status = 'draft'").bind(x.conditionId, x.id)));
    await c.db.batch(drafts.map(l => c.db.prepare("update planLines set status = 'proposed', proposedAt = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'draft'").bind(now, now, l.id)));
    const names = Object.fromEntries((await c.db.prepare(`select * from students where id in (${ids.map(() => '?').join(', ')})`).bind(...ids).all()).results.map(s => [s.id, fullName(s)]));
    const sentLines=drafts.map(l=>({...l,version:l.version+1}));
    await familyNotice(c,drafts[0].studentId,planSubject(sentLines),planNoticeText(sentLines,names),
      familyTarget('money',{kind:'plan',refs:targetRefs(sentLines)}),{type:'plan',targets:sentLines.map(l=>({id:l.id,version:l.version}))});
    await audit(c, 'planSend', '', { lines: drafts.length });
    return { sent: drafts.length };
  },
  // お知らせの下見（契約者ごとのページに出す。何も書かない・送らない）。2026-11-30 本人「お知らせに向かうためのそれぞれのページが存在しないこと自体が問題」→「作る」
  'billing/plans/sendPreview': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const familyId = String(b.familyId || ''), ids = await familyStudentIds(c, familyId);
    if (!ids.length) fail('notFound', '家族が見つかりません', 404);
    const pick = Array.isArray(b.ids) ? new Set(b.ids.map(String)) : null;
    const drafts = (await c.db.prepare(`select * from planLines where status = 'draft' and studentId in (${ids.map(() => '?').join(', ')}) order by startDate`).bind(...ids).all()).results.filter(l => !pick || pick.has(l.id));
    const fam = await c.db.prepare('select email from families where id = ?').bind(familyId).first();
    const line = await lineRecipients(c, familyId);
    const via = line.length ? lineLabel(line) : fam && fam.email ? 'メール（' + fam.email + '）' : '';
    if (!drafts.length) return { via, subject: '', text: '' };
    await readyDrafts(c, drafts);
    const names = Object.fromEntries((await c.db.prepare(`select * from students where id in (${ids.map(() => '?').join(', ')})`).bind(...ids).all()).results.map(s => [s.id, fullName(s)]));
    const lines = drafts.map(l => ({ ...l, version: l.version + 1 }));
    return { via, subject: planSubject(lines), text: planNoticeText(lines, names) };
  },
  // 承認のお願い: 承認待ちの計画を、家族にもう一度メールで知らせる（同じ家族に1日1回まで）
  'billing/plans/remind': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const ids = await familyStudentIds(c, String(b.familyId || ''));
    if (!ids.length) fail('notFound', '家族が見つかりません', 404);
    const q = `(${ids.map(() => '?').join(', ')})`;
    const lines = (await c.db.prepare(`select * from planLines where status = 'proposed' and studentId in ${q} order by startDate, subject`).bind(...ids).all()).results;
    if (!lines.length) fail('nothing', '承認待ちの計画はありません');
    const today = todayJst(c.now), last = lines.map(l => l.remindedAt).filter(Boolean).sort().at(-1) || '';
    if (last && todayJst(Date.parse(last)) === today) fail('tooSoon', '今日はもう承認のお願いを送りました。明日以降にもう一度送れます', 409);
    const names = Object.fromEntries((await c.db.prepare(`select * from students where id in ${q}`).bind(...ids).all()).results.map(s => [s.id, fullName(s)]));
    // その計画を待っている授業（決定・実施済みで、承認済みの計画に入っていないもの）の数も添える
    let waiting = 0;
    for (const sid of [...new Set(lines.map(l => l.studentId))]) {
      const sb = await studentBilling(c.db, sid);
      waiting += sb.lessons.filter(ls => !sb.line[ls.id] && !ls.invoiceId && lines.some(l => lineMatches(l, ls))).length;
    }
    await familyNotice(c,lines[0].studentId,planSubject(lines,'のご確認のお願い（再案内）'),planNoticeText(lines,names)+(waiting ? '\n\nこの計画に当たる授業が'+waiting+'回あります。日時の確定と、科目・回数・料金への承認は別です。' : ''),
      familyTarget('money',{kind:'plan',refs:targetRefs(lines)}),{type:'plan',targets:lines.map(l=>({id:l.id,version:l.version}))});
    const now = iso(c.now);
    await c.db.batch(lines.map(l => c.db.prepare('update planLines set remindedAt = ? where id = ?').bind(now, l.id)));
    await audit(c, 'planRemind', String(b.familyId), { lines: lines.length, waiting });
    return { reminded: lines.length, waiting };
  },
  // LINE・電話・対面での承諾を記録する（保護者ページにも出て、保護者が確かめられる）
  'billing/plans/consent': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const l = await getLine(c, b.id); sameVersion(l, b);
    await saveConsent(c, me, l, await checkConsent(c, me, l, b));
    await sendPlanCopy(c, l.id);
    return { line: lineView(await getLine(c, l.id)) };
  },
  // 同じ生徒・同じ期間の行を、まとめて承諾の記録にする。控えは 1 通（b.lines = [{ id, version }]。1 行でも確かめてだめなら、どの行も書かない）
  'billing/plans/consentGroup': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    if (!Array.isArray(b.lines) || b.lines.length < 2 || b.lines.length > 20 || new Set(b.lines.map(x => x && x.id)).size !== b.lines.length) fail('badLines', 'まとめる行を2〜20件選んでください');
    const rows = [];
    for (const ref of b.lines) { const l = await getLine(c, ref.id); sameVersion(l, ref); rows.push(l); }
    if (rows.some(l => l.studentId !== rows[0].studentId || l.startDate !== rows[0].startDate || l.endDate !== rows[0].endDate)) fail('mixedLines', '同じ生徒・同じ期間の行だけをまとめられます');
    const { lines, id, version, approvedCount, ...shared } = b; // 回数は提案のまま（行ごとに変えるときは 1 行ずつ記録する）
    const checked = []; for (const l of rows) checked.push(await checkConsent(c, me, l, shared));
    for (let i = 0; i < rows.length; i++) await saveConsent(c, me, rows[i], checked[i]);
    await sendPlanCopyGroup(c, rows.map(l => l.id));
    const out = []; for (const l of rows) out.push(lineView(await getLine(c, l.id)));
    return { lines: out };
  },
  // 先月と同じ内容で、その月の下書きを作る（月いっぱいの元の計画だけ。同じ科目・種類の計画がもうあれば作らない）
  'billing/plans/copyMonth': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (!validMonth(b.month)) fail('badMonth', '月を選んでください');
    const prev = shiftMonth(b.month, -1), from = b.month + '-01', to = monthEnd(b.month), now = iso(c.now);
    const studentIds = b.studentId ? [(await getStudent(c, b.studentId)).id] : (await c.db.prepare("select id from students where status = 'enrolled'").all()).results.map(r => r.id);
    let created = 0;
    for (const sid of studentIds) {
      const src = (await c.db.prepare("select * from planLines where studentId = ? and parentId = '' and startDate = ? and endDate = ? and status in ('approved', 'proposed') order by id").bind(sid, prev + '-01', monthEnd(prev)).all()).results;
      const have = (await c.db.prepare("select * from planLines where studentId = ? and parentId = '' and status <> 'declined' and startDate <= ? and endDate >= ?").bind(sid, to, from).all()).results;
      for (const l of src) {
        if (have.some(h => h.subject === l.subject && h.kind === l.kind)) continue;
        await billingRoutes['billing/plans/save'](c, { auth: b.auth, studentId: sid, subject: l.subject, kind: l.kind,
          startDate: from, endDate: to, count: l.status === 'approved' ? lineCap(l) || l.count : l.count,
          minutes: l.minutes, fee: l.fee, comment: l.comment,
          parts: partsOf(l).reduce((k,p)=>k+p.count,0) <= (l.status === 'approved' ? lineCap(l) || l.count : l.count) ? partsOf(l) : [] });
        created++;

      }
    }
    await audit(c, 'planCopyMonth', '', { month: b.month, created });
    return { created };
  },
  // 授業の種類と標準の時間・料金（計画の初期値）
  'billing/kinds/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const name = String(b.name || '').trim(); if (!name || name.length > 20) fail('badName', '種類の名前を20文字以内で入れてください');
    const minutes = Number(b.standardMinutes || 0), fee = Number(b.standardFee || 0), order = Number(b.sortOrder || 0);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 300 || !Number.isInteger(fee) || fee < 0 || fee > 100000 || !Number.isInteger(order)) fail('badValue', '標準の時間（0〜300分）と料金（0〜100,000円）を確かめてください');
    const now = iso(c.now);
    await c.db.prepare('insert into lessonKinds (name, standardMinutes, standardFee, active, sortOrder, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?) on conflict(name) do update set standardMinutes = excluded.standardMinutes, standardFee = excluded.standardFee, active = excluded.active, sortOrder = excluded.sortOrder, updatedAt = excluded.updatedAt, version = version + 1')
      .bind(name, minutes, fee, b.active === false ? 0 : 1, order, now, now).run();
    await audit(c, 'lessonKindSave', name, { minutes, fee });
    return {};
  },

  // ---- キャンセル料（教室管理者） ----
  'billing/fees/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const rows = await staffFees(c, "f.invoiceId = '' or f.decision = 'pending' or f.reliefStatus = 'pending'");
    const names = Object.fromEntries((await c.db.prepare('select * from students').all()).results.map(s => [s.id, fullName(s)]));
    return { fees: rows.map(f => ({ ...feeView(f), studentName: names[f.studentId] || '' })) };
  },
  // 判断: charge（規定額）/ adjust（減額。0〜規定額）/ waive（免除）。減額・免除は理由が要る（保護者に見える）
  'billing/fees/decide': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const f = await c.db.prepare('select * from cancellationFees where id = ?').bind(String(b.id || '')).first();
    if (!f) fail('notFound', 'キャンセル料が見つかりません', 404); sameVersion(f, b);
    if (f.invoiceId) fail('invoiced', '請求に入ったキャンセル料は変えられません。先に請求を取り消してください', 409);
    if (f.reliefStatus === 'pending') fail('reliefPending', '減額・免除の申請に回答してください', 409);
    const decision = String(b.decision || ''), note = String(b.note || '').trim();
    if (!['charge', 'adjust', 'waive'].includes(decision)) fail('badDecision', '規定どおり・減額・免除のどれかを選んでください');
    let amount = f.standardAmount;
    if (decision === 'waive') amount = 0;
    if (decision === 'adjust') { amount = Number(b.amount); if (!Number.isInteger(amount) || amount < 0 || amount >= f.standardAmount) fail('badAmount', `減額した金額は0〜${f.standardAmount - 1}円にしてください`); }
    if (decision !== 'charge' && !note) fail('needNote', '減額・免除の理由を書いてください（保護者に見えます）');
    if (note.length > 300) fail('tooLong', '理由は300文字以内にしてください');
    await c.db.prepare('update cancellationFees set decision = ?, amount = ?, note = ?, decidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?')
      .bind(decision, amount, note, iso(c.now), 'staff:' + me.id, iso(c.now), f.id, f.version).run();
    const l = await c.db.prepare('select * from lessons where id = ?').bind(f.lessonId).first();
    await familyNotice(c, f.studentId, 'キャンセル料のお知らせ', `${fullName(await getStudent(c,f.studentId))}さん ${md(l.date)} ${l.start}〜（${l.subject}）のキャンセル料は ${yen(amount)} です。${note ? '\n' + note : ''}\nこの通知だけで振り込む必要はありません。請求確定後の案内で金額・支払期限をご確認ください。`,familyTarget('money',{kind:'fee',refs:f.id+'.'+(f.version+1)}),{type:'fee',targets:[{id:f.id,version:f.version+1}]});
    await audit(c, 'cancelFeeDecide', f.id, { decision, amount });
    return {};
  },
  // 減額・免除の申請への回答: unchanged（そのまま）/ reduced（減額）/ waived（免除）
  'billing/fees/relief': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const f = await c.db.prepare('select * from cancellationFees where id = ?').bind(String(b.id || '')).first();
    if (!f) fail('notFound', 'キャンセル料が見つかりません', 404); sameVersion(f, b);
    if (f.reliefStatus !== 'pending') fail('notPending', '回答待ちの申請はありません', 409);
    const result = String(b.result || ''), response = String(b.response || '').trim();
    if (!['unchanged', 'reduced', 'waived'].includes(result)) fail('badResult', 'そのまま・減額・免除のどれかを選んでください');
    if (!response || response.length > 300) fail('needResponse', '回答を300文字以内で書いてください（保護者に見えます）');
    let amount = f.amount;
    if (result === 'waived') amount = 0;
    if (result === 'reduced') { amount = Number(b.amount); if (!Number.isInteger(amount) || amount < 0 || amount >= f.amount) fail('badAmount', `減額した金額は0〜${f.amount - 1}円にしてください`); }
    await c.db.prepare('update cancellationFees set reliefStatus = ?, amount = ?, reliefResponse = ?, reliefDecidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?')
      .bind(result, amount, response, iso(c.now), 'staff:' + me.id, iso(c.now), f.id, f.version).run();
    await familyNotice(c, f.studentId, 'キャンセル料の申請への回答', `${fullName(await getStudent(c,f.studentId))}さん ${(await c.db.prepare("select date || ' ' || start || ' ' || subject as label from lessons where id = ?").bind(f.lessonId).first()).label}\nキャンセル料の減額・免除の申請にお答えしました。キャンセル料は ${yen(amount)} です。\n${response}\n請求・支払期限は請求の案内でご確認ください。内容に疑問がある場合は教室へご連絡ください。`,familyTarget('money',{kind:'fee',refs:f.id+'.'+(f.version+1)}),{type:'fee',targets:[{id:f.id,version:f.version+1}]});
    await audit(c, 'cancelFeeRelief', f.id, { result, amount });
    return {};
  },

  // ---- 請求（教室管理者） ----
  // 月の一覧: 家族ごとの見込み（確定前）か、確定した請求
  'billing/month': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const month = validMonth(b.month) ? b.month : shiftMonth(todayJst(c.now).slice(0, 7), -1);
    const families = (await c.db.prepare(`select *, ${CONTRACTOR('families')} contractor from families order by contractor`).all()).results, rows = [];
    for (const f of families) {
      const inv = await activeInvoice(c, f.id, month);
      if (inv) { rows.push({ familyId: f.id, name: f.contractor, invoice: invoiceView(inv) }); continue; }
      const p = await monthPreview(c, f.id, month);
      const asks = (await c.db.prepare("select count(*) n, max(remindedAt) last from planLines where status = 'proposed' and studentId in (select id from students where familyId = ?)").bind(f.id).first());
      if (p.students.length || p.issues.length) rows.push({ familyId: f.id, name: f.contractor, preview: { total: p.total, issues: p.issues, held: p.held, pendingCount: p.pendingCount, canConfirm: p.canConfirm, auto: p.auto, normalDue: p.normalDue, dueDate: p.dueDate, cancelFees: p.students.reduce((n, s) => n + s.items.filter(i => i.kind === 'cancelFee').length, 0) }, proposedPlans: asks.n, remindedAt: asks.last || '', ...(await lineVia(c, f.id)) });
    }
    const voided = (await c.db.prepare(`select v.*, ${CONTRACTOR('f')} name from invoices v join families f on f.id = v.familyId where v.month = ? and v.status = 'void' order by v.voidedAt`).bind(month).all()).results;
    return { month, families: rows, voided: voided.map(v => ({ ...invoiceView(v), name: v.name })) };
  },
  // 家族の1か月: 確定した請求の内訳か、確定前の見込み
  'billing/family': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (!validMonth(b.month)) fail('badMonth', '月を選んでください');
    const f = await c.db.prepare(`select *, ${CONTRACTOR('families')} contractor from families where id = ?`).bind(String(b.familyId || '')).first(); if (!f) fail('notFound', '家族が見つかりません', 404);
    const inv = await activeInvoice(c, f.id, b.month);
    const names = Object.fromEntries((await c.db.prepare('select * from students where familyId = ?').bind(f.id).all()).results.map(s => [s.id, fullName(s)]));
    if (inv) {
      const items = (await c.db.prepare('select * from invoiceItems where invoiceId = ? order by sortOrder').bind(inv.id).all()).results;
      return { family: { id: f.id, name: f.contractor }, invoice: { ...invoiceView(inv), ...(await billingDocIds(c.db, inv.id)), reminds: await payRemindDays(c.db, inv.id) }, items: items.map(i => ({ ...itemView(i), studentName: names[i.studentId] || '' })) };
    }
    return { family: { id: f.id, name: f.contractor }, preview: await monthPreview(c, f.id, b.month) };
  },
  'billing/confirm': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    if (!validMonth(b.month)) fail('badMonth', '月を選んでください');
    if (b.month >= todayJst(c.now).slice(0, 7)) fail('tooEarly', '月が終わってから確定してください');
    return confirmInvoice(c, String(b.familyId || ''), b.month, 'staff:' + me.id, b.expectedTotal,{date:b.dueDate,note:b.dueNote,reviewed:b.dueReviewed===true});
  },
  // まとめて確定（点検の 13・14）: 画面で見ていた家族と金額をそのまま送る。金額が変わった家族・通常の支払期限を過ぎた家族は飛ばして理由を返す（1 家族ずつの確定と同じ確かめ）。
  // 確定した家族の保護者に、それぞれ授業料のお知らせのメールが 1 通届く（画面の確認に書く）
  'billing/confirmMany': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    if (!validMonth(b.month)) fail('badMonth', '月を選んでください');
    if (b.month >= todayJst(c.now).slice(0, 7)) fail('tooEarly', '月が終わってから確定してください');
    if (b.dueReviewed !== true) fail('needDueReview', '期限までに支払える期間があるか確認してください');
    const list = Array.isArray(b.families) ? b.families.slice(0, 200) : [];
    if (!list.length) fail('nothing', '確定する家族を選んでください');
    const done = [], skipped = [];
    for (const x of list) {
      const familyId = String((x && x.familyId) || '');
      try { const r = await confirmInvoice(c, familyId, b.month, 'staff:' + me.id, x.expectedTotal, { reviewed: true }); done.push({ familyId, total: r.invoice.total }); }
      catch (e) { if (!e || !e.code) throw e; skipped.push({ familyId, code: e.code, message: e.message }); }
    }
    await audit(c, 'invoiceConfirmMany', '', { month: b.month, confirmed: done.length, skipped: skipped.length });
    return { confirmed: done, skipped };
  },
  // 取消: 入金済みは取り消せない。授業とキャンセル料は請求前に戻る（直してから、もう一度確定する）
  'billing/void': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const v = await c.db.prepare('select * from invoices where id = ?').bind(String(b.id || '')).first(); if (!v) fail('notFound', '請求が見つかりません', 404); sameVersion(v, b);
    if (v.status === 'paid') fail('paid', '入金済みの請求は取り消せません。先に入金の記録を戻してください', 409);
    if (v.status === 'void') return {};
    const reason = String(b.reason || '').trim(); if (!reason || reason.length > 300) fail('needReason', '取り消す理由を書いてください');
    const now = iso(c.now);
    await c.db.batch([
      c.db.prepare("update invoices set status = 'void', voidedAt = ?, voidReason = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?").bind(now, reason, now, v.id, v.version),
      c.db.prepare("update lessons set invoiceId = '', updatedAt = ?, version = version + 1 where invoiceId = ?").bind(now, v.id),
      c.db.prepare("update cancellationFees set invoiceId = '', updatedAt = ?, version = version + 1 where invoiceId = ?").bind(now, v.id),
      rewardVoidStmt(c.db, v.id, now), // ご紹介のお礼も請求前に戻る
    ]);
    const st=await c.db.prepare('select id from students where familyId = ? order by createdAt limit 1').bind(v.familyId).first();
    if(st) await familyNotice(c,st.id,'請求取消しのお知らせ',v.month+'月分の請求（'+yen(v.total)+'）を取り消しました。\nこの請求でのお支払いは不要です。\n理由：'+reason+'\nすでに振り込まれた場合は教室へご連絡ください。訂正後の請求は改めてお知らせします。',
      familyTarget('money',{kind:'invoice',refs:v.id+'.'+(v.version+1)}),{type:'invoiceVoid',targets:[{id:v.id}]});
    await audit(c, 'invoiceVoid', v.id, { reason });
    return {};
  },
  // 入金の記録（paid）と、その取り消し（undo。理由が要る）、入金日だけの直し（fixDate）
  'billing/paid': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const v = await c.db.prepare('select * from invoices where id = ?').bind(String(b.id || '')).first(); if (!v) fail('notFound', '請求が見つかりません', 404); sameVersion(v, b);
    const now = iso(c.now);
    if (b.undo) {
      if (v.status !== 'paid') fail('notPaid', '入金済みではありません', 409);
      const reason = String(b.reason || '').trim(); if (!reason) fail('needReason', '戻す理由を書いてください');
      await c.db.prepare("update invoices set status = ?, paidOn = '', paidMethod = '', updatedAt = ?, version = version + 1 where id = ?").bind(v.reportedAt ? 'reported' : 'confirmed', now, v.id).run();
      await audit(c, 'invoiceUnpaid', v.id, { reason });
      return {};
    }
    if (b.fixDate) { await fixPaidDate(c, v, String(b.paidOn || '')); return {}; }
    await markPaid(c, v, String(b.paidOn || todayJst(c.now)), b.method);
    return {};
  },

  // ---- 保護者 ----
  // 計画・キャンセル料・請求（家族の子どもぶん）。下書きの計画は見せない。承認待ちの計画は期間が過ぎても出す
  'family/money': async (c, b) => {
    const me = await requireFamily(c, b);
    const students = (await c.db.prepare('select * from students where familyId = ? order by createdAt').bind(me.id).all()).results, ids = students.map(s => s.id);
    const names = Object.fromEntries(students.map(s => [s.id, fullName(s)]));
    const terms = await familyTerms(c.db, me), conditions = await familyConditions(c.db, students.filter(s => s.status !== 'left')), specials = await familySpecials(c.db, students.filter(s => s.status !== 'left'));
    if (!ids.length) return { plans: [], fees: [], invoices: [], estimates: [], terms, conditions, specials };
    const q = `(${ids.map(() => '?').join(', ')})`, since = addDays(todayJst(c.now), -92);
    // 保存された過去の計画を期間で隠さない。過去に初めて承認する操作は別に拒否する
    const lines = (await c.db.prepare(`select * from planLines where studentId in ${q} and status <> 'draft' order by startDate, subject`).bind(...ids).all()).results;
    const plans = [];
    for (const l of lines) plans.push(lineView(l, { studentName: names[l.studentId], minCount: l.status === 'proposed' ? await minCountFor(c, l) : 0 }));
    const fees = (await staffFees(c, `f.studentId in ${q} and f.decision <> 'pending' and (f.invoiceId = '' or l.date >= ?)`, ...ids, since)).map(f => ({ ...feeView(f), studentName: names[f.studentId] }));
    const invs = (await c.db.prepare("select * from invoices where familyId = ? order by month desc limit 48").bind(me.id).all()).results;
    const invoices = [], bank = (await billingSettings(c.db)).bank;
    for (const v of invs) invoices.push({ ...invoiceView(v), bank:v.bankSnapshot || bank, ...(await billingDocIds(c.db, v.id)), items: (await c.db.prepare('select * from invoiceItems where invoiceId = ? order by sortOrder').bind(v.id).all()).results.map(i => ({ ...itemView(i), studentName: names[i.studentId] || '' })) });
    return { plans, fees, invoices, estimates: await familyEstimates(c, me.id, names), terms, conditions, specials };
  },
  // 承認（回数を減らして承認・0回で見送り）
  'family/plans/decide': async (c, b) => {
    const me = await requireFamily(c, b);
    const x = await checkFamilyDecide(c, me, b);
    await saveFamilyDecide(c, x);
    await noticeFamilyDecide(c, [x]);
    return { line: lineView(await getLine(c, x.l.id)) };
  },
  // 月の計画をまとめて承認する（保護者ページの「この内容で承認する」。2026-12-01 本人「メールが各教科ごとに届いていました…かなり煩雑じゃないですか」）。
  // 全部の行を確かめてから書き、代表への知らせは 1 通、控えは生徒・期間ごとに 1 通（書面も 1 つ）
  'family/plans/decideMany': async (c, b) => {
    const me = await requireFamily(c, b);
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length || items.length > 30) fail('badInput', '承認する計画を選んでください');
    if (new Set(items.map(i => String(i && i.id))).size !== items.length) fail('badInput', '同じ計画が重なっています');
    const xs = []; for (const i of items) xs.push(await checkFamilyDecide(c, me, { ...b, id: i.id, version: i.version, approvedCount: i.approvedCount }));
    for (const x of xs) await saveFamilyDecide(c, x);
    await noticeFamilyDecide(c, xs);
    const lines = []; for (const x of xs) lines.push(lineView(await getLine(c, x.l.id)));
    return { lines };
  },
  // 先生が記録した承諾の確認: confirmed（内容を確認しました）/ inquiry（問い合わせ。一言が要る）
  'family/plans/ack': async (c, b) => {
    const me = await requireFamily(c, b);
    const l = await getLine(c, b.id);
    if (!(await familyStudentIds(c, me.id)).includes(l.studentId)) fail('notFound', '計画が見つかりません', 404);
    sameVersion(l, b);
    if (l.status !== 'approved' || !l.approvedBy.startsWith('staff:')) fail('badStatus', 'この計画には確認はいりません', 409);
    const ack = String(b.ack || ''), note = String(b.note || '').trim();
    if (!['confirmed', 'inquiry'].includes(ack)) fail('badAck', '確認か問い合わせを選んでください');
    if (ack === 'inquiry' && (!note || note.length > 500)) fail('needNote', '問い合わせの内容を500文字以内で書いてください');
    await c.db.prepare('update planLines set familyAck = ?, familyAckAt = ?, familyAckNote = ?, updatedAt = ?, version = version + 1 where id = ?').bind(ack, iso(c.now), note, iso(c.now), l.id).run();
    if (ack === 'inquiry') { const s = await getStudent(c, l.studentId); await staffNotice(c, `【計画の問い合わせ】${fullName(s)}さん`, `${fullName(s)}さん ${l.subject}（${md(l.startDate)}〜${md(l.endDate)}）について問い合わせがありました。\n${note}`); }
    await audit(c, 'planAck', l.id, { ack });
    return { line: lineView(await getLine(c, l.id)) };
  },
  // 振込の連絡
  'family/invoices/report': async (c, b) => {
    const me = await requireFamily(c, b);
    const v = await c.db.prepare('select * from invoices where id = ?').bind(String(b.id || '')).first();
    if (!v || v.familyId !== me.id || v.status === 'void') fail('notFound', '請求が見つかりません', 404);
    sameVersion(v, b);
    if (v.status !== 'confirmed') fail('badStatus', v.status === 'paid' ? '入金を確認済みです' : 'もう連絡をいただいています', 409);
    await c.db.prepare("update invoices set status = 'reported', reportedAt = ?, updatedAt = ?, version = version + 1 where id = ?").bind(iso(c.now), iso(c.now), v.id).run();
    const f = await c.db.prepare(`select ${CONTRACTOR('families')} name from families where id = ?`).bind(me.id).first();
    await staffNotice(c, `【振込の連絡】${f.name}`, `${f.name}から ${Number(v.month.slice(5))}月分（${yen(v.total)}）の振込の連絡がありました。入金を確かめてください。`);
    // LINE でつながっていれば「受け付けました」を返す（2026-11-30 本人「振り込みましたって押したあとに、ラインの方にもメッセージを送りたい」。メールは増やさない）
    const st = await c.db.prepare('select id from students where familyId = ? order by createdAt limit 1').bind(me.id).first();
    if (st) await familyNotice(c, st.id, '振込のご連絡を受け付けました', `${Number(v.month.slice(5))}月分の授業料（${yen(v.total)}）の振込のご連絡を受け付けました。ありがとうございます。\n\n塾で入金を確認できたら、改めてこの LINE でお知らせします。`, familyTarget('money', { kind: 'invoice', refs: v.id + '.' + (v.version + 1) }), { type: 'reportAck', targets: [{ id: v.id }] }, { lineOnly: true });
    await audit(c, 'invoiceReported', v.id);
    return {};
  },
  // キャンセル料の減額・免除の申請（1回だけ。請求が確定する前まで）
  'family/fees/relief': async (c, b) => {
    const me = await requireFamily(c, b);
    const f = await c.db.prepare('select * from cancellationFees where id = ?').bind(String(b.id || '')).first();
    if (!f || !(await familyStudentIds(c, me.id)).includes(f.studentId) || f.decision === 'pending') fail('notFound', 'キャンセル料が見つかりません', 404);
    sameVersion(f, b);
    if (f.invoiceId) fail('invoiced', '請求が確定したあとは、LINE などでご相談ください', 409);
    if (f.amount <= 0) fail('nothing', 'このキャンセル料はかかりません', 409);
    if (f.reliefStatus) fail('already', '申請はもう受け付けています', 409);
    const reason = String(b.reason || '').trim(); if (!reason || reason.length > 1000) fail('needReason', '事情を1000文字以内で書いてください');
    await c.db.prepare("update cancellationFees set reliefStatus = 'pending', reliefReason = ?, reliefRequestedAt = ?, updatedAt = ?, version = version + 1 where id = ?").bind(reason, iso(c.now), iso(c.now), f.id).run();
    const s = await getStudent(c, f.studentId);
    await staffNotice(c, `【キャンセル料の申請】${fullName(s)}さん`, `${fullName(s)}さんの保護者から、キャンセル料の減額・免除の申請がありました。\n${reason}`);
    await audit(c, 'cancelFeeReliefRequest', f.id);
    return {};
  },
};

