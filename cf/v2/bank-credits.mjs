// 通帳の入金と請求の突き合わせ（入金確認の自動化の 1 段目。migrations-v2/0052_bank_credits.sql）
// 2026-12-04 本人「入金確認って技術的には自動化できるはず」→「その流れにしましょう。支払いは振込に一本化している」
// 「AI を使わなくても自動化できることは自動化する」（同じ日の本人）。突き合わせは決まった手順だけで、AI は通帳の行を写すだけ。
// - 受け取る（mcp/bank/credits）: 外を読む役が Moneytree の塾の口座の入金（日付・金額・振込名）を渡す。
//   まだ入金済みでない請求（確定・振込の連絡あり）と、金額か振込名の名字が合う行だけ置き、ほかは置かない（給与などを持たない）。
// - 見る・押す（billing/month の bank、billing/bank/apply・dismiss）: 代表が請求の画面で「入金済みにする」を押す。
//   入金済みにすると、手で記録したときと同じく、LINE でつながった家族に入金確認が届く（markPaid）。
// - 2 段目（まだ作っていない）: まちがいが無いと分かったら、ぴったり合うもの（exact）だけ自動で入金済みにする。
import { fail, iso, audit, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { markPaid } from './billing.mjs';
import { todayJst } from './schedule.mjs';

const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const SMALL = { ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ', ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ' };
// 振込名とふりがなを同じ形に: 全角に（NFKC）、カタカナをひらがなに、小さい字を大きく（銀行の名義は小さい字を持たない）、空白と記号を外す
export function kanaKey(s) {
  return String(s || '').normalize('NFKC')
    .replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[ぁぃぅぇぉっゃゅょゎ]/g, ch => SMALL[ch])
    .replace(/[\s　・.,，．、()（）「」\-‐－]/g, '')
    .toLowerCase();
}
// 摘要の頭の「振込」「送金」などを外して振込名だけに
const payerOf = d => String(d || '').normalize('NFKC').trim().replace(/^(振込|振替|送金|ﾌﾘｺﾐ|フリコミ|入金)\s*/u, '').trim();

// 家族ごとの名字（ふりがな）: 保護者の姓・保護者のふりがなの初めの語・生徒の姓
async function familySurnames(c) {
  const out = {};
  const add = (id, k) => { k = kanaKey(k); if (k.length >= 2) (out[id] = out[id] || new Set()).add(k); };
  for (const f of (await c.db.prepare('select id, guardianKana, guardianFamilyKana from families').all()).results) { add(f.id, f.guardianFamilyKana); add(f.id, String(f.guardianKana || '').trim().split(/[\s　]+/)[0]); }
  for (const s of (await c.db.prepare('select familyId, familyKana from students').all()).results) add(s.familyId, s.familyKana);
  return out;
}

// 1 行の突き合わせ。入金日より後の月の請求には当てない（11 月分の振込は 11 月 1 日より前には来ない）
// 振込名の頭に振込番号（cf/v2/pay-no.mjs）があれば、番号で家族を決める（金額が合えば exact、違えば name）。知らない番号は無いものとして名字で
export function matchCredit(credit, open, surnames, payNos = {}) {
  const head = /^(\d{3,6})\s*/.exec(credit.payer), byNo = head && payNos[head[1]];
  const key = kanaKey(head ? credit.payer.slice(head[0].length) : credit.payer);
  const named = fid => [...(surnames[fid] || [])].some(k => key.startsWith(k));
  const usable = open.filter(v => v.month + '-01' <= credit.date).sort((a, b) => a.month.localeCompare(b.month));
  if (byNo) {
    const mine = usable.filter(v => v.familyId === byNo), exact = mine.find(v => Number(v.total) === credit.amount);
    if (exact) return { match: 'exact', invoice: exact };
    if (mine.length) return { match: 'name', invoice: mine[0] };
  }
  const both = usable.filter(v => Number(v.total) === credit.amount && named(v.familyId));
  if (both.length) return { match: 'exact', invoice: both[0] };
  const byAmount = usable.filter(v => Number(v.total) === credit.amount);
  if (byAmount.length === 1) return { match: 'amount', invoice: byAmount[0] };
  const byName = usable.filter(v => named(v.familyId));
  if (byName.length) return { match: 'name', invoice: byName[0] };
  return null;
}

const view = r => ({ id: r.id, version: r.version, date: r.date, amount: r.amount, payer: r.payer, match: r.match, status: r.status, familyId: r.familyId, familyName: r.familyName || '', invoiceId: r.invoiceId, month: r.month || '', total: r.total == null ? null : Number(r.total), invoiceStatus: r.invoiceStatus || '' });

// 請求の画面に出す候補: まだ押していないもので、向いている請求がまだ入金済みでないもの
export async function openCredits(c) {
  const rows = (await c.db.prepare(`select k.*, v.month, v.total, v.status invoiceStatus, ${CONTRACTOR('f')} familyName from bankCredits k join invoices v on v.id = k.invoiceId join families f on f.id = k.familyId where k.status = 'open' and v.status in ('confirmed', 'reported') order by k.date, k.id`).all()).results;
  return rows.map(view);
}

async function credit(c, b) {
  const k = await c.db.prepare('select * from bankCredits where id = ?').bind(String(b.id || '')).first();
  if (!k) fail('notFound', '入金の候補が見つかりません', 404);
  if (b.version !== undefined && Number(b.version) !== Number(k.version)) fail('conflict', 'ほかの操作で変わりました。読み直してください', 409);
  if (k.status !== 'open') fail('badStatus', 'この入金の候補は済んでいます', 409);
  return k;
}

export const bankCreditRoutes = {
  // 外を読む役から（書き込みの鍵）。entries: [{ date, amount, description, account }]。dryRun なら何も置かずに突き合わせの結果だけ返す
  'mcp/bank/credits': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', '通帳の入金を渡すのは外を読む役（代表の鍵）だけです', 403);
    const entries = Array.isArray(b.entries) ? b.entries : [];
    if (!entries.length || entries.length > 300) fail('badInput', '入金の行を 1〜300 件渡してください');
    const today = todayJst(c.now), rows = [];
    for (const e of entries) {
      const amount = Number(e && e.amount), date = String((e && e.date) || '').slice(0, 10), payer = payerOf(e && e.description).slice(0, 80), account = String((e && e.account) || '').trim().slice(0, 60);
      if (!validDate(date) || date > today || !Number.isInteger(amount) || !payer) fail('badEntry', '日付・金額（円の整数）・摘要をそろえてください：' + JSON.stringify(e).slice(0, 120));
      if (amount > 0) rows.push({ date, amount, payer, account, dedupeKey: [kanaKey(account), date, amount, kanaKey(payer)].join('|') });
    }
    const open = (await c.db.prepare("select id, familyId, month, total from invoices where status in ('confirmed', 'reported')").all()).results;
    const payNos = Object.fromEntries((await c.db.prepare("select payNo, id from families where payNo <> ''").all()).results.map(f => [f.payNo, f.id]));
    const surnames = await familySurnames(c), names = Object.fromEntries((await c.db.prepare(`select id, ${CONTRACTOR('families')} n from families`).all()).results.map(f => [f.id, f.n]));
    const now = iso(c.now), seen = {}, added = [], already = [];
    let ignored = 0;
    for (const r of rows) {
      const seq = seen[r.dedupeKey] = (seen[r.dedupeKey] || 0) + 1;
      const have = await c.db.prepare('select * from bankCredits where dedupeKey = ? and seq = ?').bind(r.dedupeKey, seq).first();
      if (have) { already.push(have.id); continue; }
      const m = matchCredit(r, open, surnames, payNos);
      if (!m) { ignored++; continue; }
      const out = { date: r.date, amount: r.amount, payer: r.payer, match: m.match, family: names[m.invoice.familyId] || '', month: m.invoice.month, total: Number(m.invoice.total) };
      added.push(out);
      if (b.dryRun === true) continue;
      const id = 'bc_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
      await c.db.prepare('insert into bankCredits (id, dedupeKey, seq, account, date, amount, payer, familyId, invoiceId, match, receivedBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, r.dedupeKey, seq, r.account, r.date, r.amount, r.payer, m.invoice.familyId, m.invoice.id, m.match, c.serviceStaff ? 'service:' + c.serviceStaff.id : '', now, now).run();
      await audit(c, 'bankCreditAdded', id, { match: m.match, invoiceId: m.invoice.id, amount: r.amount });
    }
    return { dryRun: b.dryRun === true, added, already: already.length, ignored, open: (await openCredits(c)).length };
  },
  // 請求の画面の「通帳の入金」
  'billing/bank/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    return { credits: await openCredits(c) };
  },
  // 代表が押す: 入金済みにする（exact・amount。name は金額が違うので請求の画面で確かめて手で）
  'billing/bank/apply': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const k = await credit(c, b);
    if (k.match === 'name') fail('amountDiffers', '金額が請求と違います。家族の請求を開いて確かめてから記録してください', 409);
    const v = await c.db.prepare('select * from invoices where id = ?').bind(k.invoiceId).first();
    if (!v) fail('notFound', '請求が見つかりません', 404);
    await markPaid(c, v, k.date, '振込');
    await audit(c, 'bankCreditApplied', k.id, { invoiceId: v.id });
    return {};
  },
  // この請求の入金ではない
  'billing/bank/dismiss': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const k = await credit(c, b), now = iso(c.now);
    await c.db.prepare("update bankCredits set status = 'dismissed', decidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where id = ?").bind(now, 'staff:' + me.id, now, k.id).run();
    await audit(c, 'bankCreditDismissed', k.id, {});
    return {};
  },
};
