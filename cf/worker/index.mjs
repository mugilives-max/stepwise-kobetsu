// ステップワイズ API Worker（stepwise-api）の入口。
// 2026-11-27 に前の仕組み（Apps Script の台帳を写した旧 API・同期・中継・資料の読み取り・Web プッシュ）を外した（本人「段階で片付ける」、Kura の意思決定 #60）。
// 前の仕組みは 2026-10-08 の切り替えから読むだけになり、2026-11-05 からは「新しいページに切り替えました」を返すだけだった。
// 残すもの：
//   /v2/…  作り直し（v2）の API（cf/v2/index.mjs）
//   GET    疎通確認。新しい画面（assets/v2/api.js）が cutover.live を読んで「準備中」の案内を出すかを決める
//   ほか   前の画面・前のリンクから来た呼び出しには MOVED（新しいページの場所）を返す
// 前の台帳（D1 stepwise）は 2026-11-27 に消した（本人「旧台帳はもう消していいでしょう」。控え：R2 stepwise-files の old-ledger/stepwise-20261127.sql）。
import { WorkerEntrypoint } from "cloudflare:workers";
import { health } from "./health.mjs";
import { handleV2, runV2Scheduled, runV2Nightly, runV2Bookings } from "../v2/index.mjs";
import { incomeOutlook } from "../v2/income.mjs";
import { openItems } from "../v2/open-items.mjs";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

function cors(env, request) {
  const allow = env.ALLOW_ORIGIN || "";
  const origin = request.headers.get("origin") || "";
  const value = allow === "*" ? "*" : allow && origin === allow ? allow : "";
  const h = { Vary: "Origin" };
  if (value) {
    h["Access-Control-Allow-Origin"] = value;
    h["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

const reply = (data, status, extra) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });

const NIGHTLY_CRON = "0 13 * * *";
const BOOKING_CRON = "*/10 * * * *"; // 招待の予約（cf/v2/invite-booking.mjs）。wrangler.jsonc の crons と同じ文字にする
// 前の画面・前のリンクから来た呼び出しへの答え（2026-11-05 から同じ）
const MOVED = {
  error: '新しいページに切り替えました。このページは使えません。保護者の方は https://www.stepwise-education.jp/family/ 、生徒の方は今のリンクを開き直すと新しいページになります。',
  errorCode: 'movedToV2', moveTo: { family: '/family/', student: '/student/', staff: '/staff/' },
};

// Kura（代表の資金の見通しと「連絡」。Worker の kura と kura-mcp）だけが service binding で呼ぶ、読むだけの口（2026-12-20）。
// 名前つきの入口は、同じ Cloudflare アカウントの binding からしか呼べない（インターネットには出ない）。返すものは cf/v2/income.mjs の頭に書いた
export class KuraEntrypoint extends WorkerEntrypoint {
  async incomeOutlook(until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(until || ""))) throw new Error("until は YYYY-MM-DD");
    const now = Date.now(), max = new Date(now + 400 * 86400e3).toISOString().slice(0, 10);
    return incomeOutlook({ env: this.env, db: this.env.DB2, now }, { until: until < max ? until : max });
  }
  // まだ終わっていない用件（2026-12-29。cf/v2/open-items.mjs）
  async openItems() { return openItems({ env: this.env, db: this.env.DB2, now: Date.now() }); }
}

export default {
  // 毎日 8:10 JST（夜中に保護者へメールを送らない。2026-11-06 本人）: v2 の朝の処理（台帳の控え・実施済み・送り直しなど。cf/v2/index.mjs）
  async scheduled(event, env) {
    if (env.WRITE_MODE !== "worker") return;
    // 毎晩 22:00 JST: 調整中・確認待ちの授業を代表のカレンダーへ写すだけ（2026-11-14 本人。朝の処理とは別）
    if (event && event.cron === BOOKING_CRON) { await runV2Bookings(env); return; }
    if (event && event.cron === NIGHTLY_CRON) { await runV2Nightly(env); return; }
    if (env.DB2) { try { await runV2Scheduled(env); } catch (e) { throw new Error("v2 scheduled failed"); } }
  },
  async fetch(request, env, ctx) {
    const head = cors(env, request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: head });
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v2/")) return handleV2(request, env, ctx, head);
    // 前の生徒のリンク（?action=state）は MOVED。それ以外の GET は疎通確認
    if (request.method === "GET" && url.searchParams.get("action") !== "state") return reply(await health(env), 200, head);
    return reply(MOVED, 200, head);
  },
};
