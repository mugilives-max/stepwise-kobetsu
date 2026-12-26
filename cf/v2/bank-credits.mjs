// 通帳の入金と請求の突き合わせ（入金確認の自動化の 1 段目。migrations-v2/0052_bank_credits.sql）
// 2026-12-04 本人「入金確認って技術的には自動化できるはず」→「その流れにしましょう。支払いは振込に一本化している」
// 「AI を使わなくても自動化できることは自動化する」（同じ日の本人）。突き合わせは決まった手順だけで、AI は通帳の行を写すだけ。
// - 受け取る（mcp/bank/credits）: 外を読む役が Moneytree の塾の口座の入金（日付・金額・振込名）を渡す。
//   まだ入金済みでない請求（確定・振込の連絡あり）と、金額か振込名の名字が合う行だけ置き、ほかは置かない（給与などを持たない）。
// - 見る・押す（billing/month の bank、billing/bank/apply・dismiss）: 代表が請求の画面で「入金済みにする」を押す。
//   入金済みにすると、手で記録したときと同じく、LINE でつながった家族に入金確認が届く（markPaid）。
// - 2 段目（autoApplyCredits。2026-12-26 本人「その機能を作っていいです」）: 金額と、名字か振込番号の両方が合い、ほかの請求と取り違えようのないものだけ、
//   朝の定時（8:10）に自動で入金済みにする。受け取った 6:30 にはしない（保護者に早朝に LINE が届かないように。代表が「この請求ではない」で外す間もできる）。
//   少しでも迷うもの（holdReason）は今までどおり代表が押す。止めるのは「請求書の設定」（settings の bankAuto）。
import { fail, iso, audit, CONTRACTOR } from './util.mjs';
import { isLive } from './accounts.mjs';
import { requireStaff } from './staff.mjs';
import { markPaid } from './billing.mjs';
import { todayJst, addDays } from './schedule.mjs';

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
  const x = await matchBasis(c), on = await bankAutoOn(c.db);
  const out = [];
  for (const k of rows) {
    const hold = k.match === 'exact' ? await holdReason(c, k, x, rows) : '';
    out.push({ ...view(k), auto: on && k.match === 'exact' && !hold, hold });
  }
  return out;
}

// ---- 自動で入金済みにする ----
export async function bankAutoOn(db) { const r = await db.prepare("select value from settings where key = 'bankAuto'").first(); return !r || r.value !== 'off'; }
async function matchBasis(c) {
  const open = (await c.db.prepare("select id, familyId, month, total, confirmedAt from invoices where status in ('confirmed', 'reported')").all()).results;
  const payNos = Object.fromEntries((await c.db.prepare("select payNo, id from families where payNo <> ''").all()).results.map(f => [f.payNo, f.id]));
  return { open, payNos, surnames: await familySurnames(c) };
}
const NEAR_DAYS = 14;
// 金額と名前が合っていても、代表が確かめる理由。'' なら自動で入金済みにしてよい
async function holdReason(c, k, { open, surnames, payNos }, credits) {
  const head = /^(\d{3,6})\s*/.exec(k.payer), byNo = head && payNos[head[1]];
  // 名字は頭からの一致ではなく、空白までの名字がそのまま同じものだけ（「おお」と「おおの」を取り違えない）
  const surname = kanaKey((head ? k.payer.slice(head[0].length) : k.payer).trim().split(/\s+/)[0]);
  const same = v => byNo ? v.familyId === byNo : !!surnames[v.familyId] && surnames[v.familyId].has(surname);
  const mine = open.find(v => v.id === k.invoiceId);
  if (!mine || Number(mine.total) !== Number(k.amount)) return '請求の金額か状態が変わりました';
  if (!same(mine)) return '振込名の名字が、登録とぴったりは合いません';
  // 名字は頭からの一致まで広げて、ほかに当たりうる請求が 1 件でもあれば自動にしない
  const key = kanaKey(head ? k.payer.slice(head[0].length) : k.payer);
  const near = v => byNo ? v.familyId === byNo : [...(surnames[v.familyId] || [])].some(s => key.startsWith(s));
  if (open.some(v => v.id !== mine.id && Number(v.total) === Number(k.amount) && v.month + '-01' <= k.date && near(v))) return '同じ金額で当てはまる請求が、ほかにもあります';
  if (credits.some(o => o.id !== k.id && o.invoiceId === k.invoiceId)) return '同じ請求に、入金の候補が 2 件以上あります';
  if (!mine.confirmedAt || todayJst(Date.parse(mine.confirmedAt)) > k.date) return '請求を確定する前の入金です';
  // 前の月の分を手で記録したあとに、その入金の明細が届いたとき: 同じ金額の次の月の請求に当てない
  const manual = await c.db.prepare(`select 1 from invoices v where v.familyId = ? and v.status = 'paid' and v.total = ? and v.paidOn between ? and ?
    and not exists (select 1 from bankCredits a where a.invoiceId = v.id and a.status = 'applied' and a.amount = v.total) limit 1`).bind(mine.familyId, k.amount, addDays(k.date, -NEAR_DAYS), addDays(k.date, NEAR_DAYS)).first();
  if (manual) return '同じ金額の入金を、手で記録したばかりです（その入金の明細かもしれません）';
  return '';
}

// 朝の定時（index.mjs の runV2Scheduled）。deliver は c.effects に積んだものを控えて送る。1 件ずつ送り、途中で止まっても済んだ分の知らせは残る
export async function autoApplyCredits(c, deliver) {
  if (!(await isLive(c))) return { skipped: 'notLive' };
  if (!(await bankAutoOn(c.db))) return { skipped: 'off' };
  const list = (await openCredits(c)).filter(k => k.auto), done = [], failed = [];
  for (const k of list) {
    const label = `${k.familyName} ${Number(k.month.slice(5))}月分 ${Number(k.amount).toLocaleString('ja-JP')}円（${Number(k.date.slice(5, 7))}/${Number(k.date.slice(8))} ${k.payer}）`;
    try {
      const v = await c.db.prepare('select * from invoices where id = ?').bind(k.invoiceId).first();
      await markPaid(c, v, k.date, '振込');
      await audit(c, 'bankCreditAuto', k.id, { invoiceId: v.id });
      done.push(label + (c.effects.some(e => e.kind === 'line') ? '　保護者に LINE で知らせました' : '　LINE につながっていないので、保護者には何も送っていません'));
    } catch (e) { failed.push(label); console.error('bank auto', String((e && e.message) || e).slice(0, 200)); }
    if (c.effects.length) await deliver();
  }
  if (!done.length && !failed.length) return { applied: 0, failed: 0 };
  const waiting = (await openCredits(c)).length;
  c.effects.push({ kind: 'mail', audience: 'staff', to: 'TEACHER', subject: '[ステップワイズ] ' + (failed.length ? `入金の自動の記録が止まりました（${failed.length}件）` : `入金を確認しました（${done.length}件）`), body: [
    ...(done.length ? ['通帳の入金が請求と合ったので、入金済みにしました。', '', ...done.map(x => '・' + x), ''] : []),
    ...(failed.length ? ['次の入金は、記録の途中で止まりました。請求の画面で確かめてください。', '', ...failed.map(x => '・' + x), ''] : []),
    ...(waiting ? [`ほかに、確かめてほしい入金が ${waiting} 件あります。`, ''] : []),
    '違っていたら、請求の画面で「入金の記録を戻す」を押してください。', 'https://www.stepwise-education.jp/staff/#billing'].join('\n') });
  await deliver();
  return { applied: done.length, failed: failed.length };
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
  // 自動で入金済みにするのを止める・始める（請求書の設定）
  'billing/bank/auto': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (typeof b.on !== 'boolean') fail('badInput', 'on を true か false で指定してください');
    await c.db.prepare("insert into settings (key, value, updatedAt) values ('bankAuto', ?, ?) on conflict(key) do update set value = excluded.value, updatedAt = excluded.updatedAt").bind(b.on ? 'on' : 'off', iso(c.now)).run();
    await audit(c, 'bankAutoSet', 'bankAuto', { on: b.on });
    return { on: b.on };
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
