// テスト前（2026-11-27 本人「大体テストの少なくとも 2 週間前位、できれば 3 回分はテスト対策で授業を行う…生徒のテストの時期がバラバラで、一々把握できない。
// システムの側でテスト前の状態が自動的に分かって把握できる仕組みがあるといい」）。
// - 生徒のテスト（sharedEvents の kind='test'。テストの日程につながるものも）のうち、3 週間以内に始まるもの
// - 対策の期間は、テストの始まる日の 14 日前から前日まで。その間の授業を 確定・実施済み／調整中・確認待ち／下書き で数え、目安の 3 回に足りるかを見る
// - ホーム（home/today の testPrep）と事務員（mcp/tests/prep。docs/CLERK.md 4-12-1）で同じものを使う
import { requireStaff } from './staff.mjs';
import { todayJst, addDays } from './schedule.mjs';

export const PREP_DAYS = 14, PREP_TARGET = 3, PREP_SHOW_DAYS = 21;
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

export async function testPrep(c) {
  const today = todayJst(c.now), until = addDays(today, PREP_SHOW_DAYS);
  const tests = (await c.db.prepare(`select se.id, se.studentId, se.title, se.date, se.dateTo, se.sessionId, s.familyName, s.givenName, s.grade
    from sharedEvents se join students s on s.id = se.studentId
    where se.kind = 'test' and se.date >= ? and se.date <= ? and s.status <> 'left' and coalesce(s.trial, 0) = 0 order by se.date, s.familyKana, s.familyName`).bind(today, until).all()).results;
  const out = [];
  for (const t of tests) {
    const from = addDays(t.date, -PREP_DAYS), to = addDays(t.date, -1);
    const rows = (await c.db.prepare("select id, date, start, subject, status from lessons where studentId = ? and date >= ? and date <= ? and status in ('held', 'proposed', 'decided', 'done') order by date, start")
      .bind(t.studentId, from, to).all()).results;
    const firm = rows.filter(l => ['decided', 'done'].includes(l.status)).length, planned = rows.filter(l => l.status === 'proposed').length, drafts = rows.filter(l => l.status === 'held').length;
    out.push({
      eventId: t.id, sessionId: t.sessionId || '', studentId: t.studentId, name: fullName(t), grade: t.grade || '',
      title: t.title || 'テスト', date: t.date, dateTo: t.dateTo || t.date, daysLeft: daysBetween(today, t.date),
      window: { from, to }, inWindow: today >= from, firm, planned, drafts, target: PREP_TARGET,
      short: firm + planned < PREP_TARGET, // 確定・実施済みと調整中・確認待ちで 3 回に届かない（下書きは数えない）
      lessons: rows.map(l => ({ id: l.id, date: l.date, start: l.start, subject: l.subject, status: l.status })),
    });
  }
  return out;
}

export const testPrepRoutes = {
  'tests/prep': async (c, b) => { await requireStaff(c, b, 'manager'); return { today: todayJst(c.now), target: PREP_TARGET, days: PREP_DAYS, prep: await testPrep(c) }; },
  'mcp/tests/prep': async (c, b) => { await requireStaff(c, b, 'manager'); return { today: todayJst(c.now), target: PREP_TARGET, days: PREP_DAYS, prep: await testPrep(c) }; },
};
