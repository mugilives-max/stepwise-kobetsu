// 授業料の支払いの知らせ（0063_pay_reminds.sql）。2026-12-25 本人「授業料支払いのリマインド機能がほしい」
// - 期限の 5 日前: Worker の朝の定時（8:10）に自動で 1 回（autoPayRemind）。朝の処理が止まった日があっても、期限の日までなら次の朝に送る
// - 期限を過ぎたら: 自動では送らない（入金の記録は代表が押すので、振込済みの家族に催促が届きうる）。ホームの「期限を過ぎた授業料」→ #payremind で、届け先と本文を見て「送る」
// - 相手は、請求が確定（confirmed）のままの家族だけ。「振り込みました」の連絡（reported）・入金済み・取り消し・通帳の入金の候補があるものには送らない。送る直前にも確かめる（notice-policy.mjs の payRemind）
// - 届け先は請求のお知らせと同じ（familyNotice）: LINE でつながった保護者 1 人ずつ、いなければメール。金額の知らせなのでグループには送らない
//  billing/reminds/list … 期限を過ぎた請求の届け先・本文・前に送った日
//  billing/reminds/send … 1 件送る（list の confirm が今と合うときだけ。1 日 1 回まで）
import { familyTarget } from '../../assets/v2/family-target.js';
import { fail, audit, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, addDays, familyNotice } from './schedule.mjs';
import { isLive } from './accounts.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
import { payNoLine, payNoExample } from './pay-no.mjs';

export const BEFORE_DAYS = 5;
export const AGAIN_DAYS = 7; // 期限後に送ったあと、この日数はホームの件数に数えない
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8)) + '(' + WD[new Date(d + 'T00:00:00Z').getUTCDay()] + ')';
const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';

export function payRemindText(v, kind) {
  const month = Number(v.month.slice(5)) + '月分', payNote = payNoLine(v.payNo, payNoExample(v));
  const amount = `合計：${yen(v.total)}\n支払期限：${md(v.dueDate)}`;
  if (kind === 'before') return { subject: `${month}の授業料のお支払期限のお知らせ`,
    text: `${month}の授業料のお支払期限が近づきましたので、お知らせします。\n\n${amount}\n\n請求の内容と振込先は、保護者ページの「お支払い」からご確認ください。${payNote ? '\n' + payNote : ''}\n\nすでにお振込み済みの場合は、行き違いをご容赦ください。保護者ページの「振り込みました」を押してお知らせいただけると助かります。` };
  return { subject: `${month}の授業料のお支払いのご確認`,
    text: `${month}の授業料について、お支払期限を過ぎましたが、まだご入金を確認できていません。\n\n${amount}\n\n請求の内容と振込先は、保護者ページの「お支払い」からご確認ください。${payNote ? '\n' + payNote : ''}\n\nすでにお振込み済みの場合は、行き違いをご容赦ください。保護者ページの「振り込みました」を押してお知らせいただけると助かります。\nお支払いが難しい場合は、ご相談ください。` };
}

// まだ支払いの分からない請求。credit は通帳の入金の候補（代表がまだ押していないもの）
const OPEN = `select v.*, f.email, f.guardianKana, ${CONTRACTOR('f')} familyLabel,
    (select id from students s where s.familyId = v.familyId order by s.createdAt limit 1) studentId,
    exists (select 1 from bankCredits k where k.invoiceId = v.id and k.status = 'open') credit,
    (select max(day) from payReminds r where r.invoiceId = v.id and r.kind = 'overdue') lastDay
  from invoices v join families f on f.id = v.familyId
  where v.status = 'confirmed' and v.total > 0 and v.dueDate <> '' and f.status = 'active'`;

async function overdue(c) {
  return (await c.db.prepare(OPEN + ' and v.dueDate < ? order by v.dueDate, v.familyId').bind(todayJst(c.now)).all()).results;
}
async function view(c, v) {
  const line = await lineRecipients(c, v.familyId), { subject, text } = payRemindText(v, 'overdue');
  const to = line.length ? lineLabel(line) : v.email && v.studentId ? `メール（${v.email}）` : '';
  return { id: v.id, familyId: v.familyId, familyLabel: v.familyLabel, month: v.month, total: v.total, dueDate: v.dueDate, to, subject, text, credit: !!v.credit, lastDay: v.lastDay || '', sentToday: v.lastDay === todayJst(c.now),
    confirm: sha256Hex(JSON.stringify([v.id, v.version, line.map(x => x.lineId), v.email, subject, text])).slice(0, 32) };
}

// ホームの件数: 期限を過ぎて、通帳の入金の候補がなく、この 7 日に知らせていない請求
export async function payRemindWaiting(c) {
  const since = addDays(todayJst(c.now), -AGAIN_DAYS);
  return (await overdue(c)).filter(v => !v.credit && (!v.lastDay || v.lastDay <= since)).length;
}

// 先に送った印を置き（同時に押しても 1 通だけ）、届け先がなければ印を外す
async function sendOne(c, v, kind, day, by) {
  const ins = await c.db.prepare('insert or ignore into payReminds (invoiceId, kind, day, familyId, createdBy, createdAt) values (?, ?, ?, ?, ?, ?)').bind(v.id, kind, day, v.familyId, by, iso(c.now)).run();
  if (!ins.meta.changes) return false;
  const { subject, text } = payRemindText(v, kind);
  const sent = v.studentId && await familyNotice(c, v.studentId, subject, text, familyTarget('money', { kind: 'invoice', refs: v.id + '.' + v.version }), { type: 'payRemind', targets: [{ id: v.id, ...(kind === 'before' ? { until: v.dueDate } : {}) }] });
  if (!sent) { await c.db.prepare('delete from payReminds where invoiceId = ? and kind = ? and day = ?').bind(v.id, kind, day).run(); return false; }
  await audit(c, 'payRemind', v.id, { familyId: v.familyId, kind, day, by });
  return true;
}

export async function autoPayRemind(c) {
  if (!(await isLive(c))) return { skipped: 'notLive' };
  const today = todayJst(c.now);
  const rows = (await c.db.prepare(OPEN + " and v.dueDate between ? and ? and not exists (select 1 from payReminds r where r.invoiceId = v.id and r.kind = 'before' and r.day = v.dueDate) order by v.familyId").bind(today, addDays(today, BEFORE_DAYS)).all()).results;
  const out = [];
  for (const v of rows.filter(v => !v.credit)) {
    try { out.push({ invoiceId: v.id, sent: await sendOne(c, v, 'before', v.dueDate, 'system:auto') }); }
    catch (e) { out.push({ invoiceId: v.id, error: e.code || 'error' }); }
  }
  return out;
}

// 請求の内訳に出す、送った日（日本時間）
export async function payRemindDays(db, invoiceId) {
  return (await db.prepare('select createdAt from payReminds where invoiceId = ? order by createdAt').bind(invoiceId).all()).results.map(r => todayJst(Date.parse(r.createdAt)));
}

export const payRemindRoutes = {
  'billing/reminds/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const invoices = []; for (const v of await overdue(c)) invoices.push(await view(c, v));
    return { invoices };
  },
  'billing/reminds/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const v = (await overdue(c)).find(x => x.id === String(b.id || ''));
    if (!v) fail('notFound', '期限を過ぎた未入金の請求ではなくなりました。画面を読み直してください（何も送っていません）', 409);
    const x = await view(c, v);
    if (x.credit) fail('credit', '通帳に入金の候補があります。先に請求の画面で確かめてください（何も送っていません）', 409);
    if (!x.to) fail('noTarget', '届け先がありません（何も送っていません）');
    if (x.sentToday) fail('tooSoon', '今日はもう送りました。明日以降にもう一度送れます', 409);
    if (String(b.confirm || '') !== x.confirm) fail('stale', '届け先か請求が変わりました。画面を読み直してください（何も送っていません）', 409);
    if (!(await isLive(c))) fail('notLive', '切り替え前のため送りません（何も送っていません）', 409);
    if (!await sendOne(c, v, 'overdue', todayJst(c.now), 'staff:' + c.actor.id)) fail('already', 'ほかの操作で送られたか、届け先がありません', 409);
    return { sent: true, to: x.to };
  },
};
