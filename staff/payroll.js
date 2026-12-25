// スタッフの画面: 給与（7段目。講師は雇用）。#payroll と、設定の「時給と源泉徴収」（#rates）。
// 教室管理者: 月ごとの講師の給与明細（見込み・確定・支払い）、調整。時給と源泉徴収の欄（甲欄・乙欄）は設定の下。講師: 自分の給与明細だけ（印刷・PDF で保存できる）。
import { sheet, rowButton } from '/staff/ui.js?v=20261124-noauto';
let month = '', list = null, open = '', detail = null, rates = null, mine = null, rateOpen = '';
export function leavePayroll() { open = ''; rateOpen = ''; }
export function resetPayroll() { list = null; detail = null; rates = null; mine = null; open = ''; rateOpen = ''; }

const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';
const hm = m => m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + '分' : ''}`;
const md = d => d ? Number(d.slice(5, 7)) + '/' + Number(d.slice(8)) : '';
const thisMonth = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
const shift = (m, n) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const label = m => `${m.slice(0, 4)}年${Number(m.slice(5))}月`;
const STATUS = { confirmed: ['確定・支払い待ち', 'warn'], paid: ['支払い済み', 'ok'] };
// 源泉徴収の欄（'' は業務委託として計算した前の明細）
const taxBasis = s => s.taxColumn === 'kou' ? `甲欄・扶養${s.dependents}人` : s.taxColumn === 'otsu' ? '乙欄' : '';

// 明細の表（画面と印刷で共通）
// 立替・交通費（kind = expense）は賃金でない。総支給額に入れず、源泉徴収のあとに足す（cf/migrations-v2/0040_payroll_expense.sql）
const dayCell = i => i.kind === 'expense' ? '立替' : i.kind === 'adjust' && !i.workDayId ? '調整' : md(i.date);
function statementTable(esc, s) {
  const rows = s.items.map(i => `<tr><td>${dayCell(i)}</td><td>${esc(i.label)}${i.carried ? ' <span class="small muted">前の月の分</span>' : ''}</td><td>${i.minutes ? i.minutes + '分' : ''}</td><td>${i.rate ? yen(i.rate) : ''}</td><td style="text-align:right">${yen(i.amount)}</td></tr>`).join('');
  return `<table class="small" style="width:100%;border-collapse:collapse"><tr><th style="text-align:left">日</th><th style="text-align:left">内容</th><th style="text-align:left">時間</th><th style="text-align:left">時給</th><th style="text-align:right">金額</th></tr>${rows}</table>
    <table class="small" style="width:100%;margin-top:6px"><tr><td>授業 ${hm(s.lessonMinutes)}</td><td style="text-align:right">${yen(s.lessonAmount)}</td></tr>${s.meetingMinutes ? `<tr><td>面談 ${hm(s.meetingMinutes)}</td><td style="text-align:right">${yen(s.meetingAmount)}</td></tr>` : ''}${s.prepMinutes ? `<tr><td>授業の準備・記録 ${hm(s.prepMinutes)}</td><td style="text-align:right">${yen(s.prepAmount)}</td></tr>` : ''}${s.workMinutes ? `<tr><td>勤務実績 ${hm(s.workMinutes)}</td><td style="text-align:right">${yen(s.workAmount)}</td></tr>` : ''}${s.adjustAmount ? `<tr><td>調整</td><td style="text-align:right">${yen(s.adjustAmount)}</td></tr>` : ''}
    <tr><td><strong>総支給額</strong></td><td style="text-align:right"><strong>${yen(s.gross)}</strong></td></tr><tr><td>源泉徴収（所得税${taxBasis(s) ? '・' + taxBasis(s) : ''}）</td><td style="text-align:right">${s.withholding ? '−' + yen(s.withholding) : '0円'}</td></tr>${s.expenseAmount ? `<tr><td>立替・交通費（非課税）</td><td style="text-align:right">＋${yen(s.expenseAmount)}</td></tr>` : ''}<tr><td><strong>差引支給額</strong></td><td style="text-align:right"><strong>${yen(s.net)}</strong></td></tr></table>`;
}
// 給与明細書（印刷用の窓と、書類のひな形の見本で共通）。2026-10-18 本人「給与明細がダサい」→ 一般的な給与明細の形
// （頭・勤怠・支給・控除・差引支給額、そのあとに日ごとの内訳）にし、見た目は請求書（cf/v2/billing-doc.mjs）とそろえる
const DOC_STYLE = `
  @page { size: A4; margin: 15mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #eef0f3; color: #1e2630; font-family: "Hiragino Sans", "Yu Gothic", "YuGothic", system-ui, sans-serif; }
  .bar { position: sticky; top: 0; z-index: 2; display: flex; gap: 8px; align-items: center; padding: 10px 16px; background: #1e2630; color: #fff; font-size: 13px; }
  .bar button { font: inherit; white-space: nowrap; padding: 6px 12px; border: 0; border-radius: 6px; background: #fff; color: #1e2630; cursor: pointer; margin-left: auto; }
  .sheet { width: 210mm; min-height: 297mm; margin: 16px auto; padding: 16mm; background: #fff; box-shadow: 0 2px 12px rgba(0,0,0,.12); font-size: 12.5px; }
  .sample { border: 2px solid #b45309; color: #b45309; padding: 2mm 3mm; margin-bottom: 5mm; font-weight: bold; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; }
  h1 { margin: 0; font-size: 26px; letter-spacing: .3em; }
  .meta { text-align: right; line-height: 1.8; }
  .to { margin-top: 8mm; font-size: 17px; border-bottom: 1px solid #1e2630; display: inline-block; min-width: 85mm; padding-bottom: 1mm; }
  .grid { display: flex; justify-content: space-between; align-items: flex-end; gap: 10mm; margin-top: 6mm; }
  .issuer { line-height: 1.7; flex: none; }
  .issuer > div { white-space: nowrap; }
  .issuer .name { font-size: 15px; font-weight: bold; }
  .total { margin-top: 4mm; display: flex; gap: 6mm; align-items: baseline; padding: 3mm 5mm; border: 2px solid #1e2630; width: 100mm; }
  .total .yen { font-size: 24px; font-weight: bold; }
  h2 { margin: 7mm 0 2mm; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #b9c0c8; padding: 2mm 2.5mm; vertical-align: top; }
  th { background: #f3f5f7; font-weight: 600; text-align: left; }
  .box { table-layout: fixed; }
  .box th { text-align: center; font-size: 11.5px; }
  .box td { text-align: right; white-space: nowrap; font-size: 13.5px; }
  .box .sum { background: #f3f5f7; font-weight: bold; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tfoot td { font-weight: bold; }
  .memo { margin-top: 6mm; line-height: 1.7; }
  @media print { body { background: #fff; } .bar { display: none !important; } .sheet { margin: 0; box-shadow: none; width: auto; min-height: auto; padding: 0; } }
`;
const ymdJa = v => { const d = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${Number(d.slice(0, 4))}年${Number(d.slice(5, 7))}月${Number(d.slice(8))}日` : ''; };
const ISSUER = '<div class="issuer"><div class="name">ステップワイズ個別指導</div><div>代表　麦倉 優輔</div><div>〒343-0002</div><div>埼玉県越谷市袋山1319-9</div><div>電話 080-6259-3025</div><div>mugilives@gmail.com</div></div>';
// 横に並ぶ枠（上が項目、下が値）。値が 0 の任意の欄は出さない
const box = (esc, cols) => `<table class="box"><tr>${cols.map(([k, , , sum]) => `<th${sum ? ' class="sum"' : ''}>${esc(k)}</th>`).join('')}</tr><tr>${cols.map(([, v, , sum]) => `<td${sum ? ' class="sum"' : ''}>${esc(v)}</td>`).join('')}</tr></table>`;
export function statementHtml(esc, s, name, { sample = false } = {}) {
  const yenS = n => yen(n), opt = (k, v, show) => show ? [[k, v]] : [];
  const days = new Set(s.items.filter(i => i.date && (i.kind === 'lesson' || i.kind === 'meeting' || i.workDayId)).map(i => i.date)).size;
  const kintai = [['勤務日数', days + '日'], ['授業', hm(s.lessonMinutes || 0)], ...opt('面談', hm(s.meetingMinutes || 0), s.meetingMinutes), ['授業の準備・記録', hm(s.prepMinutes || 0)], ...opt('その他の勤務', hm(s.workMinutes || 0), s.workMinutes)];
  const shikyu = [['授業', yenS(s.lessonAmount)], ...opt('面談', yenS(s.meetingAmount), s.meetingMinutes), ['授業の準備・記録', yenS(s.prepAmount)], ...opt('その他の勤務', yenS(s.workAmount), s.workMinutes), ...opt('調整', yenS(s.adjustAmount), s.adjustAmount), ['総支給額', yenS(s.gross), '', true]];
  const kojo = [[`所得税${taxBasis(s) ? '（' + taxBasis(s) + '）' : ''}`, yenS(s.withholding)], ['住民税', '0円'], ['雇用保険', '0円'], ['控除計', yenS(s.withholding), '', true]];
  const expenses = s.items.filter(i => i.kind === 'expense');
  const rows = s.items.filter(i => i.kind !== 'expense').map(i => `<tr><td>${esc(dayCell(i))}</td><td>${esc(i.label)}${i.carried ? ' <span style="color:#556;font-size:11px">前の月の分</span>' : ''}</td><td class="num">${i.minutes ? esc(hm(i.minutes)) : ''}</td><td class="num rate">${i.rate ? esc(yen(i.rate)) : ''}</td><td class="num">${esc(yen(i.amount))}</td></tr>`).join('');
  const paid = !!s.paidOn, payDay = ymdJa(s.paidOn || s.payOn);
  const body = `${sample ? '<div class="sample">見本・架空の講師です。実際の明細ではありません。</div>' : ''}
  <div class="head"><h1>給与明細書</h1><div class="meta">${esc(label(s.month))}分<br>支給日 ${esc(payDay)}${paid ? '' : '（予定）'}<br>確定日 ${esc(ymdJa(s.confirmedAt))}</div></div>
  <div class="to">${esc(name)}　様</div>
  <div class="grid"><div><p style="margin:2mm 0 0">${esc(label(s.month))}分の給与を、下記のとおり${paid ? '支給しました' : '支給します'}。</p>
    <div class="total"><span>差引支給額</span><span class="yen">${esc(yen(s.net))}</span></div></div>${ISSUER}</div>
  <h2>勤怠</h2>${box(esc, kintai)}
  <h2>支給</h2>${box(esc, shikyu)}
  <h2>控除</h2>${box(esc, kojo)}
  ${expenses.length ? `<h2>立替・交通費（非課税）</h2>${box(esc, [...expenses.map(i => [i.label, yen(i.amount)]), ['計', yen(s.expenseAmount || 0), '', true]])}` : ''}
  <h2>内訳</h2>
  <table class="detail"><thead><tr><th style="width:11%">日付</th><th>内容</th><th class="num" style="width:13%">時間</th><th class="num rate" style="width:12%">時給</th><th class="num" style="width:14%">金額</th></tr></thead>
  <tbody>${rows}</tbody><tfoot><tr><td colspan="3" class="num">総支給額</td><td class="rate"></td><td class="num">${esc(yen(s.gross))}</td></tr></tfoot></table>
  <div class="memo"><h2 style="margin:0 0 1mm">備考</h2>月末締め・翌月25日払い（金融機関の休業日は前営業日）。${s.taxColumn === 'kou' || s.taxColumn === 'otsu' ? `所得税は源泉徴収税額表の${s.taxColumn === 'otsu' ? '乙欄' : '甲欄'}で計算しています。` : ''}<br><span style="color:#556;font-size:11px">この明細は、講師の画面の「給与明細」からいつでも開けます。</span></div>`;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=860"><meta name="robots" content="noindex"><title>給与明細書 ${esc(label(s.month))}分 ${esc(name)}</title><style>${DOC_STYLE}</style></head>
<body><div class="bar"><span>給与明細書（${esc(label(s.month))}分）</span><button onclick="window.print()">印刷・PDF</button></div><div class="sheet">${body}</div></body></html>`;
}
// 印刷用の窓に明細書を出す（上の帯のボタンか Ctrl+P で印刷・PDF 保存）
export function printStatement(esc, s, name) {
  const w = window.open('', '_blank'); if (!w) return false;
  w.document.write(statementHtml(esc, s, name));
  w.document.close();
  return true;
}
// 書類のひな形の見本: 架空の講師の 11月分（授業 4 回と、その前後の準備・記録、甲欄・扶養0人）
export function sampleStatementHtml(esc) {
  const dates = [['2026-11-04', '英語', '見本 太郎'], ['2026-11-11', '英語', '見本 太郎'], ['2026-11-18', '数学', '見本 次郎'], ['2026-11-25', '数学', '見本 次郎']];
  const items = dates.flatMap(([date, subject, student]) => [
    { kind: 'lesson', date, minutes: 90, label: `${subject}（${student}さん）`, rate: 2000, amount: 3000 },
    { kind: 'prep', date, minutes: 10, label: '授業の準備・記録（授業の前後5分）', rate: 2000, amount: 333 },
  ]);
  const s = { month: '2026-11', items, lessonMinutes: 360, lessonAmount: 12000, prepMinutes: 40, prepAmount: 1332, gross: 13332, withholding: 0, net: 13332, taxColumn: 'kou', dependents: 0, confirmedAt: '2026-12-03T00:10:00.000Z', payOn: '2026-12-25' };
  return statementHtml(esc, s, '見本 講師', { sample: true });
}

export function payrollPage(ctx, me) {
  const { esc } = ctx;
  if (!ctx.isOwner) return minePage(ctx, me);
  if (!month) month = shift(thisMonth(), -1);
  if (!list || list.month !== month) { const want = month; list = { month: want, loading: true }; detail = null; ctx.call('payroll/month', { month: want }).then(r => { if (month !== want) return; list = r.ok ? r : { month: want, staff: [] }; if (!r.ok && !ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); ctx.render(); }); }
  let h = `<div class="mpick"><button class="icon" data-action="pr-month" data-d="-1" aria-label="前の月">‹</button><strong>${label(month)}</strong><button class="icon" data-action="pr-month" data-d="1" aria-label="次の月">›</button></div>${ctx.notice()}`;
  if (list.loading) return h + '<p class="muted">読み込んでいます…</p>';
  h += `<p class="small muted">支払予定日 ${esc(list.payOn)}</p>`;
  if (list.unassigned) h += `<p class="notice">担当の講師がいない実施済みの授業が ${list.unassigned}件あります（だれの給与にも入りません）。「予定」で担当を決めてください。</p>`;
  const status = s => s.payroll ? STATUS[s.payroll.status] : s.preview.issues.length ? [`確かめること ${s.preview.issues.length}件`, 'danger'] : ['確定前', 'gray'];
  h += list.staff.length ? '<div class="group">' + list.staff.map(s => {
    const p = s.payroll, v = s.preview, st = status(s);
    return `<button type="button" class="irow" data-action="pr-open" data-id="${esc(s.staffId)}"><span class="b"><b>${esc(s.name)}</b><small><span class="tag ${st[1]}">${st[0]}</span> 授業 ${hm((p || v).lessonMinutes)}${(p || v).workMinutes ? '・勤務実績 ' + hm((p || v).workMinutes) : ''}${(p || v).meetingMinutes ? '・面談 ' + hm((p || v).meetingMinutes) : ''}${(p || v).prepMinutes ? '・準備・記録 ' + hm((p || v).prepMinutes) : ''}${p && v && v.issues.length ? `・確かめること ${v.issues.length}件` : ''}</small></span><span class="amt">${yen(p ? p.net : v.net)}</span><span class="go">›</span></button>`;
  }).join('') + '</div>' : '<p class="muted small">この月の勤務はありません。</p>';
  const s = open && list.staff.find(x => x.staffId === open);
  if (s) {
    const st = status(s);
    h += sheet(esc, `${s.name}（${label(month)}）`, `<p style="margin-top:0"><span class="tag ${st[1]}">${st[0]}</span></p>${detailPart(ctx, s.name)}`, 'pr-close', { wide: true });
  }
  h += '<p class="small" style="margin-top:16px"><a href="#rates">時給と源泉徴収</a></p>';
  return h;
}
// 振込（確定・支払い待ちの明細）: 振込額と振込先を、振込アプリにそのまま写せるように 1 項目ずつ（2026-11-23 本人「振込先が分からない」）
const ACCOUNT_TYPE = { ordinary: '普通', current: '当座' };
function payeePart(esc, p, a) {
  if (!a) return `<p class="notice small">振込先が確認済みではありません。<a href="#bank=${esc(p.staffId)}">給与の振込先</a>で確認してください。</p>`;
  const row = (k, v, copy = v) => `<tr><td class="muted">${k}</td><td><span style="user-select:all">${esc(v)}</span></td><td style="text-align:right"><button type="button" class="small" data-action="pr-copy" data-v="${esc(copy)}">コピー</button></td></tr>`;
  return `<h3 style="margin-bottom:0">振込</h3><table class="small" style="width:100%">${row('振込額', yen(p.net), String(p.net))}${row('銀行', a.bankName + (a.bankCode ? `（${a.bankCode}）` : ''), a.bankName)}${row('支店', a.branchName + (a.branchCode ? `（${a.branchCode}）` : ''), a.branchName)}${row('種別', ACCOUNT_TYPE[a.accountType] || a.accountType)}${row('口座番号', a.accountNumber)}${row('名義', a.holderKana)}</table>${a.newer ? `<p class="small muted">新しい振込先の確認待ちがあります（<a href="#bank=${esc(p.staffId)}">給与の振込先</a>）。</p>` : ''}`;
}
function detailPart(ctx, name) {
  const { esc } = ctx;
  if (!detail || detail.staffId !== open || detail.month !== month) {
    const sid = open, m = month; detail = { staffId: sid, month: m, loading: true };
    ctx.call('payroll/staff', { staffId: sid, month: m }).then(r => { if (open !== sid) return; detail = r.ok ? { staffId: sid, month: m, ...r } : { staffId: sid, month: m, error: r.error.message }; ctx.render(); });
  }
  if (detail.loading) return '<p class="muted">読み込んでいます…</p>';
  if (detail.error) return `<p class="notice error">${esc(detail.error)}</p>`;
  if (detail.payroll) {
    const p = detail.payroll;
    let h = `<div class="stack">${statementTable(esc, p)}<div class="small muted">確定 ${esc(p.confirmedAt.slice(0, 10))}・${p.paidOn ? '支払い ' + esc(p.paidOn) : '支払予定 ' + esc(p.payOn)}</div><div class="row"><button data-action="pr-print"${ctx.dis()}>印刷・PDF で保存</button></div>`;
    if (p.status !== 'paid') h += payeePart(esc, p, detail.payee);
    if (p.status === 'paid') h += `<form class="row" data-form="pr-unpaid" data-id="${esc(p.id)}" data-version="${p.version}"><button${ctx.dis()}>支払いの記録を戻す</button></form>`;
    else h += `<form class="row" data-form="pr-paid" data-id="${esc(p.id)}" data-version="${p.version}"><label>支払った日<input type="date" name="paidOn" required></label><button class="primary"${ctx.dis()}>支払いを記録</button></form>
      <form class="row" data-form="pr-void" data-id="${esc(p.id)}" data-version="${p.version}"><input name="reason" maxlength="300" placeholder="取り消す理由（例: 時給の入力の誤り）" style="flex:1" required><button class="danger"${ctx.dis()}>取り消して直す</button></form>`;
    return h + '</div>';
  }
  const v = detail.preview, ended = month < thisMonth();
  let h = `<div class="stack">${statementTable(esc, v)}`;
  if (v.issues.length) h += `<ul class="small">${v.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`;
  h += '<h3 style="margin-bottom:0">調整・立替</h3><div class="small muted">時間で働いた分は勤務実績で入れます。立替・交通費は源泉徴収の外です。</div>' + detail.adjusts.map(a => `<div class="row small">${a.kind === 'expense' ? '立替' : '調整'} ${esc(a.label)} ${yen(a.amount)} <button data-action="pr-adj-del" data-id="${esc(a.id)}"${ctx.dis()}>外す</button></div>`).join('')
    + `<form class="row" data-form="pr-adj"><select name="kind" aria-label="種類" style="width:auto"><option value="expense">立替・交通費</option><option value="wage">賃金の調整</option></select><input name="label" maxlength="60" placeholder="内容（例: 教材のコピー代）" style="flex:2" required><input type="number" name="amount" placeholder="金額" style="width:8em" required><button${ctx.dis()}>足す</button></form>`;
  if (v.canConfirm && ended) h += `<p><button class="primary" data-action="pr-confirm" data-net="${v.net}"${ctx.dis()}>この内容で確定する（差引 ${yen(v.net)}）</button></p><p class="small muted">確定すると講師に明細のお知らせが届きます。届け先：メール${detail.notifyLine ? 'と' + ctx.esc(detail.notifyLine) : ''}</p>`;
  else if (!ended) h += '<p class="small muted">月が終わってから確定できます。</p>';
  return h + '</div>';
}
// 設定の「時給と源泉徴収」（#rates）。講師ごとの行を押すと、下から時給の履歴・新しい時給・源泉徴収
export function ratesPage(ctx) {
  const { esc } = ctx;
  if (!rates) { rates = { loading: true }; ctx.call('payroll/rates/list').then(r => { rates = r.ok ? r : { staff: [] }; if (!r.ok && !ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); ctx.render(); }); }
  let h = ctx.notice();
  if (rates.loading) return h + '<p class="muted">読み込んでいます…</p>';
  if (!rates.staff.length) return h + '<p class="small muted" style="margin-top:14px">講師がいません。<a href="#employment">雇用・勤務</a>で下書き登録してください。</p>';
  h += '<div class="group" style="margin-top:12px">' + rates.staff.map(s => {
    const now = s.rates[0];
    return rowButton(esc, 'rt-open', { staff: s.id }, `${esc(s.name)}${s.status === 'stopped' ? ' <span class="tag gray">停止</span>' : ''}${now ? '' : ' <span class="tag danger">時給なし</span>'}`,
      [now ? `授業 ${yen(now.lessonHourly)}・面談 ${now.meetingConfigured?yen(now.meetingHourly):"未設定"}（${label(now.startsOn)}から）` : '', taxBasis(s)].filter(Boolean).join('・'));
  }).join('') + '</div>';
  const s = rateOpen && rates.staff.find(x => x.id === rateOpen);
  if (s) {
    const now = s.rates[0];
    const body = (s.rates.length ? '<div class="small">' + s.rates.map(r => `${label(r.startsOn)}から 授業 ${yen(r.lessonHourly)}・面談 ${r.meetingConfigured?yen(r.meetingHourly):"未設定"}`).join('<br>') + '</div>' : '<p class="small muted">時給が決まっていません。</p>')
      + `<h3>時給を決める</h3><form class="stack" data-form="pr-rate" data-staff="${esc(s.id)}"><label>いつから<input type="month" name="startsOn" required value="${esc(thisMonth())}"></label>
      <div class="row"><label style="flex:1">授業の時給（円）<input type="number" name="lessonHourly" min="0" max="20000" required value="${now ? now.lessonHourly : ''}"></label><label style="flex:1">面談の時給（円）<input type="number" name="meetingHourly" min="0" max="20000" placeholder="担当させない間は空欄" value="${now?.meetingConfigured ? now.meetingHourly : ''}"></label></div>
      <button class="primary"${ctx.dis()}>この時給にする</button></form>
      <h3>源泉徴収の欄</h3><form class="stack" data-form="pr-tax" data-staff="${esc(s.id)}" data-version="${s.version}">
      <label class="small" style="display:flex;gap:6px;align-items:center"><input type="radio" name="taxColumn" value="kou"${s.taxColumn === 'kou' ? ' checked' : ''} style="width:auto"> 甲欄（扶養控除等申告書を出している）</label>
      <label class="small" style="display:flex;gap:6px;align-items:center"><input type="radio" name="taxColumn" value="otsu"${s.taxColumn === 'otsu' ? ' checked' : ''} style="width:auto"> 乙欄（出していない。ほかの勤め先に出している）</label>
      <label>扶養親族等の数（甲欄のとき）<select name="dependents">${[0, 1, 2, 3, 4, 5, 6, 7].map(n => `<option value="${n}"${s.dependents === n ? ' selected' : ''}>${n}人</option>`).join('')}</select></label>
      <button class="primary"${ctx.dis()}>この欄にする</button></form>`;
    h += sheet(esc, s.name + ' さんの時給', body, 'rt-close');
  }
  return h;
}

// 講師: 自分の給与明細
function minePage(ctx, me) {
  const { esc } = ctx;
  if (!mine) { mine = { loading: true }; ctx.call('payroll/mine').then(r => { mine = r.ok ? r : { statements: [] }; if (!r.ok && !ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); ctx.render(); }); }
  let h = `<p class="small muted" style="margin-top:12px">月末締め・翌月25日払い</p>${ctx.notice()}`;
  if (mine.loading) return h + '<p class="muted">読み込んでいます…</p>';
  if (mine.owner) return h + '<p class="muted">代表のアカウントには給与明細はありません。</p>';
  if (mine.current && mine.current.items) h += `<p class="notice small">${label(mine.current.month)}の見込み: 授業 ${hm(mine.current.lessonMinutes)}${mine.current.workMinutes ? '・勤務実績 ' + hm(mine.current.workMinutes) : ''}${mine.current.meetingMinutes ? '・面談 ' + hm(mine.current.meetingMinutes) : ''}${mine.current.prepMinutes ? '・準備・記録 ' + hm(mine.current.prepMinutes) : ''}・総支給 ${yen(mine.current.gross)}</p>`;
  h += mine.statements.length ? mine.statements.map((s, i) => `<details class="sheet"${i === 0 ? ' open' : ''}><summary><strong>${label(s.month)}分</strong> 差引 ${yen(s.net)} <span class="tag ${STATUS[s.status][1]}">${STATUS[s.status][0]}</span></summary>${statementTable(esc, s)}
    <div class="small muted">お支払い ${esc(s.paidOn || s.payOn)}</div><p><button data-action="pr-print-mine" data-i="${i}">印刷・PDF で保存</button></p></details>`).join('') : '<p class="muted">まだ確定した明細はありません。</p>';
  return h;
}

// ---------- 操作 ----------
export async function payrollSubmit(ctx, kind, el) {
  const v = Object.fromEntries(new FormData(el).entries()), id = el.dataset.id, version = Number(el.dataset.version);
  let r, msg;
  if (kind === 'pr-rate') { r = await ctx.call('payroll/rates/save', { staffId: el.dataset.staff, startsOn: v.startsOn, lessonHourly: Number(v.lessonHourly), meetingHourly: v.meetingHourly===''?null:Number(v.meetingHourly) }); msg = '時給を保存しました'; if (r.ok) { rates = null; list = null; detail = null; rateOpen = ''; } }
  else if (kind === 'pr-tax') { r = await ctx.call('payroll/withholding', { staffId: el.dataset.staff, version, taxColumn: v.taxColumn, dependents: v.taxColumn === 'kou' ? Number(v.dependents) : 0 }); msg = '源泉徴収の欄を保存しました'; if (r.ok) { rates = null; detail = null; list = null; } }
  else if (kind === 'pr-adj') { r = await ctx.call('payroll/adjust/add', { staffId: open, month, kind: v.kind, label: v.label, amount: Number(v.amount) }); msg = v.kind === 'expense' ? '立替・交通費を足しました' : '調整を足しました'; if (r.ok) { detail = null; list = null; } }
  else if (kind === 'pr-paid') { r = await ctx.call('payroll/paid', { id, version, paidOn: v.paidOn }); msg = '支払いを記録しました'; if (r.ok) { detail = null; list = null; } }
  else if (kind === 'pr-unpaid') { if (!confirm('支払いの記録を戻しますか？')) return true; r = await ctx.call('payroll/paid', { id, version, undo: true }); msg = '支払いの記録を戻しました'; if (r.ok) { detail = null; list = null; } }
  else if (kind === 'pr-void') { if (!confirm('この明細を取り消しますか？ 授業・面談・調整は確定の前に戻ります。取り消した明細は記録に残ります。')) return true; r = await ctx.call('payroll/void', { id, version, reason: v.reason }); msg = '取り消しました。直してから確定し直してください'; if (r.ok) { detail = null; list = null; } }
  else return false;
  if (r.ok) ctx.say(msg, 'ok'); else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
export async function payrollClick(ctx, a, b) {
  let r, msg;
  if (a === 'pr-month') { month = shift(month, Number(b.dataset.d)); open = ''; return true; }
  if (a === 'rt-open') { rateOpen = b.dataset.staff; return true; }
  if (a === 'rt-close') { rateOpen = ''; return true; }
  if (a === 'pr-open') { open = b.dataset.id; detail = null; ctx.say(''); return true; }
  if (a === 'pr-close') { open = ''; detail = null; return true; }
  if (a === 'pr-copy') { // 振込先の 1 項目をコピー。クリップボードが使えないときは古い方法で
    let ok = false;
    try { await navigator.clipboard.writeText(b.dataset.v); ok = true; } catch {
      const t = document.createElement('textarea'); t.value = b.dataset.v; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select();
      try { ok = document.execCommand('copy'); } catch {} t.remove();
    }
    ctx.say(ok ? 'コピーしました' : 'コピーできませんでした。選んでコピーしてください', ok ? 'ok' : 'error'); return true;
  }
  if (a === 'pr-print' || a === 'pr-print-mine') return false; // app.js で（新しい窓を先に開くため）
  if (a === 'pr-confirm') {
    const line = detail && detail.notifyLine;
    if (!confirm(`この内容で確定しますか？ 講師に明細のお知らせのメールが届きます。${line ? `\n${line}にも同じお知らせが届きます。` : ''}`)) return true;
    r = await ctx.call('payroll/confirm', { staffId: open, month, expectedNet: Number(b.dataset.net) }); msg = '確定しました'; if (r.ok) { detail = null; list = null; }
  } else if (a === 'pr-adj-del') { r = await ctx.call('payroll/adjust/delete', { id: b.dataset.id }); msg = '外しました'; if (r.ok) { detail = null; list = null; } }
  else return false;
  if (r.ok) ctx.say(msg, 'ok'); else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
// 印刷（クリックのその場で窓を開く）
export function payrollPrint(ctx, a, b, me) {
  if (a === 'pr-print' && detail && detail.payroll) { const row = list.staff.find(s => s.staffId === open); return printStatement(ctx.esc, detail.payroll, row ? row.name : ''); }
  if (a === 'pr-print-mine' && mine && mine.statements) return printStatement(ctx.esc, mine.statements[Number(b.dataset.i)], me.name);
  return false;
}
