// 画面の移り変わり（2026-11-27 本人「遷移のアニメーションを統一」）。スタッフ・保護者・生徒の画面で同じものを使う。
// 画面の切り替えは、前の画面をすぐ消して次の画面だけをふわっと出す 1 種類だけ（2027-01-02 本人「前のページの残像が残ったまま、もさっと変わる」）（2026-11-28 本人「統一されていないのが気持ち悪い」。前は奥へ・戻るで横に滑っていた）。data-nav の種類は残すが、見た目は同じ。重ねる画面（.bsheet）は別
// 時間と曲線は base.css の --mo-in・--mo-out・--mo-ease だけ。
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isLoadingView = app => (app.textContent || '').includes('読み込んでいます'); // 画面のどこかがまだ読み込み中

// 読み込み中の文字を滑らせてから、読めたものをもう一度ふわっと出す 2 段の動きにしない:
// ほんの少し（既定 0.1 秒。長いと前の画面が固まって見える）だけ前の画面のまま待ち、読めたら 1 回の動きで出す。間に合わなければ読み込み中を出して、読めたときにふわっと
// 見張りは描き直しのたびに見る（時計で回さない。隠れた画面では時計が遅れて、移り変わりが打ち切られるため）。隠れているときは待たない
function settle(app, ms = 100) {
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
