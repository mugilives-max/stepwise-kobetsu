// 調整中・確認待ちの授業を、毎晩 22 時に代表の Google カレンダーへ写す（2026-11-14 本人「調整中の授業も１日の終わりとかにカレンダーに反映してほしい…
// じゃないと予定が重なっているのかどうかとかが分からない」）。確定の授業の写し（schedule.mjs の calendarEffect、題名「【塾】…」）はそのまま。
// - 題名は「【調整中】山田 太郎さん 数学 (対面)」「【確認待ち】…」。色はグラファイト、通知なし、「予定なし」（transparent）。
//   「【塾】」を題名に入れないのは、Kura が「【塾】」の予定を塾の授業（時給の換算）として数えるため。「予定なし」は Kura の予定の写しに入らない
// - 毎晩、今あるべき予定と、前に作った予定（tentativeEvents）を比べて、足す・作り直す・消す。日時・科目・形・段階が変われば作り直す
//   （直すより作り直す方が、本人が手で消した予定も次の晩に戻る）。過ぎた授業の予定には触らない（表から外すだけ）
// - 確定したときは、その場で調整中の予定を消す（確定の「【塾】」の予定と二重に並ばないように。calendarEffect から dropTentative）
// - 保護者・生徒へのメールや表示は増えない。送り先は代表のカレンダーだけ（Apps Script の 'primary'）
// - 設定 settings.calendarTentative: 'off' で写さない（あるものは次の晩に消す）、'held' で下書きも写す。既定（空）は調整中・確認待ちだけ
// - 生徒のテスト（sharedEvents の kind='test'）も、同じ仕組みで「【テスト】佐藤 花子さん 期末テスト」として写す（2026-11-27 本人「ステップワイズの仕組みを通してカレンダーに登録してほしい。
//   じゃないと二重に登録されちゃう」。写すのはテストだけ。学校の行事・授業ができない日は写さない）。終日（時刻があればその時刻）・予定なし・通知なし。
//   同じテスト（題名・日付・時刻が同じ）は 1 つにまとめ、受ける生徒は説明欄に（題名は 1 人なら名前、2 人以上なら人数）。
//   tentativeEvents の lessonId に 'evg:<終わる日>:<指紋>' で持つ。終わったテストの予定は消さずに表から外す（過去の記録として残す）
import { sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects, deliverEffects } from './effects.mjs';
import { todayJst, addDays, stageOf } from './schedule.mjs';

export const TENTATIVE_MARK = 'v2t'; // Google の予定 ID（base32hex: a-v と 0-9）。確定の目印 v2m とは別
export const TENTATIVE_DAYS = 92;    // 今日から 3 か月先まで
const LABEL = { draft: '【下書き】', adjusting: '【調整中】', asking: '【確認待ち】' };
const startMs = (date, start) => Date.parse(date + 'T' + start + ':00+09:00');
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');

export async function tentativeMode(db) {
  const r = await db.prepare("select value from settings where key = 'calendarTentative'").first();
  const v = r ? String(r.value || '') : '';
  return v === 'off' || v === 'held' ? v : 'proposed';
}

export function tentativeBody(l, name) {
  const s = startMs(l.date, l.start);
  return {
    summary: LABEL[stageOf(l)] + name + 'さん ' + (l.subject || '授業') + ' (' + (l.deliveryMode === 'online' ? 'オンライン' : '対面') + ')',
    description: 'ステップワイズの管理システムで' + (stageOf(l) === 'asking' ? '確認待ち' : stageOf(l) === 'draft' ? '下書き' : '調整中') + 'の授業です。毎晩 22 時に反映し、確定すると【塾】の予定に替わります。',
    start: { dateTime: new Date(s).toISOString(), timeZone: 'Asia/Tokyo' },
    end: { dateTime: new Date(s + Number(l.minutes) * 60000).toISOString(), timeZone: 'Asia/Tokyo' },
    colorId: '8', transparency: 'transparent',
    reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { stepwiseLesson: l.id, stepwiseTentative: '1' } },
  };
}
export const EVENT_KEY = 'ev:';      // 前の形（生徒ごとに 1 つ）。残っていれば次に写すときに消える
export const GROUP_KEY = 'evg:';     // 同じテスト（題名・日付・時刻が同じ）を 1 つにまとめた予定。'evg:<終わる日>:<指紋>'
const nextDay = d => new Date(Date.parse(d + 'T00:00:00Z') + 86400e3).toISOString().slice(0, 10);
// 同じテストを受ける生徒をまとめる（2026-11-27 本人「同じ北辰テストが三重に登録されているのは困る。北辰テスト3年7回でまとめて、誰が受けるかは説明欄に」）
export function groupTests(tests) {
  const groups = new Map();
  for (const e of tests) {
    // テストの日程（test-sessions.mjs）につながるものは日程ごと。つながらないものは題名・日付・時刻が同じもの
    const k = e.sessionId ? 'session|' + e.sessionId : [e.title || 'テスト', e.date, e.dateTo || e.date, e.start || '', e.end || ''].join('|');
    if (!groups.has(k)) groups.set(k, { title: e.title || 'テスト', date: e.date, dateTo: e.dateTo || e.date, start: e.start || '', end: e.end || '', members: [] });
    groups.get(k).members.push(e);
  }
  return [...groups.entries()].map(([k, g]) => ({ key: GROUP_KEY + g.dateTo + ':' + sha256Hex(k).slice(0, 16), ...g }));
}
export function testEventBody(g) {
  const timed = !!(g.start && g.end);
  const names = g.members.map(e => [e.familyName, e.givenName].filter(Boolean).join(' ') + 'さん');
  return {
    // 1 人なら名前を題名に（学校ごとの定期テスト）。2 人以上なら人数だけ、名前は説明欄に
    summary: '【テスト】' + g.title + (names.length === 1 ? '（' + names[0] + '）' : '（' + names.length + '人）'),
    description: '受ける生徒: ' + names.join('・') + '\nステップワイズの管理システムに入っている生徒のテストです。直す・消すのは管理システムから（このカレンダーで直しても、次に写すときに戻ります）。',
    start: timed ? { dateTime: new Date(startMs(g.date, g.start)).toISOString(), timeZone: 'Asia/Tokyo' } : { date: g.date },
    end: timed ? { dateTime: new Date(startMs(g.dateTo, g.end)).toISOString(), timeZone: 'Asia/Tokyo' } : { date: nextDay(g.dateTo) },
    colorId: '5', transparency: 'transparent',
    reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { stepwiseEvents: g.members.map(e => e.id).join(','), stepwiseTentative: '1' } },
  };
}
const bodyHash = b => sha256Hex(JSON.stringify([b.summary, b.description, b.start.dateTime || b.start.date, b.end.dateTime || b.end.date, b.colorId, b.transparency]));

// 確定・削除などで、その授業の調整中の予定をすぐ消す（c.effects に積む。行も消す）
export async function dropTentative(c, lessonId, live) {
  const r = await c.db.prepare('select * from tentativeEvents where lessonId = ?').bind(lessonId).first();
  if (!r) return false;
  c.effects.push({ kind: 'calendarDelete', eventId: r.eventId, audience: 'calendar', held: !live });
  await c.db.prepare('delete from tentativeEvents where lessonId = ?').bind(lessonId).run();
  return true;
}

// 毎晩の写し。返り値は件数（作った・作り直した・消した・外した）
// 写しは同時に 1 つだけ（2026-11-27: 操作のあとの写しと手で走らせた写しが重なり、同じテストの予定が 2 つできた）。
// settings の calendarSyncLock を取れたときだけ写す。取れなければ少し待って取り直す（90 秒より古い印は取り残しとみなす）
const LOCK = 'calendarSyncLock', HOLD_MS = 90e3;
export async function syncTentativeCalendar(env, db, now = Date.now(), fetcher = fetch) {
  const token = crypto.randomUUID();
  await db.prepare("insert into settings (key, value, updatedAt) values (?, '', '') on conflict(key) do nothing").bind(LOCK).run();
  for (let i = 0; i < 30; i++) {
    const t = Date.now();
    const got = await db.prepare("update settings set value = ?, updatedAt = ? where key = ? and (value = '' or updatedAt < ?)").bind(token, new Date(t).toISOString(), LOCK, new Date(t - HOLD_MS).toISOString()).run();
    if (got.meta && got.meta.changes) {
      try { return await syncOnce(env, db, now, fetcher); }
      finally { await db.prepare("update settings set value = '' where key = ? and value = ?").bind(LOCK, token).run(); }
    }
    await new Promise(res => setTimeout(res, 500));
  }
  return { skipped: 'busy' };
}
async function syncOnce(env, db, now, fetcher) {
  const c = { env, db, now };
  const live = await isLive(c), mode = await tentativeMode(db);
  const today = todayJst(now), until = addDays(today, TENTATIVE_DAYS);
  const statuses = mode === 'off' ? [] : mode === 'held' ? ['held', 'proposed'] : ['proposed'];
  const want = statuses.length ? (await db.prepare(`select l.*, s.familyName, s.givenName from lessons l join students s on s.id = l.studentId join families f on f.id = s.familyId
    where l.status in (${statuses.map(() => '?').join(',')}) and l.date >= ? and l.date <= ? and f.testOnly = 0 order by l.date, l.start`).bind(...statuses, today, until).all()).results
    .filter(l => startMs(l.date, l.start) + Number(l.minutes) * 60000 > now) : [];
  // 生徒のテスト（今日以降に終わるもの）
  const tests = mode === 'off' ? [] : (await db.prepare(`select se.*, s.familyName, s.givenName from sharedEvents se join students s on s.id = se.studentId join families f on f.id = s.familyId
    where se.kind = 'test' and se.dateTo >= ? and se.date <= ? and f.testOnly = 0 and s.status <> 'left' order by se.date`).bind(today, until).all()).results;
  const have = (await db.prepare("select t.*, l.date, l.start, l.minutes, se.dateTo evDateTo, e.status effectStatus, e.createdAt effectAt from tentativeEvents t left join lessons l on l.id = t.lessonId left join sharedEvents se on ('ev:' || se.id) = t.lessonId left join effects e on e.id = t.effectId").all()).results;
  const byLesson = new Map(have.map(r => [r.lessonId, r]));
  const groups = groupTests(tests);
  const wanted = new Set(want.map(l => l.id).concat(groups.map(g => g.key)));
  const items = [], rows = [], counts = { created: 0, recreated: 0, deleted: 0, forgotten: 0, kept: 0 };
  const del = eventId => items.push({ kind: 'calendarDelete', eventId, audience: 'calendar', held: !live });
  for (const r of have) {
    if (wanted.has(r.lessonId)) continue;
    const past = r.lessonId.startsWith(GROUP_KEY) ? r.lessonId.slice(GROUP_KEY.length, GROUP_KEY.length + 10) < today
      : r.lessonId.startsWith(EVENT_KEY) ? (!!r.evDateTo && r.evDateTo < today) : (!!r.date && startMs(r.date, r.start) + Number(r.minutes) * 60000 <= now);
    if (!past) { del(r.eventId); counts.deleted++; } else counts.forgotten++;
    rows.push({ op: 'drop', lessonId: r.lessonId });
  }
  const targets = want.map(l => ({ key: l.id, body: tentativeBody(l, fullName(l)) })).concat(groups.map(g => ({ key: g.key, body: testEventBody(g) })));
  for (const { key, body } of targets) {
    const l = { id: key }, hash = bodyHash(body), r = byLesson.get(key);
    if (r && r.hash === hash && r.effectStatus === 'sent') { counts.kept++; continue; }
    // 送っている途中・続きを待っているものは作り直さない（2026-12-21: 切れた直後の写しが全件を作り直し、送るものが倍になった）
    if (r && r.hash === hash && r.effectStatus === 'pending' && Date.parse(r.effectAt) > now - 30 * 60e3) { counts.kept++; continue; }
    if (r) {
      del(r.eventId); counts.recreated++;
      // 前の作成がまだ送れていない（失敗・待ち）なら取り下げる（あとの自動の送り直しで二重にしない）
      if (r.effectId) await db.prepare("update effects set status = 'dismissed', error = '調整中の予定を作り直したため取り下げ' where id = ? and status in ('pending','failed') and deliveryState not in ('unknown','sending')").bind(r.effectId).run();
    } else counts.created++;
    const marker = TENTATIVE_MARK + sha256Hex(l.id + ':' + now + ':' + crypto.randomUUID()).slice(0, 40); // 消した予定の ID は Google で使い回せないので、毎回新しく
    const item = { kind: 'calendarCreate', marker, body: { ...body, id: marker }, wantMeet: false, audience: 'calendar', held: !live };
    items.push(item);
    rows.push({ op: 'put', lessonId: l.id, eventId: marker, hash, item });
  }
  const queued = await recordEffects(db, items, now);
  const effectOf = new Map(queued.map(q => [q.item, q.id]));
  const at = new Date(now).toISOString();
  for (const r of rows) {
    if (r.op === 'drop') await db.prepare('delete from tentativeEvents where lessonId = ?').bind(r.lessonId).run();
    else await db.prepare('insert into tentativeEvents (lessonId, eventId, hash, effectId, syncedAt) values (?, ?, ?, ?, ?) on conflict(lessonId) do update set eventId = excluded.eventId, hash = excluded.hash, effectId = excluded.effectId, syncedAt = excluded.syncedAt')
      .bind(r.lessonId, r.eventId, r.hash, effectOf.get(r.item) || 0, at).run();
  }
  const delivery = queued.length ? await deliverEffects(env, db, queued, fetcher, now) : null;
  return { mode, ...counts, sent: delivery ? delivery.sent : 0, failed: delivery ? delivery.failed + (delivery.unknown || 0) : 0, error: delivery?.error || '' };
}

// 今すぐ写す（教室管理者。毎晩を待たずに確かめるとき）
export const tentativeCalendarRoutes = {
  'admin/calendar/tentative-sync': async (c, b) => {
    await requireStaff(c, b, 'manager');
    return { result: await syncTentativeCalendar(c.env, c.db, c.now) };
  },
};
