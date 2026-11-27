// 受講計画の使い具合と、AI の下書き（docs/CLERK.md 4-9・4-10。2026-11-27 本人「もう情報量が多すぎて私には管理が難しい」
//  「授業計画とかも事務員の方に管理してもらった方が良い」）。入力は AI、決めるのは本人。
//
//  1. plans/usage      … 読むだけ。生徒・月ごとに、科目×種類の「計画の回数」と「入っている授業の数（段階ごと）」、その差。
//                         合意済みの条件・日程の条件・前の月の計画も返す（下書きの見立ての材料）
//  2. mcp/plans/draft  … 計画の下書き（draft）を作る。保護者には見えない・メールは 0。単価は合意済みの特別単価 → 個別受講条件書 → 基本単価から
//                         Worker が決める（AI は選ばない）。承認待ち・承認済みの行は触らない。過ぎた月は作らない（差を計画で埋めない）。
//                         ある下書きの回数を直す（update）のは会話の AI だけ（事務員の鍵では断る）
//
// 計画は補助（AGENTS.md）。ここは数えて見せるだけで、授業を止めたり、計画に自動で行を足したりしない。保護者に送る・承諾の記録は管理画面。
import { fail, iso, audit, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { validMonth, monthEnd, shiftMonth, lineCap, base90 } from './plan-calc.mjs';
import { agreedSpecialFor } from './specials.mjs';
import { billingRoutes } from './billing.mjs';
import { todayJst } from './schedule.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope } from './mcp-writes.mjs';

const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const kindOf = k => String(k || '') || '通常';
const keyOf = (subject, kind) => subject + '|' + kindOf(kind);
const STAGE = l => l.status === 'held' ? 'held' : l.status === 'proposed' ? (l.askedAt ? 'asking' : 'adjusting') : l.status;
const MAX_LINES = 10;

async function conditionFor(db, studentId, month) {
  return db.prepare("select * from conditions where studentId = ? and status = 'agreed' and fromMonth <= ? order by fromMonth desc, no desc limit 1").bind(studentId, month).first();
}

// 1 人・1 か月の使い具合
export async function studentUsage(c, s, month, today) {
  const from = month + '-01', to = monthEnd(month), curMonth = today.slice(0, 7);
  const lines = (await c.db.prepare("select * from planLines where studentId = ? and status <> 'declined' and startDate <= ? and endDate >= ? order by startDate, id").bind(s.id, to, from).all()).results;
  // 体験と「請求しない」の授業は数えない（請求に入らないため）。お休み・キャンセルも数えない
  const lessons = (await c.db.prepare("select * from lessons where studentId = ? and date between ? and ? and status in ('held', 'proposed', 'decided', 'done') and kind <> '体験' and noCharge = 0 order by date, start").bind(s.id, from, to).all()).results;
  const rows = new Map();
  const row = (subject, kind) => {
    const k = keyOf(subject, kind);
    if (!rows.has(k)) rows.set(k, { subject, kind: kindOf(kind), plan: 0, planStatus: [], lineIds: [], minutes: [], done: 0, decided: 0, asking: 0, adjusting: 0, held: 0 });
    return rows.get(k);
  };
  // 月をまたぐ行（期間が月の外にはみ出す）は月の比べに入れず、別に返す
  const longLines = [];
  for (const l of lines) {
    if (l.startDate < from || l.endDate > to) { longLines.push({ id: l.id, subject: l.subject, kind: kindOf(l.kind), startDate: l.startDate, endDate: l.endDate, count: lineCap(l), status: l.status }); continue; }
    const r = row(l.subject, l.kind);
    r.plan += l.status === 'approved' ? lineCap(l) : Number(l.count);
    r.planStatus.push(l.status); r.lineIds.push(l.id);
    if (!r.minutes.includes(Number(l.minutes))) r.minutes.push(Number(l.minutes));
  }
  const inLong = l => longLines.some(x => x.subject === l.subject && x.kind === kindOf(l.kind) && x.startDate <= l.date && l.date <= x.endDate);
  for (const l of lessons) { if (inLong(l)) continue; row(l.subject, l.kind)[STAGE(l)]++; }
  const out = [...rows.values()].map(r => {
    const used = r.done + r.decided + r.asking + r.adjusting;
    const diff = used - r.plan;
    const flag = r.plan === 0 ? 'noPlan' : diff > 0 ? 'over' : diff < 0 ? 'short' : 'even';
    // 日誌の key は英数字だけなので、科目・種類はハッシュの頭にする（同じ生徒・月・科目・種類なら毎朝同じ key）
    return { ...r, planStatus: [...new Set(r.planStatus)], used, diff, flag, gapKey: `plan-gap:${s.id}:${month}:${sha256Hex(keyOf(r.subject, r.kind)).slice(0, 10)}` };
  }).sort((a, b) => a.subject.localeCompare(b.subject) || a.kind.localeCompare(b.kind));
  // 見立ての材料: 同じ月で＋と−が釣り合う（合計が計画どおり）なら、科目の振り替えの疑い
  const plus = out.filter(r => r.plan > 0 && r.diff > 0), minus = out.filter(r => r.diff < 0);
  const planTotal = out.reduce((n, r) => n + r.plan, 0), usedTotal = out.reduce((n, r) => n + r.used, 0);
  const swap = (plus.length || out.some(r => r.flag === 'noPlan' && r.used > 0)) && minus.length ? { suspected: true, balanced: planTotal === usedTotal, from: minus.map(r => keyOf(r.subject, r.kind)), to: out.filter(r => r.diff > 0).map(r => keyOf(r.subject, r.kind)) } : null;
  const cond = await conditionFor(c.db, s.id, month);
  const prev = shiftMonth(month, -1);
  const prevPlan = (await c.db.prepare("select * from planLines where studentId = ? and parentId = '' and status <> 'declined' and startDate = ? and endDate = ? order by subject").bind(s.id, prev + '-01', monthEnd(prev)).all()).results
    .map(l => ({ subject: l.subject, kind: kindOf(l.kind), count: l.status === 'approved' ? lineCap(l) : Number(l.count), minutes: Number(l.minutes), status: l.status }));
  return {
    id: s.id, name: fullName(s), grade: s.grade, status: s.status,
    month, past: month < curMonth, current: month === curMonth, daysLeft: month === curMonth ? Number(to.slice(8)) - Number(today.slice(8)) : month < curMonth ? 0 : null,
    condition: cond ? { minutes: Number(cond.minutes), fee: Number(cond.fee), subjects: cond.subjects || '', deliveryMode: cond.deliveryMode || '', fromMonth: cond.fromMonth } : null,
    scheduleNote: s.scheduleNote || '',
    rows: out, planTotal, usedTotal, heldTotal: out.reduce((n, r) => n + r.held, 0), swap, longLines, prevPlan,
    hasPlan: lines.length > 0, draftKey: `plan-draft:${s.id}:${month}`,
  };
}

// 下書きの単価: 特別単価合意書 → 個別受講条件書 → 生徒の基本単価（長さで按分。1円未満は切り捨て）
async function feeFor(db, s, kind, minutes, month) {
  const sp = await agreedSpecialFor(db, s.id, kind, month + '-01');
  if (sp) return { fee: Math.floor(Number(sp.fee) * minutes / Number(sp.minutes)), from: 'special', specialTo: sp.toDate };
  const cond = await conditionFor(db, s.id, month);
  if (cond) return { fee: Math.floor(Number(cond.fee) * minutes / Number(cond.minutes)), from: 'condition' };
  const base = base90(s);
  return { fee: Math.floor(base * minutes / 90), from: base > 0 ? 'base' : 'none' };
}

export const planUsageRoutes = {
  'plans/usage': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const today = todayJst(c.now);
    const month = validMonth(b.month) ? b.month : today.slice(0, 7);
    const students = b.studentId
      ? [await c.db.prepare('select * from students where id = ?').bind(String(b.studentId)).first()].filter(Boolean)
      : (await c.db.prepare("select * from students where status <> 'left' and trial = 0 order by familyKana, familyName, givenName").all()).results;
    if (b.studentId && !students.length) fail('notFound', '生徒が見つかりません', 404);
    const out = [];
    for (const s of students) out.push(await studentUsage(c, s, month, today));
    return { month, today, students: out };
  },

  // 計画の下書きを作る（会話の AI と定時の事務員。docs/CLERK.md 4-9）
  'mcp/plans/draft': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'planDraft'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    if (s.trial) fail('trial', '体験生の計画は作りません');
    if (s.status === 'left') fail('left', '退会した生徒の計画は作りません');
    const today = todayJst(c.now);
    if (!validMonth(b.month)) fail('badMonth', 'month を YYYY-MM で入れてください');
    if (b.month < today.slice(0, 7)) fail('pastMonth', '過ぎた月の計画は作りません（差は本人が決めます。請求に関わるため）');
    if (b.update === true && c.clerk) fail('clerkNoUpdate', '事務員はある下書きを直しません（新しい行だけ）。直すのは会話で本人に確かめてから');
    const month = b.month, from = month + '-01', to = monthEnd(month);
    const usage = await studentUsage(c, s, month, today);
    const lessonRows = usage.rows.map(r => ({ subject: r.subject, kind: r.kind, inMonth: r.used + r.held, done: r.done, decided: r.decided, asking: r.asking, adjusting: r.adjusting, held: r.held }));
    // 案の材料（AI が回数を見立てる）: その月の授業 → 前の月の計画 → 合意済みの条件
    const suggested = usage.rows.filter(r => r.used + r.held > 0 && r.plan === 0).map(r => ({ subject: r.subject, kind: r.kind, count: r.used + r.held, from: 'lessons' }))
      .concat(usage.prevPlan.filter(p => !usage.rows.some(r => r.subject === p.subject && r.kind === p.kind)).map(p => ({ subject: p.subject, kind: p.kind, count: p.count, minutes: p.minutes, from: 'prevMonth' })));
    const base = { student: { id: s.id, name: fullName(s), grade: s.grade }, month, condition: usage.condition, scheduleNote: usage.scheduleNote, lessonsInMonth: lessonRows, prevPlan: usage.prevPlan, suggested };
    const input = Array.isArray(b.lines) ? b.lines : null;
    if (!input) {
      if (b.dryRun !== true) fail('needLines', '作る行を lines に入れてください（科目・種類・回数・長さ）');
      return { dryRun: true, ...base, lines: [], note: 'lines を渡すと、行ごとに作る・直す・触らないと単価を見せます' };
    }
    if (!input.length || input.length > MAX_LINES) fail('badLines', `lines は 1〜${MAX_LINES} 行にしてください`);
    const existing = (await c.db.prepare("select * from planLines where studentId = ? and parentId = '' and status <> 'declined' and startDate <= ? and endDate >= ?").bind(s.id, to, from).all()).results;
    const seen = new Set(), plan = [];
    for (const raw of input) {
      const subject = String((raw && raw.subject) || '').trim(), kind = kindOf(String((raw && raw.kind) || '').trim());
      const minutes = Number((raw && raw.minutes) || (usage.condition && usage.condition.minutes) || 90), count = Number(raw && raw.count);
      const comment = String((raw && raw.comment) || '').trim().slice(0, 500);
      const p = { subject, kind, count, minutes, comment };
      if (!subject || subject.length > 30) { plan.push({ ...p, action: 'invalid', problem: '科目を入れてください' }); continue; }
      if (seen.has(keyOf(subject, kind))) { plan.push({ ...p, action: 'invalid', problem: '同じ科目・種類が 2 行あります' }); continue; }
      seen.add(keyOf(subject, kind));
      if (!Number.isInteger(count) || count < 1 || count > 60) { plan.push({ ...p, action: 'invalid', problem: '回数は 1〜60 回' }); continue; }
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 300) { plan.push({ ...p, action: 'invalid', problem: '1 回の時間は 15〜300 分' }); continue; }
      const f = await feeFor(c.db, s, kind, minutes, month);
      if (f.from === 'none') { plan.push({ ...p, action: 'invalid', problem: '単価が決まりません（合意済みの個別受講条件書も基本単価もありません）' }); continue; }
      if (f.from === 'special' && to > f.specialTo) { plan.push({ ...p, fee: f.fee, action: 'invalid', problem: '特別単価の期間が月の終わりまでありません（管理画面で）' }); continue; }
      const hit = existing.find(e => e.subject === subject && kindOf(e.kind) === kind);
      const q = { ...p, fee: f.fee, feeFrom: f.from, amount: f.fee * count };
      if (!hit) { plan.push({ ...q, action: 'create' }); continue; }
      const ex = { id: hit.id, version: hit.version, status: hit.status, count: Number(hit.count), minutes: Number(hit.minutes), fee: Number(hit.fee), startDate: hit.startDate, endDate: hit.endDate };
      if (hit.status !== 'draft' || hit.startDate !== from || hit.endDate !== to) { plan.push({ ...q, action: 'keep', existing: ex, reason: hit.status === 'draft' ? '月をまたぐ下書きは管理画面で' : 'お知らせ済み・承認済みの計画は触りません（管理画面で）' }); continue; }
      if (b.update !== true) { plan.push({ ...q, action: 'keep', existing: ex, reason: '下書きがもうあります。回数を直すなら update=true（会話で本人に確かめてから）' }); continue; }
      if (ex.count === count && ex.minutes === minutes && ex.fee === f.fee && (!comment || comment === (hit.comment || ''))) { plan.push({ ...q, action: 'keep', existing: ex, reason: '同じ内容です' }); continue; }
      plan.push({ ...q, action: 'update', existing: ex });
    }
    const problems = plan.filter(p => p.action === 'invalid');
    const writes = plan.filter(p => p.action === 'create' || p.action === 'update');
    const preview = { ...base, lines: plan, total: writes.reduce((n, p) => n + p.amount, 0), saveAs: '下書き（draft）。塾の計画の画面だけに出て、保護者には見えない', mails: 0,
      next: '保護者に送る・承諾を記録するのは本人が管理画面の計画で（メールが届く）' };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    if (problems.length) fail('badLines', '作れない行があります（何も保存していません）', 400, { problems });
    if (!writes.length) return { ...preview, saved: 0, note: '作る・直す行はありません' };
    const req = await beginRequest(c, b.requestId, 'planDraft', { studentId: s.id, month, lines: writes.map(p => [p.subject, p.kind, p.count, p.minutes, p.comment, p.action]) });
    if (req.status === 'done') return { ...JSON.parse(req.result || '{}'), repeated: true };
    const saved = [];
    for (const p of writes) {
      const body = { studentId: s.id, subject: p.subject, kind: p.kind, startDate: from, endDate: to, count: p.count, minutes: p.minutes, fee: p.fee, comment: p.comment || (p.action === 'update' ? undefined : '') };
      if (p.action === 'update') { body.id = p.existing.id; body.version = p.existing.version; }
      const r = await billingRoutes['billing/plans/save'](c, body);
      saved.push({ action: p.action, lineId: r.line.id, subject: p.subject, kind: p.kind, count: p.count, minutes: p.minutes, fee: p.fee, status: r.line.status });
    }
    await audit(c, 'planDraftByAi', s.id, { month, lines: saved.length, clerk: !!c.clerk });
    const result = { requestId: b.requestId, ...preview, saved: saved.length, savedLines: saved, at: iso(c.now) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
