// 入金の記録を会話から（2026-12-25 本人「mcpでこれも登録できるようにしたいな。基本的にmcpは会話で使うツールなので」）。
//  mcp/billing/paidDate … 入金済みの請求の入金日だけを直す。領収書を作り直し、保護者には何も届かない
//  mcp/billing/paid … 確定した月の請求を入金済みにする。LINE でつながった家族に入金確認が 1 通届く
// 計算と決まりは billing.mjs の markPaid のまま（ここは入口だけ）。dryRun の confirm が合うときだけ実行する。
// 通すのは書き込みの鍵（代表との会話）だけ。事務員の鍵では通らない。入金済みを戻すのは管理画面（理由が要る）。
import { fail, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope } from './mcp-writes.mjs';
import { markPaid, fixPaidDate, receiptText } from './billing.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
import { validMonth } from './plan-calc.mjs';
import { todayJst } from './schedule.mjs';

const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';

export const mcpBillingRoutes = {
  'mcp/billing/paid': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '入金の記録は代表との会話からだけできます', 403);
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'invoicePaid'); if (again) return again;
    if (!validMonth(b.month)) fail('badMonth', '月を YYYY-MM で指定してください');
    const paidOn = String(b.paidOn || ''), amount = b.amount, method = String(b.method || '振込').trim().slice(0, 20) || '振込';
    if (!validDate(paidOn) || paidOn > todayJst(c.now)) fail('badDate', '口座に入った日を YYYY-MM-DD で指定してください（先の日付は入れられません）');
    const v = await c.db.prepare("select * from invoices where familyId = ? and month = ? and status <> 'void' order by createdAt desc limit 1").bind(s.familyId, b.month).first();
    if (!v || !['confirmed', 'reported', 'paid'].includes(v.status)) fail('notFound', 'この月の確定した請求がありません', 404);
    const input = { invoiceId: v.id, paidOn, amount, method };
    if (v.status === 'paid') {
      // 前の実行が「入金済みにしたが記録の前」で止まったときは、結果の記録だけをする
      const run = b.dryRun === true ? null : await c.db.prepare("select status from mcpRequests where requestId = ? and kind = 'invoicePaid' and status = 'running'").bind(String(b.requestId || '')).first();
      if (!run || v.paidOn !== paidOn) fail('already', `もう入金済みです（${v.paidOn}）`, 409);
      await beginRequest(c, b.requestId, 'invoicePaid', input);
      const result = { requestId: b.requestId, family: s.familyLabel, month: v.month, total: Number(v.total), paidOn, method: v.paidMethod, status: 'paid' };
      await finishRequest(c, b.requestId, 'done', result);
      return result;
    }
    // 口座に入った額が請求と違うときは記録しない（一部だけの入金・別の家族の入金を取り違えないように）
    if (!Number.isInteger(amount)) fail('needAmount', '口座に入った金額（円）を amount に入れてください');
    if (amount !== Number(v.total)) fail('amountDiffers', `入金の金額（${yen(amount)}）が請求（${yen(v.total)}）と違います。先生に確かめてください`, 409);
    const credit = await c.db.prepare("select date, amount, payer from bankCredits where invoiceId = ? and status = 'open' order by date limit 1").bind(v.id).first();
    const list = s.familyStatus === 'active' ? await lineRecipients(c, s.familyId) : []; // familyNotice と同じ条件
    const line = list.length ? { to: lineLabel(list), text: receiptText(v) } : null;
    const confirm = sha256Hex(JSON.stringify([input, v.version, list.map(x => x.lineId)])).slice(0, 32);
    const shown = { family: s.familyLabel, month: v.month, total: Number(v.total), before: v.status, reportedAt: v.reportedAt || '', paidOn, method, bankCredit: credit || null, line };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: (line ? `入金済みにすると、${line.to}に入金確認のお知らせが 1 通届きます（取り消せません）` : '保護者には何も届きません（公式 LINE とつながっていないか、保護者ページに登録していません）') + '。入金済みを戻すのは管理画面です' };
    if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください', 409);
    await beginRequest(c, b.requestId, 'invoicePaid', input);
    await markPaid(c, v, paidOn, method);
    const result = { requestId: b.requestId, ...shown, status: 'paid' };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
  'mcp/billing/paidDate': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '入金の記録は代表との会話からだけできます', 403);
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'invoicePaidDate'); if (again) return again;
    if (!validMonth(b.month)) fail('badMonth', '月を YYYY-MM で指定してください');
    const paidOn = String(b.paidOn || '');
    if (!validDate(paidOn) || paidOn > todayJst(c.now)) fail('badDate', '口座に入った日を YYYY-MM-DD で指定してください（先の日付は入れられません）');
    const v = await c.db.prepare("select * from invoices where familyId = ? and month = ? and status = 'paid' order by createdAt desc limit 1").bind(s.familyId, b.month).first();
    if (!v) fail('notFound', 'この月の入金済みの請求がありません', 404);
    if (v.paidOn === paidOn) fail('same', `入金日はもう ${paidOn} です`, 409);
    const input = { invoiceId: v.id, from: v.paidOn, paidOn };
    const shown = { family: s.familyLabel, month: v.month, total: Number(v.total), from: v.paidOn, paidOn };
    const confirm = sha256Hex(JSON.stringify([input, v.version])).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: '入金日を直し、領収書を新しい日付で作り直します。保護者には何も届きません' };
    if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください', 409);
    await beginRequest(c, b.requestId, 'invoicePaidDate', input);
    await fixPaidDate(c, v, paidOn);
    const result = { requestId: b.requestId, ...shown, status: 'paid' };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
