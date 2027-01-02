// スタッフの「ホーム」（docs/UX_STRUCTURE.md 3。2026-11-27 に「今日」から改名）。開いてすぐ「対応すること」と今日・明日の授業が分かるように、ほかの領域の読み取りを1回にまとめる。
// 中身はそれぞれの領域の操作をそのまま呼ぶ（見える範囲の決まり＝講師は担当の分だけ、もそちらに任せる）。
import { requireStaff, rolesOf } from './staff.mjs';
import { todayJst, addDays, scheduleRoutes } from './schedule.mjs';
import { recordRoutes } from './records.mjs';
import { gradesRoutes } from './grades.mjs';
import { billingRoutes } from './billing.mjs';
import { failedEffectsCount } from './effects-admin.mjs';
import { lessonAlerts } from './alerts.mjs';
import { studentNewsWaiting } from './line-student.mjs';
import { quotaAlerts } from './line-quota.mjs';
import { openClerkAsks } from './clerk.mjs';
import { inboxWaiting } from './inbox.mjs';
import { testPrep } from './test-prep.mjs';
import { remindWaiting } from './line-remind.mjs';
import { payRemindWaiting } from './pay-remind.mjs';
import { lineInboxWaiting, lineUnread } from './line-inbox.mjs';
import { webInquiryWaiting } from './site-inquiry.mjs';
import { siteStats } from './site-stats.mjs';

export const homeRoutes = {
  'home/today': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher'), manager = rolesOf(me).includes('manager');
    const today = todayJst(c.now), tomorrow = addDays(today, 1);
    const [range, pending, reported, grades, fees, plans, near] = await Promise.all([
      scheduleRoutes['schedule/staff/range'](c, { ...b, from: today, to: tomorrow }),
      recordRoutes['records/pending'](c, b),
      recordRoutes['homework/reported'](c, b),
      gradesRoutes['grades/overview'](c, b),
      manager ? billingRoutes['billing/fees/list'](c, b) : null,
      manager ? c.db.prepare("select count(*) n from planLines where status = 'proposed'").first() : null,
      // まだ確定していない授業（調整中・確認待ち）のうち、5 日以内に来るものと日付を過ぎたもの。自動では確定も実施済みにもならないので、代表が確定するか動かす（規約 r9 第15条。2026-11-24 本人「自動確定しないようにしましょう」）
      manager ? c.db.prepare("select count(*) n from lessons where status = 'proposed' and date <= ?").bind(addDays(today, 5)).first() : null,
    ]);
    const failedEffects = manager ? await failedEffectsCount(c.db, c.now) : 0;
    // 前の月の請求で、まだ確定していない契約者（実施済みで未請求の授業か、未請求のキャンセル料がある）。請求は自動で確定しないので、代表が押す（2026-11-24 本人「請求の自動確定も代表が押す形にして」）。目安は翌月 3 日 15 時ごろ（規約第19条2項。2026-11-29 本人）
    const prevMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7), prevEnd = addDays(today.slice(0, 7) + '-01', -1);
    const unbilled = manager ? (await c.db.prepare(`select count(distinct s.familyId) n from students s where (
        exists (select 1 from lessons l where l.studentId = s.id and l.status = 'done' and l.invoiceId = '' and l.noCharge = 0 and l.kind <> '体験' and l.date <= ?)
        or exists (select 1 from cancellationFees f join lessons l on l.id = f.lessonId where f.studentId = s.id and f.invoiceId = '' and f.amount > 0 and l.date <= ?))
      and not exists (select 1 from invoices v where v.familyId = s.familyId and v.month = ? and v.status <> 'void')`).bind(prevEnd, prevEnd, prevMonth).first()).n : 0;
    // アラート（未公開・重複。cf/v2/alerts.mjs）: 対応することより上に出す。教室管理者だけ
    const alerts = manager ? [...await quotaAlerts(c), ...await lessonAlerts(c)] : []; // LINE の通数が少ないとき（line-quota.mjs）も同じ枠に
    // 事務員（AI）から代表への確認（docs/CLERK.md 5 章）。上限なし（2026-11-27 本人「上限なし」）
    const clerk = manager ? await openClerkAsks(c) : [];
    const prep = manager ? await testPrep(c) : []; // テスト前（3 週間以内に始まるテストと、14 日前からの対策の授業の数。cf/v2/test-prep.mjs）
    const inbox = manager ? await inboxWaiting(c) : 0; // 提出箱で振り分け待ちのファイル（cf/v2/inbox.mjs）
    const webNew = manager ? await webInquiryWaiting(c) : 0;
    const line = manager ? await lineUnread(c) + webNew : 0; // メニューの「LINE」の赤い丸（#line に並ぶ、まだ済んでいない連絡。下書きは入れない）
    const todo = [];
    // 名前は短い名詞（2026-11-27 本人「まだ確定していない授業とか…長い。未確定の授業、送信失敗、未登録のテスト結果」）
    const add = (key, label, count, link, note = '') => { if (count) todo.push({ key, label, count, link, note }); };
    // 予定の画面の「対応すること」を開いた状態で（2026-10-30 本人「押しても、カレンダーに飛ぶだけ…どんな連絡が来ているのか分からない」）
    if (manager) add('requests', '未対応の連絡', range.openRequests.length, '#schedule/todo', '変更・お休み・キャンセル');
    if (manager) add('invoices', `未確定の請求（${Number(prevMonth.slice(5))}月分）`, unbilled, '#billing', '3日 15時ごろに確定');
    if (manager && near) add('unsettled', '未確定の授業', near.n, '#schedule/todo', '5日以内と、日付を過ぎたもの');
    // 授業記録は努力義務（2026-10-27 本人「授業記録はあくまで努力義務程度に抑えておこうかな。もう管理の方で手間がかかってしまって、逆にシステムに苦しめられています」）: 書いていない記録は数えない。書きかけ（下書き）だけ出す
    add('records', '書きかけの記録', pending.lessons.filter(l => l.draft).length, '#records', '');
    add('handover', '未読の引き継ぎ', pending.unreadHandover, '#records');
    add('homework', '宿題の確認', reported.homework.length, '#records', '生徒・保護者が「できた」と知らせた');
    if (manager) add('sheets', '届いた成績票', grades.files.length, '#grades', '点数を取り込む');
    add('tests', '未登録のテスト結果', grades.pendingTests.length, '#grades');
    // 通帳の入金（cf/v2/bank-credits.mjs）: 外を読む役が渡した入金のうち、まだ入金済みでない請求と合って、代表が押していないもの
    if (manager) add('bank', '入金の確認', Number((await c.db.prepare("select count(*) n from bankCredits k join invoices v on v.id = k.invoiceId where k.status = 'open' and v.status in ('confirmed', 'reported')").first()).n || 0), '#billing', '通帳の入金');
    if (manager) add('payRemind', '期限を過ぎた授業料', await payRemindWaiting(c), '#payremind', '入金を確かめて知らせる');
    if (manager && fees) add('fees', 'キャンセル料の判断', fees.fees.filter(f => f.decision === 'pending' || f.reliefStatus === 'pending').length, '#billing');
    if (manager && plans) add('plans', '未承認の計画', plans.n, '#plans', '保護者の承認を待っている');
    // 明日の授業の知らせ（公式 LINE。docs/LINE.md 段 3）: LINE で届く家族のうち、まだ送っていない家族の数。押すと #remind で家族ごとに見て送る
    // 公式 LINE の個別のトークに届いて、まだ済んでいない文（段 4。line-inbox.mjs）。押すと #line で読み、返事を送る
    if (manager) add('lineInbox', 'LINE の連絡', await lineInboxWaiting(c), '#line', '個別のトーク');
    if (manager) add('webInquiry', 'ホームページの問い合わせ', webNew, '#line', 'フォームから'); // site-inquiry.mjs。LINE の連絡と同じ画面に並ぶ
    if (manager) add('remind', '明日の知らせ', await remindWaiting(c), '#remind', '公式 LINE で送る');
    if (manager) add('studentLine', '生徒への知らせ', await studentNewsWaiting(c), '#studentline', '決まった・変わった授業を LINE で');
    if (manager) add('effects', '送信失敗', failedEffects, '#effects', 'メール・カレンダー。送り直せます');
    // 提出箱に入って 1 日以上振り分けられていないファイル（2026-11-28。事務員の振り分け漏れ・塾の資料でないものが入った、に気づくため。docs/MATERIALS.md）
    if (manager) add('inboxStale', '未振り分けのファイル', Number((await c.db.prepare("select count(*) n from inboxItems where status = 'new' and createdAt < ?").bind(new Date(c.now - 86400e3).toISOString()).first()).n || 0), '#clerk/inbox', '提出箱に 1 日以上');
    // 最終受講日を過ぎた退塾の予定（在籍の「退会」は代表が押す。2026-10-28 本人「最終受講日のあとに代表が押す」）
    if (manager) { const leave = (await c.db.prepare("select id, familyName, givenName from students where leaveOn <> '' and leaveOn < ? and status <> 'left' order by leaveOn").bind(today).all()).results;
      add('withdrawal', '退塾を終える', leave.length, leave.length === 1 ? '#student=' + encodeURIComponent(leave[0].id) + '/basic' : '#students', leave.map(s => [s.familyName, s.givenName].filter(Boolean).join(' ')).join('・') + '（最終受講日を過ぎました）'); }
    const pendingIds = new Set(pending.lessons.map(l => l.id));
    const name = Object.fromEntries(range.students.map(s => [s.id, s.name])), staff = Object.fromEntries(range.staff.map(s => [s.id, s.name]));
    const lessons = range.lessons.filter(l => ['held', 'proposed', 'decided', 'done'].includes(l.status)).sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start))
      .map(l => ({ id: l.id, date: l.date, start: l.start, minutes: l.minutes, subject: l.subject, kind: l.kind, status: l.status, asked: l.asked, confirmBy: l.confirmBy, deliveryMode: l.deliveryMode, meetUrl: l.meetUrl, version: l.version,
        studentId: l.studentId, studentName: name[l.studentId] || '', staffName: staff[l.staffId] || '', needsRecord: pendingIds.has(l.id) }));
    return { today, tomorrow, nowMs: c.now, alerts, clerk, inbox, line, testPrep: prep, todo, lessons, live: range.live, site: manager ? await siteStats(c) : null };
  },
};
