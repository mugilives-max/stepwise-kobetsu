// 講師の給与を会話から（2026-12-25 本人「給与の確定まで会話でできる形で作って」）。
//  mcp/payroll/month   … 月の勤務実績・見込み（足りない設定つき）か、確定した明細を読む
//  mcp/payroll/workday … 1 日分の勤務実績を記録し、代表の確認まで済ませる（その日は授業からの自動の集計でなく実績で数える）
//  mcp/payroll/meeting-rate … 面談の時給を決める（その月から。授業の時給は雇用契約書で決まるので変えない）
//  mcp/payroll/confirm … 給与を確定する（講師に明細のメールが 1 通届く）
//  mcp/payroll/paid    … 振り込んだ日を記録する
// 計算と決まりは payroll.mjs・workdays.mjs のまま（ここは入口だけ）。書き込みは dryRun の confirm が合うときだけ実行する。
// 通すのは書き込みの鍵（代表との会話）だけ。読み取りの鍵と事務員の鍵では通らない（service.mjs・staff.mjs の requireOwner）。
// 返さないもの: 振込先の口座・メールアドレス（伏せ字にする）。振込そのものは代表がする。
import { fail, sha256Hex } from './util.mjs';
import { requireOwner } from './staff.mjs';
import { employee } from './employment.mjs';
import { beginRequest, finishRequest, repeatedRequest, maskEmail } from './mcp-writes.mjs';
import { workRoutes, workSuggestion, day, unlocked, warnings, pastWork, minute, WORK_LABEL } from './workdays.mjs';
import { payrollRoutes, payPreview, payrollMail, payrollLineText, activePayroll, withItems, employees, rateFor, rateUnlocked, itemView } from './payroll.mjs';
import { validMonth, shiftMonth } from './plan-calc.mjs';
import { todayJst } from './schedule.mjs';
import { staffLineRecipients, lineLabel } from './line-send.mjs';

export const PAYROLL_WRITES = ['mcp/payroll/month', 'mcp/payroll/workday', 'mcp/payroll/meeting-rate', 'mcp/payroll/confirm', 'mcp/payroll/paid'];

const nameOf = s => [s.familyName, s.givenName].filter(Boolean).join(' ') || s.name || '';
const hash = v => sha256Hex(JSON.stringify(v));
const inScope = (c, s) => String(c.env.V2_SERVICE_WRITE_SCOPE || '') === 'all' || /^【テスト】/.test(nameOf(s));
async function target(c, b) {
  await requireOwner(c, b);
  const s = await employee(c, b.staffId);
  if (!inScope(c, s)) fail('outOfScope', 'いまはテスト用の講師（名字が【テスト】）だけ扱えます（V2_SERVICE_WRITE_SCOPE）', 403);
  return s;
}
const monthOf = b => { if (!validMonth(b.month)) fail('badMonth', '月を YYYY-MM で指定してください'); return b.month; };
const totals = v => ({ month: v.month, payOn: v.payOn, items: v.items.map(itemView), lessonAmount: v.lessonAmount, meetingAmount: v.meetingAmount, prepAmount: v.prepAmount, workAmount: v.workAmount, adjustAmount: v.adjustAmount, expenseAmount: v.expenseAmount,
  gross: v.gross, withholding: v.withholding, taxColumn: v.taxColumn, dependents: v.dependents, net: v.net, issues: v.issues, canConfirm: v.canConfirm });
const dayView = d => d ? { date: d.date, status: d.status, version: d.version, intervals: typeof d.actual === 'string' ? JSON.parse(d.actual) : d.actual, note: d.note || '', submitted: !!d.submittedAt, inPayroll: !!d.payrollId } : null;
const running = async (c, id) => { const r = await c.db.prepare('select status from mcpRequests where requestId = ?').bind(String(id || '')).first(); return !!r && r.status === 'running'; };
const needConfirm = (b, confirm) => { if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください', 409); };

export const mcpPayrollRoutes = {
  'mcp/payroll/month': async (c, b) => {
    await requireOwner(c, b);
    const month = b.month === undefined ? shiftMonth(todayJst(c.now).slice(0, 7), -1) : monthOf(b), only = b.staffId ? await target(c, b) : null, staff = [];
    for (const s of only ? [only] : (await employees(c)).filter(s => inScope(c, s))) {
      const p = await activePayroll(c, s.id, month);
      const rates = rateFor((await c.db.prepare('select * from staffRates where staffId = ?').bind(s.id).all()).results, month);
      const days = (await c.db.prepare('select * from workDays where staffId = ? and substr(date, 1, 7) = ? order by date').bind(s.id, month).all()).results;
      const row = { staffId: s.id, name: nameOf(s), status: s.status, lessonHourly: rates ? rates.lessonHourly : null, meetingHourly: rates && rates.meetingConfigured ? rates.meetingHourly : null, workDays: days.map(dayView) };
      if (p) { staff.push({ ...row, payroll: await withItems(c, p) }); continue; }
      const v = await payPreview(c, s.id, month);
      if (!only && !v.items.length && !v.issues.length && !days.length) continue;
      // 実績をまだ記録していない日の、予定から作った区間。途中で帰った日などはこれを直して workday に渡す
      const had = new Set(days.filter(d => d.submittedAt).map(d => d.date)), suggested = [];
      for (const date of [...new Set(v.items.map(i => i.date).filter(d => d && !had.has(d)))]) suggested.push({ date, intervals: await workSuggestion(c, s.id, date) });
      staff.push({ ...row, preview: totals(v), suggested });
    }
    return { month, staff };
  },

  'mcp/payroll/workday': async (c, b) => {
    const s = await target(c, b);
    const again = await repeatedRequest(c, b, 'payrollWorkday'); if (again) return again;
    const date = String(b.date || ''), actual = pastWork(c, date, b.intervals), note = String(b.note || '').trim(), reason = String(b.reason || '').trim(), month = date.slice(0, 7);
    if (!reason || reason.length > 500 || note.length > 1500) fail('needReason', '実績の内容・直す理由を 500 文字以内で reason に入れてください');
    if (!actual.length && !note) fail('needNote', '勤務がなかった場合も、取消等の事情を note に記録してください');
    const old = await day(c, s.id, date), json = JSON.stringify(actual);
    const input = { staffId: s.id, date, actual, note, reason };
    // 前の実行が「記録したが確認の前」で止まったときは、続きの確認だけをする
    const half = !!old && old.status === 'submitted' && old.actual === json && old.note === note && b.dryRun !== true && await running(c, b.requestId);
    await unlocked(c, old, s.id, date);
    const confirm = hash({ ...input, version: old ? old.version : 0 });
    const shown = { staffId: s.id, name: nameOf(s), date, before: old && old.submittedAt ? dayView(old).intervals : await workSuggestion(c, s.id, date), beforeIs: old && old.submittedAt ? '記録済みの実績' : '予定からの自動の集計',
      after: actual.map(x => ({ ...x, minutes: minute(x.end) - minute(x.start), kindLabel: WORK_LABEL[x.kind] })), warnings: (await warnings(c, s.id, date, actual)).issues, mails: 0 };
    if (b.dryRun === true) {
      const withDay = { id: old ? old.id : 'new', version: old ? old.version : 0, date, status: 'confirmed', payrollId: '', actual: json };
      const now = await payPreview(c, s.id, month), next = await payPreview(c, s.id, month, { withDay });
      return { dryRun: true, ...shown, monthBefore: { gross: now.gross, withholding: now.withholding, net: now.net }, monthAfter: totals(next), confirm, note: 'この日は授業からの自動の集計をやめ、入れた区間だけで数えます（準備・記録の時間も区間に入れる）。メールは届きません' };
    }
    if (!half) needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'payrollWorkday', input);
    const saved = half ? old : (await workRoutes['work/submit'](c, { staffId: s.id, date, version: old ? old.version : 0, intervals: actual, note, reason })).day;
    const done = (await workRoutes['work/confirm'](c, { staffId: s.id, date, version: saved.version, reviewed: true, reason })).day;
    const result = { requestId: b.requestId, ...shown, day: dayView(done), month: totals(await payPreview(c, s.id, month)) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 面談の時給（2026-12-25 本人「それもmcpで設定できるような仕組みにしておいて」）
  'mcp/payroll/meeting-rate': async (c, b) => {
    const s = await target(c, b);
    const again = await repeatedRequest(c, b, 'payrollMeetingRate'); if (again) return again;
    if (!validMonth(b.startsOn)) fail('badMonth', 'いつの月からかを YYYY-MM で指定してください');
    const startsOn = b.startsOn, meetingHourly = b.meetingHourly;
    if (!Number.isInteger(meetingHourly) || meetingHourly < 1 || meetingHourly > 20000) fail('badRate', '面談の時給は 1〜20,000 円の整数にしてください');
    const rates = (await c.db.prepare('select * from staffRates where staffId = ? order by startsOn').bind(s.id).all()).results;
    const old = rateFor(rates, startsOn), before = old && old.meetingConfigured ? old.meetingHourly : null;
    if (!old || !old.lessonHourly) fail('noLessonRate', 'この月の授業の時給がまだありません。先に管理画面で授業の時給を設定してください', 409);
    await rateUnlocked(c, s.id, startsOn);
    const input = { staffId: s.id, startsOn, meetingHourly };
    // 前の実行が「保存したが記録の前」で止まったときは、結果の記録だけをする
    const half = b.dryRun !== true && before === meetingHourly && await running(c, b.requestId);
    if (before === meetingHourly && !half) fail('same', `面談の時給はもう ${meetingHourly.toLocaleString('ja-JP')} 円です`, 409);
    // あとの月に別の設定があれば、その月からはそちらが効く
    const later = rates.filter(r => r.startsOn.slice(0, 7) > startsOn).map(r => ({ startsOn: r.startsOn.slice(0, 7), lessonHourly: r.lessonHourly, meetingHourly: r.meetingConfigured ? r.meetingHourly : null }));
    const confirm = hash({ ...input, rates: rates.map(r => [r.id, r.version]) });
    const shown = { staffId: s.id, name: nameOf(s), startsOn, lessonHourly: old.lessonHourly, before, after: meetingHourly, later, mails: 0 };
    const started = startsOn <= todayJst(c.now).slice(0, 7); // 先の月からなら、見込みはまだ無い
    if (b.dryRun === true) {
      const out = { dryRun: true, ...shown, confirm, note: '雇用契約書の第6条では、面談の給与は決めて書面で講師に知らせます。この操作では講師に何も届きません' };
      if (!started) return out;
      const now = await payPreview(c, s.id, startsOn), next = await payPreview(c, s.id, startsOn, { withRate: { startsOn: startsOn + '-01', lessonHourly: old.lessonHourly, meetingHourly, meetingConfigured: 1 } });
      return { ...out, monthBefore: { gross: now.gross, withholding: now.withholding, net: now.net, issues: now.issues }, monthAfter: totals(next) };
    }
    if (!half) needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'payrollMeetingRate', input);
    if (!half) await payrollRoutes['payroll/rates/save'](c, { staffId: s.id, startsOn, lessonHourly: old.lessonHourly, meetingHourly });
    const result = { requestId: b.requestId, ...shown, ...(started ? { month: totals(await payPreview(c, s.id, startsOn)) } : {}) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  'mcp/payroll/confirm': async (c, b) => {
    const s = await target(c, b), month = monthOf(b);
    const again = await repeatedRequest(c, b, 'payrollConfirm'); if (again) return again;
    if (month >= todayJst(c.now).slice(0, 7)) fail('tooEarly', '月が終わってから確定してください（月末締め）');
    const input = { staffId: s.id, month };
    const had = await activePayroll(c, s.id, month);
    if (had) fail('already', 'この月の明細はもう確定しています（mcp/payroll/month で読めます）', 409);
    const v = await payPreview(c, s.id, month), mail = { to: maskEmail(s.email), ...payrollMail(month, v) };
    const list = await staffLineRecipients(c, s.id), line = list.length ? { to: lineLabel(list), text: payrollLineText(month, v) } : null; // つながっていれば LINE にも 1 通（docs/LINE.md 13 章）
    const confirm = hash({ ...input, items: v.items, net: v.net, gross: v.gross, payOn: v.payOn, workBasis: v.workBasis, email: s.email, line: list.map(x => x.lineId) });
    if (b.dryRun === true) return { dryRun: true, staffId: s.id, name: nameOf(s), ...totals(v), mails: v.canConfirm ? 1 : 0, mail, line, ...(v.canConfirm ? { confirm } : {}), note: v.canConfirm ? `確定すると講師にこのメールが 1 通${line ? `と、${line.to}に同じ知らせが 1 通` : ''}届きます（取り消せません）。直すときは管理画面で明細を取り消します` : '確かめること（issues）が残っているので、まだ確定できません' };
    needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'payrollConfirm', input);
    const { payroll } = await payrollRoutes['payroll/confirm'](c, { staffId: s.id, month, expectedNet: v.net });
    const result = { requestId: b.requestId, name: nameOf(s), payroll, mails: 1, mail, line };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  'mcp/payroll/paid': async (c, b) => {
    const s = await target(c, b), month = monthOf(b);
    const again = await repeatedRequest(c, b, 'payrollPaid'); if (again) return again;
    const paidOn = String(b.paidOn || todayJst(c.now)), p = await activePayroll(c, s.id, month);
    if (!p) fail('notFound', 'この月の給与はまだ確定していません', 404);
    if (p.status === 'paid') fail('already', `もう支払い済みです（${p.paidOn}）`, 409);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || paidOn > todayJst(c.now)) fail('badDate', '支払った日を確かめてください');
    const input = { staffId: s.id, month, paidOn }, confirm = hash({ ...input, id: p.id, version: p.version });
    const shown = { staffId: s.id, name: nameOf(s), month, net: p.net, paidOn, mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: '振り込んだことの記録だけです。お金は動きません' };
    needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'payrollPaid', input);
    await payrollRoutes['payroll/paid'](c, { id: p.id, version: p.version, paidOn });
    const result = { requestId: b.requestId, ...shown, status: 'paid' };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
