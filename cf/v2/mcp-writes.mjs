// MCP からの書き込み（2026-10-13、Kura の reference/stepwise-mcp-write-claude-handoff.md）。
// 予定の保存と、選んだ授業だけのお知らせを分ける。きっかけ: 体験授業の登録で別の生徒を選び、その場でメールが届いてしまった（取り戻せない）。
//
//  1. mcp/lessons/save     … 授業をまとめて未送信（held）で保存する。メール・カレンダーは 0。dryRun で何も書かずに判定だけ。requestId で冪等
//  2. mcp/lessons/get      … 保存した授業を ID で読み戻す（お知らせの履歴つき）
//  3. mcp/lessons/fix      … 未送信の授業だけ直す（生徒の付け替えも可）。版（version）が合うときだけ
//  4. mcp/notices/preview  … 選んだ授業 ID だけについて、生徒・宛先（伏せ字）・メールの数・状態の変わり方を見せ、確認値（confirm）を返す
//  5. mcp/notices/send     … 確認値が今の状態と合うときだけ、選んだ授業だけを送る。入塾前の生徒の体験はメールなしで決定（カレンダー）
//  6. mcp/lessons/reschedule … 日程の変更。未送信なら黙って直す。送ったあとの授業は、お知らせ・カレンダーをプレビューして確認値が合うときだけ
//  6b. mcp/lessons/rescheduleMany … 同じ家族の授業の日時をまとめて変える。確定した授業のお知らせは家族に 1 通（動かした授業を全部並べる）。dryRun で届け先と本文
//  7. mcp/trials/create    … 入塾前の生徒の登録。専用リンク（生徒ページへの永続アクセス）は作らない（off. の鍵。管理画面で作り直すまで使えない）
//  8. mcp/requests/get     … requestId の結果と、送ったメールの今の状態
//  9. mcp/events/add      … 生徒のテスト・行事・授業ができない日を登録する（メール・カレンダーは 0）。同じ日の同じ予定があれば止める
// 10. mcp/lessons/show    … 選んだ下書きを調整中にする（保護者・生徒のページに「調整中」で出る。メール・カレンダーは 0）
// 11. mcp/lessons/unsend  … 選んだ調整中・確認待ちを下書きに戻す（保護者・生徒のページから消える。メール・カレンダーは 0）
// 12. mcp/lessons/rest    … お休みにする。確定した授業はカレンダーから消す。前日23時を過ぎた確定の授業は取消料の判断が要るので管理画面で
// 12b. mcp/lessons/void   … 登録の取り消し（実施済みも。請求・回数・カレンダーから外れる。メール・LINE は 0。取消料なし。dryRun の confirm が要る。戻すのは管理画面）
// 13. mcp/teacherOff/add  … 先生の休みを登録する（1 人か教室全体。重なる授業は見せるだけで動かさない）
// 14. mcp/contacts/resolve … 生徒・保護者からの連絡を済みにする（授業は変えない）
// 15. mcp/exams/save      … 試験の結果（試験と科目ごとの点数）を登録・更新する（成績票の添付は管理画面）
// 16. mcp/lessons/decide  … 選んだ授業を確定する（合意の記録つき。カレンダーに入る。メールは 0。dryRun の confirm が要る）
// 17. mcp/students/scheduleNote … 生徒の「日程の条件」を直す（塾の画面だけ。メールは 0）
// 18. mcp/meetings/create … 面談を登録する（カレンダーに入る。メールは 0）
// 19. mcp/students/profile … 生徒のこと（部活・やりたいこと・その他の文章）を直す（塾の画面だけ。メールは 0）
// 20. mcp/students/goals  … 志望校を足す・直す・前の志望にする（塾の画面だけ。メールは 0。消すのは管理画面）
// 21. mcp/meetings/record … 面談の記録を書く（予定の面談につけるか、電話・立ち話などを日付と生徒の家族で直接足す。教室管理者だけが見る。メールは 0）
// 16〜21 は会話の AI が本人の「はい」で押すためのもの（2026-11-27）。定時の事務員の鍵（CLERK_WRITES）では通らない（事務員は get_student で読むだけ）
//
// 入口は Worker の別の鍵（V2_SERVICE_WRITE_KEY。読み取りの V2_SERVICE_KEY とは別）で、mcp/ の道だけを通す（cf/v2/service.mjs）。
// 対象は V2_SERVICE_WRITE_SCOPE が 'all' でなければ「テスト用の生徒」（testOnly か名字が【テスト】）だけ。
// 請求・料金・契約・同意の代行・支払い・削除・汎用の管理 API の直通は無い。既定のお知らせはしない（送るのは notices/send だけ）。
import { isTrialKind, needKind, assertFirm, leftWord, fail, audit, newId, iso, sha256Hex, selectIn, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { recordEffects } from './effects.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
import { assertFirmPairs, scheduleRoutes, pickedLessons, eventInput, addEvent, checkConflicts, lessonFields, lessonView, familyNotice, notifySchedule, calendarEffect, confirmByFor, todayJst, freeDeadline, stageOf, voidCheck, voidCalendar, askText, FAMILY_URL, overPlanWarnings, MOVED_SUBJECT, movedText, isCalMarker, MOVE_MANY_MAX } from './schedule.mjs';
import { gradesRoutes, scoreFields } from './grades.mjs';
import { extrasFor } from './plan-extra.mjs';
import { studentHubRoutes } from './student-hub.mjs';
import { studentProfile, meetingLog, addGoal, goalRow, updateGoal, endGoal, saveProfileNote, meetingRecordTarget, meetingRecordInput, saveMeetingRecord, rankLabel } from './profile.mjs';
import { validGrade, GRADE_HINT } from '../../assets/v2/grade-options.js';

const MAX_ITEMS = 30;
const RID = /^[A-Za-z0-9._:-]{8,80}$/, KEY = /^[A-Za-z0-9._:-]{1,40}$/;
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const toMin = hm => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
const endOf = (start, minutes) => { const t = toMin(start) + Number(minutes); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
const overlap = (a, b) => a.date === b.date && toMin(a.start) < toMin(b.start) + Number(b.minutes) && toMin(b.start) < toMin(a.start) + Number(a.minutes);
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const mdw = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}(${WD[new Date(d + 'T00:00:00Z').getUTCDay()]})`;
const hash = v => sha256Hex(JSON.stringify(v));
// 宛先は伏せ字（先頭 2 文字とドメインだけ）
export const maskEmail = e => { const [u, d] = String(e || '').split('@'); return d ? (u.slice(0, 2) + '***@' + d) : ''; };

// ---- 対象の範囲 ----
const scopeOf = c => (String(c.env.V2_SERVICE_WRITE_SCOPE || '') === 'all' ? 'all' : 'test');
const isTestStudent = (s, fam) => !!s.testOnly || !!(fam && fam.testOnly) || /^【テスト】/.test(String(s.familyName || ''));
export async function studentWithFamily(c, id) {
  const s = await c.db.prepare(`select s.*, ${CONTRACTOR('f')} familyLabel, f.email familyEmail, f.status familyStatus, f.testOnly familyTestOnly from students s join families f on f.id = s.familyId where s.id = ?`).bind(String(id || '')).first();
  if (!s) fail('notFound', '生徒が見つかりません', 404);
  return s;
}
export function checkScope(c, s) {
  if (!c.serviceWrite) return; // スタッフの画面から呼んだときは範囲を絞らない
  if (scopeOf(c) === 'test' && !isTestStudent(s, { testOnly: s.familyTestOnly })) fail('outOfScope', 'いまはテスト用の生徒（名字が【テスト】）だけ登録できます（V2_SERVICE_WRITE_SCOPE）', 403);
}
const studentLabel = s => ({ id: s.id, name: fullName(s), grade: s.grade, trial: !!s.trial });
async function activeStaff(c, id) {
  const s = await c.db.prepare("select id, name from staff where id = ? and status = 'active'").bind(String(id)).first();
  if (!s) fail('badStaff', '講師が見つかりません（在籍の講師だけ担当にできます）');
  return s;
}

// ---- 冪等の記録 ----
export async function beginRequest(c, requestId, kind, input) {
  if (!RID.test(String(requestId || ''))) fail('badRequestId', 'requestId（8〜80文字の英数字と ._:-）を付けてください');
  const h = hash(input), now = iso(c.now);
  await c.db.prepare("insert into mcpRequests (requestId, kind, inputHash, status, actorId, createdAt, updatedAt) values (?, ?, ?, 'running', ?, ?, ?) on conflict(requestId) do nothing")
    .bind(requestId, kind, h, c.actor ? c.actor.id : '', now, now).run();
  const row = await c.db.prepare('select * from mcpRequests where requestId = ?').bind(requestId).first();
  if (row.kind !== kind || row.inputHash !== h) fail('requestMismatch', 'この requestId は別の内容で使われています。新しい requestId で依頼してください', 409);
  return row;
}
export async function finishRequest(c, requestId, status, result) {
  await c.db.prepare('update mcpRequests set status = ?, result = ?, updatedAt = ? where requestId = ?').bind(status, JSON.stringify(result), iso(c.now), requestId).run();
}
const parse = s => { try { return JSON.parse(s) || {}; } catch { return {}; } };
// 同じ requestId の実行がもう済んでいれば、その結果を返す（済んだあとは授業の段階・版が変わり、もう一度判定すると通らないため。試し実行では見ない）
export async function repeatedRequest(c, b, kind) {
  if (b.dryRun === true || !RID.test(String(b.requestId || ''))) return null;
  const row = await c.db.prepare('select * from mcpRequests where requestId = ?').bind(String(b.requestId)).first();
  if (!row) return null;
  if (row.kind !== kind) fail('requestMismatch', 'この requestId は別の内容で使われています。新しい requestId で依頼してください', 409);
  return row.status === 'done' ? { ...parse(row.result), repeated: true } : null;
}

// ---- 読み戻し ----
async function noticesOf(c, lessonIds) {
  if (!lessonIds.length) return [];
  const rows = (await selectIn(c.db, 'select n.*, e.status effectStatus, e.error effectError, e.sentAt from lessonNotices n left join effects e on e.id = n.effectId where n.lessonId in {in}', lessonIds)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return rows.map(n => ({ lessonId: n.lessonId, requestId: n.requestId, action: n.action, to: n.toMasked, mail: n.effectId ? (n.effectStatus || 'unknown') : 'none', sentAt: n.sentAt || '', at: n.createdAt }));
}
async function readLessons(c, ids) {
  if (!ids.length) return [];
  const rows = (await selectIn(c.db, 'select l.*, s.familyName, s.givenName, s.trial from lessons l join students s on s.id = l.studentId where l.id in {in}', ids)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const notes = await noticesOf(c, rows.map(r => r.id));
  return rows.map(l => lessonView(l, { studentName: fullName(l), trial: !!l.trial, end: endOf(l.start, l.minutes), unsent: l.status === 'held', agreement: l.agreement || '', notices: notes.filter(n => n.lessonId === l.id) }));
}

// ---- 保存の判定（1 件） ----
async function judgeItem(c, item, accepted, today, dry) {
  let s;
  try { s = await studentWithFamily(c, item.studentId); } catch (e) { return { status: 'invalid', error: '生徒が見つかりません' }; }
  try { checkScope(c, s); } catch (e) { return { status: 'invalid', error: e.message }; }
  if (s.status === 'left') return { status: 'invalid', error: leftWord(s) + '生徒には登録できません' };
  if (item.staffId) try { await activeStaff(c, item.staffId); } catch (e) { return { status: 'invalid', error: e.message }; }
  let n;
  try { needKind(s, item.kind); n = lessonFields({ date: item.date, start: item.start, minutes: item.minutes, subject: item.subject, kind: item.kind, deliveryMode: item.deliveryMode || s.deliveryMode || 'in_person', staffId: item.staffId || c.actor.id }); }
  catch (e) { return { status: 'invalid', error: e.message }; }
  if (n.date < today) return { status: 'invalid', error: '過去の日付は登録できません（実施済みの授業は管理画面の「実施した授業を登録」）' };
  const cand = { ...n, studentId: s.id };
  if (accepted.some(a => a.studentId === s.id && overlap(a, cand))) return { status: 'conflict', error: `${n.date} ${n.start} は同じ依頼のほかの授業と重なっています` };
  try { await checkConflicts(c, [cand], { force: item.force === true, alongside: dry ? accepted : [] }); } // 試し実行は台帳に書かないので、同じ依頼の前の授業も渡して本当の保存と同じに判定する
  catch (e) { return { status: e.extra && e.extra.needForce ? 'needsConfirm' : 'conflict', error: e.message }; }
  return { status: 'ok', student: s, lesson: cand };
}
const itemPreview = (j, item) => j.status === 'ok' ? { student: studentLabel(j.student), date: j.lesson.date, start: j.lesson.start, end: endOf(j.lesson.start, j.lesson.minutes), minutes: j.lesson.minutes, subject: j.lesson.subject, kind: j.lesson.kind, deliveryMode: j.lesson.deliveryMode, staffId: j.lesson.staffId,
  saveAs: '下書き（held。未送信）。保護者にも生徒にも見えない。メール・カレンダーは 0。確認をお願いするのは notices/send で選んだときだけ' } : { studentId: item.studentId, date: item.date, start: item.start };

// ---- お知らせの計画（プレビューと送信で同じものを作る） ----
async function noticePlan(c, b) {
  const ids = Array.isArray(b.lessonIds) ? b.lessonIds.map(String) : [];
  const studentIds = Array.isArray(b.studentIds) ? b.studentIds.map(String) : [];
  if (!ids.length || ids.length > MAX_ITEMS) fail('needIds', `お知らせする授業の ID を 1〜${MAX_ITEMS} 件、lessonIds で選んでください`);
  if (!studentIds.length) fail('needStudents', '対象の生徒の ID を studentIds で示してください（選んだ授業がほかの生徒のものなら止めます）');
  if (new Set(ids).size !== ids.length) fail('duplicate', '同じ授業の ID が 2 回入っています');
  const rows = await selectIn(c.db, 'select * from lessons where id in {in}', ids);
  const problems = [];
  for (const id of ids) {
    const l = rows.find(r => r.id === id);
    if (!l) { problems.push({ lessonId: id, problem: 'notFound', message: '授業が見つかりません' }); continue; }
    if (!studentIds.includes(l.studentId)) problems.push({ lessonId: id, problem: 'otherStudent', message: '選んだ生徒の授業ではありません' });
    // 確認のお願いを出せるのは、下書き（未送信）と調整中だけ。確認待ち・確定は二重に送らない
    if (!['draft', 'adjusting'].includes(stageOf(l))) problems.push({ lessonId: id, problem: 'notUnsent', message: stageOf(l) === 'asking' || l.status === 'decided' ? 'もう確認をお願いした（または確定した）授業です（二重には送りません）' : 'お知らせできない状態の授業です' });
  }
  const students = {};
  for (const sid of [...new Set(rows.map(r => r.studentId))]) {
    const s = await studentWithFamily(c, sid);
    try { checkScope(c, s); } catch (e) { problems.push({ studentId: sid, problem: 'outOfScope', message: e.message }); }
    students[sid] = s;
  }
  if (problems.length) fail('badTargets', '選んだ授業に送れないものがあります（何も送っていません）', 409, { problems });
  const today = todayJst(c.now), lessons = ids.map(id => rows.find(r => r.id === id)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const targets = [], mails = [];
  for (const sid of Object.keys(students)) {
    const s = students[sid], mine = lessons.filter(l => l.studentId === sid);
    if (s.trial) {
      assertFirm(s, mine);
      for (const l of mine) targets.push({ lessonId: l.id, version: l.version, from: l.status, student: studentLabel(s), date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, action: 'decideTrial', becomes: 'decided', effect: '体験の授業を決定にして Google カレンダーに入れる（メールなし）' });
      continue;
    }
    const bys = confirmByFor(mine.map(l => l.date), today, '');
    mine.forEach((l, i) => targets.push({ lessonId: l.id, version: l.version, from: l.status, student: studentLabel(s), date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, action: 'propose', becomes: 'proposed', stage: 'asking', confirmBy: bys[i],
      effect: bys[i] ? `確認待ちとして保護者ページに出す（保護者の「この日程で大丈夫」で確定。自動では確定しない）` : '確認待ちとして保護者ページに出す（日が近いので締め切りなし。保護者の「この日程で大丈夫」か、管理画面での確定（合意の記録つき）で決まる）' }));
    // LINE でつながった保護者がいれば LINE で送る（メールは止める。docs/LINE.md 段 2）。LINE はつながった本人にだけ届くので、テスト用の家族でも送る
    const line = s.familyStatus === 'active' ? await lineRecipients(c, s.familyId) : [];
    const willSend = line.length > 0 || (!!s.familyEmail && s.familyStatus === 'active' && !s.familyTestOnly && !s.testOnly);
    const reason = willSend ? '' : !s.familyEmail ? '家族のメールが無い' : s.familyStatus !== 'active' ? '保護者ページの登録がまだ' : 'テスト用の家族（送らない）';
    const body = askText(fullName(s), mine.map((l, i) => ({ ...l, confirmBy: bys[i] })));
    mails.push({ studentId: sid, student: studentLabel(s), to: line.length ? lineLabel(line) : maskEmail(s.familyEmail), via: line.length ? 'line' : 'mail', willSend, reason, subject: '【ステップワイズ】授業の日程の承認のお願い',
      body, lineText: `【ステップワイズ】${body}\n${FAMILY_URL}#confirm`, lessonIds: mine.map(l => l.id) });
  }
  // 選ばれていない未送信の授業（同じ生徒）。送らないことを見せる
  const left = (await c.db.prepare(`select count(*) n from lessons where status = 'held' and studentId in (${Object.keys(students).map(() => '?').join(', ')}) and id not in (${ids.map(() => '?').join(', ')})`).bind(...Object.keys(students), ...ids).first()).n;
  const mailCount = mails.filter(m => m.willSend).length;
  const confirm = hash({ t: targets.map(t => [t.lessonId, t.version, t.action, t.student.id, t.confirmBy || '']), m: mails.map(m => [m.studentId, m.to, m.willSend, m.body]) }).slice(0, 32);
  return { targets, mails, mailCount, otherUnsent: Number(left || 0), confirm, students };
}
const planView = p => ({ targets: p.targets, mails: p.mails.map(({ studentId, ...m }) => m), mailCount: p.mailCount, otherUnsent: p.otherUnsent, confirm: p.confirm,
  note: `選んだ ${p.targets.length} 件だけが対象です（同じ生徒のほかの未送信 ${p.otherUnsent} 件は送りません）。お知らせは ${p.mailCount} 通（メール ${p.mails.filter(m => m.willSend && m.via !== 'line').length}・LINE ${p.mails.filter(m => m.willSend && m.via === 'line').length}）。` });

// 送ったメールの今の状態
async function mailStatus(c, effectIds) {
  const ids = effectIds.filter(Boolean);
  if (!ids.length) return [];
  return (await c.db.prepare(`select id, status, error, sentAt from effects where id in (${ids.map(() => '?').join(', ')})`).bind(...ids).all()).results.map(e => ({ effectId: e.id, status: e.status, sentAt: e.sentAt || '', error: e.status === 'failed' ? String(e.error || '').slice(0, 120) : '' }));
}
// c.effects に積んだ家族あてのメールを、ここで記録して ID を受け取る（配達は入口が c.queued から行う）
async function takeMails(c) {
  const fam = e => ['mail', 'line'].includes(e.kind) && e.audience === 'family'; // LINE で送る家族も同じ（docs/LINE.md 段 2）
  const mine = c.effects.filter(fam);
  c.effects = c.effects.filter(e => !fam(e));
  if (!mine.length) return [];
  const queued = await recordEffects(c.db, mine, c.now); // 送らないもの（テスト用・切り替え前）は dismissed で、ここには入らない
  c.queued = (c.queued || []).concat(queued);
  return queued.map(q => q.id);
}

// 事務員（定時）が試験の結果を登録するときの確かめ（docs/CLERK.md 4-5）。読み違いを保護者・生徒のページに出さないため、通らなければ登録せずにお願いへ回す
// - 新しい登録だけ（登録済みの試験を直すのは会話の AI が本人に確かめてから）
// - 結果待ちのテスト（その生徒の予定のテストで、まだ結果が結びついていないもの）に結びつける。実施日はそのテストの期間の中
// - 予定の無い過去の回（2026-11-30 本人「任せてよい」。予定を入れる前の北辰の回が ask のまま止まっていた）は、
//   その生徒の資料にある成績票（fileId）を示すときだけ。実施日に結果待ちのテストがあるなら eventId で結びつける
// - 科目ごとの点数がそろっていて、合計（totalScore）があれば科目の和と合う
async function clerkExamCheck(c, s, b, old, rows, date) {
  if (old || b.examId) fail('clerkNoUpdate', '事務員は登録済みの試験を直しません（会話で本人に確かめてから）');
  if (b.eventId) {
    const ev = await c.db.prepare("select * from sharedEvents where id = ? and studentId = ? and kind = 'test'").bind(String(b.eventId), s.id).first();
    if (!ev) fail('clerkNeedEvent', 'その生徒の結果待ちのテストが見つかりません。eventId は get_pending_tests のものを付けてください');
    if (await c.db.prepare("select 1 from exams where eventId = ? and status = 'recorded'").bind(ev.id).first()) fail('clerkAlready', 'このテストの結果はもう入っています');
    if (date < ev.date || date > (ev.dateTo || ev.date)) fail('clerkBadDate', `実施日がテストの予定（${ev.date}${ev.dateTo && ev.dateTo !== ev.date ? '〜' + ev.dateTo : ''}）と合いません`);
  } else {
    const sheet = b.fileId ? await c.db.prepare("select id from files where id = ? and studentId = ? and status = 'ready' and (category = 'scoreSheet' or (category = 'other' and refType = 'scoreSheetDraft'))").bind(String(b.fileId), s.id).first() : null;
    if (!sheet) fail('clerkNeedEvent', '事務員が登録するのは、結果待ちのテスト（eventId）か、その生徒の資料にある成績票を示した回（fileId。list_files の成績票）だけです');
    const pending = await c.db.prepare("select e.id from sharedEvents e where e.studentId = ? and e.kind = 'test' and e.date <= ? and coalesce(nullif(e.dateTo, ''), e.date) >= ? and not exists (select 1 from exams x where x.eventId = e.id and x.status = 'recorded')").bind(s.id, date, date).first();
    if (pending) fail('clerkUseEvent', `この実施日には結果待ちのテストがあります。eventId（${pending.id}）を付けて結びつけてください`);
  }
  if (!rows.length || rows.some(r => r.score === null)) fail('clerkNeedScores', '科目ごとの点数がそろっていません');
  if (b.totalScore !== undefined && b.totalScore !== null && b.totalScore !== '') {
    const sum = rows.reduce((n, r) => n + Number(r.score), 0);
    if (Math.abs(sum - Number(b.totalScore)) > 0.01) fail('clerkSumMismatch', `科目の和（${sum}）と合計（${b.totalScore}）が合いません`);
  }
}

export const mcpWriteRoutes = {
  'mcp/lessons/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length || items.length > MAX_ITEMS) fail('badItems', `授業は 1〜${MAX_ITEMS} 件にしてください`);
    const keys = items.map(x => String((x && x.key) || ''));
    if (keys.some(k => !KEY.test(k))) fail('badKey', '各授業に key（1〜40文字の英数字と ._:-）を付けてください（再実行のときに同じ授業だと分かるように）');
    if (new Set(keys).size !== keys.length) fail('duplicateKey', '同じ key が 2 つあります');
    const today = todayJst(c.now), dry = b.dryRun === true;
    if (!dry) {
      const req = await beginRequest(c, b.requestId, 'lessonsSave', items);
      if (req.status === 'done') { const r = parse(req.result); return { ...r, repeated: true, lessons: await readLessons(c, (r.items || []).map(i => i.lessonId).filter(Boolean)) }; }
    }
    const out = [], accepted = [];
    for (const item of items) {
      const key = String(item.key);
      if (!dry) {
        const had = await c.db.prepare('select * from mcpRequestItems where requestId = ? and itemKey = ?').bind(b.requestId, key).first();
        if (had) { out.push({ key, status: 'exists', lessonId: had.lessonId }); const l = await c.db.prepare('select * from lessons where id = ?').bind(had.lessonId).first(); if (l) accepted.push(l); continue; }
      }
      const j = await judgeItem(c, item, accepted, today, dry);
      if (j.status !== 'ok') { out.push({ key, status: j.status, error: j.error, ...itemPreview(j, item) }); continue; }
      accepted.push(j.lesson);
      if (dry) { out.push({ key, status: 'wouldCreate', ...itemPreview(j, item) }); continue; }
      const id = newId('ls'), now = iso(c.now), x = j.lesson;
      try {
        await c.db.batch([
          c.db.prepare('insert into mcpRequestItems (requestId, itemKey, inputHash, lessonId, createdAt) values (?, ?, ?, ?, ?)').bind(b.requestId, key, hash(item), id, now),
          c.db.prepare("insert into lessons (id, studentId, staffId, date, start, minutes, subject, kind, deliveryMode, status, confirmBy, note, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', '', ?, ?, ?)")
            .bind(id, x.studentId, x.staffId, x.date, x.start, x.minutes, x.subject, x.kind, x.deliveryMode, 'MCP で保存（' + String(b.requestId).slice(0, 40) + '）', now, now),
        ]);
        out.push({ key, status: 'created', lessonId: id, ...itemPreview(j, item) });
      } catch (e) {
        // 同時に同じ項目を作った（主キーの重なり）。作られた方を返す
        const had = await c.db.prepare('select * from mcpRequestItems where requestId = ? and itemKey = ?').bind(b.requestId, key).first();
        if (had) out.push({ key, status: 'exists', lessonId: had.lessonId });
        else out.push({ key, status: 'failed', error: '保存に失敗しました。requests/get で確かめてから、同じ requestId で再実行してください' });
      }
    }
    const result = { dryRun: dry, requestId: dry ? '' : b.requestId, items: out, mails: 0,
      counts: Object.fromEntries(['created', 'exists', 'wouldCreate', 'needsConfirm', 'conflict', 'invalid', 'failed'].map(k => [k, out.filter(o => o.status === k).length])) };
    if (dry) return result;
    const allDone = out.every(o => ['created', 'exists'].includes(o.status));
    await finishRequest(c, b.requestId, allDone ? 'done' : 'running', result); // 一部が通らなかったら、直して同じ requestId で続きを出せる（作った分は作り直さない）… 入力が変わると requestMismatch になるので、続きは新しい requestId で
    await audit(c, 'mcpLessonsSave', '', { requestId: b.requestId, created: result.counts.created, exists: result.counts.exists });
    return { ...result, lessons: await readLessons(c, out.map(o => o.lessonId).filter(Boolean)) };
  },

  'mcp/lessons/get': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const ids = Array.isArray(b.lessonIds) ? [...new Set(b.lessonIds.map(String))].slice(0, 60) : [];
    if (!ids.length) fail('needIds', 'lessonIds を指定してください');
    const lessons = await readLessons(c, ids);
    return { lessons, missing: ids.filter(id => !lessons.some(l => l.id === id)) };
  },

  'mcp/lessons/fix': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await c.db.prepare('select * from lessons where id = ?').bind(String(b.lessonId || '')).first();
    if (!l) fail('notFound', '授業が見つかりません', 404);
    if (Number(b.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
    if (l.status !== 'held') fail('notUnsent', '直せるのは未送信の授業だけです（送ったあとの変更は reschedule、生徒の付け替えは管理画面で）', 409);
    const before = await studentWithFamily(c, l.studentId); checkScope(c, before);
    const s = b.studentId ? await studentWithFamily(c, b.studentId) : before; checkScope(c, s);
    if (s.status === 'left') fail('left', leftWord(s) + '生徒には付け替えられません');
    if (b.staffId) await activeStaff(c, b.staffId);
    const n = lessonFields({ ...b, kind: b.kind ?? (before.trial && !s.trial && isTrialKind(l) ? '通常' : l.kind) }, l);
    if (n.date < todayJst(c.now)) fail('past', '過去の日付にはできません');
    await checkConflicts(c, [{ ...n, studentId: s.id }], { force: b.force === true, exceptId: l.id });
    const after = { studentId: s.id, date: n.date, start: n.start, minutes: n.minutes, subject: n.subject, kind: n.kind, deliveryMode: n.deliveryMode, staffId: n.staffId };
    const diff = Object.fromEntries(Object.entries(after).filter(([k, v]) => String(v) !== String(l[k])).map(([k, v]) => [k, { before: l[k], after: v }]));
    if (b.dryRun === true) return { dryRun: true, lessonId: l.id, changes: diff, mails: 0, student: studentLabel(s) };
    const r = await c.db.prepare("update lessons set studentId = ?, date = ?, start = ?, minutes = ?, subject = ?, kind = ?, deliveryMode = ?, staffId = ?, updatedAt = ?, version = version + 1 where id = ? and version = ? and status = 'held'")
      .bind(after.studentId, after.date, after.start, after.minutes, after.subject, after.kind, after.deliveryMode, after.staffId, iso(c.now), l.id, l.version).run();
    if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
    await audit(c, 'mcpLessonFix', l.id, { changes: Object.keys(diff) });
    return { lessonId: l.id, changes: diff, mails: 0, lesson: (await readLessons(c, [l.id]))[0] };
  },

  'mcp/notices/preview': async (c, b) => {
    await requireStaff(c, b, 'manager');
    return planView(await noticePlan(c, b));
  },

  'mcp/notices/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (!b.confirm) fail('needConfirm', '先に notices/preview で確かめ、その confirm を付けて送ってください');
    const input = { lessonIds: (b.lessonIds || []).map(String).sort(), studentIds: (b.studentIds || []).map(String).sort(), confirm: String(b.confirm) };
    const req = await beginRequest(c, b.requestId, 'notice', input);
    if (req.status === 'done') { const r = parse(req.result); return { ...r, repeated: true, mailsNow: await mailStatus(c, (r.mails || []).map(m => m.effectId)) }; }
    if (req.status === 'failed') fail('requestFailed', 'この requestId の送信は止まりました（' + (parse(req.result).error || '') + '）。preview からやり直し、新しい requestId で送ってください', 409);
    let plan;
    try { plan = await noticePlan(c, b); }
    catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.message }); throw e; }
    if (plan.confirm !== String(b.confirm)) { await finishRequest(c, b.requestId, 'failed', { error: 'stale' }); fail('stale', 'プレビューのあとで対象が変わりました。もう一度 notices/preview で確かめてください（何も送っていません）', 409); }
    try { await assertFirmPairs(c, await selectIn(c.db, 'select * from lessons where id in {in}', plan.targets.map(t => t.lessonId))); }
    catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.message }); throw e; }
    const now = iso(c.now), today = todayJst(c.now);
    // 状態を変える（版と未送信の両方が合うものだけ）。全部が合わなければ何も変えない
    const ups = plan.targets.map(t => t.action === 'decideTrial'
      ? c.db.prepare("update lessons set status = 'decided', decidedAt = ?, decidedBy = ?, updatedAt = ?, version = version + 1 where id = ? and version = ? and status in ('held', 'proposed')").bind(now, 'staff:' + c.actor.id, now, t.lessonId, t.version)
      : c.db.prepare("update lessons set status = 'proposed', confirmBy = ?, askedAt = ?, updatedAt = ?, version = version + 1 where id = ? and version = ? and status in ('held', 'proposed') and askedAt = ''").bind(t.confirmBy || '', now, now, t.lessonId, t.version));
    const res = await c.db.batch(ups);
    if (res.some(r => !r.meta || !r.meta.changes)) {
      await c.db.batch(plan.targets.map((t, i) => res[i] && res[i].meta && res[i].meta.changes ? c.db.prepare("update lessons set status = ?, confirmBy = '', askedAt = '', decidedAt = '', decidedBy = '', updatedAt = ?, version = version + 1 where id = ?").bind(t.from || 'held', now, t.lessonId) : null).filter(Boolean));
      await finishRequest(c, b.requestId, 'failed', { error: 'raced' });
      fail('stale', '送る直前にほかの操作で変わりました。もう一度 notices/preview で確かめてください（何も送っていません）', 409);
    }
    // 体験はカレンダーへ（メールなし）
    for (const t of plan.targets.filter(t => t.action === 'decideTrial')) {
      const l = await c.db.prepare('select * from lessons where id = ?').bind(t.lessonId).first();
      const marker = await calendarEffect(c, 'create', l, t.student.name);
      await c.db.prepare('update lessons set calendarEventId = ? where id = ?').bind(marker, l.id).run();
    }
    // 家族あてのメール（生徒ごとに 1 通。宛先の無い家族には送らない）
    const mails = [];
    for (const m of plan.mails) {
      let effectId = null;
      if (m.willSend) {
        await notifySchedule(c, m.studentId, m.body, m.lessonIds);
        effectId = (await takeMails(c))[0] || null;
      }
      mails.push({ student: m.student.name, to: m.to, effectId, status: m.willSend ? (effectId ? 'queued' : 'notQueued') : 'notSent', reason: m.reason, lessonIds: m.lessonIds, lineText: m.lineText });
    }
    const notes = plan.targets.map(t => {
      const m = mails.find(x => x.lessonIds.includes(t.lessonId));
      return c.db.prepare('insert into lessonNotices (id, requestId, lessonId, studentId, action, effectId, toMasked, createdAt) values (?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('ln'), b.requestId, t.lessonId, t.student.id, t.action, m ? m.effectId : null, m ? m.to : '', now);
    });
    if (notes.length) await c.db.batch(notes);
    const result = { requestId: b.requestId, sentLessons: plan.targets.map(t => ({ lessonId: t.lessonId, student: t.student.name, date: t.date, start: t.start, becomes: t.becomes })), mails, mailCount: mails.filter(m => m.effectId).length,
      note: 'メールは送信の控え（effects）に入りました。届いたかは requests/get で確かめてください（status: sent / failed / pending）。送れなかったものを自動で再送はしません（送信の記録で送り直す）。' };
    await finishRequest(c, b.requestId, 'done', result);
    await audit(c, 'mcpNoticeSend', '', { requestId: b.requestId, lessons: plan.targets.length, mails: result.mailCount, today });
    return result;
  },

  'mcp/lessons/reschedule': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await c.db.prepare('select * from lessons where id = ?').bind(String(b.lessonId || '')).first();
    if (!l) fail('notFound', '授業が見つかりません', 404);
    if (Number(b.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
    // 実施済みも、請求・給与の前なら直せる（入力ミスの直し。2026-11-20 本人）。メール・カレンダーは動かない
    const done = l.status === 'done' && !l.invoiceId && !l.payrollId;
    if (!['held', 'proposed', 'decided'].includes(l.status) && !done) fail('badStatus', l.status === 'done' ? '請求・給与に入った実施済みの授業は直せません（管理画面で）' : 'この授業は日程を変えられません');
    const s = await studentWithFamily(c, l.studentId); checkScope(c, s);
    if (b.staffId) await activeStaff(c, b.staffId);
    const n = lessonFields({ date: b.date, start: b.start, minutes: b.minutes, subject: b.subject, kind: b.kind, deliveryMode: b.deliveryMode, staffId: b.staffId }, l);
    if (n.kind !== l.kind && ['decided', 'done'].includes(l.status)) assertFirm(s, [n]);
    const moved = n.date !== l.date || n.start !== l.start || n.minutes !== l.minutes;
    if (moved && l.status === 'decided' && c.now > freeDeadline(l.date)) fail('late', '前日23時を過ぎた決定の授業の変更は、取消料の判断が要るので管理画面でしてください', 409);
    if (done ? n.date > todayJst(c.now) : n.date < todayJst(c.now)) fail(done ? 'future' : 'past', done ? '実施済みの授業は今日までの日付にしてください' : '過去の日付にはできません');
    if (moved || n.staffId !== l.staffId || n.deliveryMode !== l.deliveryMode) await checkConflicts(c, [{ ...n, studentId: l.studentId }], { force: b.force === true, exceptId: l.id }); // 休みなどへの変更は force で（2026-11-04 本人。MCP から 1:2 に動かせなかった）
    // メールは確定した授業の日時が変わるときだけ。調整中・確認待ちはページの表示が変わるだけ（確認待ちは日時を変えると調整中に戻る）
    const mail = moved && l.status === 'decided' && !!s.familyEmail && s.familyStatus === 'active' && !s.familyTestOnly && !s.testOnly;
    const fields = x => ({ date: x.date, start: x.start, minutes: x.minutes, subject: x.subject, kind: x.kind, deliveryMode: x.deliveryMode, staffId: x.staffId });
    const calendar = (l.status === 'decided' || (done && l.calendarEventId && !isCalMarker(l.calendarEventId))) && (moved || n.subject !== l.subject || n.deliveryMode !== l.deliveryMode) ? 'patch' : 'none';
    const preview = { lessonId: l.id, student: studentLabel(s), before: fields(l), after: fields(n), status: l.status, stage: stageOf(l),
      becomes: stageOf(l) === 'asking' && moved ? 'adjusting' : stageOf(l),
      effects: { mails: mail ? 1 : 0, to: mail ? maskEmail(s.familyEmail) : '', mail: mail ? { subject: '【ステップワイズ】' + MOVED_SUBJECT, body: movedText(fullName(s), l, n) } : null, calendar, cancelFee: 'none' } };
    const confirm = hash({ ...preview, version: l.version }).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm, note: l.status === 'held' ? '下書き（未送信）の授業なので、メールもカレンダーも動きません'
      : done ? `実施済みの授業の直しです。メールは送りません。${calendar === 'patch' ? '塾のカレンダーの予定も直します。' : ''}請求・給与はこの内容で数えます。確かめてから confirm を付けて実行してください`
      : l.status === 'decided' ? (moved ? '確定した授業なので、保護者に日時の変更のお知らせが届き、カレンダーも動きます。確かめてから confirm を付けて実行してください' : '確定した授業です。メールは送りません（日時が変わるときだけ）。確かめてから confirm を付けて実行してください')
      : stageOf(l) === 'asking' ? '確認待ちの授業です。日時を変えると調整中に戻り（締め切りを外す）、保護者ページの表示が変わります（メールなし）。もう一度確認をお願いするときは notices/send。confirm を付けて実行してください'
      : '調整中の授業です。保護者ページの表示が変わります（メールなし）。confirm を付けて実行してください' };
    if (l.status !== 'held' && String(b.confirm || '') !== confirm) fail('needConfirm', '送ったあとの授業の変更は、先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'reschedule', { lessonId: l.id, version: l.version, ...fields(n) });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await scheduleRoutes['schedule/lessons/update'](c, { id: l.id, version: l.version, ...fields(n), force: b.force === true });
    const ids = await takeMails(c);
    if (ids.length) await c.db.prepare('insert into lessonNotices (id, requestId, lessonId, studentId, action, effectId, toMasked, createdAt) values (?, ?, ?, ?, ?, ?, ?, ?)').bind(newId('ln'), b.requestId, l.id, l.studentId, 'reschedule', ids[0], maskEmail(s.familyEmail), iso(c.now)).run();
    const result = { requestId: b.requestId, lesson: r.lesson, mails: ids.map(id => ({ effectId: id, to: maskEmail(s.familyEmail), status: 'queued' })), calendar };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 同じ家族の授業の日時をまとめて変える（2026-12-09 本人。1 コマごとに 1 通届いていたお知らせを、同じ操作の分は 1 通に）。
  // 変えるのは日付・開始・長さだけ（科目・担当などは reschedule で 1 件ずつ）。授業ごとの決まりは reschedule と同じ:
  // 前日23時を過ぎた確定の授業は断る（取消料の判断は管理画面）・過去の日付にしない・実施済みは扱わない。取消料は付かない
  'mcp/lessons/rescheduleMany': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const raw = Array.isArray(b.items) ? b.items : [];
    if (!raw.length) fail('needItems', 'items に、動かす授業（lessonId・version・date・start）を入れてください');
    if (raw.length > MOVE_MANY_MAX) fail('tooMany', `一度に動かせるのは${MOVE_MANY_MAX}件までです`);
    // 同じ requestId・同じ内容のやり直しは、済んだ結果を返す（動かしたあとは版が進んでいるので、版の確かめより先に見る）
    const asked = { items: raw.map(x => ({ lessonId: String(x && x.lessonId || ''), version: Number(x && x.version), date: String(x && x.date || ''), start: String(x && x.start || ''), minutes: Number(x && x.minutes || 0) })) };
    if (b.dryRun !== true && b.requestId) {
      const was = await c.db.prepare("select * from mcpRequests where requestId = ? and kind = 'rescheduleMany' and status = 'done'").bind(String(b.requestId)).first();
      if (was && was.inputHash === hash(asked)) return { ...parse(was.result), repeated: true };
    }
    const items = [], kids = {};
    let anySent = false;
    for (const x of raw) {
      const l = await c.db.prepare('select * from lessons where id = ?').bind(String(x && x.lessonId || '')).first();
      if (!l) fail('notFound', '授業が見つかりません', 404);
      if (Number(x.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
      if (!['held', 'proposed', 'decided'].includes(l.status)) fail('badStatus', l.status === 'done' ? '実施済みの授業は、まとめて動かせません（reschedule で 1 件ずつ）' : 'この授業は日程を変えられません');
      const s = kids[l.studentId] || (kids[l.studentId] = await studentWithFamily(c, l.studentId)); checkScope(c, s);
      const n = lessonFields({ date: x.date, start: x.start, minutes: x.minutes }, l);
      const moved = n.date !== l.date || n.start !== l.start || n.minutes !== l.minutes;
      if (moved && l.status === 'decided' && c.now > freeDeadline(l.date)) fail('late', '前日23時を過ぎた決定の授業の変更は、取消料の判断が要るので管理画面でしてください', 409);
      if (n.date < todayJst(c.now)) fail('past', '過去の日付にはできません');
      if (l.status !== 'held') anySent = true;
      items.push({ id: l.id, version: l.version, date: n.date, start: n.start, minutes: n.minutes });
    }
    // 重なり・同じ家族か・届け先と本文は、管理画面のまとめて直すと同じ道で確かめる（何も書かない）
    const plan = await scheduleRoutes['schedule/lessons/moveMany'](c, { items, force: b.force === true, dryRun: true });
    // テスト用の家族・生徒には届かない（reschedule と同じ数え方）
    const toldKids = plan.mail ? plan.mail.lessonIds.map(id => kids[plan.lessons.find(l => l.id === id).studentId]) : [];
    const willSend = !!plan.mail && !toldKids.some(s => s.familyTestOnly || s.testOnly);
    const preview = { lessons: plan.lessons.map(l => ({ lessonId: l.id, student: l.student, subject: l.subject, before: l.before, after: l.after, stage: l.stage, becomes: l.becomes })),
      effects: { mails: willSend ? 1 : 0, via: willSend ? plan.mail.channel : '', to: willSend ? (plan.mail.channel === 'line' ? plan.mail.to : maskEmail(plan.mail.to)) : '',
        mail: willSend ? { subject: plan.mail.subject, body: plan.mail.body, lessonIds: plan.mail.lessonIds } : null, calendar: plan.calendar, cancelFee: 'none' } };
    const confirm = hash({ ...preview, versions: items.map(i => i.version) }).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm, note: !anySent ? '下書き（未送信）の授業だけなので、メールもカレンダーも動きません'
      : willSend ? `確定した授業 ${plan.mail.lessonIds.length}件の日時が変わるので、保護者にお知らせが 1 通（${plan.mail.channel === 'line' ? '公式 LINE' : 'メール'}）届き、カレンダーも動きます。届く文を本人に見せて確かめてから、confirm を付けて実行してください`
      : plan.noContact ? '確定した授業の日時が変わりますが、保護者の連絡先がないのでお知らせは届きません。カレンダーは動きます。confirm を付けて実行してください'
      : 'メールは送りません（確定した授業の日時が変わるときだけ届きます。確認待ちは日時を変えると調整中に戻ります）。confirm を付けて実行してください' };
    if (anySent && String(b.confirm || '') !== confirm) fail('needConfirm', '送ったあとの授業の変更は、先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'rescheduleMany', asked);
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await scheduleRoutes['schedule/lessons/moveMany'](c, { items, force: b.force === true });
    const ids = await takeMails(c), to = preview.effects.to;
    if (ids.length && r.toldLessonIds.length) await c.db.batch(r.toldLessonIds.map(id => c.db.prepare('insert into lessonNotices (id, requestId, lessonId, studentId, action, effectId, toMasked, createdAt) values (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(newId('ln'), b.requestId, id, r.lessons.find(l => l.id === id).studentId, 'reschedule', ids[0], to, iso(c.now))));
    const result = { requestId: b.requestId, lessons: r.lessons, mails: ids.map(id => ({ effectId: id, to, status: 'queued', lessonIds: r.toldLessonIds })), calendar: plan.calendar, ...(r.stopped ? { stopped: r.stopped, note: '途中で止まりました（ほかの操作と重なった）。lessons に入っている授業だけが変わっています。残りは読み直してからやり直してください' } : {}) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  'mcp/trials/create': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const familyName = String(b.familyName || '').trim().slice(0, 40), givenName = String(b.givenName || '').trim().slice(0, 40);
    if (!familyName) fail('needName', '名字を入れてください');
    if (c.serviceWrite && scopeOf(c) === 'test' && !/^【テスト】/.test(familyName)) fail('outOfScope', 'いまはテスト用（名字が【テスト】）の生徒だけ登録できます（V2_SERVICE_WRITE_SCOPE）', 403);
    const grade = String(b.grade || '').trim().slice(0, 20), note = String(b.note || '').trim().slice(0, 1000);
    if (!validGrade(grade)) fail('badGrade', GRADE_HINT);
    // 同じ名前の入塾前の生徒がもういれば知らせる（二重登録を避ける。登録はしない）
    const same = (await c.db.prepare("select id, familyName, givenName, grade from students where trial = 1 and familyName = ? and givenName = ? and status <> 'left'").bind(familyName, givenName).all()).results;
    const preview = { familyName, givenName, grade, family: familyName + 'さん（メールなし・保護者ページなし・お知らせは届かない）', studentPage: '専用リンクは作らない（生徒ページは管理画面の「専用リンクを作り直す」で使えるようになる）', sameNameTrials: same.map(x => ({ id: x.id, grade: x.grade })) };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'trialCreate', { familyName, givenName, grade, note });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    if (same.length && b.allowSameName !== true) { await finishRequest(c, b.requestId, 'failed', { error: 'sameName' }); fail('sameName', '同じ名前の入塾前の生徒がもういます（登録していません）。別の人なら allowSameName を付けて、新しい requestId で', 409, { students: preview.sameNameTrials }); }
    const now = iso(c.now), fid = newId('fa'), sid = newId('su');
    // 専用リンクの鍵は「使えない鍵」（off.）。生徒ページは開けない。管理画面の「専用リンクを作り直す」で使える鍵になる
    const off = 'off.' + sha256Hex(sid + ':' + now + ':' + Math.random()).slice(0, 32);
    const test = c.serviceWrite && scopeOf(c) === 'test' ? 1 : 0;
    await c.db.batch([
      c.db.prepare("insert into families (id, guardianName, email, phone, note, status, testOnly, createdAt, updatedAt) values (?, '', '', '', ?, 'invited', ?, ?, ?)").bind(fid, '入塾前の登録（MCP で登録）', test, now, now),
      c.db.prepare("insert into students (id, familyId, familyName, givenName, grade, note, status, linkCode, trial, testOnly, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, 'enrolled', ?, 1, ?, ?, ?)").bind(sid, fid, familyName, givenName, grade, note, off, test, now, now),
    ]);
    const result = { requestId: b.requestId, studentId: sid, familyId: fid, student: { id: sid, name: fullName({ familyName, givenName }), grade, trial: true }, studentPage: 'none' };
    await finishRequest(c, b.requestId, 'done', result);
    await audit(c, 'mcpTrialCreate', sid, { familyId: fid });
    return result;
  },

  // カレンダーの作り直し（2026-10-14、Kura 調査 #195）。今日以降の決定の授業と予定の面談のうち、予定がまだ仮の目印（作成を断られたまま）か空のもの。
  // 送っている途中（pending）の頼みがある行は除く。メールは送らない。dryRun で対象だけ返す。範囲（V2_SERVICE_WRITE_SCOPE）がテスト用なら、テスト用の生徒の授業だけ
  // テスト・行事の登録（2026-11-01 本人「MCP の機能を拡張しましょう」。AI が「テストの日程は書き込めない」と答えたため）。
  // 管理画面の「予定」と同じ行（sharedEvents、登録者はスタッフ）。メール・カレンダー・保護者への知らせは 0。直すのは管理画面
  'mcp/events/add': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const ev = eventInput(b);
    // 期間が重なる同じ種類の予定（二重登録を避ける）
    const near = (await c.db.prepare('select * from sharedEvents where studentId = ? and kind = ? and date <= ? and dateTo >= ? order by date').bind(s.id, ev.kind, ev.dateTo, ev.date).all()).results
      .map(e => ({ id: e.id, kind: e.kind, date: e.date, dateTo: e.dateTo, title: e.title }));
    const preview = { student: studentLabel(s), event: ev, overlapping: near, mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'eventAdd', { studentId: s.id, ...ev });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    if (near.length && b.allowOverlap !== true) { await finishRequest(c, b.requestId, 'failed', { error: 'overlap' }); fail('overlap', '同じ期間にもう同じ種類の予定があります（登録していません）。別の予定なら allowOverlap を付けて、新しい requestId で', 409, { events: near }); }
    const r = await addEvent(c, s.id, { kind: 'staff', id: c.actor.id }, ev);
    const result = { requestId: b.requestId, student: studentLabel(s), event: r.event, mails: 0 };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 下書き → 調整中（2026-11-01 本人「いまある下書きの授業予定は調整中として表示しておいて」。AI が「MCP からは調整中にできない」と答えたため）。
  // 管理画面の「調整中にする」と同じ（schedule/lessons/show）。保護者・生徒のページに出るが、メール・カレンダー・締め切りは 0。
  // 入塾前の生徒の授業も調整中にできる（2026-12-26 本人。確定は、体験のほかは入塾の手続きのあと）
  'mcp/lessons/show': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const lessonIds = Array.isArray(b.lessonIds) ? [...new Set(b.lessonIds.map(String))].sort() : [];
    const pick = () => pickedLessons(c, { studentId: s.id, lessonIds }, ['draft']); // 1 つでも下書きでない・ほかの生徒・過去なら何もしない
    if (b.dryRun === true) { const { rows } = await pick(); return { dryRun: true, student: studentLabel(s), lessons: rows.map(l => ({ id: l.id, date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind })), to: '調整中（保護者・生徒のページに出る）', mails: 0, calendar: 0 }; }
    const req = await beginRequest(c, b.requestId, 'lessonsShow', { studentId: s.id, lessonIds });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    try { await pick(); } catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.code || 'error' }); throw e; }
    const r = await scheduleRoutes['schedule/lessons/show'](c, { studentId: s.id, lessonIds });
    const result = { requestId: b.requestId, student: studentLabel(s), shown: r.shown, draftsLeft: r.left, lessons: await readLessons(c, lessonIds), mails: 0 };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 調整中・確認待ち → 下書き（2026-11-04 本人。授業を減らすときに MCP から引っ込められなかった）。管理画面の「下書きに戻す」と同じ
  'mcp/lessons/unsend': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const lessonIds = Array.isArray(b.lessonIds) ? [...new Set(b.lessonIds.map(String))].sort() : [];
    const pick = () => pickedLessons(c, { studentId: s.id, lessonIds }, ['adjusting', 'asking']); // 1 つでも調整中・確認待ちでない・ほかの生徒・過去なら何もしない
    if (b.dryRun === true) { const { rows } = await pick(); return { dryRun: true, student: studentLabel(s), lessons: rows.map(l => ({ id: l.id, date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, stage: stageOf(l) })), to: '下書き（保護者・生徒のページから消える）', mails: 0, calendar: 0,
      note: '保護者には知らせません。確認待ちの授業は、メールでお願いした授業が黙って消えるので、先生から連絡してください' }; }
    const req = await beginRequest(c, b.requestId, 'lessonsUnsend', { studentId: s.id, lessonIds });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    let rows;
    try { ({ rows } = await pick()); } catch (e) { await finishRequest(c, b.requestId, 'failed', { error: e.code || 'error' }); throw e; }
    for (const l of rows) await scheduleRoutes['schedule/lessons/unsend'](c, { id: l.id, version: l.version });
    const result = { requestId: b.requestId, student: studentLabel(s), unsent: rows.length, lessons: await readLessons(c, lessonIds), mails: 0 };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // お休み（2026-11-04 本人）。管理画面の「お休み」と同じ。保護者へのメールはない。前日23時を過ぎた確定の授業は取消料の判断が要るので断る
  'mcp/lessons/rest': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await c.db.prepare('select * from lessons where id = ?').bind(String(b.lessonId || '')).first();
    if (!l) fail('notFound', '授業が見つかりません', 404);
    if (Number(b.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
    if (!['proposed', 'decided'].includes(l.status)) fail('badStatus', 'お休みにできるのは調整中・確認待ち・確定した授業です（実施済みは管理画面で）');
    const s = await studentWithFamily(c, l.studentId); checkScope(c, s);
    if (l.status === 'decided' && c.now > freeDeadline(l.date)) fail('late', '前日23時を過ぎた決定の授業は、取消料の判断が要るので管理画面でしてください', 409);
    const preview = { lessonId: l.id, student: studentLabel(s), date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, status: l.status, stage: stageOf(l), becomes: 'rested',
      effects: { mails: 0, calendar: l.status === 'decided' ? 'delete' : 'none', cancelFee: 'none' } };
    const confirm = hash({ ...preview, version: l.version }).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm, note: 'お休みにすると請求に入りません。保護者へのメールはありません。この授業への連絡は済みになります。確かめてから confirm を付けて実行してください' };
    if (String(b.confirm || '') !== confirm) fail('needConfirm', '先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'lessonRest', { lessonId: l.id, version: l.version });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await scheduleRoutes['schedule/lessons/rest'](c, { id: l.id, version: l.version });
    const result = { requestId: b.requestId, lesson: r.lesson, mails: 0, calendar: preview.effects.calendar };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 登録の取り消し（2026-12-05 本人）。管理画面の「登録の取り消し」と同じ。お休み（生徒が休んだ記録）とは別で、登録そのものを無かったことにする。
  // 実施済みも取り消せる（時刻が過ぎて自動で実施済みになった、来なかった授業など）。保護者へのメール・LINE はない。取消料はかからない。請求・給与に入った授業は断る
  'mcp/lessons/void': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const l = await c.db.prepare('select * from lessons where id = ?').bind(String(b.lessonId || '')).first();
    if (!l) fail('notFound', '授業が見つかりません', 404);
    const reason = String(b.reason || '').trim().slice(0, 200);
    const again = await repeatedRequest(c, b, 'lessonVoid'); if (again) return again;
    if (Number(b.version) !== Number(l.version)) fail('conflict', 'ほかの操作で変わりました。lessons/get で読み直してください', 409);
    const s = await studentWithFamily(c, l.studentId); checkScope(c, s);
    await voidCheck(c, l);
    const fee = await c.db.prepare('select amount from cancellationFees where lessonId = ?').bind(l.id).first();
    const tentative = await c.db.prepare('select 1 from tentativeEvents where lessonId = ?').bind(l.id).first();
    const preview = { lessonId: l.id, student: studentLabel(s), date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, status: l.status, stage: stageOf(l), becomes: 'voided', reason,
      effects: { mails: 0, line: 0, calendar: tentative ? 'delete' : voidCalendar(l), billing: 'excluded', planUsage: 'excluded', cancelFee: fee ? 'dropped' : 'none', ...(fee ? { droppedFee: fee.amount } : {}) } };
    const confirm = hash({ ...preview, version: l.version }).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm, note: '登録を取り消すと、請求・受講計画の回数・給与に入らず、塾のカレンダーから消え、保護者・生徒のページにも出なくなります。保護者へのメール・LINE はありません。取消料はかかりません。' + (l.status === 'proposed' && !l.askedAt ? '調整中の仮置きなので、塾の予定表からも消えます（戻すときは入れ直す）。' : '行は残り、管理画面の「登録に戻す」で戻せます。') + '確かめてから confirm を付けて実行してください' };
    if (String(b.confirm || '') !== confirm) fail('needConfirm', '先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    const req = await beginRequest(c, b.requestId, 'lessonVoid', { lessonId: l.id, version: l.version, reason });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await scheduleRoutes['schedule/lessons/void'](c, { id: l.id, version: l.version, reason });
    const result = { requestId: b.requestId, lesson: r.lesson, voided: true, mails: 0, line: 0, calendar: r.calendar, droppedFee: r.droppedFee };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 先生の休み（2026-11-04 本人。前の仕組みの MCP にはあった）。staffId が空なら教室全体。重なる授業は見せるだけで動かさない
  'mcp/teacherOff/add': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const staffId = b.staffId === undefined ? me.id : String(b.staffId);
    const staff = staffId ? await activeStaff(c, staffId) : null;
    const date = String(b.date || ''), dateTo = String(b.dateTo || date), start = b.start ? String(b.start) : '', end = b.end ? String(b.end) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(dateTo) || dateTo < date) fail('badDate', '日付を確かめてください');
    if ((start || end) && (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || end <= start)) fail('badTime', '時間帯を確かめてください（開始 < 終了）。終日なら空のまま');
    const dates = [];
    for (let t = Date.parse(date + 'T00:00:00Z'), last = Date.parse(dateTo + 'T00:00:00Z'); t <= last; t += 86400e3) dates.push(new Date(t).toISOString().slice(0, 10));
    if (dates.length > 31) fail('tooLong', '一度に登録できるのは31日までです');
    const q = dates.map(() => '?').join(', ');
    const had = (await c.db.prepare(`select * from staffUnavailability where staffId = ? and date in (${q})`).bind(staffId, ...dates).all()).results.filter(o => !start || !o.start || (o.start < end && start < o.end));
    const rows = (await c.db.prepare(`select l.*, s.familyName, s.givenName from lessons l join students s on s.id = l.studentId where l.date in (${q}) and l.status in ('held', 'proposed', 'decided')${staffId ? ' and l.staffId = ?' : ''} order by l.date, l.start`).bind(...dates, ...(staffId ? [staffId] : [])).all()).results
      .filter(l => !start || overlap(l, { date: l.date, start, minutes: toMin(end) - toMin(start) }));
    const preview = { teacher: staff ? staff.name : '教室全体', dates, start, end, note: String(b.note || '').slice(0, 100), already: had.map(o => ({ date: o.date, start: o.start, end: o.end })),
      lessons: rows.map(l => ({ id: l.id, student: fullName(l), date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, status: l.status })), mails: 0 };
    if (had.length) { if (b.dryRun === true) return { dryRun: true, ...preview, wouldSave: false, reason: '同じ時間の休みがもうあります' }; fail('duplicate', '同じ時間の休みがもうあります（何も登録していません）', 409, { already: preview.already }); }
    if (b.dryRun === true) return { dryRun: true, ...preview, wouldSave: true };
    const req = await beginRequest(c, b.requestId, 'teacherOffAdd', { staffId, dates, start, end, note: preview.note });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const ids = [];
    for (const d of dates) ids.push((await scheduleRoutes['schedule/unavailability/add'](c, { staffId, date: d, start, end, note: preview.note })).id);
    const result = { requestId: b.requestId, ...preview, ids };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 生徒・保護者からの連絡を済みにする（2026-11-04 本人）。管理画面の「済み」と同じ。授業は変えない
  'mcp/contacts/resolve': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await c.db.prepare('select r.*, l.date, l.start, l.subject, l.studentId lessonStudentId from lessonRequests r join lessons l on l.id = r.lessonId where r.id = ?').bind(String(b.contactId || '')).first();
    if (!r) fail('notFound', '連絡が見つかりません', 404);
    const s = await studentWithFamily(c, r.lessonStudentId); checkScope(c, s);
    const view = { contactId: r.id, student: studentLabel(s), kind: r.kind, note: r.note, receivedAt: r.receivedAt, lesson: { id: r.lessonId, date: r.date, start: r.start, subject: r.subject } };
    if (r.status !== 'open') return { ...view, resolved: false, note: 'もう済みの連絡です' };
    if (b.dryRun === true) return { dryRun: true, ...view, note: '済みにするだけで、授業は変わりません。日時の変更やお休みは、先にそれぞれのツールで' };
    await scheduleRoutes['schedule/requests/resolve'](c, { id: r.id });
    return { ...view, resolved: true };
  },

  // 試験の結果（2026-11-04 本人。生徒の中間テストをブラウザから入れた）。管理画面の成績と同じ。保護者・生徒のページに出る。メールはない
  // 定時の事務員も登録できる（2026-11-28 本人「ドライブの中からやはり自動で読み込んで登録してくれるとありがたい」）。ただし clerkExamCheck の確かめが全部通るときだけ。予定の無い過去の回も、その生徒の成績票（fileId）を示せば（2026-11-30 本人「任せてよい」）
  'mcp/exams/save': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const scores = Array.isArray(b.scores) ? b.scores : [];
    if (scores.length > 15) fail('badScores', '科目は15までにしてください');
    const rows = scores.map(scoreFields);
    if (new Set(rows.map(r => r.subject)).size !== rows.length) fail('badScores', '同じ科目が2つあります');
    const series = String(b.series || '').trim(), name = String(b.name || '').trim(), date = String(b.date || '');
    const old = b.examId ? await c.db.prepare("select * from exams where id = ? and studentId = ? and status = 'recorded'").bind(String(b.examId), s.id).first() : null;
    if (b.examId && !old) fail('notFound', '試験が見つかりません', 404);
    if (old && Number(b.version) !== Number(old.version)) fail('conflict', 'ほかの操作で変わりました。読み直してください', 409);
    if (!old) {
      if (!series || !name || !date) fail('badExam', '何の試験か（series）・回の名前（name）・実施日（date）を入れてください');
      if (date > todayJst(c.now)) fail('badDate', '実施日は今日までにしてください');
      const same = await c.db.prepare("select id, version, date from exams where studentId = ? and series = ? and name = ? and status = 'recorded'").bind(s.id, series, name).first();
      if (same) fail('duplicate', `同じ試験がもうあります（${same.date}）。直すなら examId と version を付けてください（何も登録していません）`, 409, { examId: same.id, version: same.version });
    }
    if (c.clerk) await clerkExamCheck(c, s, b, old, rows, date);
    const exam = { id: old ? old.id : undefined, version: old ? old.version : undefined, studentId: s.id, series: b.series, name: b.name, date: b.date, grade: b.grade, eventId: b.eventId, totalScore: b.totalScore, totalMax: b.totalMax, totalRank: b.totalRank, totalRankOf: b.totalRankOf, totalDeviation: b.totalDeviation };
    const view = { student: studentLabel(s), exam: { examId: old ? old.id : '', series: series || old?.series, name: name || old?.name, date: date || old?.date }, scores: rows, mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...view, note: '保存すると保護者・生徒のページに出ます。メールはありません' };
    const req = await beginRequest(c, b.requestId, 'examSave', { exam, rows });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const { examId } = await gradesRoutes['grades/exams/save'](c, exam);
    if (rows.length) await gradesRoutes['grades/scores/save'](c, { examId, scores: rows });
    const result = { requestId: b.requestId, ...view, exam: { ...view.exam, examId } };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 確定（2026-11-27 本人「入力を agent に任せる形にして手数を減らす」。会話の AI が画面の「確定する」を代わりに押す）。
  // 管理画面の「確定する」と同じ（schedule/lessons/decide）。合意の記録を残し、塾の Google カレンダーに入れる。メールは 0。
  // 確定は戻しにくいので、dryRun の confirm が要る。受講計画の外の追加料金が付く授業は force も要る。定時の事務員の鍵では通らない（CLERK_WRITES に入れない）
  'mcp/lessons/decide': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'lessonsDecide'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const lessonIds = Array.isArray(b.lessonIds) ? [...new Set(b.lessonIds.map(String))].sort() : [];
    if (!lessonIds.length || lessonIds.length > MAX_ITEMS) fail('needIds', `確定する授業の ID を 1〜${MAX_ITEMS} 件、lessonIds で選んでください`);
    const rows = (await selectIn(c.db, 'select * from lessons where id in {in}', lessonIds)).sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start));
    const problems = lessonIds.map(id => {
      const l = rows.find(r => r.id === id);
      return !l ? { lessonId: id, problem: 'notFound' } : l.studentId !== s.id ? { lessonId: id, problem: 'otherStudent' } : !['held', 'proposed'].includes(l.status) ? { lessonId: id, problem: 'badStage', stage: stageOf(l) } : null;
    }).filter(Boolean);
    if (problems.length) fail('badTargets', '確定できない授業が入っています（下書き・調整中・確認待ちの、選んだ生徒の授業だけ。何も変えていません）', 409, { problems });
    assertFirm(s, rows);
    const agreement = String(b.agreement || '').trim().slice(0, 200) || 'LINE・対面などで合意（塾が登録）';
    const extras = s.trial ? {} : await extrasFor(c.db, s.id, rows);
    await assertFirmPairs(c, rows); // 確定する前に、同じ講師の 3 人同時をなくす（調整中のあいだは重ねておける）
    const overPlan = s.trial ? [] : overPlanWarnings(rows, extras);
    const preview = { student: studentLabel(s), agreement, becomes: 'decided',
      lessons: rows.map(l => ({ id: l.id, version: l.version, date: l.date, start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId, stage: stageOf(l), extraFee: (extras[l.id] || {}).fee || 0 })),
      overPlan, effects: { mails: 0, calendar: rows.length } };
    const confirm = hash(preview).slice(0, 32);
    if (b.dryRun === true) return { dryRun: true, ...preview, confirm, needsForce: overPlan.length > 0,
      note: `確定すると保護者・生徒のページに確定で出て、塾の Google カレンダーに ${rows.length} 件入ります。メールはありません。日付を過ぎた授業は、確定のあと実施済みになります。${overPlan.length ? '受講計画の外の追加料金が付く授業があります（overPlan）。承知なら force も付けてください。' : ''}確かめてから confirm を付けて実行してください` };
    if (String(b.confirm || '') !== confirm) fail('needConfirm', '先に dryRun で確かめ、その confirm を付けて実行してください（何も変えていません）', 409);
    if (overPlan.length && b.force !== true) fail('needForce', overPlan.join('。') + '。承知なら force を付けてください（何も変えていません）', 409, { overPlan });
    const req = await beginRequest(c, b.requestId, 'lessonsDecide', { studentId: s.id, lessonIds, agreement });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    for (const l of rows) await scheduleRoutes['schedule/lessons/decide'](c, { id: l.id, version: l.version, agreement, force: b.force === true });
    const result = { requestId: b.requestId, student: studentLabel(s), decided: rows.length, agreement, lessons: await readLessons(c, lessonIds), mails: 0, calendar: rows.length };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 生徒の「日程の条件」（2026-11-27 本人）。管理画面の生徒の「日程の条件」と同じ（students/scheduleNote/save）。全文を置き換える。塾の画面だけに出る。メールは 0
  'mcp/students/scheduleNote': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'scheduleNote'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    if (typeof b.note !== 'string') fail('needNote', '日程の条件の全文を note に入れてください（消すなら空の文字）');
    const note = b.note.trim();
    if (note.length > 1000) fail('tooLong', '日程の条件は1000文字以内にしてください');
    const preview = { student: studentLabel(s), before: s.scheduleNote || '', after: note, changed: (s.scheduleNote || '') !== note, shownTo: '塾の管理画面だけ（保護者・生徒には出ない）', mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'scheduleNote', { studentId: s.id, note });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await studentHubRoutes['students/scheduleNote/save'](c, { studentId: s.id, note });
    const result = { requestId: b.requestId, ...preview, after: r.scheduleNote };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 面談（2026-11-27 本人）。管理画面の「面談」と同じ（schedule/meetings/create）。生徒の家族か、登録していない人（withName）。
  // 塾の Google カレンダーに入る。メールは 0。担当の同じ時間の授業・面談は見せるだけで止めない。消すのは管理画面
  'mcp/meetings/create': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'meetingCreate'); if (prev) return prev;
    let s = null, withName = '';
    if (b.studentId) { s = await studentWithFamily(c, b.studentId); checkScope(c, s); }
    else {
      withName = String(b.withName || '').trim().slice(0, 60);
      if (!withName) fail('needWho', '生徒（studentId）か、登録していない人の名前（withName）を入れてください');
      if (c.serviceWrite && scopeOf(c) === 'test' && !/^【テスト】/.test(withName)) fail('outOfScope', 'いまはテスト用（名前が【テスト】）の相手だけ登録できます（V2_SERVICE_WRITE_SCOPE）', 403);
    }
    const date = String(b.date || ''), start = String(b.start || ''), minutes = b.minutes === undefined ? 30 : Number(b.minutes);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !Number.isInteger(minutes) || minutes < 10 || minutes > 180) fail('badTime', '日時と長さ（10〜180分）を確かめてください');
    const staff = await activeStaff(c, b.staffId || me.id);
    const deliveryMode = b.deliveryMode === 'online' ? 'online' : 'in_person', title = String(b.title || '').trim().slice(0, 60) || '面談';
    const slot = { date, start, minutes };
    const lessons = (await c.db.prepare("select l.*, s.familyName, s.givenName from lessons l join students s on s.id = l.studentId where l.date = ? and l.staffId = ? and l.status in ('held', 'proposed', 'decided') order by l.start").bind(date, staff.id).all()).results.filter(l => overlap(l, slot));
    const meetings = (await c.db.prepare("select * from meetings where date = ? and staffId = ? and status <> 'cancelled' order by start").bind(date, staff.id).all()).results.filter(m => overlap(m, slot));
    const preview = { with: s ? { student: studentLabel(s), family: s.familyLabel } : { name: withName, registered: false }, date, start, end: endOf(start, minutes), minutes, deliveryMode, title, teacher: staff.name,
      sameTime: { lessons: lessons.map(l => ({ id: l.id, student: fullName(l), start: l.start, end: endOf(l.start, l.minutes), subject: l.subject, stage: stageOf(l) })), meetings: meetings.map(m => ({ id: m.id, start: m.start, end: endOf(m.start, m.minutes), title: m.title })) },
      mails: 0, calendar: 'create' };
    if (b.dryRun === true) return { dryRun: true, ...preview, note: '塾の Google カレンダーに入ります。メールはありません。同じ時間の担当の授業・面談（sameTime）は止めずに見せるだけです' };
    const req = await beginRequest(c, b.requestId, 'meetingCreate', { studentId: s ? s.id : '', withName, date, start, minutes, deliveryMode, title, staffId: staff.id });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const r = await scheduleRoutes['schedule/meetings/create'](c, { familyId: s ? s.familyId : '', studentId: s ? s.id : '', withName, staffId: staff.id, date, start, minutes, deliveryMode, title });
    const result = { requestId: b.requestId, meetingId: r.id, ...preview };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 生徒のこと（2026-11-27 本人「入力は AI に任せて手数を減らす」）。部活・やりたいこと・その他の文章。全文を置き換える。塾の画面だけ（教室管理者と担当の講師）。メールは 0
  'mcp/students/profile': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'studentProfile'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    if (typeof b.note !== 'string') fail('needNote', '生徒のことの全文を note に入れてください（消すなら空の文字）');
    const note = b.note.trim();
    if (note.length > 2000) fail('tooLong', '生徒のことは2000文字以内にしてください');
    const preview = { student: studentLabel(s), before: s.profileNote || '', after: note, changed: (s.profileNote || '') !== note, shownTo: '塾の管理画面だけ（教室管理者と担当の講師。保護者・生徒には出ない）', mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'studentProfile', { studentId: s.id, note });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const result = { requestId: b.requestId, ...preview, after: await saveProfileNote(c, s.id, note) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 志望校（2026-11-27 本人「志望校だけ一覧で」）。add: 足す（第 n 志望は同じ順位の今の志望を前の志望にする）・update: 書き間違いを直す・end: 前の志望にする。消すのは管理画面
  'mcp/students/goals': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'studentGoals'); if (prev) return prev;
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const action = String(b.action || 'add');
    if (!['add', 'update', 'end'].includes(action)) fail('badAction', 'action は add・update・end のどれかです');
    const before = await studentProfile(c.db, s.id), input = { rank: b.rank, school: b.school, note: b.note, since: b.since };
    let change;
    if (action === 'add') change = await addGoal(c, s.id, input, true);
    else {
      const g = await goalRow(c, b.goalId, s.id);
      if (action === 'end') { if (g.endedOn) fail('alreadyPast', 'もう前の志望です', 409); change = { becomesPast: [{ id: g.id, rankLabel: rankLabel(g.rank), school: g.school }], endedOn: b.endedOn || todayJst(c.now) }; }
      else { const v = Object.fromEntries(Object.entries(input).filter(([, x]) => x !== undefined)); change = { goal: { id: g.id, before: { rank: g.rank, school: g.school, note: g.note, since: g.since }, after: { rank: g.rank, school: g.school, note: g.note, since: g.since, ...v } } }; }
    }
    const preview = { student: studentLabel(s), action, ...change, current: before.goals.map(g => ({ id: g.id, rankLabel: g.rankLabel, school: g.school, note: g.note, since: g.since })), shownTo: '塾の管理画面だけ（教室管理者と担当の講師。保護者・生徒には出ない）', mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'studentGoals', { studentId: s.id, action, goalId: b.goalId || '', ...input, endedOn: b.endedOn || '' });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    if (action === 'add') await addGoal(c, s.id, input);
    else if (action === 'end') await endGoal(c, await goalRow(c, b.goalId, s.id), b.endedOn);
    else await updateGoal(c, await goalRow(c, b.goalId, s.id), Object.fromEntries(Object.entries(input).filter(([, x]) => x !== undefined)));
    const after = await studentProfile(c.db, s.id);
    const result = { requestId: b.requestId, student: studentLabel(s), action, goals: after.goals, past: after.past, mails: 0 };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 面談の記録（2026-11-27 本人）。meetingId（予定の面談）か recordId（書いた記録を直す）か、studentId と date で直接足す（電話・立ち話など。title に形）。
  // 本文は全文を置き換える。教室管理者だけが見る。メールは 0
  'mcp/meetings/record': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const prev = await repeatedRequest(c, b, 'meetingRecord'); if (prev) return prev;
    let s = null;
    if (b.studentId) { s = await studentWithFamily(c, b.studentId); checkScope(c, s); }
    const t = await meetingRecordTarget(c, b.meetingId ? { meetingId: b.meetingId } : b.recordId ? { id: b.recordId } : { familyId: s ? s.familyId : '', date: b.date, studentId: s ? s.id : '' });
    if (!s && c.serviceWrite && scopeOf(c) === 'test') {
      const kids = t.familyId ? (await c.db.prepare('select s.*, f.testOnly familyTestOnly from students s join families f on f.id = s.familyId where s.familyId = ?').bind(t.familyId).all()).results : [];
      const ok = t.familyId ? kids.some(k => isTestStudent(k, { testOnly: k.familyTestOnly })) : /^【テスト】/.test(String((t.meeting || {}).withName || ''));
      if (!ok) fail('outOfScope', 'いまはテスト用の生徒（名字が【テスト】）だけ登録できます（V2_SERVICE_WRITE_SCOPE）', 403);
    }
    const v = meetingRecordInput(t, { body: b.body, title: b.title, date: b.date });
    const preview = { target: t.meeting ? { meetingId: t.meeting.id, date: t.meeting.date, start: t.meeting.start, title: t.title } : { recordId: t.rec ? t.rec.id : '', date: v.date, title: v.title },
      before: t.rec ? t.rec.body : '', after: v.body, shownTo: '塾の管理画面だけ（教室管理者。講師・保護者・生徒には出ない）', mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...preview };
    const req = await beginRequest(c, b.requestId, 'meetingRecord', { meetingId: b.meetingId || '', recordId: b.recordId || '', studentId: s ? s.id : '', date: v.date, title: v.title, body: v.body });
    if (req.status === 'done') return { ...parse(req.result), repeated: true };
    const id = await saveMeetingRecord(c, t, v);
    const result = { requestId: b.requestId, recordId: id, ...preview, log: (await meetingLog(c.db, t.familyId)).slice(0, 10) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  'mcp/requests/get': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const row = await c.db.prepare('select * from mcpRequests where requestId = ?').bind(String(b.requestId || '')).first();
    // 給与の依頼（mcp-payroll.mjs）の結果は、事務員には無いものとして答える
    if (!row || (c.clerk && /^payroll/.test(row.kind))) return { found: false, note: 'この requestId の記録はありません（まだ届いていないか、別の ID）。同じ内容なら同じ requestId で再実行して大丈夫です' };
    const result = parse(row.result);
    const out = { found: true, requestId: row.requestId, kind: row.kind, requestStatus: row.status, result, createdAt: row.createdAt, updatedAt: row.updatedAt };
    if (row.kind === 'lessonsSave') {
      const items = (await c.db.prepare('select itemKey, lessonId from mcpRequestItems where requestId = ? order by createdAt').bind(row.requestId).all()).results;
      out.savedItems = items.map(i => ({ key: i.itemKey, lessonId: i.lessonId }));
      out.lessons = await readLessons(c, items.map(i => i.lessonId));
    }
    if (['notice', 'reschedule', 'rescheduleMany'].includes(row.kind)) out.mailsNow = await mailStatus(c, ((result.mails || []).map(m => m.effectId)));
    return out;
  },
};

// 外の鍵（V2_SERVICE_WRITE_KEY）で通す道。読み戻し・プレビューも含む
export const SERVICE_WRITES = new Set(Object.keys(mcpWriteRoutes));
