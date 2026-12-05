// ホームページの計測（index.html から。0057_site_counts.sql）。2026-12-05 本人「解析は入れる。Cookie を使わない種類で」。
// - 数えるのは回数だけ：開いた（view）・公式 LINE のボタン（line）・Google マップのボタン（map）。フォームの送信は webInquiries の件数から
// - だれが見たかは残さない（Cookie・IP・端末の印を使わない）。来た元は 4 つの大きな分け方だけ
// - 検索の巡回など機械の名乗りは数えない。1 日・1 種類・1 つの来た元あたりの上限で、いたずらで数が膨らみ続けないようにする
//  site/event … だれでも：1 回数える（ログインなし。何も返さない）
import { iso } from './util.mjs';

export const SITE_KINDS = ['view', 'line', 'map'], SITE_SRCS = ['search', 'sns', 'direct', 'other'];
const DAY_CAP = 5000, BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python|node/i;
const jstDay = ms => iso(ms + 9 * 3600e3).slice(0, 10);

// 代表のホームに出す数：この 7 日と、その前の 7 日
export async function siteStats(c) {
  const d0 = jstDay(c.now - 6 * 86400e3), p0 = jstDay(c.now - 13 * 86400e3);
  const rows = (await c.db.prepare('select day, kind, src, n from siteCounts where day >= ?').bind(p0).all()).results;
  const z = () => ({ view: 0, line: 0, map: 0, form: 0 }), week = z(), prev = z(), src = { search: 0, sns: 0, direct: 0, other: 0 };
  for (const r of rows) { (r.day >= d0 ? week : prev)[r.kind] += r.n; if (r.day >= d0 && r.kind === 'view') src[r.src] += r.n; }
  const forms = (await c.db.prepare('select receivedAt from webInquiries where receivedAt >= ?').bind(iso(c.now - 15 * 86400e3)).all()).results;
  for (const f of forms) { const d = jstDay(Date.parse(f.receivedAt)); if (d >= d0) week.form++; else if (d >= p0) prev.form++; }
  return { from: d0, week, prev, src };
}

export const siteStatsRoutes = {
  'site/event': async (c, b) => {
    const kind = String(b.kind || ''), src = SITE_SRCS.includes(b.src) ? b.src : 'other';
    if (!SITE_KINDS.includes(kind) || !c.userAgent || BOT.test(c.userAgent)) return {};
    await c.db.prepare('insert into siteCounts (day, kind, src, n) values (?, ?, ?, 1) on conflict (day, kind, src) do update set n = n + 1 where n < ?').bind(jstDay(c.now), kind, src, DAY_CAP).run();
    return {};
  },
};
