// 受講計画の使い具合と、AI の下書き（docs/CLERK.md 4-9・4-10。2026-11-27 本人「もう情報量が多すぎて私には管理が難しい」
//  「授業計画とかも事務員の方に管理してもらった方が良い」）。入力は AI、決めるのは本人。
//
//  1. plans/usage      … 読むだけ。生徒・月ごとに、科目×種類の「計画の回数」と「入っている授業の数（段階ごと）」、その差。
//                         合意済みの条件・日程の条件・前の月の計画も返す（下書きの見立ての材料）
//  2. mcp/plans/draft  … 計画の下書き（draft）を作る。保護者には見えない・メールは 0。単価は合意済みの特別単価 → 個別受講条件書 → 基本単価から
//                         Worker が決める（AI は選ばない）。承認待ち・承認済みの行は触らない。過ぎた月は作らない（差を計画で埋めない）。
//                         ある下書きの回数を直す（update）のは会話の AI だけ（事務員の鍵では断る）
//  3. mcp/plans/consent … LINE・電話・対面でもらった保護者の承諾を記録する（管理画面の「承諾を記録」と同じ billing/plans/consent・consentGroup）。
//                         保護者に控えのメールが 1 通届くので、dryRun で宛先（伏せ字）と本文を見せ、その confirm が要る。
//                         決まり（授業前の承諾・提示日・回数など）で通らないときは、Worker の理由をそのまま返す。会話の AI だけ（事務員の鍵では通らない）
//
//  4. mcp/plans/edit  … 下書きの説明（comment）と回数を直す・下書きを消す（メール 0）。会話の AI だけ
//  5. mcp/plans/send  … 選んだ下書きを保護者に送る（billing/plans/send。家族に 1 通）。dryRun の confirm が要る。会話の AI だけ（2026-12-01）
//
// 計画は補助（AGENTS.md）。ここは数えて見せるだけで、授業を止めたり、計画に自動で行を足したりしない。保護者に送るのは本人の「はい」で（管理画面か 5）。承諾の記録は 3（会話の AI が本人の「はい」で）。
import { assertPlanReady, leftWord, fail, iso, audit, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
// 控えは LINE でつながった保護者には LINE にも届く（docs/LINE.md 9 章）。届け先を下見に出す
const lineAlso = async (c, familyId) => { const l = await lineRecipients(c, familyId); return l.length ? lineLabel(l) + 'にも同じ控え' : ''; };
import { validMonth, monthEnd, shiftMonth, lineCap, base90 } from './plan-calc.mjs';
import { agreedSpecialFor } from './specials.mjs';
import { billingRoutes, checkConsent, planCopyText, planCopyGroupText, PLAN_COPY_SUBJECT } from './billing.mjs';
import { todayJst } from './schedule.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope, maskEmail } from './mcp-writes.mjs';
import { COPY_ATTACHED, COPY_PLACE } from './consent-evidence.mjs';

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
  const lessons = (await c.db.prepare("select * from lessons where studentId = ? and date between ? and ? and status in ('held', 'proposed', 'decided', 'done') and kind <> '体験' and noCharge = 0 and ticketId = '' order by date, start").bind(s.id, from, to).all()).results;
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
    // 実行記録の key は英数字だけなので、科目・種類はハッシュの頭にする（同じ生徒・月・科目・種類なら毎朝同じ key）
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

// 下書きの単価: 特別単価合意書 →（通常以外の種類は）前に承認された計画の同じ種類の単価 → 個別受講条件書 → 生徒の基本単価（長さで按分。1円未満は切り捨て）
// 条件書の単価は通常の授業のもの。演習などは前の月に保護者が承認した単価を引き継ぐ（2026-11-28 本人「直して」。ある生徒の演習が 11 月は 2,500 円なのに、12 月の下書きで条件書の 4,500 円になっていた）
export async function feeFor(db, s, kind, minutes, month, subject = '') {
  const sp = await agreedSpecialFor(db, s.id, kind, month + '-01');
  if (sp) return { fee: Math.floor(Number(sp.fee) * minutes / Number(sp.minutes)), from: 'special', specialTo: sp.toDate };
  if (kind !== '通常') {
    const prev = (await db.prepare("select subject, kind, minutes, fee, startDate from planLines where studentId = ? and parentId = '' and status = 'approved' and startDate < ? order by startDate desc").bind(s.id, month + '-01').all()).results
      .filter(l => kindOf(l.kind) === kind && Number(l.minutes) > 0 && Number(l.fee) > 0);
    const hit = prev.find(l => l.subject === subject) || prev[0];
    if (hit) return { fee: Math.floor(Number(hit.fee) * minutes / Number(hit.minutes)), from: 'prevPlan', fromMonth: String(hit.startDate).slice(0, 7) };
  }
  const cond = await conditionFor(db, s.id, month);
  if (cond) return { fee: Math.floor(Number(cond.fee) * minutes / Number(cond.minutes)), from: 'condition' };
  // 入塾前の生徒の下書きは、案内している個別受講条件書の案の単価で（送るのは入塾のあと。そのとき合意済みの条件と確かめ直す）
  const asked = s.trial ? await db.prepare("select minutes, fee from conditions where studentId = ? and status = 'proposed' and fromMonth <= ? order by no desc limit 1").bind(s.id, month).first() : null;
  if (asked) return { fee: Math.floor(Number(asked.fee) * minutes / Number(asked.minutes)), from: 'proposedCondition' };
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
    if (s.status === 'left') fail('left', leftWord(s) + '生徒の計画は作りません');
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
      if (c.clerk && comment) { plan.push({ ...p, action: 'invalid', problem: '事務員は説明文を書きません（送ると保護者に見えるため。docs/MATERIALS.md）' }); continue; }
      if (seen.has(keyOf(subject, kind))) { plan.push({ ...p, action: 'invalid', problem: '同じ科目・種類が 2 行あります' }); continue; }
      seen.add(keyOf(subject, kind));
      if (!Number.isInteger(count) || count < 1 || count > 60) { plan.push({ ...p, action: 'invalid', problem: '回数は 1〜60 回' }); continue; }
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 300) { plan.push({ ...p, action: 'invalid', problem: '1 回の時間は 15〜300 分' }); continue; }
      const f = await feeFor(c.db, s, kind, minutes, month, subject);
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

  // 保護者の承諾を記録する（会話の AI が本人の「はい」で押す。2026-11-27 本人「入力は AI、本人は決めるだけ」）
  'mcp/plans/consent': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '承諾の記録は会話で本人に確かめてから（定時の事務員はしません）', 403);
    const prev = await repeatedRequest(c, b, 'planConsent'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s); assertPlanReady(s);
    const ids = Array.isArray(b.lineIds) ? [...new Set(b.lineIds.map(String))].sort() : [];
    if (!ids.length || ids.length > 20) fail('needLines', '承諾を記録する計画の行の ID を 1〜20 件、lineIds で選んでください');
    const rows = [];
    for (const id of ids) {
      const l = await c.db.prepare('select * from planLines where id = ?').bind(id).first();
      if (!l) fail('notFound', `計画の行が見つかりません（${id}）`, 404);
      if (l.studentId !== s.id) fail('otherStudent', `選んだ生徒の計画ではありません（${id}）`, 409);
      if (!['draft', 'proposed'].includes(l.status)) fail('badStatus', l.status === 'approved' ? `もう承認されています（${l.subject}）` : `この計画は承諾を記録できません（${l.subject}・${l.status}）`, 409);
      rows.push(l);
    }
    rows.sort((x, y) => x.startDate.localeCompare(y.startDate) || x.subject.localeCompare(y.subject, 'ja') || kindOf(x.kind).localeCompare(kindOf(y.kind), 'ja'));
    if (rows.some(l => l.startDate !== rows[0].startDate || l.endDate !== rows[0].endDate)) fail('mixedLines', '同じ期間の行だけをまとめて記録できます（期間ごとに分けてください）');
    if (b.approvedCount !== undefined && rows.length > 1) fail('countOne', '回数を変えて承認するときは 1 行ずつ記録してください');
    const shared = { consenterName: b.consenterName, consentedAt: b.consentedAt, via: b.via, note: b.note, proposedAt: b.proposedAt, approvedCount: b.approvedCount };
    if (shared.proposedAt === undefined || shared.proposedAt === '') delete shared.proposedAt;
    // サーバーの決まり（授業前の承諾・提示日・回数・氏名・日時）は管理画面と同じ確かめ。通らなければ、その理由のまま返す（何も書かない）
    const checked = []; for (const l of rows) checked.push(await checkConsent(c, me, l, shared));
    const ev = checked[0].evidence;
    const after = rows.map((l, i) => ({ ...l, approvedCount: checked[i].count, consentedAt: ev.consentedAt, approvedVia: checked[i].via, consenterName: ev.consenterName }));
    const on = ((await c.db.prepare("select value from settings where key = 'mailAttachments'").first()) || {}).value === 'on';
    const place = on ? COPY_ATTACHED : COPY_PLACE;
    const willSend = !!s.familyEmail && s.familyStatus === 'active' && !s.familyTestOnly && !s.testOnly;
    const reason = willSend ? '' : !s.familyEmail ? '家族のメールが無い' : s.familyStatus !== 'active' ? '保護者ページの登録がまだ' : 'テスト用の家族（送らない）';
    const jst = new Date(Date.parse(ev.consentedAt) + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
    const preview = {
      student: { id: s.id, name: fullName(s), grade: s.grade },
      consent: { consenterName: ev.consenterName, consentedAt: ev.consentedAt, consentedAtJst: jst, via: checked[0].via, proposedAt: checked[0].proposedAt || '', note: checked[0].note, termsVersion: checked[0].termsVersion },
      lines: after.map(l => ({ id: l.id, version: l.version, subject: l.subject, kind: kindOf(l.kind), startDate: l.startDate, endDate: l.endDate, status: l.status, becomes: 'approved', count: Number(l.count), approvedCount: l.approvedCount, minutes: Number(l.minutes), fee: Number(l.fee), amount: l.approvedCount * Number(l.fee) })),
      total: after.reduce((n, l) => n + l.approvedCount * Number(l.fee), 0),
      mail: { mails: willSend ? 1 : 0, to: maskEmail(s.familyEmail), willSend, reason, subject: '【ステップワイズ】' + PLAN_COPY_SUBJECT,
        body: rows.length > 1 ? planCopyGroupText(fullName(s), after, place) : planCopyText(fullName(s), after[0], place), attachment: '承認した受講計画書の書面（保護者ページの「契約」にも置く）' , line: await lineAlso(c, s.familyId) },
    };
    const confirm = sha256Hex(JSON.stringify(preview)).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm,
      note: `記録すると ${rows.length} 行が承認済みになり、保護者ページの「契約」に控えが出ます。${willSend ? '保護者に控えのメールが 1 通届きます（本文は mail）。' : 'メールは送りません（' + reason + '）。'}確かめてから confirm を付けて実行してください` };
    if (String(b.confirm || '') !== confirm) fail('needConfirm', '先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'planConsent', { studentId: s.id, lines: rows.map(l => [l.id, l.version]), consent: preview.consent });
    if (req.status === 'done') return { ...JSON.parse(req.result || '{}'), repeated: true };
    const body = { ...shared }; delete body.approvedCount;
    const r = rows.length > 1
      ? await billingRoutes['billing/plans/consentGroup'](c, { ...body, lines: rows.map(l => ({ id: l.id, version: l.version })) })
      : await billingRoutes['billing/plans/consent'](c, { ...body, id: rows[0].id, version: rows[0].version, approvedCount: b.approvedCount });
    const saved = (r.lines || [r.line]).map(l => ({ id: l.id, subject: l.subject, kind: kindOf(l.kind), status: l.status, approvedCount: l.approvedCount, fee: l.fee, consentedAt: l.consentedAt, approvedVia: l.approvedVia }));
    await audit(c, 'planConsentByAi', s.id, { lines: saved.length });
    const result = { requestId: b.requestId, student: preview.student, consent: preview.consent, lines: saved, total: preview.total, mails: willSend ? 1 : 0, to: preview.mail.to, at: iso(c.now) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 下書きの行を直す・消す（会話の AI だけ。2026-12-01 本人「こういう操作もchromeがなくてもできるべき」→「整えて」）。
  // 直すのは保護者への説明（comment。お知らせの【備考】と書面の「授業の内容」）と回数だけ。科目・種類・長さ・単価は draft_month_plan の update で（単価は Worker が決める）
  'mcp/plans/edit': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '下書きを直す・消すのは会話で本人に確かめてから（定時の事務員はしません）', 403);
    const l = await c.db.prepare('select * from planLines where id = ?').bind(String(b.lineId || '')).first();
    if (!l) fail('notFound', '計画の行が見つかりません', 404);
    const s = await studentWithFamily(c, l.studentId); checkScope(c, s);
    if (l.status !== 'draft') fail('badStatus', 'お知らせ済み・承認済みの計画は直せません（管理画面で）', 409);
    if (b.version !== undefined && Number(b.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。get_month_plan で読み直してください', 409);
    const remove = b.remove === true;
    if (!remove && b.comment === undefined && b.count === undefined) fail('nothing', '直すもの（comment・count）か remove=true を選んでください');
    const view = x => ({ id: l.id, subject: l.subject, kind: kindOf(l.kind), startDate: l.startDate, endDate: l.endDate, count: Number(x.count), minutes: Number(l.minutes), fee: Number(l.fee), amount: Number(x.count) * Number(l.fee), comment: x.comment || '' });
    const after = remove ? null : { count: b.count === undefined ? l.count : Number(b.count), comment: b.comment === undefined ? l.comment : String(b.comment).trim() };
    if (after && (!Number.isInteger(after.count) || after.count < 1 || after.count > 60)) fail('badCount', '回数は 1〜60 回');
    if (after && after.comment.length > 500) fail('tooLong', '説明は 500 字まで');
    const preview = { student: { id: s.id, name: fullName(s) }, before: view(l), after: after ? view(after) : null, action: remove ? 'remove' : 'update', mails: 0,
      note: remove ? '下書きを消します（保護者には見えていない行。メールなし）' : '下書きのまま直します（メールなし）。説明はお知らせの文で行の下に【備考】として出て、書面では「授業の内容」になります' };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'planEdit', { lineId: l.id, version: l.version, remove, after });
    if (req.status === 'done') return { ...JSON.parse(req.result || '{}'), repeated: true };
    try {
      if (remove) await billingRoutes['billing/plans/delete'](c, { id: l.id, version: l.version });
      else await billingRoutes['billing/plans/save'](c, { id: l.id, version: l.version, count: after.count, comment: after.comment });
    } catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.code || 'error' }); throw e; }
    await audit(c, remove ? 'planDeleteByAi' : 'planEditByAi', l.id, {});
    const result = { requestId: b.requestId, ...preview, done: true, at: iso(c.now) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 下書きを保護者に送る（管理画面の「お知らせする」と同じ billing/plans/send。家族に 1 通。LINE でつながっていれば LINE、なければメール）。
  // 会話の AI だけ。dryRun で届け先と届く文を見せ、その confirm が要る
  'mcp/plans/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '保護者に送るのは会話で本人に確かめてから（定時の事務員はしません）', 403);
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const ids = Array.isArray(b.lineIds) ? [...new Set(b.lineIds.map(String))].sort() : [];
    if (!ids.length || ids.length > 30) fail('needLines', '送る計画の行の ID を 1〜30 件、lineIds で選んでください');
    const sibs = (await c.db.prepare('select id from students where familyId = ?').bind(s.familyId).all()).results.map(r => r.id);
    const rows = [];
    for (const id of ids) {
      const l = await c.db.prepare('select * from planLines where id = ?').bind(id).first();
      if (!l) fail('notFound', `計画の行が見つかりません（${id}）`, 404);
      if (!sibs.includes(l.studentId)) fail('otherFamily', `選んだ生徒の家族の計画ではありません（${id}）`, 409);
      assertPlanReady(await c.db.prepare('select * from students where id = ?').bind(l.studentId).first());
      if (l.status !== 'draft') fail('badStatus', `下書きではありません（${l.subject}・${l.status}）。承認待ちにもう一度お願いするのは管理画面の「承認のお願いを送る」`, 409);
      rows.push(l);
    }
    const left = (await c.db.prepare(`select id, studentId, subject, kind, startDate from planLines where status = 'draft' and studentId in (${sibs.map(() => '?').join(', ')})`).bind(...sibs).all()).results.filter(l => !ids.includes(l.id));
    const p = await billingRoutes['billing/plans/sendPreview'](c, { familyId: s.familyId, ids });
    const line = await lineRecipients(c, s.familyId);
    const via = line.length ? lineLabel(line) : s.familyEmail ? 'メール（' + maskEmail(s.familyEmail) + '）' : '';
    if (!via) fail('noRecipient', '届け先がありません（LINE もメールもない）', 409);
    const preview = { family: s.familyLabel, via, subject: p.subject, text: p.text, lines: rows.map(l => ({ id: l.id, version: l.version, subject: l.subject, kind: kindOf(l.kind), startDate: l.startDate, count: Number(l.count), fee: Number(l.fee), comment: l.comment || '' })),
      total: rows.reduce((n, l) => n + Number(l.count) * Number(l.fee), 0), becomes: 'proposed（承認待ち。保護者ページに出る）', mails: 1,
      draftsLeft: left.map(l => ({ id: l.id, subject: l.subject, kind: kindOf(l.kind), startDate: l.startDate })) };
    const confirm = sha256Hex(JSON.stringify(preview)).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm,
      note: `送ると ${rows.length} 行が承認待ちになり、${via}に 1 通届きます（本文は text）。${left.length ? `選んでいない下書きが ${left.length} 行あります（draftsLeft。送りません）。` : ''}確かめてから confirm を付けて実行してください` };
    if (String(b.confirm || '') !== confirm) fail('needConfirm', '先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'planSend', { familyId: s.familyId, lines: rows.map(l => [l.id, l.version]) });
    if (req.status === 'done') return { ...JSON.parse(req.result || '{}'), repeated: true };
    let r;
    try { r = await billingRoutes['billing/plans/send'](c, { familyId: s.familyId, ids }); } catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.code || 'error' }); throw e; }
    await audit(c, 'planSendByAi', s.familyId, { lines: r.sent });
    const result = { requestId: b.requestId, family: preview.family, via, sent: r.sent, total: preview.total, at: iso(c.now) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
