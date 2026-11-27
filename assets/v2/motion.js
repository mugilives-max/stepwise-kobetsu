// 画面の移り変わり（2026-11-27 本人「遷移のアニメーションを統一」）。スタッフ・保護者・生徒の画面で同じものを使う。
// 動きは 3 種類だけ: 奥へ・戻る（横に滑る。data-nav="push"/"pop"）、入れ替え（ふわっと。メニュー・タブ。"tab"/"fade"）、重ねる（下から出る画面。base.css の .bsheet）。
// 時間と曲線は base.css の --mo-in・--mo-out・--mo-ease だけ。
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isLoadingView = app => (app.textContent || '').includes('読み込んでいます'); // 画面のどこかがまだ読み込み中

// 読み込み中の文字を滑らせてから、読めたものをもう一度ふわっと出す 2 段の動きにしない:
// 少しのあいだ（既定 0.35 秒）は前の画面のまま待ち、読めたら 1 回の動きで出す。間に合わなければ読み込み中を出して、読めたときにふわっと
// 見張りは描き直しのたびに見る（時計で回さない。隠れた画面では時計が遅れて、移り変わりが打ち切られるため）。隠れているときは待たない
function settle(app, ms = 350) {
  if (document.hidden || !isLoadingView(app)) return Promise.resolve();
  return new Promise(done => {
    const end = () => { mo.disconnect(); clearTimeout(t); done(); };
    const mo = new MutationObserver(() => { if (!isLoadingView(app)) end(); });
    mo.observe(app, { childList: true, subtree: true, characterData: true });
    const t = setTimeout(end, ms);
  });
}

let moving = false;
export const isMoving = () => moving; // 移り変わりの途中（このあいだは「読めたらふわっと」を重ねない）

// kind: 'push' | 'pop' | 'tab' | 'fade'。動かせない（古いブラウザ・視差効果を減らす）ときは描くだけで false
export function moveView(app, kind, render) {
  if (!kind || !document.startViewTransition || reduced()) { render(); return false; }
  document.documentElement.dataset.nav = kind;
  moving = true;
  const vt = document.startViewTransition(async () => { render(); await settle(app); });
  const quiet = p => p.catch(() => {}); // 打ち切られても（隠れた画面・続けて押した）中身は描けているので、エラーにしない
  quiet(vt.ready);
  quiet(vt.updateCallbackDone || vt.ready).finally(() => { moving = false; });
  quiet(vt.finished).finally(() => { delete document.documentElement.dataset.nav; });
  return true;
}
