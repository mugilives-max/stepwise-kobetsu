// 公式 LINE の通数を数えて見張る（docs/LINE.md 14 章）。2026-12-25 本人「カウントする仕組みとそれを見張る仕組みが必要だ」
// - 数の正本は LINE が返す値（今月の上限と使った数）。グループは人数分で数えられ、公式アカウントの管理画面から配信した分も入るので、Stepwise の控えだけでは合わない
// - 控え（effects）からは、何に使ったか（種類ごと）と、最近 28 日のペースから見た月末の見込みを出す
// - 朝 8:10 と夜 22:00 に見て、7 割か月末に足りない見込み・9 割・使い切り のそれぞれで、その月に 1 回だけ代表にメールする（LINE では知らせない）。
//   LINE から数を 3 日読めないときも知らせる（見張りが黙って止まらないように）
// - 送るのを止めたり減らしたりはしない。最後に見た値は settings の lineQuota に置く（台帳の移行なし）
//  admin/line/quota … 代表：いまの数を LINE から読む（LINE の連絡の画面が開くたびに呼ぶ）
import { iso } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { lineReady } from './line-send.mjs';

const KEY = 'lineQuota', DAY = 86400e3, PACE_DAYS = 28, STALE_DAYS = 3;
const jstDay = now => iso(now + 9 * 3600e3).slice(0, 10);
const monthStart = day => iso(Date.parse(day.slice(0, 7) + '-01T00:00:00+09:00'));
const daysIn = day => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
const LABEL = { remind: '授業のリマインド', invoice: '請求', payRemind: '支払期限のお知らせ', receipt: '入金の確認', reportAck: '振込の連絡の受け付け', requestAck: '連絡の受け付け', plan: '受講計画書', consentCopy: '承諾の控え', schedule: '日程の確認のお願い', lesson: '授業のお知らせ', lineReply: 'LINE の返事', lineMessage: 'こちらから送った連絡', lineLinked: 'つながった知らせ', payroll: '給与のお知らせ', studentLesson: '生徒への授業のお知らせ', studentRemind: '生徒への前日のお知らせ', studentAck: '生徒の連絡の受け付け' };

async function saved(db) {
  const r = await db.prepare('select value from settings where key = ?').bind(KEY).first();
  try { return (r && JSON.parse(r.value)) || {}; } catch { return {}; }
}
const save = (db, v, now) => db.prepare('insert into settings (key, value, updatedAt) values (?, ?, ?) on conflict(key) do update set value = excluded.value, updatedAt = excluded.updatedAt').bind(KEY, JSON.stringify(v), iso(now)).run();

// LINE に聞く。limit 0 は上限なし
async function ask(env, fetcher) {
  const get = async path => {
    const r = await fetcher('https://api.line.me/v2/bot/message/' + path, { headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  const [q, u] = await Promise.all([get('quota'), get('quota/consumption')]);
  if (!q || !['limited', 'none'].includes(q.type) || (q.type === 'limited' && !(q.value > 0)) || !u || !Number.isFinite(u.totalUsage)) throw new Error('LINE の返事を読めませんでした');
  return { limit: q.type === 'limited' ? q.value : 0, used: u.totalUsage };
}
export const refreshQuota = (c, fetcher = fetch) => refresh(c, fetcher); // 予約を送る直前（line-booking.mjs）
async function refresh(c, fetcher) {
  const old = await saved(c.db), month = jstDay(c.now).slice(0, 7);
  let next;
  try {
    const got = await ask(c.env, fetcher);
    // 知らせた段は、月か上限（プラン）が変わったら最初から
    next = { ...got, month, at: iso(c.now), level: old.month === month && old.limit === got.limit ? old.level || 0 : 0 };
  } catch (e) { next = { ...old, error: String((e && e.message) || e).slice(0, 120), failedSince: old.failedSince || iso(c.now) }; }
  await save(c.db, next, c.now);
  return next;
}

// 画面・会話・見張りで使う形。LINE には聞かない（最後に見た値から）
export async function quotaView(c, s) {
  if (!lineReady(c.env || {})) return null;
  s = s || await saved(c.db);
  const day = jstDay(c.now), month = day.slice(0, 7), from = monthStart(day), since = iso(c.now - PACE_DAYS * DAY);
  const rows = (await c.db.prepare("select payload, sentAt from effects where kind = 'line' and status = 'sent' and sentAt >= ?").bind(from < since ? from : since).all()).results;
  const by = {}; let recent = 0;
  for (const r of rows) {
    let p; try { p = JSON.parse(r.payload); } catch { continue; }
    const n = p.group && p.members > 0 ? p.members : Array.isArray(p.to) ? p.to.length : 1; // グループは送ったときの人数分
    if (r.sentAt >= since) recent += n;
    if (r.sentAt >= from) { const k = LABEL[p.notice && p.notice.type] || 'そのほか'; by[k] = (by[k] || 0) + n; }
  }
  const byType = Object.entries(by).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  const base = { month, error: s.error || '', failedSince: s.failedSince || '', byType };
  if (s.month !== month || !s.at) return { ...base, known: false, level: 0 };
  const { limit, used } = s, forecast = Math.round(used + recent / PACE_DAYS * (daysIn(day) - Number(day.slice(8))));
  const level = !limit ? 0 : used >= limit ? 3 : used >= limit * 0.9 ? 2 : used >= limit * 0.7 || forecast > limit ? 1 : 0;
  return { ...base, known: true, limit, used, left: limit ? Math.max(0, limit - used) : null, forecast, level, at: s.at };
}
const countText = v => `${v.used} / ${v.limit} 通（残り ${v.left} 通）`;
const HEAD = { 1: '今月の LINE の通数が少なくなっています', 2: '今月の LINE の通数が残りわずかです', 3: '今月の LINE の通数を使い切りました' };

// ホームのアラート（cf/v2/home.mjs）
export async function quotaAlerts(c) {
  const v = await quotaView(c);
  if (!v || !v.level) return [];
  return [{ key: 'lineQuota', label: 'LINE', date: jstDay(c.now), start: '', lessonIds: [], studentNames: [], title: HEAD[v.level], detail: `${countText(v)}・月末の見込み ${v.forecast} 通`, link: '#line' }];
}

// 朝と夜の定時（index.mjs）。段が上がったときだけ代表にメールを積む
export async function watchLineQuota(c, fetcher = fetch) {
  if (!lineReady(c.env || {})) return null;
  const s = await refresh(c, fetcher), v = await quotaView(c, s);
  const mail = (subject, lines) => c.effects.push({ kind: 'mail', audience: 'staff', to: 'TEACHER', subject: '[ステップワイズ] ' + subject, body: lines.join('\n') });
  if (s.error) {
    if (!s.staleTold && c.now - Date.parse(s.failedSince) >= STALE_DAYS * DAY) {
      mail('LINE の通数を確かめられていません', [`LINE から今月の通数を ${STALE_DAYS} 日読めていません（${s.error}）。見張りが止まっています。`, '', 'LINE Official Account Manager で、今月の通数と、アカウントの状態を確かめてください。']);
      await save(c.db, { ...s, staleTold: true }, c.now);
    }
  } else if (v.level > (s.level || 0)) {
    mail(HEAD[v.level], [`${HEAD[v.level]}。`, '', `使った数：${countText(v)}`, `月末の見込み：${v.forecast} 通（最近 ${PACE_DAYS} 日のペースから）`, '',
      v.level === 3 ? '来月 1 日まで、Stepwise から LINE は送れません。請求・日程などのお知らせは、保護者のメールに切り替えて送ります。生徒へのお知らせ、授業の日のお知らせ、入金の確認・連絡の受け付けは届きません。' : '使い切ると、来月 1 日まで Stepwise から LINE を送れません（請求・日程などのお知らせは、保護者のメールに切り替えて送ります）。' + (v.level === 2 ? '\n生徒への前日のお知らせは、残りを取っておくため今月は止めます。' : ''),
      '急ぐ連絡は、LINE Official Account Manager のチャットから送れます（通数に数えません）。足りないときは、同じ画面でプランを変えられます。',
      ...(v.byType.length ? ['', '今月 Stepwise から送ったもの：', ...v.byType.map(x => `・${x.label} ${x.count} 通`)] : [])]);
    await save(c.db, { ...s, level: v.level }, c.now);
  }
  return { used: s.used, limit: s.limit, level: v.level, ...(s.error ? { error: s.error } : {}) };
}

export const lineQuotaRoutes = {
  'admin/line/quota': async (c, b) => {
    await requireStaff(c, b, 'manager');
    return { quota: lineReady(c.env || {}) ? await quotaView(c, await refresh(c, fetch)) : null };
  },
};
