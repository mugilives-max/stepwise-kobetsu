// 疎通確認。新しい画面（assets/v2/api.js）が cutover.live を読んで「準備中」の案内を出すかを決める。
// 前の台帳（D1 stepwise）は 2026-11-27 に消したので、oldReadOnlySince は切り替えた時刻を固定で返す。
export const RELEASE = "2026-11-27-old-ledger-dropped";
const CUTOVER_AT = "2026-10-07T16:04:12.524Z";

export async function health(env) {
  const out = { ok: true, service: "stepwise-api", release: RELEASE };
  try {
    const live = env.DB2 ? await env.DB2.prepare("select value from settings where key = 'live'").first() : null;
    out.cutover = { live: !!live && live.value === "1", oldReadOnlySince: CUTOVER_AT };
  } catch (e) {
    out.ok = false;
    out.error = "D1 に接続できません";
  }
  return out;
}
