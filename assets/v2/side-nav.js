// PC の左のメニューの頭（名前と畳むボタン）。保護者・生徒の画面で使う（スタッフの画面は staff/app.js の renderNav に同じ形）。
// 2026-11-27 本人「保護者と生徒の画面も左のメニューにして」。畳んだかどうかは端末に覚える（key は画面ごと）。見た目は base.css の「PC の左のメニュー」
export function sideHead(sub) {
  const closed = document.body.classList.contains('side-closed'), label = closed ? 'メニューを開く' : 'メニューを畳む';
  return `<div class="side-brand"><span class="side-name">ステップワイズ<small>${sub}</small></span><button type="button" class="side-toggle" data-side-toggle aria-label="${label}" title="${label}" aria-expanded="${!closed}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>${closed ? '<path d="M13 10l2 2-2 2"/>' : '<path d="M16 10l-2 2 2 2"/>'}</svg></button></div>`;
}
export function wireSide(nav, key, redraw) {
  try { if (localStorage.getItem(key) === '1') document.body.classList.add('side-closed'); } catch {}
  nav.addEventListener('click', ev => {
    if (!ev.target.closest('[data-side-toggle]')) return;
    const c = document.body.classList.toggle('side-closed');
    try { localStorage.setItem(key, c ? '1' : '0'); } catch {}
    redraw();
  });
}
