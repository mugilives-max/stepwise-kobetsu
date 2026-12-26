import { agreementDocumentButtons } from '/assets/v2/agreement-document.js?v=20261027-r15';
// スタッフの画面: 受講計画書（#plans）と請求（#billing、キャンセル料を含む）。5段目。教室管理者だけ。種類は「通常」と特別単価合意書の名称（設定の「授業の種類と標準料金」は 2026-10-26 になくした）
// 受講計画書は月ごとに生徒の行を並べる。請求は月ごとに家族の行を並べ、開くと内訳。
import { sheet, rowButton } from '/staff/ui.js?v=20261124-noauto';
import { partText } from '/assets/v2/cancel-rate.js?v=20261028-r16b';
import { formOf, partsOf, planSets, subjectGroups, planTotals, formsText, amountText, periodText, planPreviewHtml, STATUS_LABEL } from '/assets/v2/plan-view.js?v=20261107-plantbl';
// 下から出る画面: lineOpen（受講計画書の行）・editing（直す）・consentFor（承諾を記録）・addFor（足す）・openFamily（請求の内訳）・feeOpen（キャンセル料）
let plans = null, planMonth = '', editing = '', consentFor = '', addFor = '', lineOpen = '', feeOpen = '', studentOpen = '';
const unpicked = new Set(); // お知らせから外した下書き（チェックを外したもの）
export function billingPick(id, on) { if (on) unpicked.delete(id); else unpicked.add(id); }
const viaFor = async (ctx, q) => { const r = await ctx.call('admin/line/via', q); return r.ok && r.notifyVia ? r.notifyVia : 'メール'; }; // お知らせの届け先（LINE でつながっていれば LINE（名前）。docs/LINE.md）
const copyVia = v => v === 'メール' ? 'メール' : v + 'とメールの両方'; // 承諾の控えは LINE とメールの両方
let bill = null, billMonth = '', openFamily = '', detail = null, fees = null, billSettings = null, bank = null;
let historyRows = null;
let previewKey = ''; // 受講計画書全体のプレビュー（生徒 × 期間 × 状態のまとまり）。開くだけで何も保存・送信しない
export function leaveBilling() { bank = null; historyRows = null; studentOpen = ''; lineOpen = editing = consentFor = addFor = openFamily = feeOpen = previewKey = ''; }
export function resetBilling() { sendPreview = null; historyRows = null; studentOpen = ''; lineOpen = feeOpen = previewKey = ''; plans = null; bill = null; bank = null; detail = null; fees = null; editing = ''; consentFor = ''; addFor = ''; openFamily = ''; }

const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const thisMonth = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
const shift = (m, n) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };
const monthEnd = m => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };
const monthLabel = m => `${m.slice(0, 4)}年${Number(m.slice(5))}月`;
const LINE_STATUS = { draft: ['下書き', 'gray'], proposed: ['承認待ち', 'warn'], approved: ['承認', 'ok'], declined: ['見送り', 'gray'] };
const INV_STATUS = { confirmed: ['お支払い待ち', 'warn'], reported: ['振込の連絡あり', 'warn'], paid: ['入金済み', 'ok'], void: ['取消', 'gray'] };
const FEE_TYPE = { late: '開始前の連絡', noshow: '開始後・連絡なし' };
const monthPicker = (m, action) => `<div class="mpick"><button class="icon" data-action="${action}" data-d="-1" aria-label="前の月">‹</button><strong>${monthLabel(m)}</strong><button class="icon" data-action="${action}" data-d="1" aria-label="次の月">›</button></div>`;

// ---------- 受講計画書 ----------
function needPlans(ctx) {
  if (!planMonth) planMonth = shift(thisMonth(), new Date(Date.now() + 9 * 3600e3).getUTCDate() >= 15 ? 1 : 0);
  if (!plans || plans.month !== planMonth) {
    const want = planMonth; plans = { month: want, loading: true };
    ctx.call('billing/plans/list', { month: want }).then(r => { if (planMonth !== want) return; plans = r.ok ? r : { month: want, students: [], kinds: [] }; if (!r.ok && !ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); ctx.render(); });
  }
}
// 受講計画書（#plans）。2026-10-26 本人「これは誰が見るんですか？代表ですよね。代表はこの画面で何をしたいんですか？」→「その形で作り直して」:
// 代表が月末（と月の途中）に、その月の受講計画書を全員分そろえて承認をもらい切るための画面。やることが残っている順に、
// 受講計画書のない授業 → まだ作っていない → 下書き（お知らせ前）→ 承認待ち → 承認済み。1人1行（科目と回数・合計）、押すとその生徒の受講計画書
const planDone = s => s.lines.length > 0 && s.lines.every(l => l.status === 'approved' || l.status === 'declined');
const base90Of = s => Number(s.baseFee90 || 0) || Number(s.baseRate30 || 0) * 3;
// 計画している回数（承認済みは承認した回数、見送りは 0）。同日 本人「どれくらいの授業回数を計画しているのかを確認する」も大事な目的
const countOf = l => l.status === 'declined' ? 0 : l.status === 'approved' ? Number(l.approvedCount) : Number(l.count);
const countSum = lines => lines.reduce((n, l) => n + (countOf(l) || 0), 0);
function summaryText(lines) {
  const by = new Map();
  for (const l of lines) { const k = l.subject + (l.kind && l.kind !== '通常' ? `（${l.kind}）` : ''); by.set(k, (by.get(k) || 0) + countOf(l)); }
  return [...by].map(([k, n]) => `${k} ${n}回`).join('・');
}
// 使った回数（実施済み・決定・調整中）と、あと何回。棒は 実施済み → 決定 → 調整中 → まだ日程のない分
function usage(lines) {
  const planned = countSum(lines), done = lines.reduce((n, l) => n + (l.done || 0), 0), fixed = lines.reduce((n, l) => n + Math.max(0, (l.assigned || 0) - (l.done || 0)), 0), tent = lines.reduce((n, l) => n + (l.tentative || 0), 0);
  return { planned, done, fixed, tent, left: Math.max(0, planned - done), open: Math.max(0, planned - done - fixed - tent) };
}
function progressHtml(u) {
  const pct = n => u.planned ? Math.min(100, n / u.planned * 100).toFixed(1) + '%' : '0%';
  return `<span class="pl-prog" aria-label="計画 ${u.planned}回のうち 実施 ${u.done}回・決定 ${u.fixed}回・調整中 ${u.tent}回"><span class="bar"><i class="d" style="width:${pct(u.done)}"></i><i class="f" style="width:${pct(u.fixed)}"></i><i class="t" style="width:${pct(u.tent)}"></i></span>
    <span class="lbl"><b>あと ${u.left}回</b><small>実施 ${u.done} / ${u.planned}${u.fixed ? `・決定 ${u.fixed}` : ''}${u.tent ? `・調整中 ${u.tent}` : ''}${u.open ? `・日程なし ${u.open}` : ''}</small></span></span>`;
}
function studentRow(ctx, s, lines, extra = '', { progress = false } = {}) {
  const { esc } = ctx, t = planTotals(lines);
  if (progress && lines.length) return `<button type="button" class="pl-stu-row has-prog" data-action="pl-student" data-id="${esc(s.id)}"><span class="pl-who"><strong>${esc(s.name)}</strong>${extra}<span class="pl-what">${esc(summaryText(lines))}</span></span>${progressHtml(usage(lines))}<span class="pl-amt">${esc(amountText(t))}</span><span class="go" aria-hidden="true">›</span></button>`;
  return `<button type="button" class="pl-stu-row" data-action="pl-student" data-id="${esc(s.id)}"><strong>${esc(s.name)}</strong>${extra}<span class="pl-what">${esc(summaryText(lines))}</span>${lines.length ? `<span class="pl-cnt">計 ${countSum(lines)}回</span><span class="pl-amt">${esc(amountText(t))}</span>` : ''}<span class="go" aria-hidden="true">›</span></button>`;
}
const section = (title, action, body) => `<section class="pl-sec"><div class="pl-sec-head"><h2>${title}</h2>${action || ''}</div>${body}</section>`;
export function plansPage(ctx) {
  const { esc } = ctx;
  needPlans(ctx);
  let h = `${monthPicker(planMonth, 'pl-month')}${ctx.notice()}`;
  if (plans.loading) return h + '<p class="muted">読み込んでいます…</p>';
  const st = plans.students, target = st.filter(s => s.status !== 'paused' && base90Of(s));
  // 月の見通し: 計画している授業の回数（状態ごと）と、承認がそろった人数
  const lines = st.flatMap(s => s.lines), by = status => countSum(lines.filter(l => l.status === status));
  const parts = [['承認済み', by('approved')], ['承認待ち', by('proposed')], ['下書き', by('draft')]].filter(([, n]) => n).map(([t, n]) => `${t} ${n}回`).join('・');
  const used = usage(lines.filter(l => l.status === 'approved'));
  h += `<div class="pl-progress"><div><span>授業</span><b>${countSum(lines)}</b>回${parts ? `<small>${parts}</small>` : ''}</div>${used.planned ? `<div><span>承認済みのうち あと</span><b>${used.left}</b>回<small>実施 ${used.done} / ${used.planned}</small></div>` : ''}<div><span>承認済み</span><b>${target.filter(planDone).length}</b>人 / ${target.length}人</div></div>`;
  // 1. 受講計画書のない授業（このままでは請求できない）
  const unplanned = st.filter(s => s.unplanned);
  if (unplanned.length) h += section('受講計画書のない授業', '', `<div class="pl-rows">${unplanned.map(s => studentRow(ctx, s, [], `<span class="tag danger">${s.unplanned}件</span>`)).join('')}</div>`);
  // 2. まだ作っていない（休会は除く）。個別受講条件書がない生徒は作れない
  const none = st.filter(s => !s.lines.length && s.status !== 'paused');
  if (none.length) h += section(`まだ作っていない（${none.length}人）`, `<button class="small-btn" data-action="pl-copy"${ctx.dis()}>先月と同じ内容で作る</button>`,
    `<div class="pl-rows">${none.map(s => `<div class="pl-stu-row pl-none"><strong>${esc(s.name)}</strong>${base90Of(s) ? '' : '<span class="tag warn">個別受講条件書なし</span>'}<span class="grow"></span>${base90Of(s) ? `<button class="small-btn" data-action="pl-add" data-id="${esc(s.id)}"${ctx.dis()}>作る</button>` : ''}</div>`).join('')}</div>`);
  // 3. 下書き・4. 承認待ち: 家族ごと（お知らせ・お願いは家族に 1 通）
  const byFamily = status => {
    const fams = new Map();
    for (const s of st) { const ls = s.lines.filter(l => l.status === status); if (!ls.length) continue; if (!fams.has(s.familyId)) fams.set(s.familyId, { label: s.familyLabel, rows: [] }); fams.get(s.familyId).rows.push([s, ls]); }
    return [...fams.entries()];
  };
  // 下書き・承認待ちは契約者ごとに 1 行。押すと契約者ごとのページ（中身・届け先・届く文を見てから送る。2026-11-30 本人「お知らせに向かうためのそれぞれのページが存在しないこと自体が問題」）
  const famRow = (fid, f, extra = '') => { const all = f.rows.flatMap(([, ls]) => ls), t = planTotals(all);
    return `<button type="button" class="pl-stu-row" data-action="pl-fam" data-id="${esc(fid)}"><strong>${esc(f.label)}</strong>${extra}<span class="pl-what">${esc(f.rows.map(([s]) => s.name).join('・'))}</span><span class="pl-cnt">計 ${countSum(all)}回</span><span class="pl-amt">${esc(amountText(t))}</span><span class="go" aria-hidden="true">›</span></button>`; };
  const drafts = byFamily('draft');
  if (drafts.length) h += section(`下書き・お知らせ前（${drafts.length}契約者）`, '', `<div class="pl-rows">${drafts.map(([fid, f]) => famRow(fid, f)).join('')}</div>`);
  const asks = byFamily('proposed');
  if (asks.length) h += section(`承認待ち（${asks.length}契約者）`, '', `<div class="pl-rows">${asks.map(([fid, f]) => famRow(fid, f, f.rows.some(([, ls]) => ls.some(l => l.familyAck === 'inquiry')) ? '<span class="tag danger">問い合わせ</span>' : '')).join('')}</div>`);
  // 5. 承認済み（何もしなくてよい）・休会
  const done = st.filter(s => s.lines.some(l => l.status === 'approved' || l.status === 'declined'));
  const paused = st.filter(s => !s.lines.length && s.status === 'paused');
  if (done.length || paused.length) h += section(`承認済み（${done.length}人）`, '', `<div class="pl-rows">${done.map(s => studentRow(ctx, s, s.lines.filter(l => l.status === 'approved' || l.status === 'declined'), '', { progress: true })).join('')}${paused.map(s => `<div class="pl-stu-row pl-none"><strong>${esc(s.name)}</strong><span class="tag gray">休会</span></div>`).join('')}</div>`);
  if (!st.length) h += '<p class="muted">在籍の生徒がいません。</p>';
  h += planSheet(ctx);
  return h;
}
// 契約者ごとの受講計画書のページ（#plans/family=<ID>）: 生徒ごとの表・届け先・届く文、いちばん下に「お知らせする」。承認待ちなら「承認のお願いを送る」
let sendPreview = null; // { key, via, subject, text }
export function planFamilyPage(ctx, fid) {
  const { esc } = ctx;
  needPlans(ctx);
  let h = `${monthPicker(planMonth, 'pl-month')}${ctx.notice()}`;
  if (plans.loading) return h + '<p class="muted">読み込んでいます…</p>';
  const st = plans.students.filter(s => s.familyId === fid);
  if (!st.length) return h + '<p class="muted">この月の受講計画書はありません。</p><p><a href="#plans">受講計画書の一覧へ</a></p>';
  h += `<h2 class="pl-fam-title">${esc(st[0].familyLabel)}</h2>`;
  for (const s of st) h += `<section class="pl-sec"><div class="pl-sec-head"><h3>${esc(s.name)}</h3>${base90Of(s) ? `<button class="small-btn" data-action="pl-add" data-id="${esc(s.id)}"${ctx.dis()}>＋ 足す</button>` : ''}</div>`
    + (s.lines.length ? planSets(s.lines).map(set => planSetBlock(ctx, s, set)).join('') : '<p class="muted small">この月の受講計画書はまだありません。</p>') + '</section>';
  // 下書き：届け先と届く文を見てから送る
  const drafts = st.flatMap(s => s.lines.filter(l => l.status === 'draft')), picked = drafts.filter(l => !unpicked.has(l.id));
  if (drafts.length) {
    const key = fid + '|' + picked.map(l => l.id + '.' + l.version).join(',');
    if (!sendPreview || sendPreview.key !== key) { sendPreview = { key, loading: true }; ctx.call('billing/plans/sendPreview', { familyId: fid, ids: picked.map(l => l.id) }).then(r => { if (sendPreview && sendPreview.key === key) { sendPreview = r.ok ? { key, ...r } : { key, error: r.error.message }; ctx.render(); } }); }
    const p = sendPreview;
    h += `<section class="pl-sec pl-send"><div class="pl-sec-head"><h3>お知らせ</h3></div>`
      + (!picked.length ? '<p class="muted small">お知らせする受講計画書にチェックを付けてください。</p>'
        : p.loading ? '<p class="muted small">届く文を用意しています…</p>' : p.error ? `<p class="notice error">${esc(p.error)}</p>`
        : `<p class="small">届け先：<b>${esc(p.via || '届け先がありません（メールも LINE もない）')}</b></p><pre class="rm-text pl-msg">${esc(p.subject + '\n\n' + p.text)}</pre>`)
      + `<button class="primary wide" data-action="pl-send" data-family="${esc(fid)}" data-ids="${esc(picked.map(l => l.id).join(','))}"${picked.length && p.via ? ctx.dis() : ' disabled'}>${picked.length === drafts.length ? 'お知らせする' : `選んだ ${picked.length}件をお知らせする`}</button></section>`;
  }
  // 承認待ち：いつ知らせたか・承認のお願い
  const asks = st.flatMap(s => s.lines.filter(l => l.status === 'proposed'));
  if (asks.length) { const sent = asks.map(l => l.proposedAt).filter(Boolean).sort()[0] || '', last = asks.map(l => l.remindedAt).filter(Boolean).sort().at(-1) || '';
    h += `<section class="pl-sec"><div class="pl-sec-head"><h3>承認待ち</h3>${sent ? `<span class="small muted">${md(new Date(Date.parse(sent) + 9 * 3600e3).toISOString().slice(0, 10))} お知らせ</span>` : ''}</div><div class="row">${remindButton(ctx, fid, asks.length, last)}</div></section>`; }
  return h + planSheet(ctx);
}
// 生徒を押したとき: その月の受講計画書（期間と状態ごとの表）・足す・過去の版
function studentSheet(ctx, s) {
  const { esc } = ctx;
  // 超えている・ない授業は、どの授業かを出す（2026-10-27 本人「どこがオーバーでどこがオーバーしていないのか一目でわかりません」）
  const ST = { done: '実施済み', decided: '確定', proposed: '承認待ち', held: '下書き' };
  let body = s.unplanned ? `<div class="notice error small pl-unplanned" style="margin-top:0"><b>合意の記録がない授業 ${s.unplanned}件（記録するまで請求に入りません）</b><ul>${(s.unplannedList || []).map(x => `<li>${esc(md(x.date))} ${esc(x.start)} ${esc(x.subject)}${x.kind !== '通常' ? `（${esc(x.kind)}）` : ''}<span class="muted"> ${ST[x.status] || x.status}</span></li>`).join('')}</ul><a class="small" href="#student=${encodeURIComponent(s.id)}/money">生徒の計画で合意を記録する ›</a></div>` : '';
  body += s.lines.length ? planSets(s.lines).map(set => planSetBlock(ctx, s, set)).join('') : '<p class="muted" style="margin-top:0">この月の受講計画書はまだありません。</p>';
  body += `<div class="row" style="margin-top:12px">${base90Of(s) ? `<button class="small-btn" data-action="pl-add" data-id="${esc(s.id)}"${ctx.dis()}>＋ 足す</button>` : ''}<span class="grow"></span><button type="button" class="text-btn" data-action="pl-history" data-student="${esc(s.id)}" aria-label="${esc(s.name)}の過去の版">過去の版</button></div>`;
  return sheet(esc, `${s.name}・${monthLabel(planMonth)}の受講計画書`, body, 'pl-stu-close', { wide: true });
}
// 期間 × 状態のまとまり（承認済みと下書きは別のまとまり）。見出しに期間・状態・予定額、下に行の表。行を押すと 1 行の画面（直す・承諾を記録・消す）
function planSetBlock(ctx, s, set) {
  const { esc } = ctx, t = planTotals(set.lines), cls = (LINE_STATUS[set.status] || [])[1] || 'gray';
  return `<div class="pl-set"><div class="pl-set-head"><b>${esc(periodText(set.startDate, set.endDate))}</b><span class="tag ${cls}">${esc(STATUS_LABEL[set.status] || set.status)}</span><span class="grow"></span><span class="pl-amt">${esc(amountText(t))}</span>
    <button type="button" class="text-btn" data-action="pl-preview" data-key="${esc(set.key)}" aria-label="${esc(s.name)} ${esc(periodText(set.startDate, set.endDate))} ${esc(STATUS_LABEL[set.status] || '')}の受講計画書を見る">書面を見る</button></div>
    <div class="pl-lines"><div class="pl-r pl-hd" aria-hidden="true">${set.status === 'draft' ? '<span class="pl-pick"></span>' : ''}<span class="pl-line"><span>科目</span><span class="pl-n">回数</span><span class="pl-fee">1回</span><span class="pl-amt">金額</span><span></span></span></div>${set.lines.map(l => lineRow(ctx, s, l)).join('')}</div></div>`;
}
const lineCount = l => l.status === 'approved' && l.approvedCount !== l.count ? `${l.approvedCount}回（お知らせ ${l.count}回）` : `${l.count}回`;
// 決定・実施と調整中の回数。下書き・承認待ちの行には授業が割り当たらないので、当たる授業の数から調整中を引く
// （2026-11-08 本人「ここも見ずらい」。下書きの行で、済んだ授業があっても「実施 0回」と出ていた）
const usedOf = l => {
  const tent = Number(l.tentative || 0);
  if (l.status === 'approved') return { fixed: Number(l.assigned || 0), tent };
  return { fixed: Math.max(0, Number(l.planned || 0) + Number(l.over || 0) - tent), tent };
};
function lineRow(ctx, s, l) {
  const { esc } = ctx, parts = partsOf(l), amount = l.status === 'declined' ? 0 : (l.status === 'approved' ? l.approvedCount : l.count) * Number(l.fee || 0);
  // 下書きにはチェック。外した行は「お知らせ」に入れない（あとで送る）
  const pick = l.status === 'draft' ? `<input type="checkbox" class="pl-pick" data-pick="${esc(l.id)}"${unpicked.has(l.id) ? '' : ' checked'} aria-label="${esc(l.subject)}をお知らせに入れる">` : '';
  // 2 行目: 日程の進み具合と、回数との差（超過・日時がまだ）。ちょうどなら差は出さない（2026-11-08 本人「ここも見ずらい」）
  const u = usedOf(l), cap = l.status === 'approved' ? Number(l.approvedCount) : Number(l.count), left = cap - Number(l.planned || 0);
  const progress = l.status === 'approved'
    ? (l.assigned || l.tentative ? `実施 ${l.done || 0}回${(l.assigned || 0) - (l.done || 0) ? `・決定 ${(l.assigned || 0) - (l.done || 0)}回` : ''}${l.tentative ? `・調整中 ${l.tentative}回` : ''}` : '')
    : [u.fixed ? `決定・実施 ${u.fixed}回` : '', u.tent ? `調整中 ${u.tent}回` : ''].filter(Boolean).join('・');
  const gap = l.status === 'declined' ? '' : l.over ? `<b class="over">計画より ${l.over}回多い</b>` : left > 0 ? `<b class="left">日時がまだ ${left}回</b>` : '';
  const note = [[progress, gap].filter(Boolean).join('・'), parts.length ? parts.map(p => `${esc(p.label)} ${p.count}回`).join('・') : ''].filter(Boolean).join('　');
  return `<div class="pl-r">${pick}<button type="button" class="pl-line" data-action="pl-line" data-id="${esc(l.id)}">
    <span class="pl-ln-subj"><strong>${esc(l.subject)}</strong>${l.kind && l.kind !== '通常' ? `<span class="pl-kind">${esc(l.kind)}</span>` : ''}${l.parentId ? '<span class="tag">追加</span>' : ''}${l.familyAck === 'inquiry' ? '<span class="tag danger">問い合わせ</span>' : ''}</span>
    <span class="pl-n">${lineCount(l)}</span><span class="pl-fee">${l.minutes}分 ${yen(l.fee)}</span><span class="pl-amt">${yen(amount)}</span><span class="go" aria-hidden="true">›</span>
    ${note ? `<span class="pl-note">${note}</span>` : ''}</button></div>`;
}
// 受講計画書の行を押したとき・直す・承諾を記録・足す（下から出る画面）
function planSheet(ctx) {
  const { esc } = ctx;
  const find = id => { for (const s of plans.students) { const l = s.lines.find(x => x.id === id); if (l) return [s, l]; } return []; };
  if (historyRows) return sheet(esc, '受講計画書の履歴', (historyRows.length ? historyRows.map(l=>'<div class="pcard"><b>'+esc(l.subject)+' '+esc(l.kind)+'・第'+l.version+'版</b>'+agreementDocumentButtons([l],{label:'この版を印刷・PDF保存'})+'</div>').join('') : '<p>保存された履歴はありません。</p>'), 'pl-close');
  if (addFor) { const s = plans.students.find(x => x.id === addFor); return s ? sheet(esc, s.name + ' の受講計画書を足す', lineForm(ctx, s, null), 'pl-close') : ''; }
  if (editing) { const [s, l] = find(editing); return l ? sheet(esc, `${s.name} ${l.subject} を直す`, lineForm(ctx, s, l), 'pl-close') : ''; }
  if (consentFor) {
    const [s, l] = find(consentFor); if (!l) return '';
    return sheet(esc, `${s.name} ${l.subject} の承諾を記録`, `<form class="stack" data-form="pl-consent" data-id="${esc(l.id)}" data-version="${l.version}"><div class="small muted">授業後に初めてもらった承認は記録できません。保護者にも控えが出ます。</div><label>承認した保護者の氏名<input name="consenterName" maxlength="100" required></label>
      <div class="row"><label style="flex:1">授業前に承諾をもらった日時（日本時間）<input type="datetime-local" name="consentedAt" required></label><label style="flex:1">方法<input name="via" maxlength="40" placeholder="LINE・電話・対面" required></label></div><label>回数<input type="number" name="approvedCount" min="1" max="${l.count}" value="${l.count}" style="width:6em"></label>
      <label>メモ（事前の承認を授業後に記録するときは必須）<input name="note" maxlength="300"></label><div class="row"><button class="primary"${ctx.dis()}>承認として記録</button><button type="button" data-action="pl-close"${ctx.dis()}>やめる</button></div></form>`, 'pl-close');
  }
  if (previewKey) {
    for (const st of plans.students) {
      const sets = planSets(st.lines), set = sets.find(x => x.key === previewKey); if (!set) continue;
      const others = sets.filter(x => x !== set).map(x => `${periodText(x.startDate, x.endDate)} ${STATUS_LABEL[x.status] || x.status}`).join('・');
      const body = planPreviewHtml(set, esc, { others, schedule: set.lines.map(l => ({ lineId: l.id, assigned: usedOf(l).fixed, tentative: usedOf(l).tent })) })
        + agreementDocumentButtons(set.lines.map(l=>({...l,studentName:st.name})))
        + '<div class="row"><button type="button" data-action="pl-close">閉じる</button></div>';
      return sheet(esc, `${st.name} の受講計画書全体`, body, 'pl-close', { wide: true });
    }
    return '';
  }
  if (!lineOpen) { const st = studentOpen && plans.students.find(x => x.id === studentOpen); return st ? studentSheet(ctx, st) : ''; }
  const [s, l] = find(lineOpen); if (!l) return '';
  const [label, cls] = LINE_STATUS[l.status];
  let body = `<p style="margin-top:0"><span class="tag ${cls}">${label}</span>${l.kind !== '通常' ? ` <span class="tag gray">${esc(l.kind)}</span>` : ''}${l.parentId ? ' <span class="tag">追加</span>' : ''}</p>
    <div class="small">${md(l.startDate)}〜${md(l.endDate)}・${lineCount(l)}・1回 ${l.minutes}分 ${yen(l.fee)}</div><div class="small muted">決定・実施 ${usedOf(l).fixed}回${usedOf(l).tent ? `・調整中 ${usedOf(l).tent}回` : ''}</div>`;
  if (l.comment) body += `<div class="small" style="margin-top:6px">保護者への説明: ${esc(l.comment)}</div>`;
  { const parts = partsOf(l), sum = parts.reduce((n, p) => n + p.count, 0);
    if (parts.length) body += `<div class="small" style="margin-top:6px">目的・教材: ${esc(parts.map(p => `${p.label} ${p.count}回`).join('・'))}${sum < l.count ? `・内訳なし ${l.count - sum}回` : ''}</div>`; }
  if (l.status === 'approved' || l.status === 'declined') body += `<div class="small muted" style="margin-top:6px">${l.approvedBy === 'family' ? '保護者ページで' : esc(l.approvedVia) + 'で'}${l.status === 'approved' ? '承認' : '見送り'}（${esc(l.consentDate)}）${l.approvalNote ? '・' + esc(l.approvalNote) : ''}${l.familyAck === 'confirmed' ? '・保護者が確認済み' : l.familyAck === 'inquiry' ? '' : l.approvedBy === 'staff' ? '・保護者の確認待ち' : ''}</div>`;
  if (l.familyAck === 'inquiry') body += `<p class="notice error small">保護者から問い合わせ: ${esc(l.familyAckNote)}</p>`;
  body += `<div class="row" style="margin-top:14px">${l.locked ? '<span class="small muted">請求済みのため直せません</span>' : `<button data-action="pl-edit" data-id="${esc(l.id)}"${ctx.dis()}>直す</button>`}
    ${l.status !== 'approved' ? `<button data-action="pl-consent" data-id="${esc(l.id)}"${ctx.dis()}>承諾を記録</button>` : ''}
    ${l.locked ? '' : `<button class="danger" data-action="pl-delete" data-id="${esc(l.id)}" data-version="${l.version}"${ctx.dis()}>消す</button>`}</div>`;
  return sheet(esc, `${s.name} ${l.subject}`, body, 'pl-close');
}
// 承認のお願いを送るボタン（受講計画書・請求の画面で共通）。同じ家族に1日1回まで
function remindButton(ctx, familyId, n, last) {
  return `<button data-action="pl-remind" data-family="${ctx.esc(familyId)}"${ctx.dis()}>承認のお願いを送る（${n}件）</button>${last ? `<span class="small muted">前回 ${md(new Date(Date.parse(last) + 9 * 3600e3).toISOString().slice(0, 10))}</span>` : ''}`;
}
// 受講計画書の行の入力欄（新しく足す・直す）。種類は「通常」・この生徒の特別単価・この月の授業で使っている種類。初期値は「通常」の90分・個別受講条件書の授業料
// （2026-10-26 本人「このページってもはや不要」→ 種類は「通常」と特別単価合意書の名称だけ。授業料の上限は個別受講条件書・特別単価合意書で決まる）
function lineForm(ctx, s, l) {
  const { esc } = ctx, kinds = [...new Set(['通常', ...(s.specials || []).map(x => x.title), ...(s.usedKinds || []), ...(l ? [l.kind] : [])])].map(name => ({ name })); // 直すときは今の種類を勝手に変えない
  const minutes = l ? l.minutes : 90, fee = l ? l.fee : Number(s.baseFee90 || 0) || Number(s.baseRate30 || 0) * 3 || ''; // 授業料がまだない生徒は空欄（0円で作らない）
  const parents = s.lines.filter(x => !x.parentId && x.status !== 'declined' && (!l || x.id !== l.id));
  return `<form class="stack" data-form="pl-save" data-student="${esc(s.id)}"${l ? ` data-id="${esc(l.id)}" data-version="${l.version}"` : ''}>
    ${l && l.status !== 'draft' ? '<p class="small notice">直すと承認が消え、下書きに戻ります。</p>' : ''}
    <div class="row"><label style="flex:1">科目<input name="subject" maxlength="30" value="${esc(l ? l.subject : '')}" required></label>
    <label>種類<select name="kind">${(kinds.length ? kinds : [{ name: '通常' }]).map(k => `<option${(l ? l.kind : '通常') === k.name ? ' selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label>
    <label>回数<input type="number" name="count" min="1" max="60" value="${l ? l.count : 4}" style="width:5em" required></label>
    <label>1回の時間（分）<input type="number" name="minutes" min="15" max="300" step="15" value="${minutes}" style="width:6em" required></label>
    <label>1回の授業料（円）<input type="number" name="fee" min="0" max="100000" value="${fee}" style="width:7em" required></label></div>
    <div class="small muted">個別受講条件書の授業料（90分 ${yen((Number(s.baseFee90 || 0) || Number(s.baseRate30 || 0) * 3))}）なら 60分 ${yen(Math.floor((Number(s.baseFee90 || 0) || Number(s.baseRate30 || 0) * 3) * 60 / 90))}・120分 ${yen(Math.floor((Number(s.baseFee90 || 0) || Number(s.baseRate30 || 0) * 3) * 120 / 90))}</div>
    <div class="row"><label>期間<input type="date" name="startDate" value="${l ? l.startDate : plans.month + '-01'}" required></label><label>〜<input type="date" name="endDate" value="${l ? l.endDate : monthEnd(plans.month)}" required></label>
    <label>追加の受講計画書<select name="parentId"><option value="">ふつうの受講計画書</option>${parents.map(p => `<option value="${esc(p.id)}"${l && l.parentId === p.id ? ' selected' : ''}>${esc(p.subject)}（${md(p.startDate)}〜${md(p.endDate)}）への追加</option>`).join('')}</select></label></div>
    <label>保護者への説明（任意）<input name="comment" maxlength="500" value="${esc(l ? l.comment : '')}" placeholder="例: 2学期中間テストに向けて計算の復習"></label>
    ${partsInputs(ctx, l)}
    <div class="row"><button class="primary"${ctx.dis()}>${l ? '直して下書きにする' : '下書きを作る'}</button><button type="button" data-action="pl-close"${ctx.dis()}>やめる</button></div></form>`;
}
// 目的・教材ごとの回数（任意）。合計は回数まで。空なら内訳なし。保護者の画面にも科目の中で出る
function partsInputs(ctx, l) {
  const { esc } = ctx, parts = l ? partsOf(l) : [], n = Math.min(8, Math.max(3, parts.length + 1));
  return `<fieldset class="small" style="border:1px solid var(--line);border-radius:8px;padding:6px 10px"><legend>目的・教材ごとの回数（任意）</legend><div class="parts-in">${Array.from({ length: n }, (_, i) => `<input name="partLabel${i}" maxlength="40" value="${esc(parts[i] ? parts[i].label : '')}" aria-label="目的・教材 ${i + 1}" placeholder="${i === 0 ? '例: 北辰テスト対策' : ''}"><input type="number" name="partCount${i}" min="1" max="60" value="${parts[i] ? parts[i].count : ''}" aria-label="目的・教材 ${i + 1} の回数" placeholder="回数">`).join('')}</div></fieldset>`;
}

// ---------- 請求 ----------
export function billingPage(ctx) {
  const { esc } = ctx;
  if (!billMonth) billMonth = shift(thisMonth(), -1);
  if (!bill || bill.month !== billMonth) {
    const want = billMonth; bill = { month: want, loading: true }; detail = null;
    ctx.call('billing/month', { month: want }).then(r => { if (billMonth !== want) return; bill = r.ok ? r : { month: want, families: [], voided: [] }; if (!r.ok && !ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); ctx.render(); });
  }
  if (!fees) { fees = { loading: true }; ctx.call('billing/fees/list').then(r => { fees = r.ok ? r : { fees: [] }; ctx.render(); }); }
  if (!bank) { bank = { loading: true, credits: [] }; ctx.call('billing/bank/list').then(r => { bank = r.ok ? r : { credits: [] }; ctx.render(); }); }
  let h = ctx.notice();
  h += bankPart(ctx);
  // キャンセル料は選んだ月の請求に入るものだけ（その月の末日までで、まだ請求していないもの）。月の下に出す（2026-10-29 本人「9月のところに10月のキャンセル料がなぜか表示されている」）。
  // ここに出すのは判断が要るものだけ。決まったものは契約者の行に件数、中身は契約者の請求の内訳で（2026-11-02 本人「個人の請求ページで開ければ十分…○月はN件のキャンセルがありました」）
  h += monthPicker(billMonth, 'bl-month'); // 見出しは上の帯の「請求」だけ（2026-11-02 本人「左上の『月の請求』が不要」）
  h += feesPart(ctx, billMonth);
  if (bill.loading) return h + '<p class="muted">読み込んでいます…</p>';
  if (!bill.families.length) h += '<p class="muted small">この月に請求するものはありません。</p>';
  else h += '<div class="group">' + bill.families.map(f => {
    const st = invStatus(f), n = f.preview ? f.preview.issues.length : 0;
    return `<button type="button" class="irow" data-action="bl-open" data-id="${esc(f.familyId)}"><span class="b"><b>${esc(f.name)}</b><small><span class="tag ${st[1]}">${st[0]}</span>${n && f.preview.pendingCount ? ` 承認のない授業 ${f.preview.pendingCount}件` : ''}${f.preview && f.preview.cancelFees ? ` キャンセル料 ${f.preview.cancelFees}件` : ''}</small></span><span class="amt">${yen(f.invoice ? f.invoice.total : f.preview.total)}</span><span class="go">›</span></button>`;
  }).join('') + '</div>';
  // まとめて確定（点検の 13・14）: 月が終わっていて、確定できて、通常の支払期限の前の契約者。外すもの（確かめること）は次の月へ
  const many = billMonth < thisMonth() ? bill.families.filter(f => f.preview && f.preview.canConfirm) : [];
  if (many.length > 1) h += `<p><button class="primary" data-action="bl-confirm-many"${ctx.dis()}>${many.length}件をまとめて確定する（${yen(many.reduce((n, f) => n + f.preview.total, 0))}）</button></p>`;
  const f = openFamily && bill.families.find(x => x.familyId === openFamily);
  if (f) {
    const st = invStatus(f);
    let body = `<p style="margin-top:0"><span class="tag ${st[1]}">${st[0]}</span></p>`;
    if (f.preview && f.proposedPlans) body += `<div class="row" style="margin:6px 0">${remindButton(ctx, f.familyId, f.proposedPlans, f.remindedAt)}</div>`;
    h += sheet(esc, `${f.name}（${monthLabel(billMonth)}）`, body + detailPart(ctx), 'bl-close', { wide: true });
  }
  if (bill.voided.length) h += `<h3>取り消した請求</h3><ul class="small">${bill.voided.map(v => `<li>${esc(v.name)} ${yen(v.total)}（${esc(v.voidReason)}）</li>`).join('')}</ul>`;
  h += billingSettingsHtml(ctx);
  return h;
}
// 契約者の画面の「請求」タブ（2026-11-27 本人「契約者のページに月謝の支払いのページがあるべき。今は室長業務からしか行けない」）。
// 室長業務の請求と同じ中身（内訳・確定・入金の記録・取り消し・書面）を、その契約者だけ・月ごとに出す。月は請求の画面と共通
export function familyBillingPart(ctx, familyId) {
  if (!billMonth) billMonth = shift(thisMonth(), -1);
  openFamily = familyId;
  const body = detailPart(ctx), d = detail && detail.familyId === familyId && detail.month === billMonth && !detail.loading && !detail.error ? detail : null;
  const st = d ? (d.invoice ? INV_STATUS[d.invoice.status] : d.preview.students.length || d.preview.issues.length ? ['確定前', 'gray'] : null) : null;
  return ctx.notice() + monthPicker(billMonth, 'bl-month') + (d && !st ? '<p class="muted small">この月に請求するものはありません。</p>' : (st ? `<p style="margin:0 0 8px"><span class="tag ${st[1]}">${st[0]}</span></p>` : '') + body);
}
const invStatus = f => f.invoice ? INV_STATUS[f.invoice.status] : f.preview.issues.length ? [`確かめること ${f.preview.issues.length}件`, 'warn'] : f.preview.pendingCount ? [`承認のない授業 ${f.preview.pendingCount}件`, 'warn'] : ['確定前', 'gray'];
function detailPart(ctx) {
  const { esc } = ctx;
  if (!detail || detail.familyId !== openFamily || detail.month !== billMonth) {
    const fid = openFamily, m = billMonth; detail = { familyId: fid, month: m, loading: true };
    ctx.call('billing/family', { familyId: fid, month: m }).then(r => { if (openFamily !== fid) return; detail = r.ok ? { familyId: fid, month: m, ...r } : { familyId: fid, month: m, error: r.error.message }; ctx.render(); });
  }
  if (detail.loading) return '<p class="muted">読み込んでいます…</p>';
  if (detail.error) return `<p class="notice error">${esc(detail.error)}</p>`;
  const row = i => `<tr><td>${i.date ? md(i.date) : ''}</td><td>${esc(i.subject)}${i.lessonKind && i.lessonKind !== '通常' ? '（' + esc(i.lessonKind) + '）' : ''}${i.label ? ' <span class="small muted">' + esc(i.label) + '</span>' : ''}${i.carried ? ' <span class="small muted">前の月の分</span>' : ''}</td><td>${i.kind === 'lesson' ? i.minutes + '分' : ''}</td><td style="text-align:right">${yen(i.amount)}</td></tr>`;
  if (detail.invoice) {
    const v = detail.invoice, byStudent = {};
    for (const i of detail.items) (byStudent[i.studentName] = byStudent[i.studentName] || []).push(i);
    let h = `<div class="stack"><div>確定 ${esc(v.confirmedAt.slice(0, 10))}（${v.confirmedBy === 'auto' ? '自動' : v.confirmedBy === 'legacy' ? '今の仕組みから写し' : '手で確定'}）${v.reportedAt ? '・振込の連絡 ' + esc(v.reportedAt.slice(0, 10)) : ''}${v.paidOn ? '・入金 ' + esc(v.paidOn) + '（' + esc(v.paidMethod) + '）' : ''}${v.payNo ? '・振込番号 ' + esc(v.payNo) : ''}${(v.reminds || []).length ? '・支払いの知らせ ' + v.reminds.map(md).join('、') : ''}</div>`;
    for (const [name, items] of Object.entries(byStudent)) h += `<div><strong>${esc(name)}</strong><table class="small" style="width:100%">${items.map(row).join('')}</table></div>`;
    h += `<div><strong>合計 ${yen(v.total)}</strong></div>`;
    h += `<div class="row">${v.invoiceDocId ? `<button data-action="gr-open" data-id="${esc(v.invoiceDocId)}">請求書を開く</button>` : ''}${v.receiptDocId ? `<button data-action="gr-open" data-id="${esc(v.receiptDocId)}">領収書を開く</button>` : ''}<button data-action="bl-docs" data-id="${esc(v.id)}"${ctx.dis()}>書面を作り直す</button></div>`;
    if (v.status === 'paid') h += `<form class="row" data-form="bl-paiddate" data-id="${esc(v.id)}" data-version="${v.version}"><label>入金日<input type="date" name="paidOn" value="${esc(v.paidOn)}" required></label><button${ctx.dis()}>入金日を直す</button></form><form class="row" data-form="bl-unpaid" data-id="${esc(v.id)}" data-version="${v.version}"><input name="reason" maxlength="300" placeholder="入金の記録を戻す理由" style="flex:1" required><button${ctx.dis()}>入金の記録を戻す</button></form>`;
    else h += `<form class="row" data-form="bl-paid" data-id="${esc(v.id)}" data-version="${v.version}"><label>入金日<input type="date" name="paidOn" required></label><label>方法<input name="method" maxlength="20" value="振込" style="width:6em"></label><button class="primary"${ctx.dis()}>入金を記録</button></form>
      <form class="row" data-form="bl-void" data-id="${esc(v.id)}" data-version="${v.version}"><input name="reason" maxlength="300" placeholder="取り消す理由（例: 金額の誤り）" style="flex:1" required><button class="danger"${ctx.dis()}>請求を取り消す</button></form>`;
    return h + '</div>';
  }
  const p = detail.preview;
  let h = '<div class="stack">';
  for (const s of p.students) {
    h += `<div><strong>${esc(s.name)}</strong> ${yen(s.total)}<table class="small" style="width:100%">${s.items.map(row).join('')}</table>`;
    if (s.pending.length) h += `<div class="small muted">承認のない授業（承認されたら次の請求へ）: ${s.pending.map(x => `${md(x.date)} ${esc(x.subject)}（見込み ${yen(x.estimate)}）`).join('、')}</div>`;
    h += '</div>';
  }
  h += `<div><strong>合計 ${yen(p.total)}</strong></div>`;
  // ご紹介のお礼（紹介制度の 2 段目）: 入っている行は外せる。外したもの・請求が足りないものは次の月へ
  for (const r of p.rewards || []) h += `<div class="row small"><span style="flex:1">ご紹介のお礼（${esc(r.label)}）${r.applied ? '' : r.hold ? '：今は入れていません' : '：請求が 4,500円に足りないので次の月へ'}</span>${r.applied || r.hold ? `<button class="small-btn" data-action="bl-ref-hold" data-id="${esc(r.referralId)}" data-hold="${r.hold ? '' : 1}"${ctx.dis()}>${r.hold ? '請求に入れる' : '今は入れない'}</button>` : ''}</div>`;
  // 確かめること: この請求から外して次の月へ（家族の請求ごとは止めない。点検の 1）
  if (p.issues.length) h += `<div><strong class="small">外して次の月へ（${p.issues.length}件）</strong><ul class="small" style="margin-top:4px">${p.issues.map(i => `<li>${esc(i)}</li>`).join('')}</ul></div>`;
  const ended = billMonth < thisMonth();
  if (p.canConfirm && ended) h += `<p><button class="primary" data-action="bl-confirm" data-total="${p.total}" data-due="${p.dueDate || p.normalDue || ''}"${ctx.dis()}>この内容で確定する（${yen(p.total)}）</button></p>`;
  else if (!ended) h += '<p class="small muted">月が終わってから確定できます。</p>';
  // 事務員に確定を頼む（2026-11-30 本人「今回のように事前に確認している場合はok」）: 今の金額で依頼を固め、事務員が月が終わってから（日付を入れたらその日から）確定する。金額が変わっていたら事務員は確定せず戻す
  if (p.canConfirm) h += `<p><button data-action="bl-delegate" data-total="${p.total}"${ctx.dis()}>事務員に確定を頼む（${yen(p.total)}）</button></p>`;
  return h + '</div>';
}
// 通帳の入金（cf/v2/bank-credits.mjs）: 外を読む役が毎朝 Moneytree から渡した入金のうち、まだ入金済みでない請求と合うもの。月にかかわらず上に出す
const MATCH_NOTE = { exact: '', amount: '金額だけ一致（名義が違います）', name: '金額が違います' };
function bankPart(ctx) {
  const { esc } = ctx;
  if (!bank || !bank.credits.length) return '';
  return `<h3 style="margin-top:0">通帳の入金 ${bank.credits.length}件</h3><div class="group">` + bank.credits.map(k => `<div class="irow" style="display:flex;flex-wrap:wrap;row-gap:8px;cursor:default"><span class="b" style="flex:1 1 240px"><b>${md(k.date)} ${esc(k.payer)} ${yen(k.amount)}</b><small>→ ${esc(k.familyName)} ${Number(k.month.slice(5))}月分 ${yen(k.total)}${MATCH_NOTE[k.match] ? ` <span class="tag warn">${MATCH_NOTE[k.match]}</span>` : k.auto ? '<br>次の朝 8:10 に、自動で入金済みになります' : k.hold ? '<br>自動にしない理由：' + esc(k.hold) : ''}</small></span>`
    + `<span class="row" style="flex:0 1 auto;margin-left:auto">${k.match === 'name' ? '' : `<button class="primary" data-action="bk-apply" data-id="${esc(k.id)}" data-version="${k.version}" data-invoice="${esc(k.invoiceId)}"${ctx.dis()}>入金済みにする</button>`}<button data-action="bk-dismiss" data-id="${esc(k.id)}" data-version="${k.version}"${ctx.dis()}>この請求ではない</button></span></div>`).join('') + '</div>';
}
function feesPart(ctx, month) {
  const { esc } = ctx;
  if (fees.loading) return '';
  const mine = fees.fees.filter(f => !f.invoiceId && f.date <= monthEnd(month));
  const open = mine.filter(f => f.decision === 'pending' || f.reliefStatus === 'pending');
  if (!open.length) return '';
  let h = `<h3>判断が要るキャンセル料 <span class="count">${open.length}</span></h3>`;
  const title = f => `${esc(f.studentName)} ${md(f.date)} ${esc(f.start)} ${esc(f.subject)}`;
  h += '<div class="group">' + open.map(f => rowButton(esc, 'fee-open', { id: f.id }, `${title(f)} <span class="tag danger">${f.reliefStatus === 'pending' ? '減額・免除の申請' : '判断待ち'}</span>`, `${FEE_TYPE[f.type]}・規定額 ${yen(f.standardAmount)}`)).join('') + '</div>';
  const f = feeOpen && open.find(x => x.id === feeOpen);
  if (f) {
    let body = `<div class="small">${f.rule === 'rate' ? '自動の計算 ' + yen(f.standardAmount) + '<br>' + f.parts.map(p => esc(partText(p, f.date))).join('<br>') : FEE_TYPE[f.type] + '・規定額 ' + yen(f.standardAmount)}${f.receivedAt ? `<br><span class="muted">連絡 ${esc(f.receivedAt.slice(5, 16).replace('T', ' '))}</span>` : ''}</div>`;
    body += f.reliefStatus === 'pending'
      ? `<p class="small">いまの金額 ${yen(f.amount)}<br><strong>減額・免除の申請</strong>: ${esc(f.reliefReason)}</p><form class="stack" data-form="fee-relief" data-id="${esc(f.id)}" data-version="${f.version}"><div class="row"><select name="result" style="flex:1"><option value="unchanged">そのまま</option><option value="reduced">減額する</option><option value="waived">免除する</option></select><input type="number" name="amount" min="0" placeholder="減額後の金額" style="flex:1"></div>
        <label>回答（保護者に見えます）<input name="response" maxlength="300" required></label><button class="primary"${ctx.dis()}>回答する</button></form>`
      : `<form class="stack" data-form="fee-decide" data-id="${esc(f.id)}" data-version="${f.version}" style="margin-top:10px"><div class="row"><select name="decision" style="flex:1"><option value="charge">規定どおり（${yen(f.standardAmount)}）</option><option value="adjust">減額する</option><option value="waive">免除する</option></select><input type="number" name="amount" min="0" placeholder="減額後の金額" style="flex:1"></div>
        <label>減額・免除の理由（保護者に見えます）<input name="note" maxlength="300"></label><button class="primary"${ctx.dis()}>決める</button></form>`;
    h += sheet(esc, `キャンセル料 ${f.studentName} ${md(f.date)}`, body, 'fee-close');
  }
  return h;
}

// ---------- 操作 ----------
const num = v => v === '' || v === undefined ? undefined : Number(v);
const partsFrom = v => Array.from({ length: 8 }, (_, i) => ({ label: String(v['partLabel' + i] || '').trim(), count: num(v['partCount' + i]) })).filter(p => p.label || p.count !== undefined);
export async function billingSubmit(ctx, kind, el) {
  const v = Object.fromEntries(new FormData(el).entries()), id = el.dataset.id, version = Number(el.dataset.version);
  let r, msg;
  if (kind === 'pl-save') {
    r = await ctx.call('billing/plans/save', { id, version: id ? version : undefined, studentId: el.dataset.student, subject: v.subject, kind: v.kind, count: num(v.count), minutes: num(v.minutes), fee: num(v.fee), startDate: v.startDate, endDate: v.endDate, parentId: v.parentId, comment: v.comment, parts: partsFrom(v) });
    msg = '下書きにしました'; if (r.ok) { editing = addFor = lineOpen = ''; plans = null; }
  } else if (kind === 'pl-consent') {
    if (!confirm(`承認として記録すると、保護者に控えが${copyVia(await viaFor(ctx, { kind: 'plan', id }))}で届きます。記録しますか？`)) return true;
    r = await ctx.call('billing/plans/consent', { id, version, consentedAt: v.consentedAt + '+09:00', consenterName: v.consenterName, via: v.via, approvedCount: num(v.approvedCount), note: v.note });
    msg = '承認として記録しました'; if (r.ok) { consentFor = lineOpen = ''; plans = null; }
  } else if (kind === 'fee-decide') {
    if (!confirm(`この内容を決めると、保護者にお知らせが${await viaFor(ctx, { kind: 'fee', id })}で届きます。決めますか？`)) return true;
    r = await ctx.call('billing/fees/decide', { id, version, decision: v.decision, amount: num(v.amount), note: v.note });
    msg = 'キャンセル料を決めました'; if (r.ok) { fees = null; bill = null; feeOpen = ''; }
  } else if (kind === 'fee-relief') {
    if (!confirm(`この内容で回答すると、保護者にお知らせが${await viaFor(ctx, { kind: 'fee', id })}で届きます。回答しますか？`)) return true;
    r = await ctx.call('billing/fees/relief', { id, version, result: v.result, amount: num(v.amount), response: v.response });
    msg = '申請に回答しました'; if (r.ok) { fees = null; bill = null; feeOpen = ''; }
  } else if (kind === 'bl-settings') {
    const bankFields = Object.fromEntries(BANK_FIELDS.map(([k]) => [k, v[k] || '']));
    r = await ctx.call('admin/billing/settings/set', { bankFields, note: v.note }); msg = '請求書の設定を保存しました'; if (r.ok) billSettings = null;
  } else if (kind === 'bl-paid') {
    const via = await viaFor(ctx, { kind: 'invoice', id }); // LINE でつながっていれば、入金確認が LINE で届く（つながっていなければ何も届かない）
    if (via !== 'メール' && !confirm(`入金を記録すると、保護者に入金確認のお知らせ（領収書の場所つき）が${via}で届きます。記録しますか？`)) return true;
    r = await ctx.call('billing/paid', { id, version, paidOn: v.paidOn, method: v.method }); msg = '入金を記録しました'; if (r.ok) { bill = null; detail = null; bank = null; }
  } else if (kind === 'bl-paiddate') {
    r = await ctx.call('billing/paid', { id, version, fixDate: true, paidOn: v.paidOn }); msg = '入金日を直し、領収書を作り直しました（保護者には何も送っていません）'; if (r.ok) { bill = null; detail = null; }
  } else if (kind === 'bl-unpaid') {
    r = await ctx.call('billing/paid', { id, version, undo: true, reason: v.reason }); msg = '入金の記録を戻しました'; if (r.ok) { bill = null; detail = null; }
  } else if (kind === 'bl-void') {
    if (!confirm(`この請求を取り消しますか？ 授業とキャンセル料は請求前に戻り、保護者にお知らせが${await viaFor(ctx, { kind: 'invoice', id })}で届きます。`)) return true;
    r = await ctx.call('billing/void', { id, version, reason: v.reason }); msg = '請求を取り消しました。直してから、もう一度確定してください'; if (r.ok) { bill = null; detail = null; fees = null; }
  } else return false;
  if (r.ok) ctx.say(msg, 'ok'); else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
// 請求書の設定（振込先・備考）。請求の画面の下に出す
// 振込先は項目ごとに入れる（2026-10-29 本人「もう少ししっかりと形式的に登録できるように」）。確かめは給与の振込先と同じ
const BANK_FIELDS = [['bankName', '銀行名'], ['branchName', '支店名'], ['branchCode', '支店番号（3桁）'], ['accountType', '口座種別'], ['accountNumber', '口座番号（7桁）'], ['holderKana', '口座名義（カナ）'], ['holderName', '口座名義（漢字・任意）']];
const bankInputs = (esc, f) => '<div class="row" style="flex-wrap:wrap">' + BANK_FIELDS.map(([k, label]) => `<label style="flex:1 1 200px">${label}`
  + (k === 'accountType' ? `<select name="${k}"><option value="">選んでください</option>${[['ordinary', '普通'], ['current', '当座']].map(([v, t]) => `<option value="${v}"${f[k] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`
    : `<input name="${k}" value="${esc(f[k] || '')}"${['branchCode', 'accountNumber'].includes(k) ? ` inputmode="numeric" maxlength="${k === 'branchCode' ? 3 : 7}"` : ' maxlength="100"'}>`) + '</label>').join('') + '</div>';
export function billingSettingsHtml(ctx) {
  const { esc } = ctx;
  if (!billSettings) { billSettings = { loading: true }; ctx.call('admin/billing/settings').then(r => { billSettings = r.ok ? r.settings : { bank: '', note: '', error: r.error.message }; ctx.render(); }); }
  if (billSettings.loading) return '';
  return `<details class="gupload" style="margin-top:20px"><summary>請求書の設定（振込先・備考）${billSettings.bank ? '' : ' <span class="tag warn">振込先が未設定</span>'}</summary>
    <form class="stack" data-form="bl-settings" autocomplete="off" style="margin-top:8px"><strong>お振込先</strong>${bankInputs(esc, billSettings.bankFields || {})}${billSettings.bank ? `<p class="small" style="margin:0">請求書と保護者ページには、次のように載ります。<br><span style="overflow-wrap:anywhere">${esc(billSettings.bank)}</span></p>` : ''}
    <label>備考<textarea name="note" maxlength="500" rows="2" placeholder="空なら「キャンセル料は、共通規約に基づき…」">${esc(billSettings.note || '')}</textarea></label>
    <p class="small muted">作成済みの請求書・領収書は「書面を作り直す」まで変わりません。</p>
    <button class="primary"${ctx.dis()}>保存</button></form>
    ${billSettings.error ? '' : `<div class="stack" style="margin-top:12px"><strong>入金の自動の記録　${billSettings.bankAuto ? 'オン' : 'オフ'}</strong><p class="small" style="margin:0">${billSettings.bankAuto ? '通帳の入金のうち、金額と名義（か振込番号）が請求と合うものを、毎朝 8:10 に入金済みにします。LINE でつながった保護者に入金確認が届き、先生にはメールで結果が届きます。' : '通帳の入金は「請求」の上に出るだけです。「入金済みにする」を押してください。'}</p><button data-action="bk-auto" data-on="${billSettings.bankAuto ? '' : '1'}"${ctx.dis()}>${billSettings.bankAuto ? '自動の記録を止める' : '自動の記録を始める'}</button></div>`}</details>`;
}
export async function billingClick(ctx, a, b) {
  if (a === 'bl-docs') {
    const r = await ctx.call('admin/billing/docs/rebuild', { id: b.dataset.id });
    if (r.ok) { detail = null; ctx.say('書面を作り直しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  let r, msg;
  if (a === 'pl-month') { historyRows = null; planMonth = shift(planMonth, Number(b.dataset.d)); editing = consentFor = addFor = lineOpen = previewKey = ''; return true; }
  if (a === 'pl-line') { lineOpen = b.dataset.id; editing = consentFor = addFor = previewKey = ''; ctx.say(''); return true; }
  if (a === 'fee-open') { feeOpen = b.dataset.id; ctx.say(''); return true; }
  if (a === 'fee-close') { feeOpen = ''; return true; }
  if (a === 'bl-ref-hold') {
    const r = await ctx.call('admin/referrals/hold', { id: b.dataset.id, hold: !!b.dataset.hold });
    if (r.ok) { detail = null; bill = null; ctx.say(b.dataset.hold ? 'ご紹介のお礼を外しました（次の月へ）' : 'ご紹介のお礼を請求に入れました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'bl-close') { openFamily = ''; detail = null; return true; }
  if (a === 'bk-apply') {
    const via = await viaFor(ctx, { kind: 'invoice', id: b.dataset.invoice });
    if (via !== 'メール' && !confirm(`入金済みにすると、保護者に入金確認のお知らせ（領収書の場所つき）が${via}で届きます。入金済みにしますか？`)) return true;
    r = await ctx.call('billing/bank/apply', { id: b.dataset.id, version: Number(b.dataset.version) });
    if (r.ok) { bank = null; bill = null; detail = null; ctx.say('入金済みにしました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'bk-auto') {
    const on = b.dataset.on === '1';
    r = await ctx.call('billing/bank/auto', { on });
    if (r.ok) { billSettings = null; bank = null; ctx.say(on ? '自動の記録を始めました' : '自動の記録を止めました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'bk-dismiss') {
    r = await ctx.call('billing/bank/dismiss', { id: b.dataset.id, version: Number(b.dataset.version) });
    if (r.ok) { bank = null; ctx.say('候補から外しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'bl-month') { billMonth = shift(billMonth, Number(b.dataset.d)); openFamily = ''; return true; }
  if (a === 'pl-add') { addFor = b.dataset.id; editing = consentFor = lineOpen = ''; return true; }
  if (a === 'pl-edit') { editing = b.dataset.id; consentFor = addFor = ''; return true; }
  if (a === 'pl-consent') { consentFor = b.dataset.id; editing = addFor = ''; return true; }
  if (a === 'pl-history') { const result = await ctx.call('billing/plans/history', { studentId: b.dataset.student }); if (result.ok) { historyRows = result.plans; } else if (!ctx.handleAuth(result)) ctx.say(result.error.message, 'error'); return true; }
  if (a === 'pl-close') { historyRows = null; editing = consentFor = addFor = lineOpen = previewKey = ''; return true; }
  if (a === 'pl-student') { studentOpen = b.dataset.id; return true; }
  if (a === 'pl-fam') { location.hash = '#plans/family=' + encodeURIComponent(b.dataset.id); return true; }
  if (a === 'pl-stu-close') { studentOpen = ''; historyRows = null; editing = consentFor = addFor = lineOpen = previewKey = ''; return true; }
  if (a === 'pl-preview') { previewKey = b.dataset.key; editing = consentFor = addFor = lineOpen = ''; return true; }
  if (a === 'bl-open') { openFamily = b.dataset.id; detail = null; ctx.say(''); return true; }
  if (a === 'pl-copy') {
    if (!confirm(`${monthLabel(planMonth)}の受講計画書の下書きを、先月と同じ内容で作りますか？ もう受講計画書がある科目は作りません。`)) return true;
    r = await ctx.call('billing/plans/copyMonth', { month: planMonth }); msg = r.ok ? `下書きを ${r.created}件 作りました` : ''; if (r.ok) plans = null;
  } else if (a === 'pl-send') {
    const ids = String(b.dataset.ids || '').split(',').filter(Boolean);
    if (!ids.length) { ctx.say('お知らせする受講計画書にチェックを付けてください', 'error'); return true; }
    if (!confirm(`この契約者に、チェックした ${ids.length}件の受講計画書をお知らせしますか？ 保護者ページに出て、承認をお願いするお知らせが${await viaFor(ctx, { familyId: b.dataset.family })}で 1 通届きます。`)) return true;
    r = await ctx.call('billing/plans/send', { familyId: b.dataset.family, ids }); msg = r.ok ? `${r.sent}件をお知らせしました` : ''; if (r.ok) { plans = null; sendPreview = null; ids.forEach(x => unpicked.delete(x)); }
  } else if (a === 'pl-remind') {
    if (!confirm(`この契約者に、承認待ちの受講計画書の「承認のお願い」を${await viaFor(ctx, { familyId: b.dataset.family })}で送りますか？`)) return true;
    r = await ctx.call('billing/plans/remind', { familyId: b.dataset.family }); msg = r.ok ? `承認のお願いを送りました（${r.reminded}件）` : ''; if (r.ok) { plans = null; bill = null; }
  } else if (a === 'pl-delete') {
    if (!confirm('この受講計画書を消しますか？')) return true;
    r = await ctx.call('billing/plans/delete', { id: b.dataset.id, version: Number(b.dataset.version) }); msg = '消しました'; if (r.ok) { plans = null; lineOpen = ''; }
  } else if (a === 'bl-confirm-many') {
    const many = bill.families.filter(f => f.preview && f.preview.canConfirm), held = many.reduce((n, f) => n + (f.preview.held || []).length, 0);
    if (!confirm(`${many.length}件の契約者の${monthLabel(billMonth)}分の請求を確定しますか？\n${many.map(f => `・${f.name} ${yen(f.preview.total)}${f.notifyVia ? '（' + f.notifyVia + '）' : ''}`).join('\n')}${held ? `\n確かめること ${held}件は外して次の月へ回します。` : ''}\n支払期限は ${many[0].preview.dueDate || ''}。\nそれぞれの保護者に、授業料のお知らせが 1 通ずつ届きます（${(n => [n < many.length ? `メール ${many.length - n}通` : '', n ? `LINE ${n}通` : ''].filter(Boolean).join('・'))(many.filter(f => f.notifyVia).length)}）。`)) return true;
    if (!confirm('どの契約者も、通常の支払期限までに無理なく支払える期間があることを確認しましたか？')) return true;
    r = await ctx.call('billing/confirmMany', { month: billMonth, dueReviewed: true, families: many.map(f => ({ familyId: f.familyId, expectedTotal: f.preview.total })) });
    msg = r.ok ? `${r.confirmed.length}件を確定しました${r.skipped.length ? `。確定しなかった ${r.skipped.length}件：${r.skipped.map(x => `${(many.find(f => f.familyId === x.familyId) || {}).name || ''}（${x.message}）`).join('、')}` : ''}` : '';
    if (r.ok) { bill = null; detail = null; fees = null; }
  } else if (a === 'bl-confirm') {
    if (!confirm(`この内容で請求を確定しますか？ 保護者ページに出て、${((bill && bill.families || []).find(f => f.familyId === openFamily) || {}).notifyVia || 'メール'}でお知らせします。`)) return true;
    const dueDate=prompt(`支払期限は ${b.dataset.due} です（授業の月の翌月末日。確定が遅れて期限まで14日ないときは、確定の日から14日後）。\n保護者とこれより後の期日を合意したときだけ YYYY-MM-DD で入力してください。そのままなら空欄。`);
    if(dueDate===null)return true;
    const dueNote=dueDate ? prompt('支払期限について保護者と合意した日時・方法を入力してください') : '';
    if(dueDate&&!dueNote)return true;
    if(!confirm('支払期限までに無理なく支払える期間があることを確認しましたか？'))return true;
    r = await ctx.call('billing/confirm', { familyId: openFamily, month: billMonth, expectedTotal: Number(b.dataset.total),dueDate,dueNote,dueReviewed:true }); msg = '請求を確定しました'; if (r.ok) { bill = null; detail = null; fees = null; }
  } else if (a === 'bl-delegate') {
    const f = ((bill && bill.families) || []).find(x => x.familyId === openFamily) || {};
    const day = prompt(`この内容（${Number(b.dataset.total).toLocaleString('ja-JP')}円）で、事務員に請求の確定を頼みます。\n事務員は${billMonth < thisMonth() ? '次の朝に' : '月が終わってから'}確定し、保護者に${f.notifyVia || 'メール'}でお知らせします。支払期限は通常どおりです。\n確定する日を決めるときだけ YYYY-MM-DD で入力してください（空ならいちばん早く）。`, '');
    if (day === null) return true;
    if (!confirm('支払期限までに無理なく支払える期間があることを確認しましたか？')) return true;
    r = await ctx.call('billing/confirm/delegate', { familyId: openFamily, month: billMonth, expectedTotal: Number(b.dataset.total), dueDate: day.trim() }); msg = '事務員に確定を頼みました（「事務員から」の事務作業に出ます）';
  } else return false;
  if (r.ok) ctx.say(msg, 'ok'); else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
