import { familyTarget, targetRefs } from '../../assets/v2/family-target.js';
// 予定（3段目）。授業は行を消さずに状態で表す（migrations-v2/0003_schedule.sql）。
// 段階（2026-10-14 本人決定、2026-10-16 実装。Kura issues/stepwise-lesson-stages、規約 r9 第13〜15条。0026_lesson_stages.sql）:
//   下書き（held。塾だけ）→ 調整中（proposed・askedAt 空。お互いに見える。締め切りなし・メールなし・自動で確定しない）
//   → 確認待ち（proposed・askedAt あり。1 回のお願いで締め切りを 1 つ・メール 1 通）→ 確定（decided）
// - 教室管理者: 下書きを作る・調整中として見せる・確認をお願いする・確定（合意の記録つき）・下書きに戻す・日時の変更・お休み・キャンセル・実施済み・削除（入力ミス）
// - 講師: 自分の担当の授業を見る・実施済みにする・自分の休みを登録する
// - 保護者: 予定を見る、確認待ちの授業に「この日程で大丈夫」（確定）、「変更・お休みの連絡」、予定の共有（テスト・行事・授業ができない日）
// - 生徒: 予定を見る、「変更・お休みの連絡」（許されていれば）、予定の共有
// - 締め切りで自動に確定することはしない（2026-10-27 本人。前からの締め切りつきの授業も、2026-11-24 本人「自動確定しないようにしましょう」で処理ごと外した）。確定は代表が押すか、保護者の「この日程で大丈夫」
// 2通り（2026-10-27 本人「大雑把に言えば２通りでいい…LINEとかで日程の調整をしたら、両者の合意が取れたらそれを塾側がシステムに反映する。あるいは、既に合意されている日程をシステムからリンクを送って…承認お願いします…スムーズであるというのが何よりも大事」）:
//   ① LINE・対面で合意した日時を、塾が「確定」で入れる（send: 'decide'）
//   ② 塾が日程を送り、保護者が保護者ページで「承認する」（send: 'ask'。締め切り・自動確定なし）
//   受講計画書に入らない授業も、その授業への合意があれば請求する（cf/v2/lesson-plan.mjs。受講計画書には足さない。2026-10-27 本人「自動で受講計画に足すのはやめましょう」）
// カレンダー・Meet と保護者へのメールは、切り替え（settings.live）まで実際には行わない（effects に held で残る）。
import { isTrialKind, needKind, assertFirm, leftWord, fail, newId, iso, audit, sha256Hex, selectIn, CONTRACTOR } from './util.mjs';
import { requireStaff, rolesOf } from './staff.mjs';
import { requireFamily } from './family.mjs';
import { isLive } from './accounts.mjs';
import { createCancelFee, dropCancelFee, usesRate, setRateFee, lessonFee, parseParts, cancelRuleFrom, rateMonths } from './plan-calc.mjs';
import { ratePct } from '../../assets/v2/cancel-rate.js';
import { isPreviewToken, previewSubject } from './preview.mjs';
import { extrasFor } from './plan-extra.mjs';
import { openTickets, ticketUse, whyNot, pickTicket } from './ticket-calc.mjs';
import { dropTentative } from './tentative-calendar.mjs';
import { schoolEventsFor } from './school-events.mjs';
import { LINE_TYPES, lineRecipients, lineLabel } from './line-send.mjs';
import { studentAck } from './line-student.mjs';
import { historyOf, snapshot, REASON_FOR } from './lesson-history.mjs';

const CAL_PREFIX = '【塾】';
const ACTIVE = ['held', 'proposed', 'decided', 'done'];
const DAY = 86400e3;

// ---- 日本時間の日付と時刻 ----
export const todayJst = now => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
export const nowHmJst = now => new Date(now + 9 * 3600e3).toISOString().slice(11, 16); // 今の時刻（日本時間、HH:MM）
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const nextMonthStart = d => { const [y, m] = d.split('-').map(Number); return (m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0')) + '-01'; };
const toMin = hm => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
const startMs = (date, start) => Date.parse(date + 'T' + start + ':00+09:00');
// 決定した授業は、予定の終わりの時刻を過ぎたら実施済みにする（2026-10-27 本人「授業予定時刻が過ぎたら自動で実施済みに変えること…
// 手間を減らして管理するためのツールが逆に登録などの煩雑な操作を増やしてしまっている」）。毎晩の処理と、操作のたびに（cf/v2/index.mjs）。
// 実施しなかった授業（欠席など）は、請求・給与に入る前なら、あとからキャンセル・お休みにできる
export async function settlePastLessons(c) {
  const rows = (await c.db.prepare("select id, date, start, minutes from lessons where status = 'decided' and date <= ?").bind(todayJst(c.now)).all()).results
    .filter(l => startMs(l.date, l.start) + Number(l.minutes || 0) * 60000 <= c.now);
  if (!rows.length) return 0;
  const now = iso(c.now);
  await c.db.batch(rows.flatMap(l => [
    // 版（version）は上げない: 状態が変わるだけで、開いている画面の操作（キャンセルの記録など）を古い版として断らない
    c.db.prepare("update lessons set status = 'done', updatedAt = ? where id = ? and status = 'decided'").bind(now, l.id),
    c.db.prepare("update lessonRequests set status = 'done', resolvedAt = ?, resolvedBy = 'auto', updatedAt = ?, version = version + 1 where lessonId = ? and status = 'open' and kind = 'late'").bind(now, now, l.id),
  ]));
  await audit({ ...c, actor: null }, 'lessonAutoDone', '', { ids: rows.map(l => l.id) });
  return rows.length;
}
// 実施済みでも、請求・給与に入っていなければ直せる（自動で実施済みにした授業の欠席など）
const settledOpen = l => l.status === 'done' && !l.invoiceId && !l.payrollId;
export const freeDeadline = date => Date.parse(date + 'T23:00:00+09:00') - DAY; // 前日23時
const overlap = (a, b) => a.date === b.date && toMin(a.start) < toMin(b.start) + Number(b.minutes) && toMin(b.start) < toMin(a.start) + Number(a.minutes);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const validTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(t || ''));

// 確認待ちの締め切り（規約 r9 第14条4項）: 1 回のお願いで 1 つにそろえる（締め切りが授業ごとにずれて「確定しました」が毎晩届かないように）。
// お知らせから 3 日以上あと（翌月以降の授業だけなら今月25日と遅い方）、かつ締め切りを置く授業すべての 2 日前まで。
// 2 日前が 3 日後より前に来る近い授業（直前の提案）には締め切りを置かない（第15条1項。無回答では確定せず、「この日程で大丈夫」か合意の記録で確定する）
// 締め切りは付けない（2026-10-27。返事がなければ LINE で聞く。自動では確定しない）。下の式は前に付けていた締め切りの説明として残す
export function confirmByFor(dates, today, requested) {
  return dates.map(() => '');
}
export function confirmByFor20261014(dates, today, requested) {
  const min = addDays(today, 3);
  let base = min;
  if (requested) { if (!validDate(requested) || requested < min) fail('badConfirmBy', '締め切りはお知らせから3日以上あとの日付にしてください'); base = requested; }
  else if (dates.every(d => d >= nextMonthStart(today))) { const d25 = today.slice(0, 8) + '25'; if (d25 > base) base = d25; }
  const far = dates.filter(d => addDays(d, -2) >= min).sort();
  if (!far.length) return dates.map(() => '');
  const limit = addDays(far[0], -2), by = base < limit ? base : limit;
  return dates.map(d => addDays(d, -2) >= min ? by : '');
}
// 段階（画面の言葉）: draft 下書き / adjusting 調整中 / asking 確認待ち / decided 確定 / done・rested・cancelled
export const stageOf = l => l.status === 'held' ? 'draft' : l.status === 'proposed' ? (l.askedAt ? 'asking' : 'adjusting') : l.status;

// ---- 見せ方 ----
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
export function lessonView(l, extra = {}) {
  return { id: l.id, studentId: l.studentId, staffId: l.staffId, date: l.date, start: l.start, minutes: l.minutes, subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode,
    noticeState: l.noticeState || '', noticeAt: l.noticeAt || '', status: l.status, locked: !!(l.invoiceId || l.payrollId), stage: stageOf(l), asked: !!l.askedAt, confirmBy: l.confirmBy, meetUrl: l.meetUrl, lateStart: !!l.lateStart, lostMinutes: Number(l.lostMinutes || 0), noCharge: !!l.noCharge, ...(l.ticketId ? { ticket: true } : {}), version: l.version, ...(l.voidedAt ? { voided: true } : {}), ...extra };
}
// 連絡を受けた時刻（新しい決まりの取消料）。b.noNotice = 連絡なし（''）。b.receivedAt は ISO か 'YYYY-MM-DDTHH:MM'（日本時間）。空なら fallback（ふつうは今）
export function noticeAt(c, b, fallback) {
  if (b.noNotice === true) return '';
  const raw = String(b.receivedAt || '');
  if (!raw) return fallback === undefined ? iso(c.now) : fallback;
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? Date.parse(raw + ':00+09:00') : Date.parse(raw);
  if (isNaN(ms)) fail('badTime', '連絡を受けた時刻を確かめてください');
  if (ms > c.now + 60e3) fail('futureTime', '連絡を受けた時刻が、今より先になっています');
  return iso(ms);
}
// 保護者へのお知らせに添える取消料の説明
const hm = t => new Date(Date.parse(t) + 9 * 3600e3).toISOString().slice(11, 16);
const feeText = (fee, what) => !fee ? '' : `\n${what}は ${fee.amount.toLocaleString('ja-JP')}円です（${fee.parts.map(p => p.receivedAt ? `${hm(p.receivedAt)} にご連絡、率 ${ratePct(p.rate)}%` : 'ご連絡がなかったため率 100%').join('・')}）。`;
const requestView = r => ({ id: r.id, lessonId: r.lessonId, kind: r.kind, note: r.note, fromKind: r.fromKind, receivedAt: r.receivedAt, status: r.status });
const eventView = e => ({ id: e.id, studentId: e.studentId, kind: e.kind, date: e.date, dateTo: e.dateTo, start: e.start, end: e.end, title: e.title, createdByKind: e.createdByKind, version: e.version, ...(e.schoolEventId ? { schoolEventId: e.schoolEventId, schoolBreak: e.schoolBreak } : {}) });

// ---- カレンダー（切り替え前は held） ----
// 予定の仮の目印（予定ができたら Apps Script が本物の ID「…@google.com」を書き戻す）。目印はそのまま Google の予定 ID に使うので、
// 使える文字は英小文字 a-v と数字だけ（base32hex）。2026-10-14 まで使っていた「swv2…」は w が使えず、作成が毎回断られていた（Kura 調査 #195）。
// 「swv2…」が残っている行も仮の目印として扱い、作り直すときは新しい形の目印にする
export const CAL_MARK = 'v2m';
export const isCalMarker = id => !!id && !String(id).includes('@') && /^(swv2|v2m)/.test(String(id));
export async function calendarEffect(c, kind, lesson, studentName) {
  const live = await isLive(c);
  if (kind !== 'delete') await dropTentative(c, lesson.id, live); // 確定の予定を作る・直すときは、調整中の予定（tentative-calendar.mjs）をその場で消す
  if (kind === 'delete') {
    if (lesson.calendarEventId && !isCalMarker(lesson.calendarEventId)) c.effects.push({ kind: 'calendarDelete', eventId: lesson.calendarEventId, audience: 'calendar', held: !live });
    return '';
  }
  const marker = lesson.calendarEventId && !isCalMarker(lesson.calendarEventId) ? lesson.calendarEventId : CAL_MARK + sha256Hex(lesson.id + ':' + c.now).slice(0, 40);
  const end = new Date(startMs(lesson.date, lesson.start) + lesson.minutes * 60000).toISOString();
  const body = { summary: CAL_PREFIX + studentName + 'さん ' + (lesson.subject || '授業') + ' (' + (lesson.deliveryMode === 'online' ? 'オンライン' : '対面') + ')',
    start: { dateTime: new Date(startMs(lesson.date, lesson.start)).toISOString(), timeZone: 'Asia/Tokyo' }, end: { dateTime: end, timeZone: 'Asia/Tokyo' },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] }, extendedProperties: { private: { stepwiseLesson: lesson.id } } };
  const wantMeet = lesson.deliveryMode === 'online';
  if (kind === 'create' || isCalMarker(marker)) {
    body.id = marker;
    if (wantMeet) body.conferenceData = { createRequest: { requestId: marker, conferenceSolutionKey: { type: 'hangoutsMeet' } } };
    c.effects.push({ kind: 'calendarCreate', marker, body, wantMeet, audience: 'calendar', held: !live });
  } else c.effects.push({ kind: 'calendarPatch', marker, body, wantMeet, audience: 'calendar', held: !live });
  return marker;
}
// 保護者あての短いお知らせ（中身は保護者ページで見る）。切り替え前は held
// page: 保護者ページの開く画面（例 'confirm' → …/family/#confirm。ログインしていなければ、ログインのあとその画面へ）
export const FAMILY_URL = 'https://www.stepwise-education.jp/family/';
export async function familyNotice(c, studentId, subject, text, page = 'money', notice = null, extra = {}) {
  const s = await c.db.prepare('select f.id familyId, f.email, f.testOnly, f.status from students s join families f on f.id = s.familyId where s.id = ?').bind(studentId).first();
  if (!s || s.status !== 'active') return false;
  // LINE でつながった保護者がいれば、その型は LINE で送り、メールは止める（docs/LINE.md 段 2。cf/v2/line-send.mjs）
  // 承諾の控え（extra.alsoLine）は LINE とメールの両方に送る（契約の書面を渡したしるしをメールにも残す）
  // lineOnly: LINE でつながっていなければ何も送らない（メールを増やさない知らせ。入金確認）
  const { alsoLine, lineOnly, ...mailExtra } = extra; extra = mailExtra;
  const line = (notice && LINE_TYPES.has(notice.type)) || alsoLine ? await lineRecipients(c, s.familyId) : [];
  // メールの形。LINE で送る知らせにも付けておき、今月の通数を使い切っていたらこれで送る（effects.mjs の deliverLine）
  const mail = s.email ? { kind: 'mail', to: s.email, name: 'ステップワイズ個別指導', subject: '【ステップワイズ】' + subject, body: text + (text.includes('保護者ページ') ? '' : '\n保護者ページでご確認ください。') + '\n\n確認する：\n' + FAMILY_URL + (page ? '#' + page : '') + '\n\nご不明な点・変更のご希望は、いつものLINEまたは mugilives@gmail.com へご連絡ください。', replyTo: 'mugilives@gmail.com', notice, testOnly: !!s.testOnly, audience: 'family', held: !(await isLive(c)) , ...extra} : null;
  if (line.length) {
    // 控えの「このメールに添付しています」は、LINE では「メールにも添付してお送りしています」に（2026-11-30。LINE の控えにメールと書いてあった）
    const lineBody = text.replace('書面の控えを、このメールに添付しています。', '書面の控えは、メールにも添付してお送りしています。');
    c.effects.push({ kind: 'line', to: line.map(x => x.lineId), names: line.map(x => x.displayName), familyId: s.familyId, text: '【ステップワイズ】' + subject + '\n\n' + lineBody + '\n\n▼ 確認する\n' + FAMILY_URL + (page ? '#' + page : ''), notice: alsoLine ? null : notice, audience: 'family', held: !(await isLive(c)), ...(alsoLine ? { mailToo: true } : mail && !lineOnly ? { fallback: mail } : {}) });
    if (!alsoLine) return true;
  }
  if (lineOnly) return false;
  if (!mail) return line.length > 0;
  c.effects.push(mail);
  return true;
}
// Bind the exact notice to the lessons it covers (including the MCP sender).
export async function notifySchedule(c,studentId,text,ids) {
  const rows=[];
  for(const id of ids) {const l=await c.db.prepare('select * from lessons where id = ?').bind(id).first();if(l)rows.push(l);}
  const noticeId=newId('notice');
  await c.db.batch(rows.map(l=>c.db.prepare("update lessons set noticeState = 'pending', noticeAt = '', noticeId = ? where id = ? and askedAt = ?").bind(noticeId,l.id,l.askedAt)));
  const sent=await familyNotice(c,studentId,'授業の日程の承認のお願い',text,
    familyTarget('confirm',{student:studentId,month:rows[0]?.date.slice(0,7)}),
    {type:'schedule',targets:rows.map(l=>({id:l.id,askedAt:l.askedAt,noticeId}))});
  if(!sent) await c.db.batch(rows.map(l=>c.db.prepare("update lessons set noticeState = 'hold' where id = ? and askedAt = ?").bind(l.id,l.askedAt)));
}
// 確定した授業の日時を変えたときのお知らせ（会話の AI の dry_run でも同じ文を見せる。mcp/lessons/reschedule）
export const MOVED_SUBJECT = '授業の日時を変更しました';
export const movedText = (name, l, n) => `${name}さん ${l.subject}の授業の日時を変更しました。\n変更前: ${l.date} ${l.start}（${l.minutes}分）\n変更後: ${n.date} ${n.start}（${n.minutes}分）`;
// 同じ家族の授業をまとめて動かしたときのお知らせ（2026-12-09 本人。1 コマごとに 1 通だったのを、同じ操作の分は 1 通に）。rows: [{ name, l, n }]
// 1 件なら 1 件のときの文とまったく同じ。きょうだいの授業が混じるときは、授業ごとに名前を付ける
export function movedManyText(rows) {
  if (rows.length === 1) return movedText(rows[0].name, rows[0].l, rows[0].n);
  const one = new Set(rows.map(r => r.name)).size === 1;
  return (one ? rows[0].name + 'さんの' : '') + `授業 ${rows.length}件の日時を変更しました。\n\n`
    + rows.map(r => `${one ? '' : r.name + 'さん '}${r.l.subject}\n変更前: ${r.l.date} ${r.l.start}（${r.l.minutes}分）\n変更後: ${r.n.date} ${r.n.start}（${r.n.minutes}分）`).join('\n\n') + '\n'; // 終わりの空行: あとに続く「保護者ページでご確認ください。」を最後の授業から離す
}
// 授業の 1 行（お知らせの本文・LINE に貼る文）
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const mdText = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8)) + '(' + WD[new Date(d + 'T00:00:00Z').getUTCDay()] + ')';
const endText = (start, minutes) => { const m = toMin(start) + Number(minutes); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
export const lessonLine = l => `・${mdText(l.date)} ${l.start}〜${endText(l.start, l.minutes)} ${l.subject}${l.kind && l.kind !== '通常' ? '（' + l.kind + '）' : ''}`;
// 「確定で入れる」「確定する」で、受講計画を超える授業を確かめる文（2026-10-27 本人「システム側で、受講計画を超える授業ですが承認しますか？って確認を入れればいい」）
// 受講計画のない期間の授業と、承認待ちの受講計画に入る授業は確かめない（超えるものがない）
export const overPlanWarnings = (lessons, extras) => lessons.filter(l => extras[l.id] && extras[l.id].fee && extras[l.id].inPeriod)
  .map(l => `${mdText(l.date)} ${l.start} ${l.subject}は受講計画を超える授業です（1回 ${Number(extras[l.id].fee).toLocaleString('ja-JP')}円）`);
// 確認のお願いの本文（メールと LINE で同じ）。lessons は締め切り（confirmBy）を付けたあとの行
export function askText(name, lessons) {
  const extra = lessons.filter(l => l.extraFee);
  // 段落を分ける（2026-11-30 本人。LINE のお知らせは改行で見やすく）
  let t = `${name}さんの授業の日程です。ご確認のうえ、承認をお願いします。\n\n` + lessons.map(l => lessonLine(l) + (l.extraFee ? `（受講計画の外・1回 ${Number(l.extraFee).toLocaleString('ja-JP')}円）` : '')).join('\n') + '\n\n';
  if (extra.length) t += '「受講計画の外」の授業は、承認すると、この授業料で受講します。\n\n';
  return t + '下のリンクから「承認する」を押すと、この日時で確定します。\nご都合の悪い授業は、その授業を押してお知らせください。';
}
// スタッフ（教室管理者）あてのお知らせ
export async function staffNotice(c, subject, text) {
  const rows = (await c.db.prepare("select email, roles from staff where status = 'active'").all()).results.filter(r => rolesOf(r).includes('manager'));
  for (const r of rows) c.effects.push({ kind: 'mail', to: r.email, name: 'ステップワイズ', subject: '[ステップワイズ] ' + subject, body: text + '\n\nhttps://www.stepwise-education.jp/staff/', audience: 'staff' });
}

// ---- 読み書きの共通 ----
async function getLesson(c, id) { const l = await c.db.prepare('select * from lessons where id = ?').bind(String(id || '')).first(); if (!l) fail('notFound', '授業が見つかりません', 404); return l; }
const sameVersion = (row, b) => { if (Number(b.version) !== Number(row.version)) fail('conflict', 'ほかの操作で変わりました。画面を更新してください', 409); };
async function studentRow(c, id) { const s = await c.db.prepare('select * from students where id = ?').bind(String(id || '')).first(); if (!s) fail('notFound', '生徒が見つかりません', 404); return s; }
export async function setLesson(c, l, patch) {
  const cols = Object.keys(patch);
  const saved = await c.db.prepare(`update lessons set ${cols.map(k => k + ' = ?').join(', ')}, updatedAt = ?, version = version + 1 where id = ? and version = ?`)
    .bind(...cols.map(k => patch[k]), iso(c.now), l.id, l.version).run();
  if(!saved.meta?.changes) fail('conflict','ほかの操作で日程が変わりました。画面を更新してください',409);
  return { ...l, ...patch, version: l.version + 1 };
}
export async function closeRequests(c, lessonId, kinds, by) {
  await c.db.prepare(`update lessonRequests set status = 'done', resolvedAt = ?, resolvedBy = ?, updatedAt = ?, version = version + 1 where lessonId = ? and status = 'open' and kind in (${kinds.map(() => '?').join(', ')})`)
    .bind(iso(c.now), by, iso(c.now), lessonId, ...kinds).run();
}

// チケットを使う授業を直す・代わりに行うとき: 直したあとの日・科目・長さでも、そのチケットが使えるか（cf/v2/ticket-calc.mjs）
async function ticketWhy(c, lesson, ticketId, exceptId) {
  const t = await c.db.prepare('select * from tickets where id = ?').bind(ticketId).first();
  return whyNot(t, lesson, (await ticketUse(c.db, lesson.studentId, exceptId))[ticketId] || {});
}
// 授業の中身の確かめ（作る・直す共通）
export function lessonFields(b, base = {}) {
  const out = { ...base };
  for (const k of ['date', 'start', 'minutes', 'subject', 'kind', 'deliveryMode', 'staffId']) if (b[k] !== undefined) out[k] = b[k];
  out.minutes = Number(out.minutes);
  if (!validDate(out.date) || !validTime(out.start)) fail('badTime', '日付と開始時刻を確かめてください');
  if (!Number.isInteger(out.minutes) || out.minutes < 15 || out.minutes > 480) fail('badMinutes', '授業の長さは15〜480分にしてください');
  if (toMin(out.start) + out.minutes > 24 * 60) fail('badTime', '日をまたぐ授業は登録できません');
  out.subject = String(out.subject || '').trim(); if (!out.subject || out.subject.length > 30) fail('badSubject', '科目を入れてください');
  out.kind = String(out.kind || '通常').trim().slice(0, 20) || '通常';
  if (!['in_person', 'online'].includes(out.deliveryMode)) fail('badMode', '授業の形式（対面・オンライン）を選んでください');
  out.staffId = String(out.staffId || '');
  return out;
}
// 重なりの確かめ。同じ生徒の授業が重なれば断る。同じ講師は2人までなら確かめを求め、3人以上なら断る（対面・オンラインとも。共通規約 r15 第4条）。休み・授業ができない日は、force がなければ確かめを求める
// New onboarding accounts need confirmed preparation before a future assignment.
// Actual past work remains recordable; legacy accounts keep their current behaviour.
async function checkEmploymentAssignment(c,x,meeting=false) {
 if(!x.staffId||Date.parse(x.date+'T'+x.start+':00+09:00')<=c.now)return;
 const s=await c.db.prepare('select s.* from staff s join employmentProfiles p on p.staffId=s.id where s.id=?').bind(x.staffId).first();
 if(!s||s.contractType!=='employee')return;
 const agreed=await c.db.prepare("select 1 from employmentContracts where staffId=? and status='agreed' and startDate<=? and endDate>=?").bind(s.id,x.date,x.date).first();
 if(!s.employmentAccess||s.status!=='active'||!agreed)fail('employmentNotReady','この講師の契約・勤務準備を代表が確認してから、新しい担当を登録してください',409);
 if(meeting) {
  const r=await c.db.prepare('select * from staffRates where staffId=? and startsOn<=? order by startsOn desc limit 1').bind(s.id,x.date).first();
  if(!r?.meetingConfigured||!r.meetingHourly)fail('meetingNotReady','面談の給与を本人へ書面で示し、時給を設定してから担当を登録してください',409);
 }
}
// 「動かない」授業: 確認待ち（保護者に確認をお願いした）・確定・実施済み。同じ講師の 3 人同時は、これらの間では作らない
export const firmLesson = l => ['decided', 'done'].includes(l.status) || (l.status === 'proposed' && !!l.askedAt);
// 確認をお願いする・確定するときの見張り（2026-11-27 本人「調整中なのに重ねたりとかしづらいというのはシステムの欠陥」）。
// 下書き・調整中は 3 人重ねて考えられる（checkConflicts は要確認で止めるだけ）。動かない授業にするときは、動かない授業どうしで 3 人同時にならないこと
export async function assertFirmPairs(c, rows) {
  if (!rows.length) return;
  const dates = [...new Set(rows.map(x => x.date))], ids = new Set(rows.map(x => x.id));
  const others = (await c.db.prepare(`select * from lessons where date in (${dates.map(() => '?').join(', ')}) and status in ('proposed', 'decided', 'done')`).bind(...dates).all()).results.filter(l => !ids.has(l.id) && firmLesson(l));
  const firm = others.concat(rows);
  for (const x of rows) {
    const same = firm.filter(o => o.id !== x.id && o.staffId && o.staffId === x.staffId && overlap(o, x));
    if (same.some((o, k) => same.some((p, m) => m > k && overlap(o, p)))) fail('overlap', `${x.date} ${x.start} は同じ講師の授業が3つ重なります。確認をお願いする・確定する前に、2人までにしてください（調整中のあいだは重ねておけます）`, 409);
  }
}
export async function checkConflicts(c, candidates, { force, exceptId = '', exceptIds = [], more = [], alongside = [], firm = false } = {}) {
  for(const x of candidates)await checkEmploymentAssignment(c,x);
  // 入れる授業が動かない授業か（直す授業は今の状態で決める。新しく作るのは firm を渡したときだけ）
  const before = exceptId ? await c.db.prepare('select status, askedAt from lessons where id = ?').bind(exceptId).first() : null;
  const firmNew = firm || (!!before && firmLesson(before));
  const dates = [...new Set(candidates.map(x => x.date))];
  const q = `(${dates.map(() => '?').join(', ')})`;
  const lessons = (await c.db.prepare(`select * from lessons where date in ${q} and status in ('held', 'proposed', 'decided', 'done') and id <> ?`).bind(...dates, exceptId).all()).results.filter(l => !exceptIds.includes(l.id)); // exceptIds: 一緒に動かす授業（動かす前の場所は数えない。動かした先は alongside で渡す）
  const offs = (await c.db.prepare(`select * from staffUnavailability where date in ${q}`).bind(...dates).all()).results;
  const events = (await c.db.prepare(`select * from sharedEvents where kind = 'unavailable' and date <= ? and dateTo >= ?`).bind(dates.slice().sort().at(-1), dates.slice().sort()[0]).all()).results;
  const errors = [], warnings = [...more];
  candidates.forEach((x, i) => {
    const others = lessons.concat(alongside, candidates.filter((_, j) => j !== i));
    if (others.some(o => o.studentId === x.studentId && overlap(o, x))) errors.push(`${x.date} ${x.start} は同じ生徒の授業と重なっています`);
    // 同じ講師の授業の重なり: 2人まで（2人同時は確かめずに通す。2026-11-07 本人「その確認は不要」）。オンラインも同じ（2026-10-27 本人「オンラインも例外なく1:2まで行える」）。給与は講師が働いた時間で数える（重なりは1回。cf/v2/payroll.mjs）
    const same = x.staffId ? others.filter(o => o.staffId === x.staffId && overlap(o, x)) : [];
    // 3 人同時: 下書き・調整中なら要確認（承知なら入れられる。確認をお願いする・確定するときに 2 人までにする）。動かない授業なら断る。
    // 動かない授業どうしで 3 人になるかは、確認・確定の側（assertFirmPairs）で見る
    if (same.some((o, k) => same.some((p, m) => m > k && overlap(o, p)))) (firmNew ? errors : warnings).push(firmNew ? `${x.date} ${x.start} は同じ講師の授業が3つ重なります（同時の授業は2人まで）` : `${x.date} ${x.start} は同じ講師の授業が3つ重なります（調整中のあいだは入れられます。確認をお願いする・確定する前に2人までにしてください）`);
    const span = o => o.start ? { date: o.date, start: o.start, minutes: toMin(o.end) - toMin(o.start) } : { date: o.date, start: '00:00', minutes: 1440 };
    if (offs.some(o => (!o.staffId || o.staffId === x.staffId) && overlap(span(o), x))) warnings.push(`${x.date} ${x.start} は講師の休みに入っています`);
    if (events.some(e => e.studentId === x.studentId && e.date <= x.date && x.date <= e.dateTo && (!e.start || overlap({ date: x.date, start: e.start, minutes: toMin(e.end) - toMin(e.start) }, x)))) warnings.push(`${x.date} ${x.start} は生徒が「授業ができない」と共有した日です`);
  });
  if (errors.length) fail('overlap', [...new Set(errors)].join('。'), 409);
  if (warnings.length && !force) fail('needForce', [...new Set(warnings)].join('。') + '。それでも登録しますか？', 409, { needForce: true });
}

// 講師が見てよい生徒（担当中か、前後90日に担当した生徒）
async function teacherStudentIds(c, staffId) {
  const today = todayJst(c.now);
  return (await c.db.prepare('select distinct studentId from lessons where staffId = ? and date between ? and ?').bind(staffId, addDays(today, -90), addDays(today, 90)).all()).results.map(r => r.studentId);
}

// ---- 生徒・保護者からの「変更・お休みの連絡」 ----
// いつ押したかで選べるものが決まる。rest と cancel は受け付けた時点で授業の状態を変える
export function choicesFor(l, now) {
  if (l.status === 'proposed') return ['move', 'rest'];
  if (l.status !== 'decided') return [];
  if (now <= freeDeadline(l.date)) return ['move', 'rest'];
  return now < startMs(l.date, l.start) ? (Number(l.lostMinutes || 0) ? ['cancel'] : ['late', 'cancel']) : [];
}
export const LATE_MINUTES = [10, 15, 20, 30, 45, 60];
async function lessonRequest(c, studentIds, who, b) {
  const l = await getLesson(c, b.lessonId);
  if (!studentIds.includes(l.studentId) || l.status === 'held') fail('notFound', '授業が見つかりません', 404);
  const kind = String(b.kind || ''), note = String(b.note || '').trim();
  if (!choicesFor(l, c.now).includes(kind)) fail('notNow', kind === 'move' || kind === 'rest' ? '前日23時を過ぎたため、日時の変更・お休みは連絡できません。画面を更新してください' : 'この授業には今この連絡はできません。画面を更新してください', 409);
  if (note.length > 500) fail('tooLong', '500文字以内で書いてください');
  // 遅刻の連絡: 遅れる分数を選ぶ。届いた時点で反映する（2026-11-30 本人「連絡が届いた時点で自動的に遅らせる設計…人が連絡の確認をするのを待たない」。規約 第15条）
  const lateMin = kind === 'late' ? Number(b.lateMinutes) : 0;
  if (kind === 'late' && (!LATE_MINUTES.includes(lateMin) || lateMin >= Number(l.minutes))) fail('badMinutes', '遅れる分数を選んでください');
  if (kind !== 'late' && (kind !== 'rest' || l.status !== 'proposed') && !note) fail('needNote', kind === 'move' ? '希望の日時などを書いてください' : '理由を書いてください');
  if ((await c.db.prepare("select 1 from lessonRequests where lessonId = ? and status = 'open' and kind = ?").bind(l.id, kind).first())) return { lesson: lessonView(l), replayed: true };
  const id = newId('rq'), s = await studentRow(c, l.studentId), name = fullName(s);
  const stmts = [c.db.prepare('insert into lessonRequests (id, lessonId, studentId, kind, note, fromKind, fromId, receivedAt, status, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, l.id, l.studentId, kind, kind === 'late' ? `${lateMin}分遅れる` + (note ? '：' + note : '') : note, who.kind, who.id, iso(c.now), ['rest', 'late'].includes(kind) ? 'done' : 'open', iso(c.now), iso(c.now))];
  let next = l;
  if (kind === 'rest' || kind === 'cancel') {
    next = { ...l, status: kind === 'rest' ? 'rested' : 'cancelled', version: l.version + 1 };
    stmts.push(c.db.prepare('update lessons set status = ?, updatedAt = ?, version = version + 1 where id = ? and version = ?').bind(next.status, iso(c.now), l.id, l.version));
    if (l.status === 'decided') await calendarEffect(c, 'delete', l, name);
  }
  await c.db.batch(stmts);
  // 取消料: 新しい決まりは連絡を受けた今の時刻で自動に計算。今までの決まりは開始前の連絡なので規定額 1,000円（判断は教室管理者）
  let fee = null;
  if (kind === 'cancel') { if (await usesRate(c.db, l)) fee = await setRateFee(c, l, 'cancel', Number(l.minutes), iso(c.now)); else await createCancelFee(c, l, 'late', iso(c.now)); }
  // 遅刻: 授業は予定の時刻に終わり、遅れる分は行わない時間（授業料に入れない）。新しい決まりは、届いた時刻の負担率で取消料（今までの決まりは時刻だけ）
  if (kind === 'late') { next = await setLesson(c, l, { lostMinutes: lateMin }); if (await usesRate(c.db, l)) fee = await setRateFee(c, l, 'tardy', lateMin, iso(c.now)); }
  const lateStart = kind === 'late' ? endText(l.start, lateMin) : '';
  const when = `${l.date.slice(5).replace('-', '/')} ${l.start}〜（${l.subject}）`, from = who.kind === 'family' ? name + 'さんの保護者' : name + 'さん';
  const title = { move: '日時の変更のお願い', rest: 'お休みの連絡', late: '遅刻の連絡', cancel: 'キャンセル' }[kind];
  await staffNotice(c, `【${title}】${name}さん`, `${from}から${title}が届きました。\n${when}${l.status === 'proposed' ? (l.askedAt ? '（確認待ち）' : '（調整中）') : ''}\n${kind === 'late' ? `${lateMin}分遅れます。${lateStart}〜${endText(l.start, l.minutes)} の授業にしました（届いた時点で反映。終わりの時刻は変えない）。${fee ? `取消料 ${fee.amount.toLocaleString('ja-JP')}円。` : ''}${note ? '\n内容: ' + note : ''}` : note ? '内容: ' + note : ''}${kind === 'cancel' ? (fee ? `\n前日23時を過ぎた連絡です（キャンセル料 ${fee.amount.toLocaleString('ja-JP')}円）。` : '\n前日23時を過ぎた連絡です（キャンセル料の対象）。') : ''}`);
  // 保護者に LINE で受け付けを返す（2026-11-30 本人「両方作る」。押した記録が LINE に残る。メールは増やさない）。生徒本人からの連絡も保護者に知らせる。
  // 生徒本人の連絡で取消料がかかるときだけは、LINE でつながっていない家族にもメールで必ず知らせる（規約 第12条4項。2026-12-29 本人「キャンセル料が発生するようなものに関しては連絡が行くように」）
  // 今までの決まりの授業は、塾が金額を決める前（判断待ち）でも、連絡があったことをその時点で知らせる
  const waiting = kind === 'cancel' && !fee ? await c.db.prepare("select amount from cancellationFees where lessonId = ? and decision = 'pending'").bind(l.id).first() : null;
  const feeByStudent = who.kind === 'student' && Number((fee || waiting || {}).amount || 0) > 0;
  const ack = { move: ['日時の変更のお願いを受け付けました', '塾から代わりの日時をお知らせします。'], rest: ['お休みの連絡を受け付けました', 'この授業はお休みになりました。'], late: ['遅刻の連絡を受け付けました', `${lateStart}〜${endText(l.start, l.minutes)} の授業になります（終わりの時刻は変わりません）。${kind === 'late' && fee ? `\n遅れる${lateMin}分の取消料は ${fee.amount.toLocaleString('ja-JP')}円です（ご連絡の時刻の負担率 ${ratePct(fee.parts.find(p => p.reason === 'tardy').rate)}%）。次の請求に入ります。` : ''}`],
    cancel: ['キャンセルの連絡を受け付けました', fee ? `キャンセル料 ${fee.amount.toLocaleString('ja-JP')}円 は、次の請求に入ります。` : feeByStudent ? '前日23時を過ぎたご連絡のため、キャンセル料の対象です。金額は塾で確かめてお知らせします。' : '塾に伝わりました。'] }[kind];
  const told = await familyNotice(c, s.id, ack[0], `${name}さんの授業${who.kind === 'student' ? '（生徒さん本人からの連絡）' : ''}\n${lessonLine(l)}${kind === 'late' ? `\n${lateMin}分遅れる${note ? '：' + note : ''}` : note ? '\n内容：' + note : ''}\n\n${ack[1]}`,
    familyTarget('schedule', { student: s.id, month: l.date.slice(0, 7), kind: 'lesson', refs: next.id + '.' + next.version }), { type: 'requestAck', targets: [{ id: l.id, ...(feeByStudent ? { version: next.version } : {}) }] }, { lineOnly: !feeByStudent });
  // 生徒本人が出した連絡なら、本人の LINE にも受け付けを返す（料金は書かない。line-student.mjs）
  if (who.kind === 'student') await studentAck(c, l, kind, ack[0], kind === 'late' ? `${lateStart}〜${endText(l.start, l.minutes)} の授業になります（終わりの時刻は変わりません）。` : kind === 'cancel' ? '塾に伝わりました。' : ack[1]);
  await audit(c, 'lessonRequest:' + kind, l.id, { request: id, from: l.status });
  return { lesson: lessonView(next), request: { id, kind, status: ['rest', 'late'].includes(kind) ? 'done' : 'open' }, ...(kind === 'late' ? { late: { minutes: lateMin, start: lateStart, end: endText(l.start, l.minutes) } } : {}), ...(fee ? { fee: { amount: fee.amount } } : {}), ...(feeByStudent ? { familyTold: told } : {}) };
}
// 取り下げ: 開始前なら、日時の変更・開始を遅らせたいのお願いを取り下げられる。お休み・キャンセルは授業を決定に戻す
async function withdrawRequest(c, studentIds, b) {
  const r = await c.db.prepare('select * from lessonRequests where id = ?').bind(String(b.requestId || '')).first();
  if (!r || !studentIds.includes(r.studentId)) fail('notFound', '連絡が見つかりません', 404);
  const l = await getLesson(c, r.lessonId);
  if (l.voidedAt) fail('closed', 'この連絡はもう対応が済んでいます', 409); // 登録を取り消した授業は、連絡の取り下げで戻さない
  if (c.now >= startMs(l.date, l.start)) fail('started', '授業が始まっているため、取り下げられません', 409);
  if (r.status === 'withdrawn') return { lesson: lessonView(l) };
  let next = l;
  if (['rest', 'cancel'].includes(r.kind) && l.status === (r.kind === 'rest' ? 'rested' : 'cancelled')) {
    const back = (await c.db.prepare("select decidedAt from lessons where id = ?").bind(l.id).first()).decidedAt ? 'decided' : 'proposed';
    next = await setLesson(c, l, { status: back });
    if (r.kind === 'cancel') await dropCancelFee(c, l.id);
    if (back === 'decided') next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'create', next, fullName(await studentRow(c, l.studentId))) });
  } else if (r.status !== 'open') fail('closed', 'この連絡はもう対応が済んでいます', 409);
  await c.db.prepare("update lessonRequests set status = 'withdrawn', updatedAt = ?, version = version + 1 where id = ?").bind(iso(c.now), r.id).run();
  await audit(c, 'lessonRequestWithdraw', l.id, { request: r.id, ...(next.status !== l.status ? { from: l.status, to: next.status } : {}) });
  return { lesson: lessonView(next) };
}

// ---- 日時の変更の案（確定した授業。2026-11-30 本人「こちらが一方的に日時を変える形になってしまいましたね」→ 案 1） ----
// 塾が新しい日時を案として出し、保護者が「この日時で承認する」を押したら授業が動く。承認されるまで、授業はもとの日時で確定のまま
const offerView = o => ({ id: o.id, date: o.date, start: o.start, minutes: Number(o.minutes), note: o.note, status: o.status, answerNote: o.answerNote, createdAt: o.createdAt, answeredAt: o.answeredAt });
// 今の授業に効く案: 出したときの版のまま・確定のまま・どちらの日時も始まっていない
export const offerLive = (o, l, now) => !!o && !!l && o.status === 'open' && Number(o.lessonVersion) === Number(l.version) && l.status === 'decided' && startMs(l.date, l.start) > now && startMs(o.date, o.start) > now;
export const MOVE_OFFER_SUBJECT = '授業の日時の変更の案';
export const moveOfferText = (name, l, n, note) => `${name}さんの授業の日時について、変更の案をお送りします。\n\n今の予定\n${lessonLine(l)}\n\n変更の案\n${lessonLine({ ...l, date: n.date, start: n.start, minutes: n.minutes })}${note ? '\n\n塾から：' + note : ''}\n\n下のリンクから「この日時で承認する」を押すと、変更が確定します。承認いただくまでは、今の予定のままです。`;
async function offerMove(c, b) {
  await requireStaff(c, b, 'manager');
  const l = await getLesson(c, b.id); sameVersion(l, b);
  if (l.status !== 'decided') fail('badStatus', '確定した授業だけ、変更の案を出せます（調整中・確認待ちは「日時・内容を直す」）');
  if (startMs(l.date, l.start) <= c.now) fail('started', '始まった授業には、変更の案を出せません');
  const n = lessonFields({ date: b.date, start: b.start, minutes: b.minutes }, l);
  if (n.date === l.date && n.start === l.start && n.minutes === Number(l.minutes)) fail('same', '今の日時と同じです');
  if (startMs(n.date, n.start) <= c.now) fail('past', '変更の案は、これからの日時にしてください');
  await checkConflicts(c, [{ ...n, studentId: l.studentId }], { force: !!b.force, exceptId: l.id });
  const note = String(b.note || '').trim().slice(0, 500), now = iso(c.now), id = newId('mv');
  const req = await c.db.prepare("select id from lessonRequests where lessonId = ? and kind = 'move' and status = 'open' order by receivedAt desc").bind(l.id).first();
  // 前に出した案は取り下げて、新しい案だけを残す
  await c.db.batch([
    c.db.prepare("update lessonMoves set status = 'withdrawn', updatedAt = ?, version = version + 1 where lessonId = ? and status = 'open'").bind(now, l.id),
    c.db.prepare('insert into lessonMoves (id, lessonId, studentId, requestId, lessonVersion, date, start, minutes, note, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, l.id, l.studentId, req ? req.id : '', l.version, n.date, n.start, n.minutes, note, 'staff:' + c.actor.id, now, now)]);
  const text = moveOfferText(fullName(await studentRow(c, l.studentId)), l, n, note);
  const sent = await familyNotice(c, l.studentId, MOVE_OFFER_SUBJECT, text,
    familyTarget('schedule', { student: l.studentId, month: l.date.slice(0, 7), kind: 'lesson', refs: l.id + '.' + l.version }), { type: 'moveOffer', targets: [{ id }] });
  await audit(c, 'lessonMoveOffer', l.id, { offer: id, date: n.date, start: n.start, minutes: n.minutes });
  return { offer: offerView({ id, date: n.date, start: n.start, minutes: n.minutes, note, status: 'open', answerNote: '', createdAt: now, answeredAt: '' }), sent, lineText: `【ステップワイズ】${MOVE_OFFER_SUBJECT}\n\n${text}\n${FAMILY_URL}#schedule` };
}
async function withdrawMove(c, b) {
  await requireStaff(c, b, 'manager');
  const o = await c.db.prepare('select * from lessonMoves where id = ?').bind(String(b.offerId || '')).first();
  if (!o) fail('notFound', '案が見つかりません', 404);
  await c.db.prepare("update lessonMoves set status = 'withdrawn', updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(iso(c.now), o.id).run();
  await audit(c, 'lessonMoveWithdraw', o.lessonId, { offer: o.id });
  return {};
}
// 保護者の返事: accept=true で授業を案の日時に動かす。見送るときは、ご都合のよい日時などを添える（連絡は開いたまま。塾が次の案を出す）
async function answerMove(c, me, b) {
  const mine = (await c.db.prepare('select id from students where familyId = ?').bind(me.id).all()).results.map(r => r.id);
  const o = await c.db.prepare('select * from lessonMoves where id = ?').bind(String(b.offerId || '')).first();
  if (!o || !mine.includes(o.studentId)) fail('notFound', '案が見つかりません', 404);
  const l = await getLesson(c, o.lessonId);
  if (!offerLive(o, l, c.now)) fail('stale', o.status === 'accepted' ? 'この案は承認済みです' : 'この案は使えなくなりました（塾が取り下げたか、授業が変わりました）。画面を読み直してください', 409);
  const name = fullName(await studentRow(c, l.studentId)), now = iso(c.now), who = 'family:' + me.id;
  const n = { ...l, date: o.date, start: o.start, minutes: Number(o.minutes) };
  if (b.accept !== true) {
    const note = String(b.note || '').trim().slice(0, 500);
    if (!note) fail('needNote', 'ご都合のよい日時などを書いてください');
    const r = await c.db.prepare("update lessonMoves set status = 'declined', answerNote = ?, answeredAt = ?, answeredBy = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(note, now, who, now, o.id).run();
    if (!r.meta?.changes) fail('conflict', 'この案は使えなくなりました。画面を読み直してください', 409);
    await staffNotice(c, `【日時の変更の案】${name}さん`, `${name}さんの保護者が、日時の変更の案を見送りました。\n今の予定: ${lessonLine(l).slice(1)}\n案: ${lessonLine(n).slice(1)}\n保護者から: ${note}`);
    await audit(c, 'lessonMoveDecline', l.id, { offer: o.id });
    return { declined: true };
  }
  // 案を出したあとに、ほかの授業が入って重なったら確定しない（講師の休みなどの確かめは、案を出すときに塾が済ませている）
  try { await checkConflicts(c, [n], { force: true, exceptId: l.id }); }
  catch (e) { if (e && e.code === 'overlap') fail('taken', 'この日時はほかの予定と重なったため、承認できませんでした。塾からの連絡をお待ちください', 409); throw e; }
  let next = await setLesson(c, l, { date: n.date, start: n.start, minutes: n.minutes });
  await c.db.prepare("update lessonMoves set status = 'accepted', answeredAt = ?, answeredBy = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(now, who, now, o.id).run();
  next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'patch', next, name) });
  await closeRequests(c, l.id, ['move', 'late'], who);
  await staffNotice(c, `【日時の変更】${name}さん`, `${name}さんの保護者が、日時の変更の案を承認しました。授業を動かしました。\n変更前: ${lessonLine(l).slice(1)}\n変更後: ${lessonLine(next).slice(1)}`);
  // LINE に記録を残す（押したあとの完了の画面とは別に。メールは増やさない）
  await familyNotice(c, l.studentId, '授業の日時を変更しました', `${name}さんの授業の日時を、承認いただいた日時に変更しました。\n\n変更後\n${lessonLine(next)}\n\n変更前\n${lessonLine(l)}`,
    familyTarget('schedule', { student: l.studentId, month: next.date.slice(0, 7), kind: 'lesson', refs: next.id + '.' + next.version }), { type: 'lesson', targets: [{ id: l.id, version: next.version }] }, { lineOnly: true });
  await audit(c, 'lessonMoveAccept', l.id, { offer: o.id, before: { date: l.date, start: l.start, minutes: l.minutes }, after: snapshot(next) });
  return { accepted: true, lesson: lessonView(next) };
}
// 授業ごとの案（保護者には今効く案だけ。スタッフには返事待ちと、見送られた最後の案も）
async function offersFor(c, lessonIds, lessons, staff) {
  if (!lessonIds.length) return {};
  const set = new Set(lessonIds), byId = Object.fromEntries(lessons.map(l => [l.id, l])), out = {};
  const first = lessons.map(l => l.date).sort()[0];
  const rows = (await c.db.prepare(`select m.* from lessonMoves m join lessons l on l.id = m.lessonId where m.status in ('open', 'declined') and l.date >= ? order by m.createdAt`).bind(first).all()).results.filter(o => set.has(o.lessonId));
  for (const o of rows) {
    const l = byId[o.lessonId];
    if (o.status === 'open' && offerLive(o, l, c.now)) out[o.lessonId] = offerView(o);
    else if (staff && o.status === 'declined') out[o.lessonId] = offerView(o);
  }
  return out;
}

// 生徒・保護者が見る予定（未送信の仮予定は見せない。講師名・メモは出さない）
// 保護者・生徒が見る面談（2026-12-04 本人「保護者から見れるように」「加えて生徒からも見える必要がありますね」）。
// 出すのは日時・長さ・形式・Meet のリンクだけ。題名（title）と面談の記録は塾の中のメモなので出さない（前日の LINE の知らせと同じ決まり。docs/LINE.md 10 章）。
// 取りやめた面談と、登録していない相手（familyId が空・withName）の面談は出ない。
// onlyStudentId（生徒ページ）: その生徒の面談と、生徒を決めていない家族の面談（代表の画面の登録は生徒を決めないので、家族の生徒みんなに出す）。きょうだいの面談は出さない。
async function portalMeetings(c, familyId, from, to, onlyStudentId = '') {
  if (!familyId) return [];
  const rows = (await c.db.prepare("select id, studentId, date, start, minutes, deliveryMode, meetUrl from meetings where familyId = ? and status = 'scheduled' and date between ? and ? order by date, start").bind(familyId, from, to).all()).results;
  return rows.filter(m => !onlyStudentId || !m.studentId || m.studentId === onlyStudentId)
    .map(m => ({ id: m.id, studentId: m.studentId || '', date: m.date, start: m.start, minutes: m.minutes, deliveryMode: m.deliveryMode, meetUrl: m.meetUrl || '' }));
}
// 休校（2027-01-02 本人「塾の休みっていうか休校ですよね」）: 教室全体・終日の休みの日付だけを、保護者・生徒の予定に出す。
// 講師ひとりの休み・時間帯だけの休み・メモ（理由）は塾の中のことなので出さない
async function closedDates(c, from, to) {
  return (await c.db.prepare("select distinct date from staffUnavailability where staffId = '' and start = '' and date between ? and ? order by date").bind(from, to).all()).results.map(r => r.date);
}
async function familyScheduleOf(c, studentIds, from, to, familyId = '', onlyStudentId = '') {
  const meetings = await portalMeetings(c, familyId, from, to, onlyStudentId), closures = await closedDates(c, from, to);
  if (!studentIds.length) return { lessons: [], events: [], requests: [], meetings, closures };
  const q = `(${studentIds.map(() => '?').join(', ')})`;
  const lessons = (await c.db.prepare(`select * from lessons where studentId in ${q} and date between ? and ? and status <> 'held' and voidedAt = '' order by date, start`).bind(...studentIds, from, to).all()).results;
  const events = (await c.db.prepare(`select * from sharedEvents where studentId in ${q} and dateTo >= ? and date <= ? order by date`).bind(...studentIds, from, to).all()).results
    .concat(await schoolEventsFor(c.db, (await c.db.prepare(`select id, school, grade, status, testOnly from students where id in ${q}`).bind(...studentIds).all()).results, from, to)).sort((x, y) => x.date.localeCompare(y.date));
  const ids = lessons.map(l => l.id);
  // 授業の id を1つずつ渡さない（D1 は1回の問い合わせに渡せる値が100個まで。2026-10-27 授業が100件を超えて予定が開かなくなった）
  const requests = ids.length ? (await c.db.prepare(`select r.* from lessonRequests r join lessons l on l.id = r.lessonId where l.studentId in ${q} and l.date between ? and ? and l.status <> 'held' and l.voidedAt = '' and r.status <> 'withdrawn' order by r.receivedAt`).bind(...studentIds, from, to).all()).results : [];
  // 新しい決まりの授業で、開始を遅らせる・キャンセルを選べるものには、取消料の計算に使う1回の授業料を添える（画面で今の金額を出す）
  const quote = {};
  for (const l of lessons) if (choicesFor(l, c.now).includes('cancel') && await usesRate(c.db, l)) quote[l.id] = await lessonFee(c.db, l);
  // 承認待ちの授業のうち、受講計画書の回数を超える分（承認すると追加になる。1回の授業料）
  const extra = {};
  const offers = await offersFor(c, ids, lessons, false);
  for (const sid of studentIds) { const asking = lessons.filter(l => l.studentId === sid && stageOf(l) === 'asking'); if (asking.length) Object.assign(extra, await extrasFor(c.db, sid, asking)); }
  return {
    lessons: lessons.map(l => { const v = lessonView(l, { choices: choicesFor(l, c.now), requests: requests.filter(r => r.lessonId === l.id).map(requestView), ...(l.id in quote ? { feeBase: quote[l.id] } : {}), ...(extra[l.id] && extra[l.id].fee ? { extraFee: extra[l.id].fee, ...(extra[l.id].inPeriod ? { overPlan: true } : {}) } : {}), ...(extra[l.id] && extra[l.id].pending ? { planPending: true } : {}), ...(offers[l.id] ? { offer: offers[l.id] } : {}) }); delete v.staffId; return v; }),
    events: events.map(eventView),
    meetings,
    closures,
  };
}
function range(b, today) {
  const from = validDate(b.from) ? b.from : addDays(today, -7), to = validDate(b.to) ? b.to : addDays(today, 62);
  if (to < from || Date.parse(to) - Date.parse(from) > 400 * DAY) fail('badRange', '期間を確かめてください');
  return { from, to };
}
export async function studentByLink(c, b) {
  // スタッフのプレビュー（読むだけ。書き込みは index.mjs の入口で断る）
  if (isPreviewToken(b.k)) { const s = await previewSubject(c, b.k, 'student'); if (!s) fail('badLink', 'プレビューの期限が切れました。管理画面からもう一度開いてください', 401); return s; }
  const code = String(b.k || '');
  const s = code && code.length <= 100 ? await c.db.prepare("select * from students where linkCode = ? and linkCode not like 'off.%' and status <> 'left'").bind(code).first() : null;
  if (!s) fail('badLink', '専用リンクが正しくありません。先生から届いたリンクを開き直してください', 401);
  c.actor = { kind: 'student', id: s.id };
  return s;
}
const studentMay = (s, key) => { try { return JSON.parse(s.permissions || '{}')[key] !== false; } catch { return true; } };
const EVENT_KINDS = ['test', 'event', 'unavailable'];
export function eventInput(b) {
  const kind = String(b.kind || ''), date = String(b.date || ''), dateTo = String(b.dateTo || b.date || ''), title = String(b.title || '').trim();
  if (!EVENT_KINDS.includes(kind)) fail('badKind', '種類を選んでください（テスト・行事・授業ができない日）');
  if (!validDate(date) || !validDate(dateTo) || dateTo < date || Date.parse(dateTo) - Date.parse(date) > 62 * DAY) fail('badDate', '日付を確かめてください');
  const start = b.start ? String(b.start) : '', end = b.end ? String(b.end) : '';
  if ((start || end) && (!validTime(start) || !validTime(end) || end <= start)) fail('badTime', '時間帯を確かめてください（開始 < 終了）');
  if (title.length > 60 || (kind !== 'unavailable' && !title)) fail('needTitle', '内容を60文字以内で入れてください（例: 2学期中間テスト）');
  return { kind, date, dateTo, start, end, title };
}
export async function addEvent(c, studentId, by, b) {
  const { kind, date, dateTo, start, end, title } = eventInput(b);
  const id = newId('ev');
  await c.db.prepare('insert into sharedEvents (id, studentId, kind, date, dateTo, start, end, title, createdByKind, createdById, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, studentId, kind, date, dateTo, start, end, title, by.kind, by.id, iso(c.now), iso(c.now)).run();
  await audit(c, 'eventAdd', id, { kind });
  return { event: eventView(await c.db.prepare('select * from sharedEvents where id = ?').bind(id).first()) };
}
async function deleteEvent(c, studentIds, by, b) {
  const e = await c.db.prepare('select * from sharedEvents where id = ?').bind(String(b.id || '')).first();
  if (!e || (studentIds && !studentIds.includes(e.studentId))) fail('notFound', '予定が見つかりません', 404);
  await c.db.prepare('delete from sharedEvents where id = ?').bind(e.id).run();
  await audit(c, 'eventDelete', e.id);
  return {};
}

// ---- 段階を進める（下書き → 調整中 → 確認待ち）----
// 選んだ授業（b.studentId の、今日以降の、stages のどれか）。1 つでも合わなければ何もしない
export async function pickedLessons(c, b, stages) {
  const s = await studentRow(c, b.studentId), today = todayJst(c.now);
  const ids = Array.isArray(b.lessonIds) ? [...new Set(b.lessonIds.map(String))] : [];
  if (!ids.length) fail('needIds', '授業を選んでください');
  if (ids.length > 200) fail('tooMany', '一度に選べるのは200件までです');
  const rows = await selectIn(c.db, 'select * from lessons where id in {in}', ids);
  const problems = ids.map(id => {
    const l = rows.find(r => r.id === id);
    return !l ? { lessonId: id, problem: 'notFound' } : l.studentId !== s.id ? { lessonId: id, problem: 'otherStudent' } : !stages.includes(stageOf(l)) ? { lessonId: id, problem: 'badStage', stage: stageOf(l) } : l.date < today ? { lessonId: id, problem: 'past' } : null;
  }).filter(Boolean);
  if (problems.length) fail('badTargets', problems.some(p => p.problem === 'badStage') ? 'ほかの操作で段階が変わった授業が入っています。画面を読み直してください（何も変えていません）' : '選んだ授業に扱えないものがあります。画面を読み直してください（何も変えていません）', 409, { problems });
  return { s, rows: rows.slice().sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start)), today };
}
const draftsLeft = async (c, sid) => Number((await c.db.prepare("select count(*) n from lessons where studentId = ? and status = 'held' and date >= ?").bind(sid, todayJst(c.now)).first()).n || 0);
// 入塾前の生徒の「体験」の授業は、そのまま確定にして Google カレンダーに入れる（メールなし）
async function decideTrial(c, s, rows) {
  assertFirm(s, rows);
  for (const l of rows) {
    const r = await c.db.prepare("update lessons set status = 'decided', confirmBy = '', askedAt = '', decidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where id = ? and status in ('held', 'proposed')").bind(iso(c.now), 'staff:' + c.actor.id, iso(c.now), l.id).run();
    if (!r.meta || !r.meta.changes) continue;
    const now = await getLesson(c, l.id);
    await c.db.prepare('update lessons set calendarEventId = ? where id = ?').bind(await calendarEffect(c, 'create', now, fullName(s)), l.id).run();
  }
  await audit(c, 'scheduleSend', s.id, { count: rows.length, trial: true });
  return { sent: rows.length, decided: rows.length, trial: true, left: await draftsLeft(c, s.id) };
}
// LINE に貼る文（件名・本文・保護者ページの「日程の確認」。開くとログインのあとその画面）
const lineForLine = text => `【ステップワイズ】${text}\n${FAMILY_URL}#confirm`;
async function askLessons(c, b) {
  await requireStaff(c, b, 'manager');
  const { s, rows, today } = await pickedLessons(c, b, ['draft', 'adjusting']);
  await assertFirmPairs(c, rows); // 確認待ちにする前に、同じ講師の 3 人同時をなくす
  if (s.trial) return decideTrial(c, s, rows);
  const extras = await extrasFor(c.db, s.id, rows);
  const bys = confirmByFor(rows.map(l => l.date), today, b.confirmBy || ''), now = iso(c.now);
  const res = await c.db.batch(rows.map((l, i) => c.db.prepare("update lessons set status = 'proposed', confirmBy = ?, askedAt = ?, updatedAt = ?, version = version + 1 where id = ? and version = ? and status in ('held', 'proposed') and askedAt = ''").bind(bys[i], now, now, l.id, l.version)));
  if (res.some(r => !r.meta || !r.meta.changes)) {
    // 途中でほかの操作が入った: 変えた分を元に戻して止める
    await c.db.batch(rows.map((l, i) => res[i] && res[i].meta && res[i].meta.changes ? c.db.prepare('update lessons set status = ?, confirmBy = ?, askedAt = ?, updatedAt = ?, version = version + 1 where id = ?').bind(l.status, l.confirmBy, '', now, l.id) : null).filter(Boolean));
    fail('conflict', 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）', 409);
  }
  const text = askText(fullName(s), rows.map((l, i) => ({ ...l, confirmBy: bys[i], extraFee: (extras[l.id] || {}).fee || 0 })));
  await notifySchedule(c, s.id, text, rows.map(l=>l.id));
  await audit(c, 'lessonsAsk', s.id, { count: rows.length, confirmBy: bys.find(Boolean) || '' });
  return { sent: rows.length, asked: rows.length, confirmBy: bys.find(Boolean) || '', near: bys.filter(x => !x).length, lineText: lineForLine(text), left: await draftsLeft(c, s.id) };
}
// 保護者の「この日程で大丈夫」（規約 r9 第14条1項の合意）: 画面で見ていた確認待ちの授業（id と版）をそのまま確定する。
// 見ていたものと違えば（版が変わった・確認待ちでない・連絡を出している）、何も確定しない
async function agreeLessons(c, me, b) {
  const picks = Array.isArray(b.lessons) ? b.lessons.slice(0, 100) : [];
  if (!picks.length) fail('needIds', '確定する授業がありません');
  const mine = (await c.db.prepare('select id from students where familyId = ?').bind(me.id).all()).results.map(r => r.id);
  const rows = [];
  for (const p of picks) {
    const l = await c.db.prepare('select * from lessons where id = ?').bind(String((p && p.id) || '')).first();
    if (!l || !mine.includes(l.studentId)) fail('notFound', '授業が見つかりません', 404);
    if (Number(p.version) !== Number(l.version) || stageOf(l) !== 'asking') fail('conflict', '日程が変わった授業があります。画面を読み直してください（まだ確定していません）', 409);
    if (c.now >= startMs(l.date, l.start)) fail('started', '始まっている授業が入っています。画面を読み直してください', 409);
    if ((await c.db.prepare("select 1 from lessonRequests where lessonId = ? and status = 'open'").bind(l.id).first())) fail('hasRequest', '連絡を出している授業が入っています。塾の返事をお待ちください', 409);
    rows.push(l);
  }
  const who = String(me.guardianName || '').slice(0, 60);
  if(new Set(rows.map(l=>l.id)).size!==rows.length) fail('duplicate','同じ授業が重複しています');
  const cases=rows.map(()=>'(id = ? and version = ?)').join(' or ');
  const params=rows.flatMap(l=>[l.id,l.version]);
  const guard="status = 'proposed' and askedAt <> '' and not exists (select 1 from lessonRequests r where r.lessonId = lessons.id and r.status = 'open')";
  const saved=await c.db.prepare("update lessons set status = 'decided', decidedAt = ?, decidedBy = ?, agreement = ?, updatedAt = ?, version = version + 1 where ("+cases+") and "+guard+" and (select count(*) from lessons where ("+cases+") and "+guard+") = ?")
    .bind(iso(c.now),'family:'+me.id,'保護者ページ「承認する」'+(who?'（'+who+'）':''),iso(c.now),...params,...params,rows.length).run();
  if(Number(saved.meta?.changes)!==rows.length) fail('conflict','日程が変わりました。画面を読み直してください（まだ確定していません）',409);
  const done=[];
  for(const l of rows) {
    const st=await studentRow(c,l.studentId), next=await getLesson(c,l.id);
    const marker=await calendarEffect(c,'create',next,fullName(st));
    await c.db.prepare('update lessons set calendarEventId = ? where id = ?').bind(marker,l.id).run();
    done.push({...next,calendarEventId:marker});
    await audit(c,'lessonAgree',l.id);
  }
  const bySid = {}; done.forEach(l => { (bySid[l.studentId] = bySid[l.studentId] || []).push(l); });
  for (const [sid, list] of Object.entries(bySid)) { const s = await studentRow(c, sid); await staffNotice(c, `【日程の確認】${fullName(s)}さん`, `${fullName(s)}さんの保護者が日程を承認しました。次の授業を確定しました。\n${list.map(lessonLine).join('\n')}`); }
  return { decided: done.length, lessons: done.map(l => lessonView(l)) };
}

// 仮置き（調整中。承認のお願いを出していない）のまま取り消した授業か。やる予定だった授業ではないので、予定表にも生徒のページにも出さない（行と監査の記録は残る）。
// 確認待ち・確定・実施済みから取り消した授業は「取り消し」で残す（2027-01-02 本人「ほんとはやる予定だったんだけど、それが難しくなったとか…だったら残しとく意味がある…ただ単に仮置きして」）
export const draftVoid = l => !!l.voidedAt && l.voidedFrom === 'proposed' && !l.askedAt;
// 登録の取り消しができるか（管理画面と MCP の下見で同じ確かめ）。止めるときは理由を返す
export async function voidCheck(c, l) {
  if (l.voidedAt) fail('badStatus', 'この登録はもう取り消してあります');
  if (!['proposed', 'decided', 'done'].includes(l.status)) fail('badStatus', l.status === 'held' ? '下書きは「削除」で消してください' : '登録を取り消せるのは、調整中・確認待ち・確定・実施済みの授業です（お休み・キャンセルにした授業はそのまま）');
  if (l.invoiceId) fail('invoiced', 'この授業は請求書に入っているため、取り消せません。先に請求のページで、その請求書を取り消してください', 409);
  if (l.payrollId) fail('paid', 'この授業は給与の明細に入っているため、取り消せません。先に給与のページで、その明細を取り消してください', 409);
  if ((await c.db.prepare("select 1 from cancellationFees where lessonId = ? and invoiceId <> ''").bind(l.id).first())) fail('invoiced', 'この授業の取消料を請求しているため、取り消せません。先に請求のページで、その請求書を取り消してください', 409);
  if ((await c.db.prepare("select 1 from lessonRecords where lessonId = ? and status = 'published'").bind(l.id).first())) fail('hasRecord', 'この授業は記録を公開しているため、取り消せません。行っていない授業なら、先に記録を取り消してください', 409);
}
// 取り消しで塾のカレンダーから消える予定があるか
export const voidCalendar = l => l.calendarEventId && !isCalMarker(l.calendarEventId) ? 'delete' : 'none';

// 授業を直す（schedule/lessons/update の中身）。collect を渡すと、確定した授業の日時のお知らせを送らずに積む（まとめて直す moveMany が家族ごとに 1 通で送る）。
// checked: 重なりは呼ぶ側がまとめて確かめた（まとめて動かす途中の、まだ動かしていない授業との重なりで止めない）
async function updateLesson(c, b, { collect = null, checked = false } = {}) {
  const l = await getLesson(c, b.id); sameVersion(l, b);
  // 実施済みも、請求・給与の前なら直せる（入力ミスの直し。2026-11-20 本人「Stepwise を直す」。時刻・担当・種類を間違えて登録した）。メール・カレンダーは動かさない
  const done = settledOpen(l);
  if (!['held', 'proposed', 'decided'].includes(l.status) && !done) fail('badStatus', l.status === 'done' ? '請求・給与に入った実施済みの授業は直せません' : 'この授業は直せません');
  const n = lessonFields(b, l);
  if (n.kind !== l.kind && ['decided', 'done'].includes(l.status)) assertFirm(await studentRow(c, l.studentId), [n]); // 入塾前の確定した体験を、ほかの種類に変えて確定のままにしない
  const moved = n.date !== l.date || n.start !== l.start || n.minutes !== l.minutes;
  if (l.ticketId) { const w = await ticketWhy(c, { ...n, studentId: l.studentId }, l.ticketId, l.id); if (w) fail('ticket', w + '。チケットを外してから直してください'); }
  if (done) {
    if (n.date > todayJst(c.now)) fail('future', '実施済みの授業は今日までの日付にしてください');
    if (moved && Number(l.lostMinutes || 0)) fail('tardy', '遅刻を記録した授業の時刻・長さは、遅刻を取り消してから直してください');
    if (!checked && (moved || n.staffId !== l.staffId || n.deliveryMode !== l.deliveryMode)) await checkConflicts(c, [{ ...n, studentId: l.studentId }], { force: !!b.force, exceptId: l.id });
    const patch = { date: n.date, start: n.start, minutes: n.minutes, subject: n.subject, kind: n.kind, deliveryMode: n.deliveryMode, staffId: n.staffId };
    if (b.note !== undefined) patch.note = String(b.note).slice(0, 1000);
    let next = await setLesson(c, l, patch);
    // 塾のカレンダーに予定があれば、その予定も直す（2026-12-01 本人「カレンダーも直して」。過去の予定を実際の時刻に合わせる。予定の無い授業には作らない）
    if (l.calendarEventId && !isCalMarker(l.calendarEventId) && (moved || n.subject !== l.subject || n.deliveryMode !== l.deliveryMode)) next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'patch', next, fullName(await studentRow(c, l.studentId))) });
    await audit(c, 'lessonUpdateDone', l.id, { before: snapshot(l), after: snapshot(next) });
    return { lesson: lessonView(next), backToAdjusting: false };
  }
  if (!checked && (moved || n.staffId !== l.staffId || n.deliveryMode !== l.deliveryMode)) await checkConflicts(c, [{ ...n, studentId: l.studentId }], { force: !!b.force, exceptId: l.id });
  const patch = { date: n.date, start: n.start, minutes: n.minutes, subject: n.subject, kind: n.kind, deliveryMode: n.deliveryMode, staffId: n.staffId };
  // 確認待ちの日時を変えたら調整中に戻す（締め切りを外す。新しい日時は、もう一度確認をお願いしたときに新しい締め切りで知らせる）
  const backToAdjusting = moved && l.status === 'proposed' && !!l.askedAt;
  if (backToAdjusting) { patch.askedAt = ''; patch.confirmBy = ''; }
  if (b.note !== undefined) patch.note = String(b.note).slice(0, 1000);
  const late = moved && l.status === 'decided' && c.now > freeDeadline(l.date) && b.lateStart === true;
  if (late) patch.lateStart = 1;
  // 新しい決まり: 生徒の申し出で開始を遅らせた（塾が承諾した）ら、遅らせた分の取消料（規約案 第6条）。連絡の時刻は、指定がなければ「開始を遅らせたい」の連絡の時刻、なければ今
  let delay = null;
  if (late && n.date === l.date && await usesRate(c.db, l)) {
    const cur = await c.db.prepare('select * from cancellationFees where lessonId = ?').bind(l.id).first();
    const prev = cur ? parseParts(cur).find(p => p.reason === 'delay') : null;
    const orig = prev && prev.start ? { ...l, start: prev.start, minutes: prev.of } : l;
    const ask = await c.db.prepare("select receivedAt from lessonRequests where lessonId = ? and kind = 'late' and status <> 'withdrawn' order by receivedAt desc").bind(l.id).first();
    const mins = Math.max(0, toMin(n.start) - toMin(orig.start));
    delay = { orig, mins, at: noticeAt(c, b, prev ? prev.receivedAt : ask ? ask.receivedAt : iso(c.now)) };
  }
  let next = await setLesson(c, l, patch);
  if (delay) delay.fee = await setRateFee(c, delay.orig, 'delay', delay.mins, delay.at);
  if (l.status === 'decided' && (moved || n.subject !== l.subject || n.deliveryMode !== l.deliveryMode)) next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'patch', next, fullName(await studentRow(c, l.studentId))) });
  if (moved) {
    await closeRequests(c, l.id, ['move', 'late'], 'staff:' + c.actor.id);
    // メールは確定した授業だけ（調整中・確認待ちはページの表示が変わるだけ）
    if (l.status === 'decided' && collect) collect.push({ l, n, next }); // まとめて直すとき（moveMany）は、家族ごとに 1 通にまとめて送る
    else if (l.status === 'decided') await familyNotice(c, l.studentId, MOVED_SUBJECT, movedText(fullName(await studentRow(c,l.studentId)), l, n) + (delay ? feeText(delay.fee, '開始を遅らせた分の取消料') : ''),familyTarget('schedule',{student:l.studentId,month:n.date.slice(0,7),kind:'lesson',refs:next.id+'.'+next.version}),{type:'lesson',targets:[{id:next.id,version:next.version}]});
  }
  await audit(c, 'lessonUpdate', l.id, { before: snapshot(l), after: snapshot(next), moved, lateStart: !!patch.lateStart, ...(delay ? { delayMinutes: delay.mins } : {}) });
  return { lesson: lessonView(next), backToAdjusting, ...(delay && delay.fee ? { fee: { amount: delay.fee.amount } } : {}) };
}

// まとめて日時を直す（2026-12-09 本人「別のセッションで今直してしまいましょうか」。同じ生徒の同じ日の 2 コマを動かすと、同じ保護者にお知らせが 2 通届いた）。
// 同じ家族の授業を 1 回の操作で直し、確定した授業の日時のお知らせは家族に 1 通（動かした授業を全部並べる）。
// 授業ごとの動き（確認待ちは調整中に戻る・調整中と下書きはメールなし・カレンダー）は 1 件ずつ直すのと同じ（updateLesson をそのまま使う）。
// 取消料は付けない: 「生徒の申し出で開始を遅らせる」（lateStart）はここでは受けない。その記録は 1 件ずつ直す画面で（料金の計算は変えていない）。
export const MOVE_MANY_MAX = 20;
const MOVE_KEYS = ['date', 'start', 'minutes', 'subject', 'kind', 'deliveryMode', 'staffId', 'note'];
const whenOf = x => ({ date: x.date, start: x.start, minutes: Number(x.minutes) });
async function moveManyPlan(c, b) {
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) fail('needIds', '授業を選んでください');
  if (items.length > MOVE_MANY_MAX) fail('tooMany', `一度に直せるのは${MOVE_MANY_MAX}件までです`);
  if (new Set(items.map(x => String(x && x.id || ''))).size !== items.length) fail('duplicate', '同じ授業が 2 回入っています');
  const rows = [], kids = {};
  for (const raw of items) {
    const l = await getLesson(c, raw.id); sameVersion(l, raw);
    if (!['held', 'proposed', 'decided'].includes(l.status)) fail('badStatus', `${mdText(l.date)} ${l.start} ${l.subject}は、まとめて直せません（実施済みの授業は 1 件ずつ直してください）`);
    const it = { id: l.id, version: l.version };
    for (const k of MOVE_KEYS) if (raw[k] !== undefined) it[k] = raw[k];
    const n = lessonFields(it, l), s = kids[l.studentId] || (kids[l.studentId] = await studentRow(c, l.studentId));
    rows.push({ it, l, n, s, moved: n.date !== l.date || n.start !== l.start || n.minutes !== l.minutes });
  }
  if (new Set(rows.map(r => r.s.familyId)).size > 1) fail('otherFamily', 'まとめて直せるのは、同じ家族の授業だけです（お知らせを家族ごとに 1 通にまとめるため）');
  // 重なりは、動かしたあとの形でまとめて確かめる（一緒に動かす授業の、動かす前の場所とは比べない）
  const ids = rows.map(r => r.l.id), placed = r => ({ ...r.n, id: r.l.id, studentId: r.l.studentId });
  for (const r of rows) if (r.moved || r.n.staffId !== r.l.staffId || r.n.deliveryMode !== r.l.deliveryMode)
    await checkConflicts(c, [placed(r)], { force: !!b.force, exceptId: r.l.id, exceptIds: ids, alongside: rows.filter(o => o !== r).map(placed) });
  rows.sort((x, y) => (x.l.date + x.l.start).localeCompare(y.l.date + y.l.start));
  // 届くお知らせ: 確定した授業の日時が変わるものを、家族に 1 通
  const told = rows.filter(r => r.moved && r.l.status === 'decided');
  let mail = null;
  if (told.length) {
    const fam = await c.db.prepare('select email, status, testOnly from families where id = ?').bind(rows[0].s.familyId).first();
    const line = fam && fam.status === 'active' ? await lineRecipients(c, rows[0].s.familyId) : [];
    const channel = line.length ? 'line' : fam && fam.status === 'active' && fam.email ? 'mail' : '';
    if (channel) mail = { channel, to: channel === 'line' ? lineLabel(line) : fam.email, testOnly: !!fam.testOnly, subject: '【ステップワイズ】' + MOVED_SUBJECT, body: movedManyText(told.map(r => ({ name: fullName(r.s), l: r.l, n: r.n }))), lessonIds: told.map(r => r.l.id) };
  }
  return { rows, told, mail };
}
async function moveMany(c, b) {
  await requireStaff(c, b, 'manager');
  const { rows, told, mail } = await moveManyPlan(c, b);
  if (b.dryRun === true) return { dryRun: true,
    lessons: rows.map(r => ({ id: r.l.id, version: r.l.version, studentId: r.l.studentId, student: fullName(r.s), subject: r.n.subject, status: r.l.status, stage: stageOf(r.l), becomes: r.moved && stageOf(r.l) === 'asking' ? 'adjusting' : stageOf(r.l), moved: r.moved, before: whenOf(r.l), after: whenOf(r.n), late: r.l.status === 'decided' && c.now > freeDeadline(r.l.date) })),
    mails: mail ? 1 : 0, mail, noContact: told.length > 0 && !mail,
    calendar: rows.filter(r => r.l.status === 'decided' && (r.moved || r.n.subject !== r.l.subject || r.n.deliveryMode !== r.l.deliveryMode)).length, cancelFee: 'none' };
  const collect = [], lessons = [];
  let stopped = null;
  for (const r of rows) {
    try { lessons.push((await updateLesson(c, r.it, { collect, checked: true })).lesson); }
    catch (e) {
      // 先頭で止まったら何も変わっていない。途中で止まったら（ほかの操作と重なった）、直せた分のお知らせは 1 通で送り、残りを返す
      if (!lessons.length) throw e;
      stopped = { id: r.l.id, message: String(e && e.message || e) }; break;
    }
  }
  let sent = false;
  if (collect.length) {
    const first = collect[0], sids = [...new Set(collect.map(x => x.l.studentId))];
    sent = await familyNotice(c, first.l.studentId, MOVED_SUBJECT, movedManyText(collect.map(x => ({ name: fullName(rows.find(r => r.l.id === x.l.id).s), l: x.l, n: x.n }))),
      familyTarget('schedule', { student: sids.length === 1 ? sids[0] : undefined, month: first.n.date.slice(0, 7), kind: 'lesson', refs: targetRefs(collect.map(x => x.next)) }),
      { type: 'lesson', targets: collect.map(x => ({ id: x.next.id, version: x.next.version })) });
  }
  await audit(c, 'lessonMoveMany', rows[0].s.familyId, { ids: lessons.map(l => l.id), told: collect.map(x => x.l.id), mails: sent ? 1 : 0, ...(stopped ? { stopped: stopped.id } : {}) });
  return { lessons, moved: lessons.length, mails: sent ? 1 : 0, toldLessonIds: collect.map(x => x.l.id), backToAdjusting: rows.filter(r => r.moved && stageOf(r.l) === 'asking' && lessons.some(l => l.id === r.l.id)).length, ...(stopped ? { stopped } : {}) };
}

export const scheduleRoutes = {
  // Recovery is a new notice with a fresh response window, never a change to consent.
  'schedule/lessons/renotify': async (c,b) => {
    await requireStaff(c,b,'manager');
    const {s,rows,today}=await pickedLessons(c,b,['asking']);
    const via=String(b.via||'email'), note=String(b.note||'').trim();
    if(!['email','LINE','電話','対面'].includes(via)) fail('badVia','連絡方法を選んでください');
    if(b.preview!==true && via!=='email' && !note) fail('needEvidence','実際に案内した日時と内容が分かる記録を書いてください');
    const bys=confirmByFor(rows.map(l=>l.date),today,b.confirmBy||''), now=iso(c.now);
    if(b.preview===true)return {lineText:lineForLine(askText(fullName(s),rows.map((l,i)=>({...l,confirmBy:bys[i]})))),confirmBy:bys.find(Boolean)||''};
    if(Array.isArray(b.refs) && (b.refs.length!==rows.length || rows.some(l=>!b.refs.some(r=>r.id===l.id && Number(r.version)===l.version)))) fail('conflict','案内の確認中に日程が変わりました。画面を読み直してください',409);
    const cases=rows.map(()=>'(id = ? and version = ?)').join(' or '), params=rows.flatMap(l=>[l.id,l.version]);
    const guard="status = 'proposed' and askedAt <> ''";
    const saved=await c.db.prepare("update lessons set askedAt = ?, confirmBy = case id "+rows.map(()=>'when ? then ?').join(' ')+" end, noticeState = ?, noticeAt = ?, noticeId = ?, updatedAt = ?, version = version + 1 where ("+cases+") and "+guard+" and (select count(*) from lessons where ("+cases+") and "+guard+") = ?")
      .bind(now,...rows.flatMap((l,i)=>[l.id,bys[i]]),via==='email'?'pending':'external',via==='email'?'':now,newId('notice'),now,...params,...params,rows.length).run();
    if(Number(saved.meta?.changes)!==rows.length) fail('conflict','案内の確認中に日程が変わりました。画面を読み直してください（何も変えていません）',409);
    const text=askText(fullName(s),rows.map((l,i)=>({...l,confirmBy:bys[i]})));
    if(via==='email') await notifySchedule(c,s.id,text,rows.map(l=>l.id));
    await audit(c,'scheduleRenotice',s.id,{ids:rows.map(l=>l.id),via,note,at:now,deadlines:bys});
    return {asked:rows.length,lineText:lineForLine(text),confirmBy:bys.find(Boolean)||''};
  },

  // ---- スタッフ ----
  'schedule/staff/range': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher'), manager = rolesOf(me).includes('manager');
    const { from, to } = range(b, todayJst(c.now));
    let lessons = (await c.db.prepare('select * from lessons where date between ? and ? order by date, start').bind(from, to).all()).results.filter(l => !draftVoid(l));
    let allowed = null;
    if (!manager) { allowed = await teacherStudentIds(c, me.id); lessons = lessons.filter(l => l.staffId === me.id); }
    if (b.studentId) lessons = lessons.filter(l => l.studentId === b.studentId);
    const students = (await c.db.prepare('select * from students').all()).results.filter(s => !allowed || allowed.includes(s.id));
    const staff = (await c.db.prepare("select id, name, roles, status from staff where status = 'active'").all()).results;
    const ids = lessons.map(l => l.id);
    // 授業の id を1つずつ渡さない（D1 は1回の問い合わせに渡せる値が100個まで。2026-10-27 授業が100件を超えて予定が開かなくなった）
    const shownIds = new Set(ids);
    const requests = ids.length ? (await c.db.prepare("select r.* from lessonRequests r join lessons l on l.id = r.lessonId where l.date between ? and ? and r.status <> 'withdrawn'").bind(from, to).all()).results.filter(r => shownIds.has(r.lessonId)) : [];
    const openRequests = manager ? (await c.db.prepare("select r.*, l.date, l.start, l.subject, l.status lessonStatus from lessonRequests r join lessons l on l.id = r.lessonId where r.status = 'open' order by r.receivedAt").all()).results : [];
    const nameOf = Object.fromEntries(students.map(s => [s.id, fullName(s)]));
    const offers = manager ? await offersFor(c, ids, lessons, true) : {};
    const history = manager ? await historyOf(c, lessons) : {};
    const historyView = h => !h ? {} : { ...(h.autoDone ? { autoDone: true } : {}), ...(h.edited ? { history: h.events } : {}), ...(h.undoTo && !h.undoBlocked ? { undoTo: h.undoTo, ...(h.byFamily ? { restByFamily: true } : {}) } : {}) };
    const reqLessons = manager && openRequests.length ? (await c.db.prepare("select l.* from lessons l join lessonRequests r on r.lessonId = l.id where r.status = 'open' and r.kind = 'move'").all()).results : [];
    const reqOffers = await offersFor(c, reqLessons.map(l => l.id), reqLessons, true);
    // 確認のお願いが LINE で届く家族（代表の確認の一言に出す。docs/LINE.md 段 2）
    const lineBy = {};
    if (manager) for (const f of [...new Set(students.map(s => s.familyId))]) { const l = await lineRecipients(c, f); if (l.length) lineBy[f] = l; }
    const events = (await c.db.prepare('select * from sharedEvents where dateTo >= ? and date <= ? order by date').bind(from, to).all()).results.filter(e => !allowed || allowed.includes(e.studentId))
      .concat(await schoolEventsFor(c.db, students, from, to)).sort((x, y) => x.date.localeCompare(y.date)); // 学校の行事・長期休み（school-events.mjs）
    const offs = (await c.db.prepare('select * from staffUnavailability where date between ? and ? order by date, start').bind(from, to).all()).results.filter(o => manager || !o.staffId || o.staffId === me.id);
    const meetings = manager ? (await c.db.prepare(`select m.*, ${CONTRACTOR('f')} familyName, f.guardianName, r.id recordId, r.body recordBody, r.version recordVersion from meetings m left join families f on f.id = m.familyId left join meetingRecords r on r.meetingId = m.id where m.date between ? and ? and m.status <> 'cancelled' order by m.date, m.start`).bind(from, to).all()).results : [];
    // 種類: 「通常」と、特別単価合意書の名称（2026-10-26 本人「このページってもはや不要」→ 種類は「通常」と特別単価合意書の名称だけ。授業料の上限は個別受講条件書・特別単価合意書で決まる）
    // この期間の授業で使っている種類も出す（前からの「演習」の授業を、同じ種類で入れる・直す。2026-11-20 本人「理科・社会の演習と同じ扱い」。請求の画面と同じ考え）
    const kinds = ['通常', ...new Set([...(await c.db.prepare("select title from specials where status in ('proposed', 'agreed') order by title").all()).results.map(r => r.title), ...lessons.map(l => l.kind).sort()].filter(t => t && t !== '通常' && t !== '体験'))];
    // 下書きと調整中（今日以降）は、表示している月に限らず全部（「対応すること」で選んで、見せる・確認をお願いする）
    const heldAll = manager ? (await c.db.prepare("select * from lessons where status = 'held' and date >= ? order by date, start").bind(todayJst(c.now)).all()).results : [];
    const adjustingAll = manager ? (await c.db.prepare("select * from lessons where status = 'proposed' and askedAt = '' and date >= ? order by date, start").bind(todayJst(c.now)).all()).results : [];
    // まだ確定していない授業のうち、5日以内に来るものと、日付を過ぎたもの（調整中・確認待ち）。自動では確定も実施済みにもならず、請求・給与に入らないので、代表が確定するか動かす（2026-11-24 本人「自動確定しないようにしましょう」）
    const unsettledAll = manager ? (await c.db.prepare("select * from lessons where status = 'proposed' and date <= ? order by date, start").bind(addDays(todayJst(c.now), 5)).all()).results : [];
    // 授業を作るときの初期値: 生徒ごとに、この120日の授業の曜日・時刻・長さ・科目・形式・担当（新しいものから。同じ曜日・時刻・科目は1つ）
    const withTicket = new Set(manager ? (await c.db.prepare("select distinct studentId from tickets where status = 'open' and validUntil >= ?").bind(todayJst(c.now)).all()).results.map(r => r.studentId) : []); // 期限内のチケットがある生徒（授業を作る画面に「チケットを使う」を出す）
    const usual = {};
    if (manager) for (const l of (await c.db.prepare("select studentId, date, start, minutes, subject, kind, deliveryMode, staffId from lessons where status in ('proposed', 'decided', 'done') and kind <> '体験' and date >= ? order by date desc, start").bind(addDays(todayJst(c.now), -120)).all()).results) {
      const dow = new Date(l.date + 'T00:00:00Z').getUTCDay(), list = usual[l.studentId] = usual[l.studentId] || [];
      if (!list.some(x => x.dow === dow && x.start === l.start && x.subject === l.subject)) list.push({ dow, start: l.start, minutes: l.minutes, subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId || '' });
    }
    return {
      from, to, today: todayJst(c.now),
      heldAll: heldAll.map(l => lessonView(l, { studentName: nameOf[l.studentId] || '（不明）', note: l.note })),
      adjustingAll: adjustingAll.map(l => lessonView(l, { studentName: nameOf[l.studentId] || '（不明）', note: l.note })),
      unsettledAll: unsettledAll.map(l => lessonView(l, { studentName: nameOf[l.studentId] || '（不明）', note: l.note })),
      usual,
      lessons: lessons.map(l => lessonView(l, { studentName: nameOf[l.studentId] || '（不明）', note: l.note, agreement: l.agreement || '', decidedBy: l.decidedBy || '', ...(l.voidedAt ? { voidedAt: l.voidedAt, voidReason: l.voidReason || '', voidedFrom: l.voidedFrom || '' } : {}), ...historyView(history[l.id]), requests: requests.filter(r => r.lessonId === l.id).map(requestView), ...(offers[l.id] ? { offer: offers[l.id] } : {}) })),
      openRequests: openRequests.map(r => ({ ...requestView(r), studentId: r.studentId, studentName: nameOf[r.studentId] || '', date: r.date, start: r.start, subject: r.subject, lessonStatus: r.lessonStatus, ...(reqOffers[r.lessonId] && r.kind === 'move' ? { offer: reqOffers[r.lessonId] } : {}) })),
      events: events.map(e => ({ ...eventView(e), studentName: nameOf[e.studentId] || '' })),
      unavailability: offs.map(o => ({ id: o.id, staffId: o.staffId, date: o.date, start: o.start, end: o.end, note: o.note })),
      // 誰との面談か（2026-10-27 本人「カレンダーで、誰の面談か書かれていない」）: 書いた相手 → 生徒 → 保護者の氏名 → 家族の表示名
      meetings: meetings.map(m => ({ id: m.id, familyId: m.familyId, withName: m.withName || '', withLabel: m.withName || (m.studentId && nameOf[m.studentId]) || m.guardianName || m.familyName || '', studentId: m.studentId, staffId: m.staffId, date: m.date, start: m.start, minutes: m.minutes, deliveryMode: m.deliveryMode, title: m.title, meetUrl: m.meetUrl, status: m.status, version: m.version, record: m.recordId ? { id: m.recordId, body: m.recordBody, version: m.recordVersion } : null })),
      students: students.filter(s => s.status !== 'left').map(s => ({ id: s.id, name: fullName(s), familyId: s.familyId, grade: s.grade || '', deliveryMode: s.deliveryMode, trial: !!s.trial, ...(withTicket.has(s.id) ? { ticket: true } : {}), ...(lineBy[s.familyId] ? { notifyVia: lineLabel(lineBy[s.familyId]) } : {}) })),
      staff: staff.map(s => ({ id: s.id, name: s.name, teacher: rolesOf(s).includes('teacher') })),
      kinds: kinds.length ? kinds : ['通常'], live: await isLive(c), cancelRuleFrom: await cancelRuleFrom(c.db), rateMonths: await rateMonths(c.db),
    };
  },
  // 仮予定を作る。hold=true は予定表にまとめてあとで送る（生徒・保護者に見せない）
  'schedule/lessons/create': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentRow(c, b.studentId);
    if (s.status === 'left') fail('left', leftWord(s) + '生徒には授業を登録できません');
    const repeat = Number(b.repeat || 1);
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 12) fail('badRepeat', 'くり返しは1〜12回にしてください');
    const rows = [b, ...(Array.isArray(b.extra) ? b.extra.slice(0, 11) : [])].map(x => { needKind(s, x.kind); return lessonFields({ ...x, date: b.date }); }); // 種類は授業ごとに選ぶ（「体験」は無料。請求・取消料に入らない）
    const today = todayJst(c.now);
    const candidates = [];
    for (let w = 0; w < repeat; w++) for (const x of rows) candidates.push({ ...x, studentId: s.id, date: addDays(b.date, w * 7) });
    // 実施した授業をあとから登録する（done）: 今日までの日付で、はじめから実施済み。仮予定のお知らせも締め切りも無い。
    // 請求は、その月の承認済みの計画に（科目・種類が合う行へ）入る（2026-10-11 本人「授業を実施済みなのですが、授業計画も送ってないし、過去の記録だし」）
    // 送り方（send）: hold 下書き / show 調整中として見せる（メールなし）/ ask 確認をお願いする（締め切りとメール 1 通）/ done 実施済み。
    // 古い呼び出し（hold・done の印だけ。何もなければ今までの「今すぐ送る」）も受ける
    // decide: LINE・対面で合意した日時を確定で入れる（① 2026-10-27）
    const mode = b.done === true || b.send === 'done' ? 'done' : b.hold === true ? 'hold' : ['hold', 'show', 'ask', 'decide'].includes(b.send) ? b.send : 'ask';
    const done = mode === 'done', trial = !!s.trial && ['ask', 'decide'].includes(mode), decide = mode === 'decide' && !trial; // 入塾前の「体験」はお知らせ先がないので、そのまま確定
    if (done || trial) assertFirm(s, rows);
    if (done && candidates.some(x => x.date > today)) fail('future', '実施済みで登録できるのは今日までの授業です');
    if (!done && candidates.some(x => x.date < today)) fail('past', '過去の日付には授業を作れません。実施した授業なら「実施済みとして登録」にしてください');
    candidates.forEach(x => { x.id = newId('ls'); });
    // チケットを使う（b.ticket。2026-12-09）: 授業ごとに、使えるチケットを期限の近い順に 1 枚。使えない授業が 1 つでもあれば何も作らない
    if (b.ticket === true) {
      const tks = await openTickets(c.db, s.id), use = await ticketUse(c.db, s.id);
      for (const x of candidates) {
        const p = pickTicket(tks, use, x); if (!p.ticket) fail('ticket', `${mdText(x.date)} ${x.subject}：${p.why}`);
        x.ticketId = p.ticket.id; const u = use[p.ticket.id] = use[p.ticket.id] || {}; u[x.subject] = (u[x.subject] || 0) + 1;
      }
    }
    // ② の承認のお願いには、受講計画の外の授業の授業料を書く（受講計画書には足さない。2026-10-27 本人「自動で受講計画に足すのはやめましょう」）
    // ① 確定で入れる授業が受講計画を超えるときは、重なりの確認と一緒に確かめる
    const extras = (mode === 'ask' || decide) && !trial ? await extrasFor(c.db, s.id, candidates) : {};
    await checkConflicts(c, candidates, { force: !!b.force, more: decide ? overPlanWarnings(candidates, extras) : [], firm: done || decide || trial || (mode === 'ask' && !trial) });
    const hold = mode === 'hold', ask = mode === 'ask' && !trial, bys = ask ? confirmByFor(candidates.map(x => x.date), today, b.confirmBy || '') : candidates.map(() => '');
    const status = done ? 'done' : hold ? 'held' : trial || decide ? 'decided' : 'proposed';
    const stmts = candidates.map((x, i) => c.db.prepare('insert into lessons (id, studentId, staffId, date, start, minutes, subject, kind, deliveryMode, status, confirmBy, askedAt, ticketId, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(x.id, s.id, x.staffId, x.date, x.start, x.minutes, x.subject, x.kind, x.deliveryMode, status, bys[i], ask ? iso(c.now) : '', x.ticketId || '', iso(c.now), iso(c.now)));
    await c.db.batch(stmts);
    if (done) { await audit(c, 'lessonsDone', s.id, { count: candidates.length, dates: candidates.map(x => x.date) }); return { created: candidates.length, done: true }; }
    if (trial) {
      for (const x of candidates) {
        const l = await getLesson(c, x.id);
        await c.db.prepare("update lessons set decidedAt = ?, decidedBy = ?, calendarEventId = ? where id = ?").bind(iso(c.now), 'staff:' + c.actor.id, await calendarEffect(c, 'create', l, fullName(s)), l.id).run();
      }
      await audit(c, 'lessonsTrial', s.id, { count: candidates.length });
      return { created: candidates.length, decided: true, trial: true };
    }
    if (decide) {
      const agreement = String(b.agreement || '').trim().slice(0, 200) || 'LINE・対面などで合意（塾が登録）';
      for (const x of candidates) {
        const l = await getLesson(c, x.id);
        await c.db.prepare("update lessons set decidedAt = ?, decidedBy = ?, agreement = ?, calendarEventId = ? where id = ?").bind(iso(c.now), 'staff:' + c.actor.id, agreement, await calendarEffect(c, 'create', l, fullName(s)), l.id).run();
      }
      await audit(c, 'lessonsDecide', s.id, { count: candidates.length });
      return { created: candidates.length, decided: true };
    }
    let lineText = '';
    if (ask) {
      lineText = askText(fullName(s), candidates.map((x, i) => ({ ...x, confirmBy: bys[i], extraFee: (extras[x.id] || {}).fee || 0 })));
      await notifySchedule(c, s.id, lineText, candidates.map(l=>l.id));
    }
    await audit(c, hold ? 'lessonsHold' : ask ? 'lessonsAsk' : 'lessonsShow', s.id, { count: candidates.length });
    return { created: candidates.length, held: hold, shown: mode === 'show', asked: ask, confirmBy: bys.find(Boolean) || '', near: ask ? bys.filter(x => !x).length : 0, ...(ask ? { lineText: lineForLine(lineText) } : {}) };
  },
  // 下書きを調整中として見せる（保護者・生徒のページに出す。締め切りなし・メールなし）。入塾前の生徒も同じ（種類を問わない。2026-12-26）
  'schedule/lessons/show': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const { s, rows } = await pickedLessons(c, b, ['draft']);
    await c.db.batch(rows.map(l => c.db.prepare("update lessons set status = 'proposed', confirmBy = '', askedAt = '', updatedAt = ?, version = version + 1 where id = ? and status = 'held'").bind(iso(c.now), l.id)));
    await audit(c, 'lessonsShow', s.id, { count: rows.length });
    return { shown: rows.length, left: await draftsLeft(c, s.id) };
  },
  // 確認をお願いする（下書き・調整中 → 確認待ち）。選んだ授業に締め切りを 1 つ付けて、保護者に 1 通。LINE に貼る文も返す
  'schedule/lessons/ask': async (c, b) => askLessons(c, b),
  // 承認のお願いの下見（代表の「承認のお願い」のページ。何も書かない・送らない）：届け先と届く文
  'schedule/lessons/askPreview': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const { s, rows, today } = await pickedLessons(c, b, ['draft', 'adjusting']);
    const fam = await c.db.prepare('select email from families where id = ?').bind(s.familyId).first();
    const line = await lineRecipients(c, s.familyId);
    const via = line.length ? lineLabel(line) : fam && fam.email ? 'メール（' + fam.email + '）' : '';
    if (s.trial) { assertFirm(s, rows); return { via: '', trial: true, subject: '', text: '' }; }
    const extras = await extrasFor(c.db, s.id, rows), bys = confirmByFor(rows.map(l => l.date), today, b.confirmBy || '');
    return { via, subject: '授業の日程の承認のお願い', text: askText(fullName(s), rows.map((l, i) => ({ ...l, confirmBy: bys[i], extraFee: (extras[l.id] || {}).fee || 0 }))) };
  },
  'schedule/lessons/sendHeld': async (c, b) => askLessons(c, b), // 古い画面（予定表を送る）。確認のお願いと同じ
  // 下書きに戻す（調整中・確認待ち → 下書き）。保護者・生徒のページから消える。メールなし。開いている「日時の変更のお願い」は済みにする
  'schedule/lessons/unsend': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.status !== 'proposed') fail('badStatus', '調整中・確認待ちの授業だけ下書きに戻せます');
    const next = await setLesson(c, l, { status: 'held', confirmBy: '', askedAt: '' });
    await closeRequests(c, l.id, ['move'], 'staff:' + c.actor.id);
    await audit(c, 'lessonUnsend', l.id, { from: l.status });
    return { lesson: lessonView(next) };
  },
  // 先生が確定する（LINE・電話・面談などで日時に合意したとき。直前の授業や締め切りのない授業も）。agreement に合意の記録（手段・日時・相手。規約 r9 第14条1項・第11条5項）
  'schedule/lessons/decide': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (!['held', 'proposed'].includes(l.status)) fail('badStatus', '下書き・調整中・確認待ちの授業だけ確定できます');
    await assertFirmPairs(c, [l]);
    const s = await studentRow(c, l.studentId); assertFirm(s, [l]);
    const over = s.trial ? [] : overPlanWarnings([l], await extrasFor(c.db, s.id, [l]));
    if (over.length && !b.force) fail('needForce', over.join('。') + '。それでも確定しますか？', 409, { needForce: true });
    const agreement = String(b.agreement || '').trim().slice(0, 200) || 'LINE・対面などで合意（塾が登録）';
    const next = await setLesson(c, l, { status: 'decided', decidedAt: iso(c.now), decidedBy: 'staff:' + c.actor.id, agreement, calendarEventId: '' });
    const done = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'create', next, fullName(s)) });
    await closeRequests(c, l.id, ['move'], 'staff:' + c.actor.id);
    await audit(c, 'lessonDecide', l.id, { from: l.status });
    return { lesson: lessonView(done) };
  },
  // 日時・長さ・科目・形式・担当を直す。日時を直すと「日時の変更のお願い」は済みになる。前日23時を過ぎた開始時刻の変更は lateStart で記録（料金は変わらない）
  'schedule/lessons/update': async (c, b) => { await requireStaff(c, b, 'manager'); return updateLesson(c, b); },
  // 同じ家族の授業をまとめて直す（お知らせは 1 通）。dryRun: 何も書かずに、変わる授業・届け先・届く文を返す
  'schedule/lessons/moveMany': async (c, b) => moveMany(c, b),
  // 先生が記録するお休み・キャンセル（LINE などで連絡を受けたとき）。生徒・保護者からの連絡も、ここで済みにする
  'schedule/lessons/rest': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (!['proposed', 'decided'].includes(l.status) && !settledOpen(l)) fail('badStatus', '調整中・確認待ち・確定した授業（請求・給与の前の実施済みも）だけお休みにできます');
    const next = await setLesson(c, l, { status: 'rested' });
    if (l.status === 'decided') await calendarEffect(c, 'delete', l, '');
    await closeRequests(c, l.id, ['move', 'late', 'rest'], 'staff:' + c.actor.id);
    await audit(c, 'lessonRest', l.id, { from: l.status });
    return { lesson: lessonView(next) };
  },
  // お休みを元に戻す（2027-01-02）。お休みにする前の状態（lesson-history.mjs。終わりの時刻を過ぎた確定の授業は実施済み）に戻る。メール・LINE は出さない。
  // 戻した授業は、請求の前の授業として、次の請求と回数に入る（登録に戻すのと同じ）。重なる・チケットの回数が足りない・代わりの授業を入れてあるなら戻さない
  'schedule/lessons/unrest': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.status !== 'rested' || l.voidedAt) fail('badStatus', 'お休みにした授業だけ元に戻せます');
    if (l.invoiceId) fail('invoiced', '請求に入った授業は変えられません。先に請求を取り消してください', 409);
    if (l.payrollId) fail('paid', '給与の明細に入った授業は変えられません。先に給与の明細を取り消してください', 409);
    const h = (await historyOf(c, [l]))[l.id], back = h.undoTo;
    if (h.undoBlocked) fail('swapped', '代わりの授業を入れてあるため、元に戻せません。先に代わりの授業の登録を取り消してください', 409);
    await checkConflicts(c, [{ ...l, status: back }], { force: true, exceptId: l.id, firm: firmLesson({ ...l, status: back }) });
    if (l.ticketId) { const w = await ticketWhy(c, l, l.ticketId, l.id); if (w) fail('ticket', w + '。チケットを外してから戻してください'); }
    let next = await setLesson(c, l, { status: back });
    // カレンダーの予定は、確定からお休みにしたときだけ消している（実施済みからのお休みでは残っている）
    if (h.restedFrom === 'decided') next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'create', { ...next, calendarEventId: '' }, fullName(await studentRow(c, l.studentId))) });
    await audit(c, 'lessonUnrest', l.id, { from: 'rested', to: back });
    return { lesson: lessonView(next) };
  },
  // 直した理由（選ばなくてもよい）。授業は何も変えず、履歴に足すだけなので、請求・給与に入ったあとでも付けられる
  'schedule/lessons/reason': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id), reason = String(b.reason || '').trim();
    if (reason.length > 200) fail('tooLong', '理由は200文字以内で書いてください');
    const e = await c.db.prepare('select id, action from auditLog where id = ? and target = ?').bind(Number(b.eventId) || 0, l.id).first();
    if (!e || !REASON_FOR[e.action]) fail('notFound', '理由を付ける記録が見つかりません', 404);
    await audit(c, 'lessonReason', l.id, { of: e.id, reason });
    return { history: (await historyOf(c, [l]))[l.id].events };
  },
  // 登録の取り消し（2026-12-05 本人「お休みというよりも、登録自体を取り消す経路を作った方がよさそう」）。
  // 生徒が休んだ記録（お休み・キャンセル）ではなく、「この登録は無かったことにする」（間違って入れた・来ないことになった）。実施済みも取り消せる。
  // 行は消さず、status を rested（請求・受講計画の回数・給与に数えない。お休みと同じ扱いなので、お金の計算は変えない）にして、取り消した時刻・人・理由・もとの状態を残す。
  // 保護者へのメール・LINE は出さない。取消料はかからない（付いていた遅刻などの取消料は外す）。塾のカレンダーの予定は消す。保護者・生徒のページには出ない。
  // 請求・給与に入った授業、取消料を請求した授業、記録を公開した授業は止める
  'schedule/lessons/void': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    await voidCheck(c, l);
    const reason = String(b.reason || '').trim().slice(0, 200);
    const fee = await c.db.prepare('select amount from cancellationFees where lessonId = ?').bind(l.id).first();
    const next = await setLesson(c, l, { status: 'rested', voidedAt: iso(c.now), voidedBy: 'staff:' + c.actor.id, voidReason: reason, voidedFrom: l.status, lostMinutes: 0 });
    await dropCancelFee(c, l.id);
    const live = await isLive(c);
    await calendarEffect(c, 'delete', l, '');
    const tentative = await dropTentative(c, l.id, live); // 調整中の予定（毎晩の写し）があれば、それも消す
    const now = iso(c.now);
    await c.db.prepare("update lessonMoves set status = 'withdrawn', updatedAt = ?, version = version + 1 where lessonId = ? and status = 'open'").bind(now, l.id).run();
    await closeRequests(c, l.id, ['move', 'late', 'rest', 'cancel'], 'staff:' + c.actor.id);
    await audit(c, 'lessonVoid', l.id, { from: l.status, reason, date: l.date, start: l.start, ...(fee ? { droppedFee: fee.amount } : {}), ...(Number(l.lostMinutes || 0) ? { lostMinutes: Number(l.lostMinutes) } : {}) });
    return { lesson: lessonView(next, { voidedAt: next.voidedAt, voidReason: reason, voidedFrom: l.status }), calendar: tentative ? 'delete' : voidCalendar(l), droppedFee: fee ? fee.amount : 0 };
  },
  // 登録に戻す（取り消しの取り消し）。取り消す前の状態に戻る。確定・実施済みでカレンダーに予定があった授業は、予定を作り直す。メール・LINE は出さない。
  // 戻した授業は、請求の前の授業として、次の請求と回数に入る。同じ生徒の授業と重なる・同じ講師が 3 人同時になるなら戻さない
  'schedule/lessons/unvoid': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (!l.voidedAt) fail('badStatus', '取り消した登録だけ戻せます');
    const back = ['proposed', 'decided', 'done'].includes(l.voidedFrom) ? l.voidedFrom : 'decided';
    await checkConflicts(c, [{ ...l, status: back }], { force: true, exceptId: l.id, firm: firmLesson({ ...l, status: back }) });
    let next = await setLesson(c, l, { status: back, voidedAt: '', voidedBy: '', voidReason: '', voidedFrom: '' });
    if (['decided', 'done'].includes(back) && l.calendarEventId) next = await setLesson(c, next, { calendarEventId: await calendarEffect(c, 'create', { ...next, calendarEventId: '' }, fullName(await studentRow(c, l.studentId))) });
    await audit(c, 'lessonUnvoid', l.id, { to: back, voidedAt: l.voidedAt, voidedBy: l.voidedBy, reason: l.voidReason });
    return { lesson: lessonView(next) };
  },
  // 予定の授業の代わりに、その場で授業をした（規約下書き 第11条3項。2026-10-27 本人「他の曜日の授業を代わりに実施したいなどの要望が生徒から直接受けた場合…
  // 請求の総量は保護者との合意を超えない」）。行った授業を実施済みで入れ、予定の授業はお休み（取消料なし）にして、保護者に 1 通知らせる
  'schedule/lessons/swap': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.status !== 'decided') fail('badStatus', '実施予定の授業だけ、代わりに実施できます');
    if (startMs(l.date, l.start) <= c.now) fail('started', '始まった授業の代わりにはできません');
    const n = { ...lessonFields(b, l), studentId: l.studentId, id: newId('ls') };
    if (n.date > todayJst(c.now)) fail('future', '代わりに行った授業は、今日までの日付で入れてください');
    if (n.kind !== l.kind) fail('badKind', '代わりの授業は、予定の授業と同じ種類にしてください');
    n.ticketId = l.ticketId && !(await ticketWhy(c, n, l.ticketId, l.id)) ? l.ticketId : ''; // チケットは、代わりの授業でも使えるときだけ引き継ぐ（使えなければ通常の授業料になり、下の「高くできません」で止まる）
    if (n.minutes > Number(l.minutes) || await lessonFee(c.db, n) > await lessonFee(c.db, l)) fail('overFee', '代わりの授業は、予定の授業より長く・高くできません（保護者と合意した授業料を超えないように）');
    await checkConflicts(c, [n], { force: !!b.force, exceptId: l.id });
    const s = await studentRow(c, l.studentId), was = `${mdText(l.date)} ${l.start} ${l.subject}`, now = iso(c.now);
    // 予定の授業を先にお休みにする（ほかの操作と重なったら、何も入れない）
    const next = await setLesson(c, l, { status: 'rested', note: [l.note, `${mdText(n.date)} ${n.start} に代わりに実施`].filter(Boolean).join('\n').slice(0, 1000) });
    await c.db.prepare("insert into lessons (id, studentId, staffId, date, start, minutes, subject, kind, deliveryMode, status, agreement, decidedAt, decidedBy, ticketId, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?)")
      .bind(n.id, l.studentId, n.staffId, n.date, n.start, n.minutes, n.subject, n.kind, n.deliveryMode, `${was}の授業の代わりに実施`, now, 'staff:' + c.actor.id, n.ticketId, now, now).run();
    await calendarEffect(c, 'delete', l, '');
    await closeRequests(c, l.id, ['move', 'late', 'rest'], 'staff:' + c.actor.id);
    await familyNotice(c, l.studentId, '授業を代わりの日時に行いました', `${fullName(s)}さんの ${was} の授業を、${mdText(n.date)} ${n.start}〜${endText(n.start, n.minutes)}（${n.subject}）に代わりに行いました。${mdText(l.date)} の授業はお休みになります。`,
      familyTarget('schedule', { student: l.studentId, month: n.date.slice(0, 7) }), { type: 'lesson', targets: [{ id: l.id, version: next.version }] });
    await audit(c, 'lessonSwap', l.id, { from: l.status, doneId: n.id, date: n.date, start: n.start });
    return { lesson: lessonView(next), done: n.id };
  },
  'schedule/lessons/cancel': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.status !== 'decided' && !settledOpen(l)) fail('badStatus', '決定した授業（請求・給与の前の実施済みも）だけキャンセルにできます');
    let fee = null, next;
    if (await usesRate(c.db, l)) {
      // 新しい決まり: 連絡を受けた時刻（b.receivedAt。連絡なしは b.noNotice）の率で自動に計算（規約案 第4・5条）
      const at = noticeAt(c, b);
      if (at && Date.parse(at) <= freeDeadline(l.date)) fail('useRest', '前日23時までの連絡なので、「お休みにする」を使ってください');
      next = await setLesson(c, l, { status: 'cancelled' });
      fee = await setRateFee(c, l, 'cancel', Number(l.minutes), at);
    } else {
      // 今までの決まり: 指定がなければ、今が開始前なら late（1,000円）、開始後なら noshow（授業料）
      const type = ['late', 'noshow'].includes(b.feeType) ? b.feeType : c.now < startMs(l.date, l.start) ? 'late' : 'noshow';
      next = await setLesson(c, l, { status: 'cancelled' });
      await createCancelFee(c, l, type, type === 'late' ? iso(c.now) : '');
    }
    // 保護者へのお知らせ（切り替え前は送らずに残す）
    const st = await c.db.prepare('select familyName, givenName from students where id = ?').bind(l.studentId).first();
    const wd = '日月火水木金土'[new Date(l.date + 'T00:00:00Z').getUTCDay()];
    await familyNotice(c, l.studentId, '授業をキャンセルしました', `${st ? [st.familyName, st.givenName].filter(Boolean).join(' ') + 'さんの' : ''}${Number(l.date.slice(5, 7))}/${Number(l.date.slice(8))}(${wd}) ${l.start}〜 ${l.subject}の授業をキャンセルしました。${feeText(fee, 'キャンセル料')}\nこの通知だけでのお振込みは不要です。料金がある場合は請求の案内をご確認ください。`,familyTarget('schedule',{student:l.studentId,month:l.date.slice(0,7),kind:'lesson',refs:l.id+'.'+(l.version+1)}),{type:'lesson',targets:[{id:l.id,version:l.version+1}]});
    await calendarEffect(c, 'delete', l, '');
    await closeRequests(c, l.id, ['move', 'late', 'cancel', 'rest'], 'staff:' + c.actor.id);
    await audit(c, 'lessonCancel', l.id, { from: l.status, ...(fee ? { amount: fee.amount } : {}) });
    return { lesson: lessonView(next), ...(fee ? { fee: { amount: fee.amount } } : {}) };
  },
  // 実施済み（教室管理者か、担当の講師）
  // 請求しない（する）: 決定・実施済みで、まだ請求していない授業だけ。授業の記録・回数・給与はそのまま（2026-11-03 本人）
  'schedule/lessons/charge': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (!['decided', 'done'].includes(l.status)) fail('badStatus', '決定・実施済みの授業だけ選べます');
    if (l.invoiceId) fail('invoiced', '請求に入った授業は変えられません。先に請求を取り消してください', 409);
    const next = await setLesson(c, l, { noCharge: b.noCharge === true ? 1 : 0 });
    await audit(c, b.noCharge === true ? 'lessonNoCharge' : 'lessonCharge', l.id);
    return { lesson: lessonView(next) };
  },
  // チケットを使う（外す）: まだ請求していない授業だけ。使えるチケットを期限の近い順に 1 枚（b.use === false で外す）。
  // 保護者にメール・LINE は送らない（ページの残りが変わるだけ）。請求は、その授業がチケットの 1 回の授業料になる
  'schedule/lessons/ticket': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.invoiceId) fail('invoiced', '請求に入った授業は変えられません。先に請求を取り消してください', 409);
    if (b.use === false) { const next = await setLesson(c, l, { ticketId: '' }); await audit(c, 'lessonTicketOff', l.id, { ticketId: l.ticketId }); return { lesson: lessonView(next) }; }
    if (!['held', 'proposed', 'decided', 'done'].includes(l.status) || l.voidedAt) fail('badStatus', 'お休み・キャンセルの授業にはチケットを使えません');
    const p = pickTicket(await openTickets(c.db, l.studentId), await ticketUse(c.db, l.studentId, l.id), l);
    if (!p.ticket) fail('ticket', p.why);
    const next = await setLesson(c, l, { ticketId: p.ticket.id });
    await audit(c, 'lessonTicketOn', l.id, { ticketId: p.ticket.id });
    return { lesson: lessonView(next), ticket: { title: p.ticket.title, fee: Number(p.ticket.fee) } };
  },
  'schedule/lessons/done': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher');
    const l = await getLesson(c, b.id);
    if (!rolesOf(me).includes('manager') && l.staffId !== me.id) fail('forbidden', '担当の授業だけ実施済みにできます', 403);
    if (l.status === 'done') return { lesson: lessonView(l) }; // 終わりの時刻を過ぎて、もう実施済み（settlePastLessons）
    sameVersion(l, b);
    if (l.status !== 'decided') fail('badStatus', '決定した授業だけ実施済みにできます');
    if (l.date > todayJst(c.now)) fail('future', 'まだ授業の日になっていません');
    const next = await setLesson(c, l, { status: 'done' });
    await closeRequests(c, l.id, ['late'], 'staff:' + c.actor.id);
    await audit(c, 'lessonDone', l.id, { from: l.status });
    return { lesson: lessonView(next) };
  },
  // 遅刻（新しい決まりの授業だけ。規約案 第7条）。授業は予定の時刻に終わり、遅れた分は授業料に入れず、連絡を受けた時刻の率で取消料にする。
  // lateMinutes = 0 で取り消し。教室管理者か、担当の講師
  'schedule/lessons/tardy': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (!rolesOf(me).includes('manager') && l.staffId !== me.id) fail('forbidden', '担当の授業だけ記録できます', 403);
    if (!['decided', 'done'].includes(l.status)) fail('badStatus', '決定・実施済みの授業だけ遅刻を記録できます');
    if (!(await usesRate(c.db, l))) fail('oldRule', 'この授業は今までの決まりなので、遅刻の取消料はかかりません');
    if (c.now < startMs(l.date, l.start)) fail('notStarted', '授業が始まってから記録してください');
    if (l.invoiceId) fail('invoiced', '請求に入った授業は直せません', 409);
    const mins = Number(b.lateMinutes);
    if (!Number.isInteger(mins) || mins < 0 || mins >= Number(l.minutes)) fail('badMinutes', `遅れた分数は0〜${Number(l.minutes) - 1}分にしてください（来なかったときはキャンセルにします）`);
    const at = mins ? noticeAt(c, b, '') : '';
    const tardyOf = f => (f ? parseParts(f) : []).find(p => p.reason === 'tardy');
    const was = tardyOf(await c.db.prepare('select parts from cancellationFees where lessonId = ?').bind(l.id).first());
    const fee = await setRateFee(c, l, 'tardy', mins, at);
    const next = await setLesson(c, l, { lostMinutes: mins });
    // 取消料がかかる遅刻は保護者に知らせる（2026-12-29 本人）。保護者・生徒の連絡で知らせたものと同じ分数・金額なら、もう一度は送らない
    const part = fee && fee.parts.find(p => p.reason === 'tardy');
    if (part && part.amount > 0 && !(was && was.amount === part.amount && Number(was.minutes) === mins)) await familyNotice(c, l.studentId, '遅刻の取消料のお知らせ',
      `${fullName(await studentRow(c, l.studentId))}さんの授業\n${lessonLine(l)}\n\n${mins}分の遅刻のため、${endText(l.start, mins)}〜${endText(l.start, l.minutes)} の授業になりました。${feeText({ amount: part.amount, parts: [part] }, `遅刻${mins}分の取消料`)}次の請求に入ります。`,
      familyTarget('schedule', { student: l.studentId, month: l.date.slice(0, 7), kind: 'lesson', refs: next.id + '.' + next.version }), { type: 'lesson', targets: [{ id: l.id, version: next.version }] });
    await audit(c, 'lessonTardy', l.id, { minutes: mins, ...(fee ? { amount: fee.amount } : {}) });
    return { lesson: lessonView(next), fee: fee ? { amount: fee.amount } : null };
  },
  // 入力ミスの削除（記録を残さない）。実施済みは消せない
  'schedule/lessons/delete': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await getLesson(c, b.id); sameVersion(l, b);
    if (l.status === 'done') fail('badStatus', '実施済みの授業は消せません');
    if ((await c.db.prepare("select 1 from cancellationFees where lessonId = ? and invoiceId <> ''").bind(l.id).first())) fail('invoiced', 'キャンセル料を請求した授業は消せません', 409);
    if (l.status === 'decided') await calendarEffect(c, 'delete', l, '');
    await c.db.batch([c.db.prepare('delete from lessonMoves where lessonId = ?').bind(l.id), c.db.prepare('delete from lessonRequests where lessonId = ?').bind(l.id), c.db.prepare('delete from cancellationFees where lessonId = ?').bind(l.id), c.db.prepare('delete from lessons where id = ?').bind(l.id)]);
    await audit(c, 'lessonDelete', l.id, { date: l.date, start: l.start, status: l.status });
    return {};
  },
  // 確定した授業の日時の変更の案（保護者が承認したら動く）
  'schedule/lessons/offerMove': async (c, b) => offerMove(c, b),
  'schedule/lessons/withdrawMove': async (c, b) => withdrawMove(c, b),
  'schedule/requests/resolve': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await c.db.prepare('select * from lessonRequests where id = ?').bind(String(b.id || '')).first();
    if (!r) fail('notFound', '連絡が見つかりません', 404);
    await c.db.prepare("update lessonRequests set status = 'done', resolvedAt = ?, resolvedBy = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(iso(c.now), 'staff:' + c.actor.id, iso(c.now), r.id).run();
    await audit(c, 'requestResolve', r.lessonId, { request: r.id });
    return {};
  },
  // 講師の休み（講師は自分の分、教室管理者は全員分と教室全体）
  'schedule/unavailability/add': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher'), manager = rolesOf(me).includes('manager');
    const staffId = manager ? String(b.staffId ?? me.id) : me.id;
    const date = String(b.date || ''), start = b.start ? String(b.start) : '', end = b.end ? String(b.end) : '';
    if (!validDate(date)) fail('badDate', '日付を確かめてください');
    if ((start || end) && (!validTime(start) || !validTime(end) || end <= start)) fail('badTime', '時間帯を確かめてください（開始 < 終了）。終日なら空のまま');
    const id = newId('un');
    await c.db.prepare('insert into staffUnavailability (id, staffId, date, start, end, note, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?)').bind(id, staffId, date, start, end, String(b.note || '').slice(0, 100), iso(c.now), iso(c.now)).run();
    await audit(c, 'unavailabilityAdd', id);
    return { id };
  },
  'schedule/unavailability/delete': async (c, b) => {
    const me = await requireStaff(c, b, 'manager', 'teacher');
    const o = await c.db.prepare('select * from staffUnavailability where id = ?').bind(String(b.id || '')).first();
    if (!o || (!rolesOf(me).includes('manager') && o.staffId !== me.id)) fail('notFound', '休みが見つかりません', 404);
    await c.db.prepare('delete from staffUnavailability where id = ?').bind(o.id).run();
    await audit(c, 'unavailabilityDelete', o.id);
    return {};
  },
  'schedule/events/add': async (c, b) => { await requireStaff(c, b, 'manager'); await studentRow(c, b.studentId); return addEvent(c, String(b.studentId), { kind: 'staff', id: c.actor.id }, b); },
  'schedule/events/delete': async (c, b) => { await requireStaff(c, b, 'manager'); return deleteEvent(c, null, null, b); },
  // 面談。登録した家族（familyId）か、登録していない人（withName に名前。問い合わせ・体験前。2026-10-11）
  'schedule/meetings/create': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const familyId = String(b.familyId || ''), withName = String(b.withName || '').trim().slice(0, 60);
    const fam = familyId ? await c.db.prepare(`select *, ${CONTRACTOR('families')} contractor from families where id = ?`).bind(familyId).first() : null;
    if (familyId && !fam) fail('notFound', '家族が見つかりません', 404);
    if (!fam && !withName) fail('needWho', '相手を選ぶか、登録していない人の名前を入れてください');
    // 生徒を決めるなら、その家族の生徒だけ（ほかの家族の生徒を結びつけない。生徒を決めた面談は、保護者とその生徒の予定に出る）
    if (fam && b.studentId && !(await c.db.prepare('select id from students where id = ? and familyId = ?').bind(String(b.studentId), fam.id).first())) fail('notFound', '生徒が見つかりません', 404);
    const date = String(b.date || ''), start = String(b.start || ''), minutes = Number(b.minutes || 30);
    if (!validDate(date) || !validTime(start) || !Number.isInteger(minutes) || minutes < 10 || minutes > 180) fail('badTime', '日時と長さを確かめてください');
    const id = newId('mt'), mode = b.deliveryMode === 'online' ? 'online' : 'in_person';
    await checkEmploymentAssignment(c,{date,start,staffId:String(b.staffId||c.actor.id)},true);
    await c.db.prepare('insert into meetings (id, familyId, withName, studentId, staffId, date, start, minutes, deliveryMode, title, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, fam ? fam.id : '', fam ? '' : withName, fam ? String(b.studentId || '') : '', String(b.staffId || c.actor.id), date, start, minutes, mode, String(b.title || '面談').slice(0, 60), iso(c.now), iso(c.now)).run();
    const m = await c.db.prepare('select * from meetings where id = ?').bind(id).first();
    const marker = await calendarEffect(c, 'create', { ...m, id, subject: m.title, calendarEventId: '' }, fam ? fam.contractor : withName);
    await c.db.prepare('update meetings set calendarEventId = ? where id = ?').bind(marker, id).run();
    await audit(c, 'meetingCreate', id);
    return { id };
  },
  'schedule/meetings/cancel': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const m = await c.db.prepare('select * from meetings where id = ?').bind(String(b.id || '')).first();
    if (!m || m.status !== 'scheduled') fail('notFound', '面談が見つかりません', 404);
    await c.db.prepare("update meetings set status = 'cancelled', updatedAt = ?, version = version + 1 where id = ?").bind(iso(c.now), m.id).run();
    await calendarEffect(c, 'delete', m, '');
    await audit(c, 'meetingCancel', m.id);
    return {};
  },

  // ---- 保護者 ----
  'family/schedule': async (c, b) => {
    const me = await requireFamily(c, b), { from, to } = range(b, todayJst(c.now));
    const kids = (await c.db.prepare("select * from students where familyId = ? and status <> 'left'").bind(me.id).all()).results;
    return { today: todayJst(c.now), students: kids.map(s => ({ id: s.id, name: fullName(s), studentContact: studentMay(s, 'reschedule') })), ...(await familyScheduleOf(c, kids.map(s => s.id), from, to, me.id)) };
  },
  // 生徒本人からのお休み・変更の連絡を受け付けるか（保護者ページのアカウントで決める。2026-10-26 本人「保護者ページの設定から操作できるようにするというレベルの内容」）
  'family/students/contact': async (c, b) => {
    const me = await requireFamily(c, b);
    const s = await c.db.prepare("select * from students where id = ? and familyId = ? and status <> 'left'").bind(String(b.studentId || ''), me.id).first();
    if (!s) fail('notFound', '生徒が見つかりません', 404);
    if (typeof b.allow !== 'boolean') fail('badValue', '受け付けるかどうかを選んでください');
    let perms = {}; try { perms = JSON.parse(s.permissions || '{}'); } catch {}
    perms.reschedule = b.allow;
    await c.db.prepare('update students set permissions = ?, updatedAt = ?, version = version + 1 where id = ?').bind(JSON.stringify(perms), iso(c.now), s.id).run();
    await audit(c, 'studentContactSet', s.id, { allow: b.allow, by: 'family' });
    return { studentId: s.id, studentContact: b.allow };
  },
  'family/lessons/request': async (c, b) => { const me = await requireFamily(c, b); const ids = (await c.db.prepare('select id from students where familyId = ?').bind(me.id).all()).results.map(r => r.id); return lessonRequest(c, ids, { kind: 'family', id: me.id }, b); },
  'family/lessons/agree': async (c, b) => agreeLessons(c, await requireFamily(c, b), b),
  'family/lessons/answerMove': async (c, b) => answerMove(c, await requireFamily(c, b), b),
  'family/lessons/withdraw': async (c, b) => { const me = await requireFamily(c, b); const ids = (await c.db.prepare('select id from students where familyId = ?').bind(me.id).all()).results.map(r => r.id); return withdrawRequest(c, ids, b); },
  'family/events/add': async (c, b) => { const me = await requireFamily(c, b); const s = await studentRow(c, b.studentId); if (s.familyId !== me.id) fail('notFound', '生徒が見つかりません', 404); return addEvent(c, s.id, { kind: 'family', id: me.id }, b); },
  'family/events/delete': async (c, b) => { const me = await requireFamily(c, b); const ids = (await c.db.prepare('select id from students where familyId = ?').bind(me.id).all()).results.map(r => r.id); return deleteEvent(c, ids, null, b); },

  // ---- 生徒（専用リンク）。保護者が「保護者だけ」にした操作はできない ----
  'student/schedule': async (c, b) => { const s = await studentByLink(c, b), { from, to } = range(b, todayJst(c.now)); return { today: todayJst(c.now), me: { id: s.id, name: fullName(s) }, permissions: { reschedule: studentMay(s, 'reschedule'), events: studentMay(s, 'events') }, ...(await familyScheduleOf(c, [s.id], from, to, s.familyId, s.id)) }; },
  'student/lessons/request': async (c, b) => { const s = await studentByLink(c, b); if (!studentMay(s, 'reschedule')) fail('forbidden', 'この連絡は保護者の方からお願いします', 403); return lessonRequest(c, [s.id], { kind: 'student', id: s.id }, b); },
  'student/lessons/withdraw': async (c, b) => { const s = await studentByLink(c, b); if (!studentMay(s, 'reschedule')) fail('forbidden', 'この連絡は保護者の方からお願いします', 403); return withdrawRequest(c, [s.id], b); },
  'student/events/add': async (c, b) => { const s = await studentByLink(c, b); if (!studentMay(s, 'events')) fail('forbidden', '予定の共有は保護者の方からお願いします', 403); return addEvent(c, s.id, { kind: 'student', id: s.id }, b); },
  'student/events/delete': async (c, b) => { const s = await studentByLink(c, b); if (!studentMay(s, 'events')) fail('forbidden', '予定の共有は保護者の方からお願いします', 403); return deleteEvent(c, [s.id], null, b); },
};
