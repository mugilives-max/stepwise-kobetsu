// 紹介制度（保護者と生徒の画面で同じ部品。サーバーは cf/v2/referral.mjs）。2026-11-24 本人が決めた中身だけを書く：
// 紹介された方は無料の体験授業が 4 回（通常は 1 回。入会はそのあとに決める。2026-12-06 本人）／ご紹介くださったご家庭は、入会が決まった翌月の授業料から 1 回分（4,500 円）を引く。
// 条件は 2026-12-06 に本人が決めた：入会＝最初の有料の月の請求が確定したとき／無料の 4 回は体験として出す／きょうだいは無料だけ／何人でも毎回 1 回分。
// - ホームのバナー（閉じられる。閉じたことはこの端末で覚え、そのあとは下の 1 行から開ける）
// - 紹介のページ（#referral）：中身 2 つ、紹介文、LINE で送る・コピー
// - リンクは家族ごとの印つき（?ref=印#contact）。印から家族の名前は分からない
const CLOSED_KEY = 'sw2_referral_closed';
const closed = () => { try { return localStorage.getItem(CLOSED_KEY) === '1'; } catch { return false; } };
let data = null, copied = ''; // data: { open, code } | { loading: true }。copied: 'text' | 'link'（押したボタンの言葉を変える）

// 読む（1 回だけ）。load は () => call('family/referral' …)。届いたら描き直す
export function referral(load, render) {
  if (!data) { data = { loading: true }; load().then(r => { data = r.ok ? r : { open: false }; render(); }); }
  return data.loading ? { open: false } : data;
}
export const resetReferral = () => { data = null; copied = ''; };
export const referralUrl = code => `${location.origin}/?ref=${encodeURIComponent(code)}#contact`;
export const referralText = code => [
  'ステップワイズ個別指導（越谷市・大袋駅から徒歩約5分）のご案内です。',
  '',
  '授業になかなか追いつけない。ところどころ忘れてしまっている。学校の内容では物足りない。',
  'そんなお一人おひとりに合わせた、オーダーメイドの授業をしています。',
  '',
  '個別指導は相性が大切です。体験授業は通常2回までですが、ご紹介の方は4回、無料でじっくりお試しいただけます。',
  '',
  'ご興味のある方は、面談や体験授業だけでも、お気軽にお問い合わせください。',
  referralUrl(code),
].join('\n');

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c.6-3.4 3-5.2 6-5.2s5.4 1.8 6 5.2"/><path d="M18 8v6M15 11h6"/></svg>';
// ホーム：バナー（閉じたあとは 1 行）。見せないとき（始める前・印が無い）は何も出さない
export function referralBanner(r, who) {
  copied = ''; // ホームに戻ったら、コピーのボタンの言葉を元に
  if (!r.open || !r.code) return '';
  const whom = who === 'student' ? '紹介した友だちは' : 'ご紹介の方は';
  if (closed()) return '';
  return `<div class="ref-banner"><a href="#referral"><span class="ref-ic">${ICON}</span><span class="b"><small>${whom}</small><strong>体験授業 4回無料</strong></span><span class="go" aria-hidden="true">›</span></a><button type="button" class="ref-x" data-action="ref-close">閉じる</button></div>`;
}
// ホームの下の 1 行（バナーを閉じたあとの入口）
export const referralRow = r => r.open && r.code && closed() ? `<div class="group ref-row"><a class="todo-row" href="#referral"><span class="ref-ic">${ICON}</span><span class="v"><span class="lbl">ご紹介</span></span><span></span><span class="go">›</span></a></div>` : '';
// 条件（2026-12-06 本人が決めたこと。体験 4 回は初回から 6 週間以内。請求の行にするのは 2 段目）
const TERMS = [
  '無料の体験授業は、通常2回までのところ4回です。初回から6週間以内にお受けください。',
  'ご入会は、体験授業のあとに決められます。',
  '割引は、ご紹介の方の最初の有料の月のご請求が確定した、翌月の授業料から引きます。',
  '何人ご紹介いただいても、ご入会の1家庭につき1回分を割引します。',
  'ごきょうだいのご入会は、体験授業4回無料のみです。',
];
// 紹介のページ
export function referralPage(esc, r, who) {
  if (!r.open || !r.code) return '<p class="muted" style="margin-top:20px">ご紹介の受け付けは、まだ始まっていません。</p><p><a href="#home">ホームへ</a></p>';
  const text = referralText(r.code), kid = who === 'student';
  return `<div class="ref-page"><div class="ref-two">`
    + `<section class="ref-card"><h2>${kid ? '紹介された友だち' : 'ご紹介された方'}</h2><p class="ref-big">体験授業 4回<span>（通常2回まで）</span>無料</p></section>`
    + `<section class="ref-card"><h2>${kid ? 'あなたのご家庭' : 'ご紹介くださったご家庭'}</h2><p class="ref-big">1回分<span>（4,500円）</span>割引</p><p class="ref-when">入会が決まった翌月の授業料から</p></section></div>`
    + `<div class="sec-title">条件</div><ul class="sheet ref-terms">${TERMS.map(t => `<li>${t}</li>`).join('')}</ul>`
    + `<div class="sec-title">紹介文</div><div class="sheet ref-text"><p id="ref-text">${esc(text)}</p></div>`
    + `<div class="ref-acts"><a class="btn primary" href="https://line.me/R/share?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">LINE で送る</a>`
    + `<button type="button" data-action="ref-copy" data-what="text">${copied === 'text' ? 'コピーしました' : '紹介文をコピー'}</button>`
    + `<button type="button" data-action="ref-copy" data-what="link">${copied === 'link' ? 'コピーしました' : 'リンクだけコピー'}</button></div></div>`;
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try { const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch { return false; }
}
// 押したとき（true を返したら、この部品が受け持った）
export function referralClick(a, b, render, say) {
  if (a === 'ref-close') { try { localStorage.setItem(CLOSED_KEY, '1'); } catch {} render(); return true; }
  if (a === 'ref-copy') {
    if (!data || !data.code) return true;
    const what = b.dataset.what === 'link' ? 'link' : 'text';
    copy(what === 'link' ? referralUrl(data.code) : referralText(data.code)).then(ok => { if (ok) { copied = what; say(''); } else say('コピーできませんでした。紹介文を長押しして選んでください', 'error'); render(); });
    return true;
  }
  return false;
}
