import { staffRegistrationRoutes } from './staff-registration.mjs';
import { staffBankRoutes } from './staff-bank.mjs';
import { staffRulesRoutes } from './staff-rules.mjs';
// v2（作り直し）の API の入口。POST /v2/<領域>/<操作> に JSON を送る。
// ログインのトークンは本文の auth に入れる（ヘッダーを使わないので、今の CORS の設定のまま使える）。
// 返す形: 成功 { ok: true, ... } / 失敗 { ok: false, error: { code, message } }
// データベースは今の台帳（env.DB）とは別の env.DB2。docs/REBUILD_DESIGN.md
import { employmentRoutes } from './employment.mjs';
import { workRoutes } from './workdays.mjs';
import { ApiError } from './util.mjs';
import { staffRoutes } from './staff.mjs';
import { familyRoutes } from './family.mjs';
import { peopleRoutes } from './people.mjs';
import { scheduleRoutes, settlePastLessons } from './schedule.mjs';
import { recordRoutes } from './records.mjs';
import { billingRoutes } from './billing.mjs';
import { gradesRoutes, remindTestResults } from './grades.mjs';
import { fileRoutes, handleTransfer, cleanupFiles } from './files.mjs';
import { payrollRoutes } from './payroll.mjs';
import { mcpInviteRoutes, INVITE_WRITES } from './mcp-invites.mjs';
import { mcpBillingRoutes } from './mcp-billing.mjs';
import { mcpPayrollRoutes, PAYROLL_WRITES } from './mcp-payroll.mjs';
import { previewRoutes, isPreviewToken, READS as PREVIEW_READS } from './preview.mjs';
import { homeRoutes } from './home.mjs';
import { studentHubRoutes } from './student-hub.mjs';
import { profileRoutes } from './profile.mjs';
import { withdrawalRoutes } from './withdrawal.mjs';
import { lessonPlanRoutes } from './lesson-plan.mjs';
import { monthlyRoutes } from './monthly.mjs';
import { recordEffects, deliverEffects } from './effects.mjs';
import { effectsAdminRoutes, retryFailedEffects, resumeCalendarEffects, sweepStaleEffects } from './effects-admin.mjs';
import { termsRoutes } from './terms.mjs';
import { serviceActor, serviceWriteActor, serviceClerkActor, SERVICE_READS, CLERK_WRITES } from './service.mjs';
import { clerkRoutes } from './clerk.mjs';
import { serviceReadRoutes } from './service-reads.mjs';
import { lineRoutes, handleLineWebhook } from './line.mjs';
import { lineRichMenuRoutes } from './line-richmenu.mjs';
import { lineRemindRoutes, autoRemindToday } from './line-remind.mjs';
import { lineInboxRoutes } from './line-inbox.mjs';
import { lineGroupRoutes } from './line-group.mjs';
import { siteInquiryRoutes } from './site-inquiry.mjs';
import { siteStatsRoutes } from './site-stats.mjs';
import { referralRoutes } from './referral.mjs';
import { termsPassRoutes } from './terms-pass.mjs';
import { backupRoutes, backupToR2, backupAlerts } from './backup.mjs';
import { trialRoutes } from './trial.mjs';
import { enrollmentRoutes } from './enrollment.mjs';
import { mcpWriteRoutes, SERVICE_WRITES } from './mcp-writes.mjs';
import { planUsageRoutes } from './plan-usage.mjs';
import { bankCreditRoutes } from './bank-credits.mjs';
import { inboxRoutes } from './inbox.mjs';
import { testSessionRoutes } from './test-sessions.mjs';
import { schoolEventRoutes } from './school-events.mjs';
import { testPrepRoutes } from './test-prep.mjs';
import { conditionRoutes } from './conditions.mjs';
import { billingDocRoutes } from './billing-doc.mjs';
import { specialRoutes } from './specials.mjs';
import { ticketRoutes } from './tickets.mjs';
import { docsSampleRoutes } from './docs-sample.mjs';

import { agreementDocumentRoutes } from './agreement-documents.mjs';
import { contractRoutes } from './contracts.mjs';
import { trialDeclineRoutes } from './trial-decline.mjs';
import { runBookings } from './invite-booking.mjs';
import { lineBookingRoutes, runLineBookings, LINE_BOOKING_WRITES } from './line-booking.mjs';
import { sendInviteNow } from './enrollment.mjs';
import { lineStudentRoutes, remindStudentsTomorrow } from './line-student.mjs';
import { lineQuotaRoutes, watchLineQuota } from './line-quota.mjs';
import { payRemindRoutes, autoPayRemind } from './pay-remind.mjs';
import { autoApplyCredits } from './bank-credits.mjs';
import { tentativeCalendarRoutes, syncTentativeCalendar } from './tentative-calendar.mjs';

const ROUTES = { ...trialDeclineRoutes, ...lineStudentRoutes, ...lineQuotaRoutes, ...payRemindRoutes, ...serviceReadRoutes, ...siteInquiryRoutes, ...referralRoutes, ...ticketRoutes, ...siteStatsRoutes, ...termsPassRoutes, ...withdrawalRoutes, ...staffRegistrationRoutes, ...staffBankRoutes, ...staffRulesRoutes, ...employmentRoutes, ...workRoutes, ...agreementDocumentRoutes, ...contractRoutes, ...staffRoutes, ...familyRoutes, ...peopleRoutes, ...scheduleRoutes, ...recordRoutes, ...billingRoutes, ...gradesRoutes, ...fileRoutes, ...payrollRoutes, ...mcpPayrollRoutes, ...mcpBillingRoutes, ...mcpInviteRoutes, ...previewRoutes, ...homeRoutes, ...studentHubRoutes, ...profileRoutes, ...lessonPlanRoutes, ...monthlyRoutes, ...effectsAdminRoutes, ...termsRoutes, ...backupRoutes, ...conditionRoutes, ...billingDocRoutes, ...specialRoutes, ...docsSampleRoutes, ...trialRoutes, ...enrollmentRoutes, ...mcpWriteRoutes, ...tentativeCalendarRoutes, ...clerkRoutes, ...planUsageRoutes, ...bankCreditRoutes, ...inboxRoutes, ...testSessionRoutes, ...schoolEventRoutes, ...testPrepRoutes, ...lineRoutes, ...lineRemindRoutes, ...lineInboxRoutes, ...lineBookingRoutes, ...lineGroupRoutes, ...lineRichMenuRoutes };
const MCP_WRITES = new Set([...SERVICE_WRITES, ...PAYROLL_WRITES, ...INVITE_WRITES, ...LINE_BOOKING_WRITES, 'mcp/trials/decline', 'mcp/line/students', 'mcp/plans/draft', 'mcp/plans/consent', 'mcp/plans/edit', 'mcp/plans/send', 'mcp/bank/credits', 'mcp/billing/paid', 'mcp/billing/paidDate', 'mcp/clerk/notes/write', 'mcp/clerk/notes/list', 'mcp/clerk/notes/close', 'mcp/clerk/notes/answer', 'mcp/inbox/list', 'mcp/inbox/upload', 'mcp/inbox/read', 'mcp/inbox/file', 'mcp/files/list', 'mcp/files/read', 'mcp/files/rename', 'mcp/tests/sessions/list', 'mcp/tests/sessions/save', 'mcp/schools/events/list', 'mcp/schools/events/save', 'mcp/tests/prep', 'mcp/line/messages/list', 'mcp/line/messages/draft', 'mcp/line/outbox/draft']); // 書き込みの鍵で通す道（提出箱も。2026-11-27）（事務員の実行記録も。本人が会話で呼んだとき）
const MAX_BODY = 200000;
// 授業を作る・動かす・段階を変える道（調整中の写しをその場で直す。下の handleV2）
const LESSON_WRITES = /^(schedule\/lessons\/|mcp\/lessons\/|mcp\/notices\/send$|family\/lessons\/|student\/lessons\/|schedule\/events\/|mcp\/events\/|family\/events\/|student\/events\/|tests\/sessions\/|mcp\/tests\/)/; // 生徒のテストも写す（tentative-calendar.mjs）

// 毎日8時10分（Worker の定期実行）: まず台帳の控えを R2 に置き（その日の処理の前の姿）、終わった授業を実施済みにする。請求は自動で確定しない（代表が押す。2026-11-24 本人「請求の自動確定も代表が押す形にして」）。
// 締め切りを過ぎた仮予定を自動で確定することはしない（2026-10-27 本人「システム側で自動締切で授業を登録するなどは行わない」）
// 毎晩 22 時: 調整中・確認待ちの授業を代表のカレンダーへ写す（cf/v2/tentative-calendar.mjs。2026-11-14）
export async function runV2Nightly(env, now = Date.now()) {
  if (!env.DB2) return null;
  const c = { env, db: env.DB2, now, effects: [], actor: null, userAgent: 'scheduled' };
  try { await watchLineQuota(c); } catch (e) { console.error('line quota', String((e && e.message) || e).slice(0, 200)); } // LINE の通数の見張り（line-quota.mjs）。失敗しても続ける
  try { await remindStudentsTomorrow(c); if (c.effects.length) await deliverEffects(env, c.db, await recordEffects(c.db, c.effects, now), fetch, now); } catch (e) { console.error('student remind', String((e && e.message) || e).slice(0, 200)); } // 生徒本人への前の日の知らせ（line-student.mjs）
  return await syncTentativeCalendar(env, env.DB2, now);
}

// 10 分ごと: 時刻になった LINE の予約（line-booking.mjs）と招待の予約（invite-booking.mjs）を送り、途中で切れたカレンダーの続きを送る（effects-admin.mjs）。ほかのことはしない
export async function runV2Bookings(env, now = Date.now()) {
  if (!env.DB2) return null;
  const c = { env, db: env.DB2, now, effects: [], actor: null, userAgent: 'scheduled' };
  let line = null;
  try { const lc = { ...c, effects: [] }; line = await runLineBookings(lc, items => deliverEffects(env, c.db, items, fetch, now)); if (lc.effects.length) await deliverEffects(env, c.db, await recordEffects(c.db, lc.effects, now), fetch, now); } catch (e) { console.error('line bookings', String((e && e.message) || e).slice(0, 200)); } // 失敗しても、招待とカレンダーは続ける
  const booked = await runBookings(c, sendInviteNow, async () => { const items = c.effects.splice(0); return items.length ? deliverEffects(env, c.db, await recordEffects(c.db, items, now), fetch, now) : null; });
  try { await resumeCalendarEffects(env, c.db, now); } catch (e) { console.error('calendar resume', String((e && e.message) || e).slice(0, 200)); }
  return { ...booked, line };
}

export async function runV2Scheduled(env, now = Date.now()) {
  if (!env.DB2) return null;
  const c = { env, db: env.DB2, now, effects: [], actor: null, userAgent: 'scheduled' };
  let backup; try { backup = await backupToR2(env, c.db, now); } catch (e) { backup = { error: String((e && e.message) || e).slice(0, 200) }; } // 控えが取れなくても、ほかの処理は止めない（画面に「古い」と出る）
  const result = { confirmed: 0, backup };
  try { result.backupAlerts = await backupAlerts(c, backup); } catch (e) { result.backupAlerts = { error: String((e && e.message) || e).slice(0, 200) }; }
  try { result.settled = await settlePastLessons(c); } catch (e) { result.settled = { error: String((e && e.message) || e).slice(0, 200) }; }
  result.tests = await remindTestResults(c);
  try { result.lineRemind = await autoRemindToday(c); } catch (e) { result.lineRemind = { error: String((e && e.message) || e).slice(0, 200) }; } // 当日の朝の知らせ（グループ LINE の家族。cf/v2/line-remind.mjs）
  // 通帳の入金が請求とぴったり合ったものを入金済みに（cf/v2/bank-credits.mjs）。支払期限の知らせより先に
  try { const bc = { ...c, effects: [], queued: undefined }; result.bankAuto = await autoApplyCredits(bc, async () => deliverEffects(env, c.db, await recordEffects(c.db, bc.effects.splice(0), now), fetch, now)); } catch (e) { result.bankAuto = { error: String((e && e.message) || e).slice(0, 200) }; }
  try { result.payRemind = await autoPayRemind(c); } catch (e) { result.payRemind = { error: String((e && e.message) || e).slice(0, 200) }; } // 支払期限の 5 日前の知らせ（cf/v2/pay-remind.mjs）
  if (c.queued && c.queued.length) await deliverEffects(env, c.db, c.queued, fetch, c.now);
  try { result.lineQuota = await watchLineQuota(c); } catch (e) { result.lineQuota = { error: String((e && e.message) || e).slice(0, 200) }; } // LINE の通数の見張り（朝の知らせを送ったあとの数。cf/v2/line-quota.mjs）
  result.files = await cleanupFiles(c);
  if (c.effects.length) await deliverEffects(env, c.db, await recordEffects(c.db, c.effects, c.now),fetch,c.now);
  result.effects = await retryFailedEffects(env, c.db, c.now); // 送れなかったメール・カレンダーを送り直す（3 回まで）
  return result;
}

export async function handleV2(request, env, ctx, head = {}) {
  const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...head } });
  // ファイルの中身を送る・開く口だけは JSON ではない（cf/v2/files.mjs）
  const path = new URL(request.url).pathname.replace(/^\/v2\//, '');
  if (env.DB2 && (path === 'files/put' || path === 'files/get')) {
    try { return await handleTransfer(request, env, ctx, path, head); }
    catch { return reply(500, { ok: false, error: { code: 'server', message: '処理に失敗しました。もう一度お試しください' } }); }
  }
  // 公式 LINE からの知らせ（署名を生の中身で確かめるので JSON の道より先。cf/v2/line.mjs）
  if (path === 'line/webhook') {
    try { return await handleLineWebhook(request, env, ctx); }
    catch (e) { console.error('line webhook', e && e.stack || e); return reply(500, { ok: false }); }
  }
  if (request.method !== 'POST') return reply(405, { ok: false, error: { code: 'method', message: 'POST で送ってください' } });
  if (!env.DB2) return reply(503, { ok: false, error: { code: 'unavailable', message: '準備中です' } });
  const route = new URL(request.url).pathname.replace(/^\/v2\//, '');
  const handler = Object.prototype.hasOwnProperty.call(ROUTES, route) ? ROUTES[route] : null;
  if (!handler) return reply(404, { ok: false, error: { code: 'notFound', message: '操作が見つかりません' } });
  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) throw new Error('too large');
    body = text ? JSON.parse(text) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not object');
  } catch { return reply(400, { ok: false, error: { code: 'badRequest', message: '送った内容を読めませんでした' } }); }
  // スタッフのプレビューは表示だけ。読むだけの操作のほかは、ここですべて断る（書き込み・メール・ログアウト）
  if ((isPreviewToken(body.auth) || isPreviewToken(body.k)) && !PREVIEW_READS.has(route)) return reply(403, { ok: false, error: { code: 'preview', message: 'プレビュー中のため、変更はできません（表示だけです）' } });

  const c = { route, env, db: env.DB2, now: Date.now(), effects: [], actor: null, userAgent: request.headers.get('user-agent') || '', ip: request.headers.get('cf-connecting-ip') || '' }; // ip は問い合わせフォームの回数を数えるためだけ（site-inquiry.mjs。残さない）
  // 外のサービス（MCP）の鍵: 読むだけの操作を、代表のスタッフとして通す（cf/v2/service.mjs）
  if (body.serviceKey !== undefined) {
    if (!SERVICE_READS.has(route)) return reply(403, { ok: false, error: { code: 'service', message: 'この鍵では読むことしかできません（登録・変更は管理画面で）' } });
    const who = await serviceActor(c, body.serviceKey);
    if (!who) return reply(401, { ok: false, error: { code: 'badKey', message: '鍵が正しくありません' } });
    c.serviceStaff = who; delete body.serviceKey; delete body.auth;
  } else if (body.serviceWriteKey !== undefined) {
    // 書き込み用の鍵: mcp/ の道だけ（予定の保存・選んだ授業のお知らせ・日程の変更・入塾前の生徒の登録と、その読み戻し）
    if (!MCP_WRITES.has(route)) return reply(403, { ok: false, error: { code: 'service', message: 'この鍵で使えるのは MCP の書き込み用の操作だけです' } });
    const who = await serviceWriteActor(c, body.serviceWriteKey);
    if (!who) return reply(401, { ok: false, error: { code: 'badKey', message: '鍵が正しくありません' } });
    c.serviceStaff = who; c.serviceWrite = true; delete body.serviceWriteKey; delete body.auth;
  } else if (body.clerkKey !== undefined) {
    // 事務員の鍵: 下書き・未送信の直し・読み戻し・プレビュー・実行記録とお願いだけ（docs/CLERK.md 6 章）
    if (!CLERK_WRITES.has(route)) return reply(403, { ok: false, error: { code: 'service', message: '事務員の鍵で使えるのは、下書き・読み戻し・プレビュー・実行記録とお願いだけです' } });
    const who = await serviceClerkActor(c, body.clerkKey);
    if (!who) return reply(401, { ok: false, error: { code: 'badKey', message: '鍵が正しくありません' } });
    c.serviceStaff = who; c.serviceWrite = true; c.clerk = true; delete body.clerkKey; delete body.auth;
  }
  // 予定の終わりを過ぎた決定の授業を実施済みにしてから答える（cf/v2/schedule.mjs settlePastLessons）
  if (body.dryRun !== true) { try { await settlePastLessons(c); } catch (e) { console.error('settle', e && e.stack || e); } } // 試すだけの操作では何も変えない
  try {
    const result = await handler(c, body);
    if (c.effects.length || (c.queued && c.queued.length)) {
      const queued = (c.queued || []).concat(c.effects.length ? await recordEffects(c.db, c.effects, c.now) : []); // c.queued: 道の中で先に記録したメール（mcp/notices/send など）
      const finish = deliverEffects(env, c.db, queued,fetch,c.now).catch(() => {});
      c.finishing = finish; // 調整中の写しは、確定の予定の送信が済んでから直す（下）
      if (ctx && ctx.waitUntil) ctx.waitUntil(finish); else await finish;
    } else if (ctx && ctx.waitUntil && c.actor) {
      // 止まったままの送信があれば、この操作のついでに送る（応答は待たせない）
      ctx.waitUntil(sweepStaleEffects(env, c.db, c.now).catch(() => {}));
    }
    // 授業を作る・動かす・段階を変えたら、代表のカレンダーの調整中の写し（tentative-calendar.mjs）もその場で直す
    // （2026-11-27 本人「調整中のやつを登録したときに、カレンダーに調整中のやつが残ってるので二重で登録されちゃう」。毎晩 22 時を待つと、動かした前の時刻の写しが残る）。
    // 変わった授業の分だけ作り直す（中身が同じ写しは触らない）。応答は待たせない
    if (ctx && ctx.waitUntil && body.dryRun !== true && LESSON_WRITES.test(route)) {
      ctx.waitUntil(Promise.resolve(c.finishing).then(() => syncTentativeCalendar(env, c.db, Date.now())).catch(e => console.error('tentative sync', e && e.stack || e)));
    }
    return reply(200, { ok: true, ...(result || {}) });
  } catch (e) {
    if (e instanceof ApiError) return reply(e.status, { ok: false, error: { code: e.code, message: e.message, ...e.extra } });
    console.error('v2 error', route, e && e.stack || e);
    return reply(500, { ok: false, error: { code: 'server', message: '処理に失敗しました。もう一度お試しください' } });
  }
}
