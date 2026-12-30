// スタッフの「生徒」（docs/UX_STRUCTURE.md 3）。#students（家族ごとの一覧）と #student=<id>/<タブ>（1人の生徒の画面）。
// タブ: 概要・予定・資料（テスト結果・学校の書類・日程の条件）・計画と請求・基本情報。講師は担当の生徒だけで、計画と請求・基本情報は出ない。
import { hwSubject } from '/assets/v2/learning-view.js?v=20261130-latelabel';
import { mdw, endOf, statusTag } from '/assets/v2/schedule-view.js?v=20261205-site';
import { trendBox, seriesPick, uploadFile, jst } from '/assets/v2/grades-view.js?v=20261105-glatest';
import { weekBox, weekDates } from '/staff/student-week.js?v=20261127-nextbold';
import { ICON, sheet, rowButton } from '/staff/ui.js?v=20261124-noauto';
import { gradeOptions } from '/assets/v2/grade-options.js?v=20261114-newformat';
import { subjectFields, readSubjects } from '/assets/v2/subject-options.js?v=20261026-subjects';
import { qrSvg } from '/assets/v2/qr.js?v=20261218-invite';
import { renewalBox } from '/staff/families.js?v=20261226-bankauto';
import { schedulePage } from '/staff/schedule.js?v=20261229-feenotice'; // app.js と同じ URL（同じ部品の状態を使う）

let list = null, query = '', hub = null, hubFor = '', noteEdit = false;
let profEdit = false, goalEdit = '', mrEdit = ''; // 生徒のことの文章を書いている・志望校の行（id か 'new'）・面談の記録の行（記録 id・'m:'+面談 id・'new'）
let wd = null; // 退塾の手続きの画面（admin/withdrawal/show の答え）
let ctr = null; // 契約のタブ（students/contracts の答え。for = 生徒の id）
let wkFor = '', wkOff = 0, wkWeeks = {}; // 概要の週の移動（wkOff = 今週から何週ずれているか。wkWeeks = 読んだ週の授業。週の日曜の日付ごと）
export function resetStudents() { list = null; hub = null; hubFor = ''; wd = null; ctr = null; wkWeeks = {}; refInfo = null; tkInfo = null; stLine = null; }
const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const TABS = [['summary', '概要'], ['schedule', '予定'], ['grades', '資料'], ['money', '計画と請求', true], ['contracts', '契約', true], ['basic', '基本情報', true]];
const INV = { confirmed: ['お支払い待ち', 'warn'], reported: ['振込の連絡あり', 'warn'], paid: ['入金済み', 'ok'] };
const PLAN = { draft: ['下書き', 'gray'], proposed: ['承認待ち', 'warn'], approved: ['承認', 'ok'], declined: ['見送り', 'gray'] };

// ---------- 一覧 ----------
// 上の帯に「生徒」と人数。右の丸い「＋」で家族の登録・一覧へ。家族ごとに白い枠、行の頭に名字の1文字の丸、記録待ち・連絡は小さな印と数
const svg = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
const SEARCH = '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>';
const AV = ['#2f6fde', '#2e9b5f', '#7b4fd6', '#d0533c', '#138a8a', '#c98a00', '#5b6672'];
const avColor = t => AV[[...String(t)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % AV.length];
const leftLabel = s => s.declinedOn ? '入塾見送り' : '退会'; // 入塾しなかった生徒は退会と分ける（2026-12-26 本人）
const initial = name => (String(name).replace(/^[【\[（(「『\s]+/, '') || '?').slice(0, 1); // 【テスト】などの括弧は飛ばす
// 「＋ 生徒を追加」1つで、入塾前の生徒の登録と家族の登録（2026-10-27 本人「上部のプラスボタンと、＋体験生を登録っていうのは役割がかぶっているので、まとめるべき」）
let addOpen = '';
export const studentsBar = () => list && list.families ? { title: '生徒', sub: `${list.families.reduce((n, f) => n + f.students.filter(s => s.status !== 'left').length, 0)}人`, right: '' } : null; // 追加はヘッダーではなく一覧の上（2026-10-27 本人「これはヘッダーに存在するべきではない」）
export function studentsPage(ctx) {
  const { esc } = ctx;
  if (!list) { list = { loading: true }; ctx.call('students/list').then(r => { list = r.ok ? r : { families: [], error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  let h = ctx.notice();
  if (list.loading) return h + '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  h += `<div class="stu-tools"><label class="search"><svg viewBox="0 0 24 24" aria-hidden="true">${SEARCH}</svg><input type="search" data-input="stu-query" value="${esc(query)}" placeholder="名前・ふりがなで探す" aria-label="生徒を探す"></label>${list.manager ? `<button type="button" class="small-btn primary" data-action="stu-add">＋ 生徒を追加</button>` : ''}</div>`;
  const q = query.trim();
  const match = s => !q || s.name.includes(q) || s.kana.includes(q);
  // 1つの枠に全員（2026-10-27 本人「もっとまとめられないかな。家族ごとに隙間が多すぎる」「○○さんの家族っていうのは情報量が0」）。
  // 兄弟は並んだまま。家族の画面へは生徒の画面から。次の授業の日時は出さず、予定のない生徒だけ印（同日 本人「次回の授業日を表示する意味はない…未定の生徒も表示すると価値がある」）
  const found = list.families.flatMap(f => f.students.filter(match)), shown = found.filter(s => !s.declinedOn), declined = found.filter(s => s.declinedOn);
  const rows = items => '<div class="group stu-list">' + items.map(s => {
    const sub = [esc(s.grade || ''), s.status === 'paused' ? '休会' : s.status === 'left' ? leftLabel(s) : '', s.testOnly ? 'テスト' : ''].filter(Boolean).join('・');
    const tags = (s.trial && !s.declinedOn ? (s.offered ? '<span class="tag warn">入塾の申込み待ち</span>' : '<span class="tag warn">入塾前</span>') : '')
      + (s.leaveOn ? `<span class="tag warn">退塾予定 ${md(s.leaveOn)}</span>` : !s.next && !['paused', 'left'].includes(s.status) ? '<span class="tag gray">授業の予定なし</span>' : '');
    const badges = s.requests ? `<span class="pill red" title="連絡">${svg('mail')}${s.requests}</span>` : '';
    return `<a class="srow${s.status === 'left' ? ' left' : ''}" href="#student=${encodeURIComponent(s.id)}"><span class="av" style="background:${avColor(s.name)}" aria-hidden="true">${esc(initial(s.name))}</span>
      <span class="b"><strong>${esc(s.name)}</strong><small class="muted">${sub}</small>${tags}</span><span class="badges">${badges}</span><span class="go">›</span></a>`;
  }).join('') + '</div>';
  if (shown.length) h += rows(shown);
  if (declined.length) h += `<details style="margin-top:14px"${q ? ' open' : ''}><summary class="small muted">入塾見送り（${declined.length}人）</summary>${rows(declined)}</details>`;
  const any = found.length > 0;
  if (!any) h += '<p class="muted small" style="margin-top:14px">見つかりませんでした。</p>';
  if (addOpen === 'menu') h += sheet(esc, '生徒を追加', `<div class="group">${rowButton(esc, 'stu-add-invite', {}, '入塾に招待（QR・リンク）', '')}${rowButton(esc, 'stu-add-trial', {}, '入塾前の生徒を登録', '')}${rowButton(esc, 'stu-add-family', {}, '契約者を登録', '')}</div>`, 'stu-add-close');
  if (addOpen === 'invite') h += sheet(esc, '入塾に招待', inviteForm(ctx), 'stu-add-close');
  if (addOpen === 'trial') h += sheet(esc, '入塾前の生徒を登録', `<form class="stack" data-form="trial-create">
    <div class="row"><label style="flex:1">名字<input name="familyName" maxlength="40" required placeholder="田中"></label><label style="flex:1">名前<input name="givenName" maxlength="40" placeholder="花子"></label><label style="flex:1">学年<select name="grade">${gradeOptions(esc, '')}</select></label></div>
    <label>学校<input name="school" maxlength="60" placeholder="〇〇中学校"></label>
    <label>紹介元<select name="referrerFamilyId"><option value="">なし</option>${(list.families || []).filter(f => f.id && f.students.some(s => !s.trial && s.status !== 'left')).map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}</select></label>
    <label>メモ（志望など）<input name="note" maxlength="1000"></label>
    <div class="row"><button class="primary"${ctx.dis()}>登録する</button></div></form>`, 'stu-add-close');
  return h;
}
// ---------- 紹介（紹介制度の 2 段目。cf/v2/referral.mjs） ----------
// 紹介元を結ぶ・この家族が紹介した家族・体験の回数と期限。体験は紹介・きょうだいが 4 回（初回から 6 週間）、ほかは 1 回。止めはせず、目印だけ
let refInfo = null; // { familyId, loading } | { familyId, referredBy, made, trials, candidates }
const refOf = (ctx, familyId) => {
  if (!refInfo || refInfo.familyId !== familyId) { refInfo = { familyId, loading: true }; ctx.call('admin/referrals/family', { familyId }).then(r => { if (!refInfo || refInfo.familyId !== familyId) return; refInfo = r.ok ? { familyId, ...r } : { familyId, error: r.error.message }; ctx.render(); }); }
  return refInfo.loading || refInfo.error ? null : refInfo;
};
const mdShort = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
function trialMark(ctx, x) {
  const r = x.basic && refOf(ctx, x.basic.familyId), t = r && r.trials.find(t => t.studentId === x.student.id);
  if (!t || (!t.count && !t.why)) return ''; // 体験を受けていない人には回数を出さない（体験は前提ではない。2026-12-26）
  const over = t.count > t.limit, late = t.until && x.today && String(x.today).slice(0, 10) > t.until && t.count < t.limit;
  return `　<span class="tag ${over || late ? 'warn' : 'gray'}">体験 ${t.count} / ${t.limit}${t.until ? '・' + mdShort(t.until) + ' まで' : ''}</span>${t.why === 'referral' ? ' <span class="small muted">紹介</span>' : t.why === 'sibling' ? ' <span class="small muted">きょうだい</span>' : ''}`;
}
function referralBox(ctx, x) {
  const { esc } = ctx, r = x.basic && refOf(ctx, x.basic.familyId);
  if (!r) return '';
  const by = r.referredBy, who = f => esc(f.name) + (f.students.length ? '（' + esc(f.students.join('・')) + '）' : '');
  const form = `<form class="row" data-form="ref-set" data-fid="${esc(r.familyId)}" style="margin-top:6px"><select name="referrerFamilyId" aria-label="紹介元" style="flex:1 1 160px"><option value="">なし</option>${r.candidates.map(f => `<option value="${esc(f.familyId)}"${by && by.familyId === f.familyId ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select><button${ctx.dis()}>紹介元を保存</button></form>`;
  const state = m => m.rewardMonth ? `${Number(m.rewardMonth.slice(5))}月分の請求で割引済み` : m.joinedMonth ? `${Number(m.joinedMonth.slice(5))}月ご入会・割引は${m.hold ? '今は入れない' : '次の請求から'}` : '入会前';
  let h = `<h2>紹介</h2><table class="grid-table"><tbody><tr><th scope="row"><span>紹介元</span></th><td>${by ? who(by) : '<span class="muted">なし</span>'}${by && by.locked ? '' : by ? `<details style="margin-top:4px"><summary class="small">紹介元を変える</summary>${form}</details>` : form}</td></tr>`;
  if (r.made.length) h += `<tr><th scope="row"><span>紹介した家族</span></th><td>${r.made.map(m => `<div>${who(m)}<small class="muted" style="display:block">${state(m)}</small></div>`).join('')}</td></tr>`;
  return h + '</tbody></table>';
}
// ---------- チケット（cf/v2/tickets.mjs。2026-12-09 本人） ----------
// 生徒に渡す、回数と期限のある低い授業料。渡す・期限を直す・取り消す。授業に使うのは予定の画面（授業を作るとき・授業の画面の「チケットを使う」）
let tkInfo = null; // { studentId, loading } | { studentId, tickets, today }
const tkOf = (ctx, studentId) => {
  if (!tkInfo || tkInfo.studentId !== studentId) { tkInfo = { studentId, loading: true }; ctx.call('admin/tickets/student', { studentId }).then(r => { if (!tkInfo || tkInfo.studentId !== studentId) return; tkInfo = r.ok ? { studentId, ...r } : { studentId, error: r.error.message }; ctx.render(); }); }
  return tkInfo.loading || tkInfo.error ? null : tkInfo;
};
// 本人が決めた 2 つの形（2026-12-09）。期限は生徒ごとに入れる（入学式の日・1 学期の期末の最終日）
const TK_PRESETS = { prep: { title: '高校準備講座', subjects: '数学・英語', perSubject: 3, until: '高校の入学式の日' }, exam: { title: '定期テスト対策', subjects: '', perSubject: 2, until: '高1の1学期の期末テストの最終日' }, other: { title: '', subjects: '', perSubject: 1, until: '' } };
function ticketBox(ctx, x) {
  const { esc } = ctx, s = x.student;
  if (s.trial) return '';
  const r = tkOf(ctx, s.id); if (!r) return '';
  const left = t => t.any ? `各教科 ${t.perSubject}回まで` + (t.rows.length ? '（' + t.rows.map(q => `${esc(q.subject)} 残り${q.left}回`).join('・') + '）' : '') : t.rows.map(q => `${esc(q.subject)} 残り${q.left}回`).join('・');
  const open = r.tickets.filter(t => t.status === 'open');
  const rows = open.map(t => `<tr><th scope="row"><span>${esc(t.title)}</span></th><td>${left(t)}${t.expired ? ' <span class="tag gray">期限切れ</span>' : ''}
      <small class="muted" style="display:block">1回 ${yen(t.fee)}（${t.minutes}分まで）・${mdShort(t.validUntil)} まで${t.lessons.length ? '・使う授業 ' + t.lessons.map(l => mdShort(l.date) + ' ' + esc(l.subject)).join('、') : ''}${t.note ? '・' + esc(t.note) : ''}</small>
      <details style="margin-top:4px"><summary class="small">期限を直す・取り消す</summary><form class="row" data-form="tk-until" data-id="${esc(t.id)}" style="margin-top:6px"><input type="date" name="validUntil" value="${esc(t.validUntil)}" aria-label="期限" required style="flex:1 1 140px"><button${ctx.dis()}>期限を保存</button>${t.lessons.length ? '' : `<button type="button" class="danger" data-action="tk-void" data-id="${esc(t.id)}"${ctx.dis()}>取り消す</button>`}</form></details></td></tr>`).join('');
  const p = TK_PRESETS.prep;
  const form = `<details style="margin-top:8px"><summary class="small">チケットを渡す</summary><form class="stack" data-form="tk-grant" data-sid="${esc(s.id)}" style="margin-top:8px">
    <label>種類<select name="preset" data-input="tk-preset"><option value="prep">高校準備講座</option><option value="exam">定期テスト対策</option><option value="other">そのほか</option></select></label>
    <label>名前<input name="title" maxlength="40" required value="${esc(p.title)}"></label>
    <div class="row"><label style="flex:2">教科<input name="subjects" maxlength="200" value="${esc(p.subjects)}" placeholder="空欄なら各教科"></label><label style="flex:1">教科ごとの回数<input type="number" name="perSubject" min="1" max="50" value="${p.perSubject}" required></label></div>
    <div class="row"><label style="flex:1">1回の授業料<input type="number" name="fee" min="0" step="100" value="1000" required></label><label style="flex:1">期限<input type="date" name="validUntil" required><small class="muted" data-tk-until>${esc(p.until)}</small></label></div>
    <label>メモ<input name="note" maxlength="300" placeholder="面談でお渡し など"></label>
    <div class="row"><button class="primary"${ctx.dis()}>渡す</button></div></form></details>`;
  return `<h2>チケット</h2>${rows ? `<table class="grid-table"><tbody>${rows}</tbody></table>` : ''}${form}`;
}
export function studentsInput(ctx, name, el) {
  if (name === 'tk-preset') { const p = TK_PRESETS[el.value] || TK_PRESETS.other, f = el.form; f.elements.title.value = p.title; f.elements.subjects.value = p.subjects; f.elements.perSubject.value = p.perSubject; const hint = f.querySelector('[data-tk-until]'); if (hint) hint.textContent = p.until; return true; }
  if (name === 'wd-last') { for (const i of el.form.querySelectorAll('input[name="keep"]:not(:disabled)')) i.checked = !!el.value && i.dataset.date <= el.value; return true; }
  if (name !== 'stu-query') return false;
  query = el.value; const pos = el.selectionStart; ctx.render();
  const again = document.querySelector('[data-input="stu-query"]'); if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  return true;
}

// ---------- 1人の生徒 ----------
export const studentHubBar = () => hub && hub.student ? { title: hub.student.name, sub: [hub.student.grade || '', hub.student.status === 'paused' ? '休会' : hub.student.status === 'left' ? leftLabel(hub.student) : ''].filter(Boolean).join('・'), right: '' } : { title: '生徒', sub: '', right: '' };
export function studentPage(ctx, id, tab, sub = '') {
  const { esc } = ctx;
  if (hubFor !== id) { hubFor = id; hub = null; ctr = null; noteEdit = false; profEdit = false; goalEdit = ''; mrEdit = ''; ctx.call('students/hub', { studentId: id }).then(r => { if (hubFor !== id) return; hub = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  let h = '';
  if (!hub) return h + '<p class="muted">読み込んでいます…</p>';
  if (hub.error) return h + `<p class="notice error">${esc(hub.error)}</p>`;
  const s = hub.student, tabs = TABS.filter(t => !t[2] || hub.manager);
  if (!tabs.some(t => t[0] === tab)) tab = 'summary';
  if (tab !== 'summary') wkWeeks = {}; // 予定のタブで授業を直して戻ったら読み直す
  h += ctx.notice();
  h += '<div class="tabs2" role="tablist">' + tabs.map(([k, label]) => `<a role="tab" href="#student=${encodeURIComponent(s.id)}/${k}" class="${k === tab ? 'on' : ''}"${k === tab ? ' aria-selected="true"' : ''}>${label}</a>`).join('') + '</div>';
  return h + ({ summary, schedule, grades, money, contracts, basic }[tab])(ctx, hub, sub);
}

const lessonRow = (esc, l, href = '') => `<div class="lesson-row"><span class="t">${md(l.date)}<small>${l.start}・${l.minutes}分</small></span>
  <${href ? `a href="${href}"` : 'span'} class="b"><span>${esc(l.subject)}${l.kind && l.kind !== '通常' ? '<small>（' + esc(l.kind) + '）</small>' : ''}${l.deliveryMode === 'online' ? ' <small class="muted">オンライン</small>' : ''}</span>
  <span class="tags">${statusTag(l)}<small class="muted">${esc(l.staffName || '担当未定')}</small></span></${href ? 'a' : 'span'}><span class="act"></span></div>`;
const noteText = n => [n.nextFocus ? '次回: ' + n.nextFocus : '', n.understanding ? '理解度 ' + n.understanding : ''].filter(Boolean).join('・');

// いま見ている週（今週は生徒の画面の答えで足りる）。ほかの週は開いたときに読み、前後の週も先に読んでおく
function weekView(ctx, x) {
  if (wkFor !== x.student.id) { wkFor = x.student.id; wkOff = 0; wkWeeks = {}; }
  for (const off of wkOff ? [wkOff, wkOff - 1, wkOff + 1] : []) {
    const days = weekDates(x.today, off), from = days[0], mine = wkWeeks;
    if (!off || mine[from]) continue;
    mine[from] = {};
    ctx.call('schedule/staff/range', { from, to: days[6], studentId: x.student.id }).then(r => {
      if (wkWeeks !== mine) return;
      mine[from] = r.ok ? { lessons: r.lessons } : { error: r.error.message };
      if (!r.ok) ctx.handleAuth(r);
      if (off === wkOff) ctx.render();
    });
  }
  return { off: wkOff, ...wkWeeks[weekDates(x.today, wkOff)[0]] };
}
function summary(ctx, x) {
  const { esc } = ctx, sid = encodeURIComponent(x.student.id);
  let h = x.enrollment ? enrollCard(ctx, x) : '';
  if (x.student.trial) return h;
  if (x.student.leaveOn) h += `<div class="notice" style="margin-top:12px">退塾予定・最終受講日 ${md(x.student.leaveOn)}　<a href="#student=${sid}/basic">退塾の手続き</a></div>`;
  const todo = [];
  if (x.requests.length) todo.push(`<a class="todo" href="#schedule"><span class="b"><strong>連絡 ${x.requests.length}件</strong><small class="muted">${x.requests.map(r => md(r.date) + ' ' + esc(r.subject)).join('・')}</small></span><span class="go">›</span></a>`);
  // 記録待ちは「対応すること」に出さない（授業記録は努力義務。2026-10-27）
  if (x.grades.pendingTests.length) todo.push(`<a class="todo" href="#grades=${sid}"><span class="b"><strong>未登録のテスト結果</strong><small class="muted">${x.grades.pendingTests.map(t => esc(t.title)).join('・')}</small></span><span class="go">›</span></a>`);
  // 予定がいちばん大事なので、今週の授業を先に、対応することはその下に（2026-11-27 本人「対応することは日程の下でいいです。一番大事なのは予定なので」）
  h += weekBox(esc, x, weekView(ctx, x));
  if (todo.length) h += `<h2>対応すること</h2><div class="rows">${todo.join('')}</div>`;
  const last = x.records.find(r => r.status === 'published') || x.records[0];
  h += '<h2>前回の記録</h2>' + (last ? `<div class="rows"><a class="todo" href="#record=${encodeURIComponent(last.lessonId)}"><span class="b"><strong>${md(last.date)} ${esc(last.subject)}：${esc(last.range || '（範囲なし）')}</strong><small class="muted">${esc(noteText(last.staffNotes) || last.comment.slice(0, 60))}</small></span><span class="go">›</span></a></div>` : '<p class="muted small">まだ記録はありません。</p>');
  if (x.handover.length) h += '<h2>引き継ぎメモ</h2><div class="rows">' + x.handover.slice(0, 3).map(n => `<div class="ev"><span class="t">${esc(n.createdAt.slice(5, 10).replace('-', '/'))}</span><span class="b" style="white-space:pre-wrap;color:var(--ink)">${esc(n.body)}<small class="muted"> ${esc(n.authorName)}</small></span><span></span></div>`).join('') + '</div>';
  h += '<h2>宿題</h2>' + homeworkList(esc, x.homework);
  const nt = x.grades.nextTest;
  h += '<h2>テスト</h2>' + (nt ? `<p>${esc(nt.title || 'テスト')} ${md(nt.date)}・あと <strong>${nt.days}日</strong></p>` : '<p class="muted small">ありません。</p>');
  if (x.plans) h += '<h2>今月・来月の計画</h2>' + planList(esc, x.plans);
  return h;
}
function homeworkList(esc, hw) {
  if (!hw.length) return '<p class="muted small">ありません。</p>';
  return '<div class="rows">' + hw.map(w => `<div class="ev"><span class="t">${esc(hwSubject(w) || '宿題')}</span><span class="b" style="color:var(--ink)">${esc([w.material, w.title].filter(Boolean).join(' '))}
    <small class="muted">${w.due ? md(w.due) + 'まで' : w.dueMode === 'date' ? md(w.dueDate) + 'まで' : w.dueMode === 'nextLesson' ? '次の' + esc(w.dueSubject || '授業') + 'まで' : ''}</small></span><span>${w.status === 'reported' ? '<span class="tag warn">できたと報告</span>' : ''}</span></div>`).join('') + '</div>';
}
function planList(esc, plans) {
  if (!plans.length) return '<p class="muted small">計画はありません。<a href="#plans">計画を作る</a></p>';
  return '<div class="rows">' + plans.map(p => `<div class="ev"><span class="t">${md(p.startDate)}〜</span><span class="b" style="color:var(--ink)">${esc(p.subject)}${p.kind !== '通常' ? '（' + esc(p.kind) + '）' : ''}${p.parentId ? ' <small class="muted">追加</small>' : ''}
    <small class="muted">${p.used} / ${p.cap}回・1回 ${p.minutes}分 ${yen(p.fee)}</small></span><span><span class="tag ${PLAN[p.status][1]}">${PLAN[p.status][0]}</span></span></div>`).join('') + '</div>';
}
// 予定: 予定表と同じ月のカレンダーを、この生徒の分だけで（2026-11-03 本人「普通に生徒のカレンダーを表示したい」）。授業の記録はカレンダーの授業から開く
// 日程の条件（2026-11-07 本人）: 予定を組むときに気をつけることを自由に書く欄。資料のタブの入口から開く（#student=<id>/grades/note。2026-11-27 本人「資料の中に、予定を組むときに気を付ける点を入れる」。前は予定のタブ）
function scheduleNote(ctx, x) {
  const { esc } = ctx;
  if (!x.manager) return '';
  if (noteEdit) return `<h2>日程の条件</h2><form class="stack" data-form="hub-schedule-note" data-id="${esc(x.student.id)}"><textarea name="note" rows="4" maxlength="1000">${esc(x.scheduleNote || '')}</textarea>
    <div class="row"><button class="primary"${ctx.dis()}>保存</button><button type="button" data-action="hub-note-edit">やめる</button></div></form>`;
  return `<div class="sn-head"><h2>日程の条件</h2><button type="button" class="small-btn" data-action="hub-note-edit">${x.scheduleNote ? '直す' : '書く'}</button></div>${x.scheduleNote ? `<p class="sn-text">${esc(x.scheduleNote)}</p>` : '<p class="muted small">予定を組むときに気をつけることを書いておけます。</p>'}`;
}
function schedule(ctx, x) {
  const { esc } = ctx;
  if (ctx.me) return schedulePage(ctx, ctx.me, { student: x.student.id });
  return `<h2>これからの授業 <span class="count">${x.upcoming.length}</span></h2>` + (x.upcoming.length ? '<div class="rows">' + x.upcoming.map(l => lessonRow(esc, l)).join('') + '</div>' : '<p class="muted small">ありません。</p>')
    + (x.events.length ? '<h2>テスト・行事・授業ができない日</h2><div class="rows">' + x.events.map(e => `<div class="ev ${e.kind}"><span class="t">${md(e.date)}${e.dateTo !== e.date ? '〜' : ''}</span><span class="b">${esc(e.title || (e.kind === 'unavailable' ? '授業ができない日' : ''))}</span><span></span></div>`).join('') + '</div>' : '')
    + '<h2>これまでの授業</h2>' + (x.past.length ? '<div class="rows">' + x.past.map(l => lessonRow(esc, l, ['decided', 'done'].includes(l.status) ? '#record=' + encodeURIComponent(l.id) : '')).join('') + '</div>' : '<p class="muted small">まだありません。</p>')
    + '<p class="small" style="margin-top:12px"><a href="#schedule">月の予定表を開く</a></p>';
}
// 資料: テスト結果と、学校の書類（年間行事予定など。教室管理者だけ。2026-10-31 本人）。
// まず入口の一覧を出し、押すとそれぞれの画面（#student=<id>/grades/tests・/docs）。2026-11-02 本人「いきなりテストの結果がバーンって表示されて、下の方に行くと行事予定があって…構造がいびつ。入り口を作っておく」
function grades(ctx, x, sub) {
  if (sub === 'tests') return testResults(ctx, x);
  if (sub === 'docs' && x.docs) return schoolDocs(ctx, x);
  if (sub === 'note' && x.manager) return scheduleNote(ctx, x);
  if (sub === 'profile' && x.profile) return profilePage(ctx, x);
  if (sub === 'meetings' && x.meetingLog) return meetingsPage(ctx, x);
  const { esc } = ctx, sid = encodeURIComponent(x.student.id), g = x.grades;
  const last = g.exams.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
  const testSub = [last ? `${esc(last.series || '')} ${esc(last.name)}（${md(last.date)}）` : 'まだ記録はありません', g.nextTest ? `次は ${esc(g.nextTest.title || 'テスト')} ${md(g.nextTest.date)}` : ''].filter(Boolean).join('・');
  const row = (href, title, small) => `<a class="todo" href="${href}"><span class="b"><strong>${title}</strong><small class="muted">${small}</small></span><span class="go">›</span></a>`;
  const p = x.profile, ml = x.meetingLog;
  const profSub = !p ? '' : p.goals.length ? p.goals.map(g => `${g.rankLabel} ${esc(g.school)}`).join('・') : p.note ? esc(p.note.replace(/\s+/g, ' ').slice(0, 40)) + (p.note.length > 40 ? '…' : '') : '志望校・部活・やりたいこと';
  const mlLast = ml && ml.find(m => m.body || m.date <= x.today);
  const mlSub = ml ? (ml.length ? `${ml.length}件${mlLast ? `・${md(mlLast.date)} ${esc(mlLast.title || '面談')}` : ''}` : '面談・電話の記録') : '';
  return `<div class="rows" style="margin-top:12px">${p ? row(`#student=${sid}/grades/profile`, '生徒のこと', profSub) : ''}${row(`#student=${sid}/grades/tests`, 'テスト結果', testSub)}${x.docs ? row(`#student=${sid}/grades/docs`, '学校の書類', x.docs.length ? `${x.docs.length}件（年間行事予定など）` : '年間行事予定や学校のお便り') : ''}${x.manager ? row(`#student=${sid}/grades/note`, '日程の条件', x.scheduleNote ? esc(x.scheduleNote.replace(/\s+/g, ' ').slice(0, 60)) + (x.scheduleNote.length > 60 ? '…' : '') : '予定を組むときに気をつけること') : ''}${ml ? row(`#student=${sid}/grades/meetings`, '面談の記録', mlSub) : ''}</div>`;
}
// 生徒のこと（2026-11-27 本人「志望校だけ一覧で、ほかは文章」）。志望校は今の志望と前の志望（移り変わり）。書くのは教室管理者、担当の講師は見るだけ
const RANK_OPTS = [[1, '第1志望'], [2, '第2志望'], [3, '第3志望'], [9, '併願']];
function goalForm(ctx, x, g) {
  const { esc } = ctx;
  return `<form class="stack gl-form" data-form="hub-goal" data-id="${esc(g ? g.id : '')}" data-sid="${esc(x.student.id)}" data-version="${g ? g.version : ''}">
    <div class="row"><label style="flex:1">順位<select name="rank">${RANK_OPTS.map(([v, lb]) => `<option value="${v}"${(g ? g.rank : 1) === v ? ' selected' : ''}>${lb}</option>`).join('')}</select></label><label style="flex:2">学校名<input name="school" maxlength="60" required value="${esc(g ? g.school : '')}"></label></div>
    <div class="row"><label style="flex:2">ひとこと<input name="note" maxlength="200" value="${esc(g ? g.note : '')}"></label><label style="flex:1">いつから<input type="date" name="since" value="${esc(g ? g.since : x.today)}"></label></div>
    <div class="row"><button class="primary"${ctx.dis()}>保存</button><button type="button" data-action="hub-goal-edit" data-id="">やめる</button>${g && !g.endedOn ? `<span class="grow"></span><button type="button" data-action="hub-goal-end" data-id="${esc(g.id)}"${ctx.dis()}>前の志望にする</button>` : ''}${g ? `<button type="button" class="danger" data-action="hub-goal-del" data-id="${esc(g.id)}" data-name="${esc(g.school)}"${ctx.dis()}>消す</button>` : ''}</div></form>`;
}
function goalRow(ctx, x, g, past) {
  const { esc } = ctx;
  if (goalEdit === g.id) return goalForm(ctx, x, g);
  const inner = `<span class="t">${esc(g.rankLabel)}</span><span class="b"><span><strong>${esc(g.school)}</strong> <small class="muted">${g.since ? md(g.since) : ''}〜${past ? md(g.endedOn) : ''}</small></span>${g.note ? `<small class="muted">${esc(g.note)}</small>` : ''}</span>`;
  return x.manager ? `<button type="button" class="ev gl${past ? ' gl-past' : ''}" data-action="hub-goal-edit" data-id="${esc(g.id)}">${inner}<span class="go">›</span></button>` : `<div class="ev gl${past ? ' gl-past' : ''}">${inner}<span></span></div>`;
}
function profilePage(ctx, x) {
  const { esc } = ctx, p = x.profile;
  let h = `<div class="sn-head"><h2>志望校</h2>${x.manager && goalEdit !== 'new' ? '<button type="button" class="small-btn" data-action="hub-goal-edit" data-id="new">＋ 足す</button>' : ''}</div>`;
  if (goalEdit === 'new') h += goalForm(ctx, x, null);
  h += p.goals.length ? '<div class="rows">' + p.goals.map(g => goalRow(ctx, x, g, false)).join('') + '</div>' : (goalEdit === 'new' ? '' : '<p class="muted small">まだありません。</p>');
  if (p.past.length) h += '<h3 class="gl-h">前の志望</h3><div class="rows">' + p.past.map(g => goalRow(ctx, x, g, true)).join('') + '</div>';
  h += `<div class="sn-head"><h2>部活・やりたいこと・その他</h2>${x.manager && !profEdit ? `<button type="button" class="small-btn" data-action="hub-prof-edit">${p.note ? '直す' : '書く'}</button>` : ''}</div>`;
  if (profEdit) h += `<form class="stack" data-form="hub-profile" data-id="${esc(x.student.id)}"><textarea name="note" rows="6" maxlength="2000">${esc(p.note)}</textarea><div class="row"><button class="primary"${ctx.dis()}>保存</button><button type="button" data-action="hub-prof-edit">やめる</button></div></form>`;
  else h += p.note ? `<p class="sn-text">${esc(p.note)}</p>` : '<p class="muted small">まだありません。</p>';
  return h;
}
// 面談の記録（2026-11-27 本人）。家族の面談（予定の面談と、電話・立ち話など直接足したもの）を新しい順に。教室管理者だけ
function mrForm(ctx, x, m) {
  const { esc } = ctx, direct = !m || m.kind === 'direct';
  return `<form class="stack mr-form" data-form="hub-mrec" data-sid="${esc(x.student.id)}" data-id="${esc(m ? m.id : '')}" data-meeting="${esc(m && m.kind === 'meeting' ? m.meetingId : '')}" data-version="${m && m.id ? m.version : ''}">
    ${direct ? `<div class="row"><label style="flex:1">日付<input type="date" name="date" required value="${esc(m ? m.date : x.today)}"></label><label style="flex:2">形<input name="title" maxlength="40" placeholder="電話・立ち話など" value="${esc(m ? m.title : '')}"></label></div>` : ''}
    <textarea name="body" rows="6" maxlength="4000" required>${esc(m ? m.body : '')}</textarea>
    <div class="row"><button class="primary"${ctx.dis()}>保存</button><button type="button" data-action="hub-mr-edit" data-k="">やめる</button>${m && m.id ? `<span class="grow"></span><button type="button" class="danger" data-action="hub-mr-del" data-id="${esc(m.id)}"${ctx.dis()}>${direct ? '消す' : '記録を消す'}</button>` : ''}</div></form>`;
}
function meetingsPage(ctx, x) {
  const { esc } = ctx, key = m => m.id || 'm:' + m.meetingId;
  let h = `<div class="sn-head"><h2>面談の記録</h2>${mrEdit !== 'new' ? '<button type="button" class="small-btn" data-action="hub-mr-edit" data-k="new">＋ 足す</button>' : ''}</div>`;
  if (mrEdit === 'new') h += mrForm(ctx, x, null);
  if (!x.meetingLog.length) return h + (mrEdit === 'new' ? '' : '<p class="muted small">まだありません。</p>');
  h += '<div class="rows">';
  for (const m of x.meetingLog) {
    const head = `<span class="t">${md(m.date)}${m.start ? `<small>${m.start}</small>` : ''}</span>`;
    if (mrEdit === key(m)) { h += `<div class="ev mr">${head}<span class="b"><strong>${esc(m.title || '面談')}</strong></span><span></span></div>` + mrForm(ctx, x, m); continue; }
    h += `<button type="button" class="ev mr" data-action="hub-mr-edit" data-k="${esc(key(m))}">${head}<span class="b"><strong>${esc(m.title || '面談')}</strong>${m.body ? `<span class="mr-body">${esc(m.body)}</span>` : `<small class="muted">${m.date > x.today ? '予定' : '記録を書く'}</small>`}</span><span class="go">›</span></button>`;
  }
  return h + '</div>';
}
function testResults(ctx, x) {
  const sid = encodeURIComponent(x.student.id), g = x.grades;
  let h = `<div class="sp-head"><h2>テスト結果</h2><span class="grow"></span><a class="small-btn primary" href="#grades=${sid}">結果を入れる・直す</a></div>`;
  if (g.nextTest) h += `<p class="small">次のテスト: ${ctx.esc(g.nextTest.title || '')} ${md(g.nextTest.date)}（あと${g.nextTest.days}日）</p>`;
  if (!g.exams.length) h += '<p class="muted small">まだ記録はありません。</p>';
  else { const pk = seriesPick(g.exams, x.student.id); h += pk.bar + trendBox(pk.list, x.student.id, '', { sheets: e => (g.files || []).filter(f => f.examId === e.id && f.status !== 'dismissed') }); }
  return h;
}
function schoolDocs(ctx, x) {
  const { esc } = ctx;
  let h = '<h2>学校の書類</h2>';
  h += x.docs.length ? '<div class="list">' + x.docs.map(f => `<div><div>${esc(f.name)}${f.refType === 'scoreSheetDraft' ? ' <span class="tag gray">成績票</span>' : ''}<div class="small muted">${esc(jst(f.createdAt).slice(0, 10))}${f.note ? '・' + esc(f.note) : ''}</div></div><div class="row"><button type="button" data-action="gr-open" data-id="${esc(f.id)}">開く</button><button type="button" data-action="hub-doc-del" data-id="${esc(f.id)}" data-name="${esc(f.name)}"${ctx.dis()}>消す</button></div></div>`).join('') + '</div>' : '<p class="muted small">年間行事予定や学校のお便りを置いておけます。</p>';
  return h + `<form class="stack" data-form="hub-doc-upload" data-id="${esc(x.student.id)}"><label>写真か PDF<input type="file" name="file" accept="image/*,application/pdf" required></label>
    <label>一言（任意）<input name="note" maxlength="200" placeholder="例: 2026年度 年間行事予定"></label><button class="primary"${ctx.dis()}>置く</button></form>`;
}
// 授業の計画（月ごと）: 受講計画書ではなく授業そのもの（2026-10-27 本人「今度は授業の計画に焦点を当てる」「受講計画書にない授業が承認済みであるかどうかが不明なのが問題」）。
// 科目ごとの授業の数、合意待ち（保護者に承認をお願いする）、合意の記録がない授業（合意を記録）、授業料の見込み。受講計画書はあるときだけ1行で
let spMonth = '', spData = null, spKey = '';
const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)); return t.toISOString().slice(0, 7); };
function lessonPlan(ctx, x) {
  const { esc } = ctx, sid = x.student.id;
  if (!spMonth) spMonth = x.today.slice(0, 7);
  const key = sid + '|' + spMonth;
  if (spKey !== key) { spKey = key; spData = null; ctx.call('students/plan', { studentId: sid, month: spMonth }).then(r => { if (spKey !== key) return; spData = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  let h = `<div class="sp-head"><button type="button" class="icon" data-action="sp-month" data-n="-1" aria-label="前の月">‹</button><strong>${Number(spMonth.slice(0, 4))}年${Number(spMonth.slice(5))}月</strong><button type="button" class="icon" data-action="sp-month" data-n="1" aria-label="次の月">›</button><span class="grow"></span><a class="small-btn primary" href="#schedule">＋ 授業を入れる</a></div>`;
  if (!spData) return h + '<p class="muted small">読み込んでいます…</p>';
  if (spData.error) return h + `<p class="notice error">${esc(spData.error)}</p>`;
  const d = spData, kindText = k => k && k !== '通常' ? `（${esc(k)}）` : '';
  h += d.subjects.length ? `<table class="sp-tbl"><thead><tr><th>科目</th><th>予定</th><th>実施済</th><th>実施予定</th><th>合意待ち</th><th class="sp-fee">1回</th></tr></thead><tbody>${d.subjects.map(g => `<tr><th>${esc(g.subject)}${kindText(g.kind)}</th><td>${g.total}回</td><td>${g.done || '-'}</td><td>${g.decided || '-'}</td><td>${g.waiting ? `<b class="warn-text">${g.waiting}</b>` : '-'}</td><td class="sp-fee">${g.minutes}分 ${yen(g.fee)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">この月の授業はまだありません。</p>';
  const row = l => `${esc(md(l.date))} ${esc(l.start)} ${esc(l.subject)}${kindText(l.kind)}`;
  if (d.waiting.length) {
    const ask = d.waiting.filter(l => !l.asked).map(l => l.id);
    h += `<div class="sp-block"><div class="sp-bh"><b>合意待ちの授業 ${d.waiting.length}件</b>${ask.length ? `<button type="button" class="small-btn primary" data-action="sp-ask" data-ids="${esc(ask.join(','))}"${ctx.dis()}>保護者に承認をお願いする（${ask.length}件）</button>` : '<span class="small muted">保護者の承認待ち</span>'}</div><ul>${d.waiting.map(l => `<li>${row(l)}<span class="muted small"> ${l.asked ? '承認待ち' : l.status === 'held' ? '下書き' : '調整中'}</span></li>`).join('')}</ul></div>`;
  }
  if (d.unrecorded.length) h += `<div class="sp-block warn"><div class="sp-bh"><b>合意の記録がない授業 ${d.unrecorded.length}件</b><span class="small">記録するまで請求に入りません</span></div><ul>${d.unrecorded.map(l => `<li>${row(l)}<span class="muted small"> ${l.status === 'done' ? '実施済' : '実施予定'}</span><button type="button" class="text-btn" data-action="sp-agree" data-id="${esc(l.id)}" data-version="${l.version}"${ctx.dis()}>合意を記録</button></li>`).join('')}</ul></div>`;
  // 授業料の総額: 実施済・実施予定（日時の決まった授業。2026-10-27 本人「確定」→「実施予定」「実施」→「実施済」）・カレンダーの見込み（合意待ちも）・計画（受講計画書）
  h += `<div class="sp-sum"><div><span>実施済・実施予定</span><b>${yen(d.fixedTotal)}</b></div><div><span>カレンダーの見込み</span><b>${yen(d.estimate)}</b></div><div><span>計画${d.planPending ? '（承認待ちを含む）' : ''}</span><b>${d.plans.length ? yen(d.planTotal) : '-'}</b></div></div>`;
  if (d.plans.length) h += `<p class="small muted sp-plans">受講計画書：${d.plans.map(p => `${esc(md(p.startDate))}〜${esc(md(p.endDate))} ${esc(p.subject)}${kindText(p.kind)} ${p.count}回（使用 ${p.used}回）${p.status === 'approved' ? '' : '・承認待ち'}`).join('／')} <a href="#plans">開く</a></p>`;
  return h;
}
function money(ctx, x) {
  const { esc } = ctx;
  return lessonPlan(ctx, x)
    + '<h2>契約者の請求（最近6か月）</h2>' + (x.invoices.length ? '<div class="rows">' + x.invoices.map(v => `<div class="ev"><span class="t">${Number(v.month.slice(5))}月分</span><span class="b" style="color:var(--ink)">${yen(v.total)}</span><span><span class="tag ${(INV[v.status] || ['', 'gray'])[1]}">${(INV[v.status] || [v.status])[0]}</span></span></div>`).join('') + '</div>' : '<p class="muted small">まだ請求はありません。</p>')
    + '<p class="small"><a href="#billing">請求の画面を開く</a></p>';
}
// 生徒本人の公式 LINE（cf/v2/line-student.mjs）: 保護者の了解を書き、QR と合言葉を出して、授業のときに本人が送る。合言葉は画面を離れると消える（出し直せる）
let stLine = null;
function studentLineBox(ctx, x) {
  const { esc } = ctx, s = x.student;
  if (s.status !== 'enrolled' || x.basic.familyStatus !== 'active') return '';
  if (!stLine || stLine.for !== s.id) { stLine = { for: s.id, loading: true }; ctx.call('admin/line/student', { studentId: s.id }).then(r => { if (stLine.for !== s.id) return; stLine = r.ok ? { for: s.id, ...r } : { for: s.id, ready: false }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (stLine.loading || !stLine.ready) return '';
  const c = stLine.contact, k = stLine.code;
  let b;
  if (c) b = `<div class="row"><span style="flex:1">${esc(c.displayName || '名前なし')}</span><button class="small-btn" data-action="stl-unlink" data-id="${esc(c.id)}" data-student="${esc(s.id)}" data-name="${esc(s.name)}"${ctx.dis()}>外す</button></div>${c.consent ? `<p class="small muted">保護者の了解：${esc(c.consent)}</p>` : ''}`;
  else if (k) b = `<div style="text-align:center;margin:8px 0"><div style="width:min(220px,70vw);margin:0 auto">${qrSvg(k.addUrl, '公式 LINE を友だち追加する QR コード')}</div><p class="small" style="margin:8px 0 0">1. 生徒のスマートフォンで読み取り、友だち追加する<br>2. トークに、この合言葉を送る</p><p class="serif" style="font-size:28px;letter-spacing:.12em;margin:6px 0">${esc(k.code)}</p><p class="small muted">24 時間・1 回だけ使えます。保護者用のあいさつが届きますが、そのリンクは使いません。</p><button class="small-btn" data-action="stl-check"${ctx.dis()}>つながったか確かめる</button></div>`;
  else {
    const day = v => { const d = new Date(Date.parse(v) + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; }, free = stLine.friends || [];
    b = `<form data-form="st-line" data-id="${esc(s.id)}" data-name="${esc(s.name)}"><label>保護者の了解（いつ・どうやって）<input name="consent" maxlength="200" placeholder="12/26 LINE で了解" value="${esc(stLine.consent || '')}" required></label>${free.length ? `<label style="display:block;margin-top:10px">つなぐ LINE<select name="contactId"><option value="">選んでください</option>${free.map(f => `<option value="${esc(f.id)}"${stLine.pick === f.id ? ' selected' : ''}>${esc(f.displayName || '名前なし')}（${day(f.addedAt)} 追加）</option>`).join('')}</select></label><button class="small-btn" style="margin-top:10px" value="link"${ctx.dis()}>つなぐ</button>` : ''}<details style="margin-top:10px"${free.length ? '' : ' open'}><summary class="small">${free.length ? '一覧にない・だれの LINE か分からないとき' : 'QR と合言葉でつなぐ'}</summary><p class="small muted">QR と合言葉を出し、生徒本人に送ってもらいます。</p><button class="small-btn" value="code"${ctx.dis()}>QR と合言葉を出す</button></details></form><p class="small muted">つなぐと、授業の決定・変更と前の日のお知らせが本人にも届きます。料金・請求・契約は届きません。</p>`;
  }
  return `<h2>生徒本人の公式 LINE</h2>${b}`;
}
function basic(ctx, x) {
  const { esc } = ctx, b = x.basic, s = x.student;
  // 項目名と中身を罫線の表で（2026-10-28 本人「ここ罫線に直して」。入塾のお申込みと同じ grid-table）
  const row = (k, v) => v ? `<tr><th scope="row"><span>${k}</span></th><td>${esc(v)}</td></tr>` : ''; // 項目名は span で 1 行のまま（スマホで 1 文字ずつ折れないように）
  // 生徒の専用リンク（生徒の情報のいちばん下。2026-10-28 本人）。作り直すと前のリンクはすぐ使えなくなる
  const linkRow = `<tr><th scope="row"><span>専用リンク</span></th><td><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span style="flex:1 1 220px;min-width:0;overflow-wrap:anywhere">${b.studentLink ? esc(b.studentLink) : 'まだありません'}</span>${b.studentLink ? `<button class="small-btn" data-action="pv-open" data-kind="student" data-id="${esc(s.id)}">↗ プレビュー</button><button class="small-btn" data-action="copy" data-text="${esc(b.studentLink)}">コピー</button>` : ''}<button class="small-btn" data-action="hub-newlink" data-id="${esc(s.id)}" data-version="${b.studentVersion}" data-has="${b.studentLink ? 1 : ''}"${ctx.dis()}>${b.studentLink ? '作り直す' : '作る'}</button></div></td></tr>`;
  const trialBox = s.trial && !s.declinedOn ? `<div class="notice" style="margin-top:12px"><strong>入塾前</strong>${trialMark(ctx, x)}・<a href="#student=${encodeURIComponent(s.id)}/summary">入塾の手続き</a>
    <details style="margin-top:8px"><summary class="small">保護者ページを使わずに入塾にする</summary><div class="row" style="margin-top:8px"><button data-action="trial-enroll" data-id="${esc(s.id)}"${ctx.dis()}>入塾にする</button></div><p class="small muted" style="margin:6px 0 0">共通規約・個別受講条件書の同意は、契約者の画面で別に記録してください。</p></details></div>` : '';
  // 契約者（保護者）の表。家族の名前の行は出さない（2026-10-29 本人「「家族」という行は要らなくて、契約者（保護者）ですね」）。
  // 生徒ページ・保護者ページのプレビューは、それぞれ専用リンク・保護者ページの行から（2026-11-03 本人「『その人の目で見る』をなくして…↗プレビュー」）
  return trialBox + `<h2>生徒</h2><table class="grid-table"><tbody>${row('ふりがな', s.kana)}${row('学年', s.grade)}${row('学校', b.school)}${row('受講科目', b.subjects)}${row('入塾日', b.enrolledOn)}${row('授業の形式', s.deliveryMode === 'online' ? 'オンライン' : s.deliveryMode === 'in_person' ? '対面' : '')}${row('授業料（90分）', (Number(b.baseFee90 || 0) || Number(b.baseRate30 || 0) * 3) ? yen(Number(b.baseFee90 || 0) || Number(b.baseRate30 || 0) * 3) + '／90分' : '')}${row('個別受講条件書', b.condition && b.condition.latest ? `第${b.condition.latest.no}版 1回${b.condition.latest.minutes}分 ${yen(b.condition.latest.fee)}・${b.condition.latest.deliveryLabel}（${b.condition.needs ? '同意待ち' : '同意済み'}）` : '')}${row('メモ', b.note)}${linkRow}</tbody></table>
    <h2>契約者（保護者）</h2><table class="grid-table"><tbody>${row('氏名', b.guardianName)}${row('メール', b.email)}${row('電話', b.phone)}<tr><th scope="row"><span>保護者ページ</span></th><td><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span style="flex:1 1 120px">${b.familyStatus === 'active' ? '登録済み' : b.familyStatus === 'stopped' ? '停止' : 'まだ'}</span><button class="small-btn" data-action="pv-open" data-kind="family" data-id="${esc(b.familyId)}">↗ プレビュー</button></div></td></tr></tbody></table>
    ${studentLineBox(ctx, x)}
    ${referralBox(ctx, x)}
    ${ticketBox(ctx, x)}
    ${enrollRows(x, row)}
    <p style="margin-top:12px"><a class="small-btn" href="#family=${encodeURIComponent(b.familyId)}">直す・招待・専用リンク（契約者の画面）</a></p>` + leaveBox(ctx, x);
}

// ---------- 入塾の手続き（2026-10-18 本人決定。cf/v2/enrollment.mjs） ----------
// 入塾の案内（代表）→ 保護者の申込み（規約・個別受講条件書の同意つき）→ 入塾（自動）。概要の先頭に、今すること 1 つだけを出す
const ESTEPS = ['入塾の案内', '保護者の申込み', '入塾'];
let lastInvite = null; // 送った直後だけ出す招待のリンク（保存していないので、あとからは出せない）
let offerDraft = null; // 入塾の案内の書きかけ（「送りますか？」でキャンセルしたとき・送れなかったときに、入れた内容を残す）
const jaMonth = m => m ? Number(m.slice(0, 4)) + '年' + Number(m.slice(5, 7)) + '月' : '';
const jaAt = t => t ? Number(t.slice(5, 7)) + '月' + Number(t.slice(8, 10)) + '日' : '';
const MODE = { in_person: '教室', online: 'オンライン', both: '教室とオンライン' };
function enrollSteps(i) {
  return '<ol class="steps s3" aria-label="入塾の手続きの進み具合">' + ESTEPS.map((t, k) => `<li class="${k < i ? 'done' : k === i ? 'now' : ''}"${k === i ? ' aria-current="step"' : ''}><span class="n">${k < i ? '✓' : k + 1}</span><span class="t">${t}</span></li>`).join('') + '</ol>';
}
// 人数。個別受講条件書にこのまま載る（2026-12-18。1対1 で続ける家庭のため）
const GROUP = { two: '講師1名につき生徒最大2名', one: '講師1名につき生徒1名（1対1）' };
// 受講条件の欄（入塾に招待・入塾の案内で同じもの）
function condFields(esc, v) {
  return `<fieldset class="reg-field cond-box"><legend>受講条件</legend>
      <div class="row"><label style="flex:1">適用開始月<input type="month" name="fromMonth" value="${esc(v.fromMonth)}" required></label><label style="flex:1">1回の時間（分）<input type="number" name="minutes" value="${esc(v.minutes)}" min="15" max="300" step="5" required></label><label style="flex:1">1回の授業料（円・税込）<input type="number" name="fee" value="${esc(v.fee)}" min="0" max="100000" step="10" required></label></div>
      <div class="cond-sub">実施形態</div>
      <div class="choices" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">${Object.entries(MODE).map(([k, l]) => `<label class="choice"><input type="radio" name="deliveryMode" value="${k}"${v.deliveryMode === k ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <div class="cond-sub">人数</div>
      <div class="choices" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">${[...new Set([GROUP.two, GROUP.one, v.groupSize || GROUP.two])].map(g => `<label class="choice"><input type="radio" name="groupSize" value="${esc(g)}"${(v.groupSize || GROUP.two) === g ? ' checked' : ''}><span>${g === GROUP.two ? '1対2（最大2名）' : g === GROUP.one ? '1対1' : esc(g)}</span></label>`).join('')}</div>
      <div class="cond-sub">科目</div>${subjectFields(esc, v.subjects || '')}
      <label style="display:block;margin-top:12px">特記事項（個別受講条件書に載ります）<textarea name="note" rows="4" maxlength="1000">${esc(v.note || '')}</textarea></label></fieldset>`;
}
// 入塾に招待（2026-12-18 本人「今は保護者の氏名とかまで最初入力しないといけない」）。生徒の名字と受講条件だけ。あとは保護者が QR・リンクの先で入れる
let inviteDraft = null; // 作れなかったときに、入れた内容を残す
function inviteForm(ctx) {
  const { esc } = ctx, d = inviteDraft || { deliveryMode: 'in_person', minutes: 90, fee: 4500, fromMonth: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7) };
  return `<form class="reg-form" data-form="enroll-start" novalidate>
    <div class="row"><label style="flex:1">生徒の名字<input name="familyName" maxlength="40" value="${esc(d.familyName || '')}" required></label><label style="flex:1">名前（任意）<input name="givenName" maxlength="40" value="${esc(d.givenName || '')}"></label><label style="flex:1">学年<select name="grade">${gradeOptions(esc, d.grade || '')}</select></label></div>
    ${condFields(esc, d)}
    <button class="primary"${ctx.dis()}>QR・リンクを作る</button>
    <p class="small muted" style="margin:0">メールは届きません。保護者の氏名・連絡先は、保護者が入れます。</p></form>`;
}
function offerForm(ctx, x, again) {
  const { esc } = ctx, e = x.enrollment, b = x.basic, s = x.student, cond = (b.condition && b.condition.latest) || null;
  const d = offerDraft && offerDraft.studentId === s.id ? offerDraft.v : null;
  const fee = d ? d.fee : cond ? cond.fee : (b.baseFee90 || 4500), minutes = d ? d.minutes : cond ? cond.minutes : 90, mode = d ? d.deliveryMode : cond ? cond.deliveryMode : (s.deliveryMode || 'in_person');
  const from = d ? d.fromMonth : cond && again ? cond.fromMonth : x.today.slice(0, 7); // 開始は今月（申し込んだ日に入塾。2026-10-26 本人「翌月からスタートだと間に合わない」）
  const ready = e.termsReady;
  return `<form class="reg-form" data-form="enroll-offer" data-id="${esc(s.id)}" novalidate>
    <fieldset class="reg-field"><legend>保護者のメールアドレス${e.familyActive ? '' : '（空のままなら、メールを送らず QR・リンクだけを作ります）'}</legend>
      <input type="email" name="email" value="${esc(d && !e.familyActive ? d.email : e.email || '')}" ${e.familyActive ? 'readonly' : ''} autocomplete="off" placeholder="parent@example.com">
      ${e.familyActive ? '<p class="reg-help">登録済み（変えるときは契約者の画面で）</p>' : ''}</fieldset>
    ${condFields(esc, { fromMonth: from, minutes, fee, deliveryMode: mode, groupSize: d ? d.groupSize : cond ? cond.groupSize : '', subjects: d ? d.subjects || '' : (cond && cond.subjects) || b.subjects || '', note: d ? d.note || '' : (cond && cond.note) || '' })}
    ${ready ? '' : '<p class="notice error" style="margin:0">共通規約をまだ使い始めていません。先に <a href="#terms">設定 → 共通規約</a> で使い始めてください。</p>'}
    <div class="row"><button class="primary"${ready ? ctx.dis() : ' disabled'}>${again ? 'この条件で案内し直す' : '入塾を案内する'}</button></div>
    <p class="small muted" style="margin:0">アドレスを入れると、保護者にメールが届きます。保護者が申し込むと、そのまま入塾になります。</p></form>`;
}
// 入塾のお申込み（基本情報）。保護者・電話・入塾日は上の表にあるので、申込みの日・住所・同意だけ
function enrollRows(x, row) {
  const o = x.enrollment && x.enrollment.offer;
  if (!o || o.status !== 'applied') return '';
  const a = o.application || {};
  return `<h2>入塾のお申込み</h2><table class="grid-table"><tbody>${row('申込みの日', jaAt(o.appliedAt))}${row('住所', a.guardian && a.guardian.address)}${row('同意', '共通規約・個別受講条件書')}</tbody></table>`;
}
const tomorrow8 = () => new Date(Date.now() + 33 * 3600e3).toISOString().slice(0, 10) + 'T08:00'; // 明日（日本時間）の朝 8 時
// 入塾見送り（cf/v2/trial-decline.mjs）。退会とは別。保護者には何も送らない
const declineForm = (ctx, s) => `<details style="margin-top:18px"><summary class="small">入塾を見送る</summary><form class="stack" data-form="trial-decline" data-id="${ctx.esc(s.id)}" data-name="${ctx.esc(s.name)}" style="margin-top:8px"><label>理由（なくてもよい。教室だけが見ます）<input name="reason" maxlength="200"></label><button class="text-btn danger"${ctx.dis()}>入塾見送りにする</button></form></details>`;
function enrollCard(ctx, x) {
  const { esc } = ctx, e = x.enrollment, o = e.offer, s = x.student, cond = (x.basic.condition && x.basic.condition.latest) || null;
  const row = (k, v) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`;
  const condTable = c => `<div class="cond-box cond-view"><h3 class="info-head">受講条件</h3><dl class="info-table">${row('適用期間', jaMonth(c.fromMonth) + 'から、条件変更日まで')}${row('1回', c.minutes + '分')}${row('1回の授業料', yen(c.fee) + '（税込）')}${row('実施形態', MODE[c.deliveryMode] || '')}${c.groupSize ? row('人数', c.groupSize) : ''}${c.subjects ? row('科目', c.subjects) : ''}${c.note ? `<div><dt>特記事項</dt><dd style="white-space:pre-wrap">${esc(c.note)}</dd></div>` : ''}</dl></div>`;
  // 入塾したあとは大きな枠を出さない（2026-10-29 本人「入塾手続きが完了したのにずっとこれが表示されている…ずっとこの画面を表示するわけにもいかない」）。
  // 7日間だけ1行で知らせ、お申込みの内容は基本情報に置く（enrollRows）
  if (o && o.status === 'applied') {
    if (Date.parse(o.appliedAt) < Date.parse(x.today) - 7 * 86400e3) return '';
    return `<div class="notice ok" style="margin-top:12px">${esc(jaAt(o.appliedAt))}に入塾しました　<a href="#student=${encodeURIComponent(s.id)}/basic">お申込みの内容</a></div>`;
  }
  if (!s.trial) return '';
  if (s.declinedOn) return `<section class="reg-card"><div class="reg-card-head"><h2>入塾見送り</h2></div><dl class="info-table">${row('見送った日', jaAt(s.declinedOn))}${s.declineReason ? row('理由', s.declineReason) : ''}</dl><p style="margin:12px 0 0"><button class="small-btn" data-action="trial-undecline" data-id="${esc(s.id)}" data-name="${esc(s.name)}"${ctx.dis()}>入塾前に戻す</button></p></section>`;
  if (!o) return `<section class="reg-card"><div class="reg-card-head"><h2>入塾の手続き</h2></div>${enrollSteps(0)}${offerForm(ctx, x, false)}${declineForm(ctx, s)}</section>`;
  const act = (k, v, btn) => `<div><dt>${k}</dt><dd class="act"><span>${v}</span>${btn}</dd></div>`;
  const copy = lastInvite && lastInvite.id === o.id && lastInvite.url ? act('招待のリンク', '7日間有効', `<button class="small-btn" data-action="copy" data-text="${esc(lastInvite.url)}">コピー</button>`) : '';
  // その場で読んでもらう QR（2026-12-18）。リンクは保存していないので、画面を開き直したら作り直す
  const invite = lastInvite && lastInvite.id === o.id ? lastInvite.url : '';
  const qr = invite ? `<div style="text-align:center;margin:14px 0"><div style="width:min(260px,80vw);margin:0 auto">${qrSvg(invite, '保護者が読み取る招待の QR コード')}</div><p style="margin:8px 0 0"><strong>保護者のスマートフォンで読み取ってください</strong></p></div>` : '';
  // 保護者のメール: 登録と送信は別（2026-12-25 本人「登録=送信のシステムがおかしい」）。保存ではメールは出ない
  const mailForm = `<form data-form="enroll-email" data-id="${esc(o.id)}" class="row" novalidate><input type="email" name="email" value="${esc(e.email || '')}" aria-label="保護者のメールアドレス" autocomplete="off" placeholder="parent@example.com" style="flex:1 1 200px;min-width:0"><button class="small-btn"${ctx.dis()}>保存</button></form><p class="small muted" style="margin:4px 0 0">保存だけではメールは届きません。${e.email ? '変えると、前のアドレスへ送ったリンクは使えなくなり、送る予約も取り消しになります。' : ''}</p>`;
  const mailBox = `<div style="margin:12px 0"><strong>保護者のメール</strong>${e.email ? `<div>${esc(e.email)}</div>${e.familyActive ? '' : `<details><summary class="small">アドレスを直す</summary>${mailForm}</details>`}` : mailForm}</div>`;
  // 送る日時の予約（cf/v2/invite-booking.mjs）。10 分きざみ
  const k = e.booking, waiting = k && k.status !== 'stopped';
  const bookForm = `<form data-form="enroll-book" data-id="${esc(o.id)}" data-email="${esc(e.email || '')}" class="row" novalidate><input type="datetime-local" name="sendAt" step="600" value="${esc(tomorrow8())}" aria-label="招待を送る日時" style="flex:1 1 180px;min-width:0"><button class="small-btn"${ctx.dis()}>予約する</button></form>`;
  const bookRow = e.familyActive ? '' : waiting ? act('送る予約', `<strong>${esc(k.when)}</strong> に送ります`, k.status === 'waiting' ? `<button class="small-btn" data-action="enroll-unbook" data-id="${esc(o.id)}" data-when="${esc(k.when)}"${ctx.dis()}>予約を取り消す</button>` : '')
    : `<div><dt>送る予約</dt><dd>${k ? `<p class="notice error" style="margin:0 0 8px">${esc(k.when)} の予約は送っていません：${esc(k.reason)}</p>` : ''}<details${k ? ' open' : ''}><summary class="small">日時を決めて送る</summary>${bookForm}</details></dd></div>`;
  // 2026-10-26 本人「案内した日のような重要な情報は端っこではなく整理して」「同じ見た目のボタンが 3 個並ぶと混乱する」:
  // ボタンはそれぞれ関係する行の中に。めったに使わず取り消せない「案内を取り消す」はいちばん下に離して
  return `<section class="reg-card"><div class="reg-card-head"><h2>保護者の申込みを待っています</h2></div>${enrollSteps(1)}${qr}
    ${mailBox}<dl class="info-table">${row('案内した日', jaAt(o.offeredAt))}${e.email ? act('招待のメール', e.mailedAt || e.familyActive ? `${esc(jaAt(e.mailedAt || o.offeredAt))}に送りました` : 'まだ送っていません', `<button class="small-btn" data-action="enroll-resend" data-id="${esc(o.id)}" data-email="${esc(e.email)}" data-again="${e.mailedAt || e.familyActive ? '1' : ''}"${ctx.dis()}>${e.mailedAt || e.familyActive ? 'もう一度送る' : '招待を送る'}</button>`) + bookRow : ''}${copy}${e.familyActive || invite ? '' : act('QR・リンク', '作り直すと、前のものは使えなくなります', `<button class="small-btn" data-action="enroll-link" data-id="${esc(o.id)}"${ctx.dis()}>作り直す</button>`)}</dl>${cond ? condTable(cond) : ''}
    <details style="margin-top:12px"><summary class="small">条件を変えて案内し直す</summary>${offerForm(ctx, x, true)}</details>
    <p class="danger-line"><button class="text-btn danger" data-action="enroll-withdraw" data-id="${esc(o.id)}"${ctx.dis()}>案内を取り消す</button></p>${declineForm(ctx, s)}</section>`;
}
async function enrollDone(ctx, r, okText) {
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return; }
  lastInvite = r.inviteUrl ? { id: r.enrollment.id, url: r.inviteUrl } : null;
  list = null; hub = null; hubFor = '';
  ctx.say(okText + (r.mailed === false ? '（メールはまだ送られていません。下の「招待のリンクをコピー」で保護者に渡してください）' : ''), r.mailed === false ? 'error' : 'ok');
}

// ---------- 契約（2026-10-29 本人「この生徒に関係する契約書をまとめて確認するためのタブ」） ----------
// 共通規約・個別受講条件書・特別単価合意書・受講計画書・入塾のお申込みを、版と同意（いつ・どの方法で・だれが）つきで並べる。書面は「開く」で別のタブに
const C_STATUS = { proposed: ['同意待ち', 'warn'], agreed: ['同意済み', 'ok'], replaced: ['前の版', 'gray'], ended: ['終了', 'gray'] };
const P_STATUS = { proposed: ['承認待ち', 'warn'], approved: ['承認', 'ok'], declined: ['見送り', 'gray'] };
const consentText = (at, via, who) => [at ? jaAt(at) : '', via, who].filter(Boolean).join('・');
// 合意のないまま置き換わった版は出さない（2026-11-27 本人「合意してもらってないやつは、情報量として全く価値がない」）。同意待ちと、同意・承認の記録がある版だけ
const worth = x => x.status === 'proposed' || x.status === 'agreed' || !!x.agreedAt;
function contracts(ctx, x) {
  const { esc } = ctx, id = x.student.id;
  if (!ctr || ctr.for !== id) {
    ctr = { for: id, loading: true };
    ctx.call('students/contracts', { studentId: id }).then(r => { if (!ctr || ctr.for !== id) return; ctr = r.ok ? { for: id, ...r } : { for: id, error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); });
  }
  if (ctr.loading) return '<p class="muted">読み込んでいます…</p>';
  if (ctr.error) return `<p class="notice error">${esc(ctr.error)}</p>`;
  const tag = ([t, k]) => `<span class="tag ${k}">${t}</span>`, open = fid => fid ? `<button class="small-btn" data-action="gr-open" data-id="${esc(fid)}">書面を開く</button>` : '';
  const row = (th, body, btn = '') => `<tr><th scope="row"><span>${th}</span></th><td><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span style="flex:1 1 220px;min-width:0">${body}</span>${btn}</div></td></tr>`;
  const table = rows => `<table class="grid-table"><tbody>${rows.join('')}</tbody></table>`;
  const t = ctr.terms, cur = t.current || {}, ag = t.agreed || {};
  let h = '<h2>共通規約</h2>' + table([
    row('今の版', esc(cur.version || '決めていません'), /^https:\/\//.test(cur.url || '') ? `<a class="small-btn" href="${esc(cur.url)}" target="_blank" rel="noopener">全文を開く</a>` : ''),
    row('同意', ag.version ? `${esc(ag.version)}　${tag(ag.version === cur.version ? ['同意済み', 'ok'] : ['前の版', 'gray'])}<small class="muted" style="display:block">${esc(consentText(ag.at, ag.via, ag.consenterName))}</small>` : tag(['まだ', 'warn'])),
  ]);
  h += '<h2>個別受講条件書</h2>' + (ctr.conditions.filter(worth).length ? table(ctr.conditions.filter(worth).map(cd => row(`第${cd.no}版`,
    `${esc(jaMonth(cd.fromMonth))}から・1回${cd.minutes}分 ${yen(cd.fee)}・${esc(cd.deliveryLabel)}　${tag(C_STATUS[cd.status] || [cd.status, 'gray'])}${cd.agreedAt ? `<small class="muted" style="display:block">同意 ${esc(consentText(cd.agreedAt, cd.agreedVia, cd.consenterName))}</small>` : ''}`, open(cd.docFileId)))) : '<p class="muted small">ありません。</p>');
  if (ctr.specials.filter(worth).length) h += '<h2>特別単価合意書</h2>' + table(ctr.specials.filter(worth).map(sp => row(esc(sp.title) + (sp.no > 1 ? ` 第${sp.no}版` : ''),
    `${md(sp.fromDate)}〜${md(sp.toDate)}・1回${sp.minutes}分 ${yen(sp.fee)}　${tag(C_STATUS[sp.status] || [sp.status, 'gray'])}${sp.agreedAt ? `<small class="muted" style="display:block">承認 ${esc(consentText(sp.agreedAt, sp.agreedVia, sp.consenterName))}</small>` : ''}`, open(sp.docFileId))));
  if (ctr.plans.length) h += '<h2>受講計画書</h2>' + table(ctr.plans.map(l => row(`${md(l.startDate)}〜`,
    `${esc(l.subject)}${l.kind && l.kind !== '通常' ? '（' + esc(l.kind) + '）' : ''}・${l.count}回・1回${l.minutes}分 ${yen(l.fee)}　${tag(P_STATUS[l.status] || [l.status, 'gray'])}${l.approvedAt ? `<small class="muted" style="display:block">${esc(consentText(l.consentDate || l.approvedAt, l.approvedVia, l.consenterName))}</small>` : ''}`)));
  const o = ctr.enrollment && ctr.enrollment.offer;
  if (o && o.status === 'applied') h += '<h2>入塾のお申込み</h2>' + table([row('申込みの日', esc(jaAt(o.appliedAt))), row('同意', '共通規約・個別受講条件書')]);
  // 契約の更新の案内も、ここから送れる（家族の画面と同じ欄。案内は家族に 1 通）
  if (!x.student.trial && x.student.status !== 'left' && x.basic) h += renewalBox(ctx, x.basic.familyId, () => { ctr = null; });
  return h;
}

// ---------- 退塾の手続き（2026-10-28 本人。共通規約 第22条） ----------
// 最終受講日と、保護者から連絡を受けた日時を入れ、これからの授業を「受ける」「やめる」に分ける。やめた確定の授業は、前日23時までの連絡ならお休み、
// 過ぎていればふだんどおりキャンセル料。保護者にはメールで知らせる。在籍の「退会」は最終受講日のあとに代表が押す
const nowLocal = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16);
const STAGE = { draft: '下書き', adjusting: '調整中', asking: '確認待ち', decided: '確定' };
function leaveBox(ctx, x) {
  const { esc } = ctx, s = x.student;
  if (s.trial || s.status === 'left') return '';
  let h = '<h2>退塾</h2>';
  if (!s.leaveOn) h += `<p><button data-action="wd-open" data-id="${esc(s.id)}"${ctx.dis()}>退塾の手続き</button></p>`;
  else {
    const ready = x.today > s.leaveOn;
    h += `<p>最終受講日 <strong>${md(s.leaveOn)}</strong>${ready ? '' : '<span class="muted small">　この日のあとに退会にできます</span>'}</p>
      <div class="row"><button class="primary" data-action="wd-finish"${ready ? ctx.dis() : ' disabled'}>退会にする</button><button data-action="wd-undo"${ctx.dis()}>退塾の予定を取り消す</button></div>`;
  }
  if (wd && wd.student && wd.student.id === s.id) h += leaveSheet(ctx);
  return h;
}
function leaveSheet(ctx) {
  const { esc } = ctx, w = wd, last = w.today; // 最終受講日を選ぶと、その日までの授業に印が付く（studentsInput の wd-last）
  const rows = w.lessons.map(l => {
    const fixed = ['draft', 'adjusting'].includes(l.stage);
    return `<label style="display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid var(--line);font-weight:400"><input style="width:auto;margin-top:5px" type="checkbox" name="keep" value="${esc(l.id)}" data-date="${l.date}" data-stage="${l.stage}" data-free="${esc(l.freeBefore)}"${fixed ? ' disabled' : l.date <= last ? ' checked' : ''}>
      <span style="flex:1">${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)} ${esc(l.subject)}${l.kind && l.kind !== '通常' ? '（' + esc(l.kind) + '）' : ''}<small class="muted" style="display:block">${STAGE[l.stage] || ''}${fixed ? '・取り下げます' : ''}</small></span></label>`;
  }).join('');
  return sheet(esc, w.student.name + 'さんの退塾', `<form class="stack" data-form="wd-save" data-id="${esc(w.student.id)}" data-version="${w.student.version}">
    <div class="row"><label style="flex:1">最終受講日<input type="date" name="lastDay" value="${esc(last)}" data-input="wd-last" required></label><label style="flex:1">保護者から連絡を受けた日時<input type="datetime-local" name="receivedAt" value="${nowLocal()}" max="${nowLocal()}" required></label></div>
    <div><strong>これからの授業</strong>${w.lessons.length ? '<p class="small muted" style="margin:4px 0 0">受ける授業に印を付けます。印のない授業はやめます。</p>' + rows : '<p class="muted small">ありません。</p>'}</div>
    <button class="primary"${ctx.dis()}>手続きをして保護者に知らせる</button></form>`, 'wd-close');
}
async function leaveSave(ctx, el) {
  const v = Object.fromEntries(new FormData(el).entries()), keep = [...el.querySelectorAll('input[name="keep"]:checked')];
  const stop = [...el.querySelectorAll('input[name="keep"]:not(:checked)')], at = Date.parse(v.receivedAt + ':00+09:00');
  const late = stop.filter(i => i.dataset.stage === 'decided' && at > Date.parse(i.dataset.free)), after = keep.filter(i => i.dataset.date > v.lastDay);
  if (after.length) { ctx.say(`最終受講日より後の授業に印が付いています（${after.map(i => md(i.dataset.date)).join('・')}）`, 'error'); return; }
  const lines = [`最終受講日：${md(v.lastDay)}`, `受ける授業：${keep.length}件`, `やめる授業：${stop.length}件` + (late.length ? `（うち ${late.map(i => md(i.dataset.date)).join('・')} は前日23時を過ぎた連絡なので、キャンセル料がかかります）` : '')];
  if (!confirm(`退塾の手続きをして、保護者にメールで知らせますか？\n\n${lines.join('\n')}\n\n在籍は、最終受講日のあとに「退会にする」で退会にします。`)) return;
  const r = await ctx.call('admin/withdrawal/save', { studentId: el.dataset.id, version: Number(el.dataset.version), lastDay: v.lastDay, receivedAt: v.receivedAt, keep: keep.map(i => i.value) });
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return; }
  wd = null; hub = null; hubFor = ''; list = null;
  ctx.say(`退塾の手続きをしました。${r.stopped ? `${r.stopped}件の授業をやめ${r.feeTotal ? `（キャンセル料 ${yen(r.feeTotal)}）` : ''}、` : ''}${r.mailed ? '保護者にメールで知らせました' : '保護者ページを使っていないので、メールは送っていません。LINE などで知らせてください'}`, r.mailed ? 'ok' : 'error');
}
async function leaveClick(ctx, a, b) {
  if (a === 'wd-close') { wd = null; return true; }
  if (a === 'wd-open') {
    const r = await ctx.call('admin/withdrawal/show', { studentId: b.dataset.id });
    if (r.ok) wd = r; else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a !== 'wd-finish' && a !== 'wd-undo') return false;
  const s = hub && hub.student; if (!s) return true;
  const w = await ctx.call('admin/withdrawal/show', { studentId: s.id }); if (!w.ok) { if (!ctx.handleAuth(w)) ctx.say(w.error.message, 'error'); return true; }
  if (a === 'wd-undo') {
    if (!confirm('退塾の予定を取り消しますか？ やめた授業は戻りません。必要なら予定表で入れ直してください。')) return true;
    const r = await ctx.call('admin/withdrawal/undo', { studentId: s.id, version: w.student.version });
    if (r.ok) { hub = null; hubFor = ''; list = null; ctx.say('退塾の予定を取り消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (!confirm(`${s.name}さんを退会にしますか？\n生徒の専用リンクは使えなくなり、保護者ページにもこの生徒は出なくなります。記録は残ります。`)) return true;
  const r = await ctx.call('admin/withdrawal/finish', { studentId: s.id, version: w.student.version });
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  hub = null; hubFor = ''; list = null;
  ctx.say(r.siblings ? '退会にしました' : '退会にしました。兄弟がいないので、最後の請求の支払いが済んだら、契約者の画面で「保護者ページとメールを止める」を押せます', 'ok');
  return true;
}

// ---------- 入塾前の生徒 ----------
export async function studentsSubmit(ctx, kind, el, sub) {
  if (kind === 'st-line') {
    const fd = new FormData(el), consent = String(fd.get('consent') || '').trim(), link = !!(sub && sub.value === 'link'), contactId = String(fd.get('contactId') || '');
    if (stLine) { stLine.consent = consent; stLine.pick = contactId; }
    if (link) {
      const f = ((stLine && stLine.friends) || []).find(x => x.id === contactId);
      if (!f) { ctx.say('つなぐ LINE を選んでください', 'error'); return true; }
      if (!confirm(`${el.dataset.name}さんと、LINE「${f.displayName || '名前なし'}」をつなぎますか？\n\nこれからの授業のお知らせが、この LINE に届くようになります。つないだだけでは何も届きません。`)) return true;
      const r = await ctx.call('admin/line/student/link', { studentId: el.dataset.id, contactId, consent });
      if (r.ok) { stLine = null; ctx.say('つながりました。ホームの「生徒への知らせ」から、決まっている授業を送れます', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
      return true;
    }
    const r = await ctx.call('admin/line/student/code', { studentId: el.dataset.id, consent });
    if (stLine) stLine.consent = consent; // 出せなかったときも、書いた了解を残す
    if (r.ok) { stLine = { ...stLine, code: r }; ctx.say(''); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'hub-schedule-note') {
    const r = await ctx.call('students/scheduleNote/save', { studentId: el.dataset.id, note: new FormData(el).get('note') || '' });
    if (r.ok) { noteEdit = false; if (hub) hub.scheduleNote = r.scheduleNote; ctx.say('日程の条件を保存しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'hub-profile') {
    const r = await ctx.call('students/profile/save', { studentId: el.dataset.id, note: new FormData(el).get('note') || '' });
    if (r.ok) { profEdit = false; if (hub) hub.profile = r.profile; ctx.say('保存しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'hub-goal') {
    const v = Object.fromEntries(new FormData(el).entries());
    const r = await ctx.call('students/goals/save', { studentId: el.dataset.sid, id: el.dataset.id || undefined, version: el.dataset.version ? Number(el.dataset.version) : undefined, rank: Number(v.rank), school: v.school, note: v.note, since: v.since });
    if (r.ok) { goalEdit = ''; if (hub) hub.profile = r.profile; ctx.say('志望校を保存しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'hub-mrec') {
    const v = Object.fromEntries(new FormData(el).entries()), d = el.dataset;
    const body = d.meeting ? { meetingId: d.meeting, body: v.body } : d.id ? { id: d.id, date: v.date, title: v.title, body: v.body } : { studentId: d.sid, date: v.date, title: v.title, body: v.body };
    if (d.version) body.version = Number(d.version);
    const r = await ctx.call('meetings/records/save', body);
    if (r.ok) { mrEdit = ''; if (hub) hub.meetingLog = r.log; ctx.say('面談の記録を保存しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'hub-doc-upload') {
    const file = el.querySelector('input[type=file]').files[0], note = new FormData(el).get('note') || '', studentId = el.dataset.id; if (!file) return true;
    const r = await uploadFile(file, note, meta => ctx.call('students/docs/upload', { ...meta, studentId }));
    if (r.ok) { hub = null; hubFor = ''; ctx.say('書類を置きました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'wd-save') { await leaveSave(ctx, el); return true; }
  if (kind === 'enroll-start') {
    const v = { ...Object.fromEntries(new FormData(el).entries()), subjects: readSubjects(el) };
    inviteDraft = v;
    if (!v.familyName || !v.fromMonth || !v.minutes || v.fee === '' || !v.deliveryMode) { ctx.say('生徒の名字・適用開始月・1回の時間・授業料・実施形態を入れてください', 'error'); return true; }
    const r = await ctx.call('admin/enrollment/start', { ...v, minutes: Number(v.minutes), fee: Number(v.fee) }); // メールは出ない
    if (r.ok) { inviteDraft = null; addOpen = ''; }
    await enrollDone(ctx, r, 'QR・リンクを作りました');
    if (r.ok) location.hash = '#student=' + encodeURIComponent(r.studentId) + '/summary';
    return true;
  }
  if (kind === 'enroll-email') { // 登録だけ。メールは出ない
    const r = await ctx.call('admin/enrollment/email', { offerId: el.dataset.id, email: new FormData(el).get('email') || '' });
    if (r.ok) { list = null; hub = null; hubFor = ''; ctx.say('アドレスを保存しました。メールはまだ送っていません', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'trial-decline') {
    if (!confirm(`${el.dataset.name}さんを入塾見送りにしますか？\n\n生徒の一覧と人数から外れ、入塾の案内と渡した QR・リンクは使えなくなります。連絡先と記録は残り、あとで入塾前に戻せます。\n保護者には何も送りません。`)) return true;
    const r = await ctx.call('admin/trials/decline', { studentId: el.dataset.id, reason: String(new FormData(el).get('reason') || '') });
    if (r.ok) { lastInvite = null; list = null; hub = null; hubFor = ''; ctx.say('入塾見送りにしました。保護者には何も送っていません', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'enroll-book') {
    const sendAt = String(new FormData(el).get('sendAt') || ''), m = sendAt.match(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) { ctx.say('送る日時を選んでください', 'error'); return true; }
    if (!confirm(`${Number(m[1])}月${Number(m[2])}日 ${Number(m[3])}:${m[4]} に、${el.dataset.email} へ入塾の案内のメールを送る予約をしますか？\n\n送るまでは取り消せます。アドレスか受講条件を変えると、予約は取り消しになります。`)) return true;
    const r = await ctx.call('admin/enrollment/book', { offerId: el.dataset.id, email: el.dataset.email, sendAt: sendAt.slice(0, 16) });
    if (r.ok) { hub = null; hubFor = ''; ctx.say(`${r.booking.when} に送る予約をしました`, 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'enroll-offer') {
    const v = { ...Object.fromEntries(new FormData(el).entries()), subjects: readSubjects(el) };
    offerDraft = { studentId: el.dataset.id, v };
    if (!v.fromMonth || !v.minutes || v.fee === '' || !v.deliveryMode) { ctx.say('適用開始月・1回の時間・授業料・実施形態を入れてください', 'error'); return true; }
    if (v.email && !confirm(`${v.email} に入塾の案内のメールを送りますか？`)) return true;
    const r = await ctx.call('admin/enrollment/offer', { studentId: el.dataset.id, email: v.email, link: !v.email, groupSize: v.groupSize || '', note: v.note || '', fromMonth: v.fromMonth, minutes: Number(v.minutes), fee: Number(v.fee), deliveryMode: v.deliveryMode, subjects: v.subjects || '' }); // お休みの連絡を生徒本人からも受け付けるかは、保護者が申込みで決める
    if (r.ok) offerDraft = null;
    await enrollDone(ctx, r, v.email ? '入塾の案内を送りました' : 'QR・リンクを作りました');
    return true;
  }
  if (kind === 'ref-set') {
    const v = Object.fromEntries(new FormData(el).entries());
    const r = await ctx.call('admin/referrals/set', { familyId: el.dataset.fid, referrerFamilyId: v.referrerFamilyId || '' });
    if (r.ok) { refInfo = { familyId: el.dataset.fid, ...r }; ctx.say(v.referrerFamilyId ? '紹介元を保存しました' : '紹介元を外しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind === 'tk-grant' || kind === 'tk-until') {
    const v = Object.fromEntries(new FormData(el).entries());
    const r = kind === 'tk-grant'
      ? await ctx.call('admin/tickets/grant', { studentId: el.dataset.sid, title: v.title, subjects: v.subjects || '', perSubject: Number(v.perSubject), fee: Number(v.fee), validUntil: v.validUntil, note: v.note || '' })
      : await ctx.call('admin/tickets/update', { id: el.dataset.id, validUntil: v.validUntil });
    if (r.ok) { tkInfo = { studentId: tkInfo ? tkInfo.studentId : el.dataset.sid, ...r }; ctx.say(kind === 'tk-grant' ? 'チケットを渡しました。保護者・生徒のページに出ます' : '期限を保存しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (kind !== 'trial-create') return false;
  const v = Object.fromEntries(new FormData(el).entries());
  const r = await ctx.call('admin/trials/create', { familyName: v.familyName, givenName: v.givenName, grade: v.grade, school: v.school, note: v.note });
  // 紹介元を選んでいたら、そのまま結ぶ（体験が 4 回・初回から 6 週間になる）
  const linked = r.ok && v.referrerFamilyId ? await ctx.call('admin/referrals/set', { familyId: r.familyId, referrerFamilyId: v.referrerFamilyId }) : null;
  if (r.ok) { list = null; refInfo = null; addOpen = ''; ctx.say(`${v.familyName}${v.givenName ? ' ' + v.givenName : ''}さんを登録しました（入塾前）${linked ? (linked.ok ? '（紹介：体験 4回）' : '。紹介元は結べませんでした：' + linked.error.message) : ''}`, linked && !linked.ok ? 'error' : 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
export async function studentsClick(ctx, a, b) {
  if (a === 'stl-check') { const was = stLine; stLine = null; if (was && was.code) { const r = await ctx.call('admin/line/student', { studentId: was.for }); if (!r.ok) { stLine = was; if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; } stLine = { for: was.for, ...r, ...(r.contact ? {} : { code: was.code }) }; ctx.say(r.contact ? 'つながりました。ホームの「生徒への知らせ」から、決まっている授業を送れます' : 'まだつながっていません', r.contact ? 'ok' : ''); } return true; }
  if (a === 'stl-unlink') {
    if (!confirm(`${b.dataset.name}さんの LINE を外しますか？ 本人への授業のお知らせは届かなくなります（保護者へのお知らせは変わりません）。`)) return true;
    const r = await ctx.call('admin/line/student/unlink', { id: b.dataset.id, studentId: b.dataset.student });
    if (r.ok) { stLine = null; ctx.say('LINE を外しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'tk-void') {
    if (!confirm('このチケットを取り消しますか？ 保護者・生徒のページから消えます。')) return true;
    const r = await ctx.call('admin/tickets/void', { id: b.dataset.id });
    if (r.ok) { tkInfo = { studentId: tkInfo.studentId, ...r }; ctx.say('チケットを取り消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (await leaveClick(ctx, a, b)) return true;
  if (a === 'hub-doc-del') {
    if (!confirm(`「${b.dataset.name}」を消しますか？`)) return true;
    const r = await ctx.call('files/delete', { id: b.dataset.id });
    if (r.ok) { hub = null; hubFor = ''; ctx.say('書類を消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'hub-newlink') {
    if (b.dataset.has && !confirm('専用リンクを作り直しますか？ 今のリンクはすぐに使えなくなります。生徒に新しいリンクを渡してください。')) return true;
    const r = await ctx.call('admin/students/newLink', { id: b.dataset.id, version: Number(b.dataset.version) });
    if (r.ok) { hub = null; hubFor = ''; ctx.say(b.dataset.has ? '専用リンクを作り直しました。新しいリンクを生徒に渡してください' : '専用リンクを作りました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'sp-month') { spMonth = ymAdd(spMonth, Number(b.dataset.n)); return true; }
  if (a === 'hub-note-edit') { noteEdit = !noteEdit; return true; }
  if (a === 'hub-prof-edit') { profEdit = !profEdit; return true; }
  if (a === 'hub-goal-edit') { goalEdit = goalEdit === b.dataset.id ? '' : b.dataset.id || ''; return true; }
  if (a === 'hub-mr-edit') { mrEdit = mrEdit === b.dataset.k ? '' : b.dataset.k || ''; return true; }
  if (a === 'hub-goal-end' || a === 'hub-goal-del') {
    if (a === 'hub-goal-del' && !confirm(`「${b.dataset.name}」を消しますか？ 志望が変わったときは、消さずに「前の志望にする」を押してください。`)) return true;
    const r = await ctx.call(a === 'hub-goal-end' ? 'students/goals/end' : 'students/goals/delete', { id: b.dataset.id });
    if (r.ok) { goalEdit = ''; if (hub) hub.profile = r.profile; ctx.say(a === 'hub-goal-end' ? '前の志望にしました' : '消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'hub-mr-del') {
    if (!confirm('この面談の記録を消しますか？ 元に戻せません。')) return true;
    const r = await ctx.call('meetings/records/delete', { id: b.dataset.id });
    if (r.ok) { mrEdit = ''; if (hub) hub.meetingLog = r.log; ctx.say('消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'wk-move') { const n = Number(b.dataset.n); wkOff = n ? wkOff + n : 0; return true; }
  if (a === 'sp-ask') {
    const ids = String(b.dataset.ids || '').split(',').filter(Boolean); if (!ids.length || !hub) return true;
    if (!confirm(`${ids.length}件の授業の承認を、保護者に${hub.student.notifyVia || 'メール'}でお願いしますか？`)) return true;
    let r = await ctx.call('schedule/lessons/ask', { studentId: hub.student.id, lessonIds: ids });
    if (!r.ok && r.error && r.error.needForce && confirm(r.error.message)) r = await ctx.call('schedule/lessons/ask', { studentId: hub.student.id, lessonIds: ids, force: true });
    if (r.ok) { spKey = ''; ctx.say(`${r.asked}件の承認をお願いしました`, 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'sp-agree') {
    const text = prompt('いつ・どの方法で・だれと合意したか（例: LINE 10/20 お母さんと合意）'); if (!text) return true;
    const r = await ctx.call('schedule/lessons/agreement', { id: b.dataset.id, version: Number(b.dataset.version), agreement: text });
    if (r.ok) { spKey = ''; ctx.say('合意を記録しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'stu-add') { addOpen = 'menu'; return true; }
  if (a === 'stu-add-invite') { addOpen = 'invite'; return true; }
  if (a === 'stu-add-trial') { addOpen = 'trial'; return true; }
  if (a === 'stu-add-close') { addOpen = ''; inviteDraft = null; return true; }
  if (a === 'stu-add-family') { addOpen = ''; location.hash = '#families'; return true; }
  if (a === 'enroll-resend') { const again = b.dataset.again ? 'もう一度' : ''; if (!confirm(`${b.dataset.email || '保護者'} に入塾の案内のメールを${again}送りますか？\n\n前に渡した QR・リンクは使えなくなります。`)) return true; await enrollDone(ctx, await ctx.call('admin/enrollment/resend', { offerId: b.dataset.id }), again ? '案内をもう一度送りました' : '招待を送りました'); return true; }
  if (a === 'enroll-unbook') {
    if (!confirm(`${b.dataset.when} に送る予約を取り消しますか？ メールは届きません。`)) return true;
    const r = await ctx.call('admin/enrollment/unbook', { offerId: b.dataset.id });
    if (!r.ok && ctx.handleAuth(r)) return true;
    hub = null; hubFor = ''; ctx.say(r.ok ? '予約を取り消しました' : r.error.message, r.ok ? 'ok' : 'error'); return true;
  }
  if (a === 'enroll-link') { await enrollDone(ctx, await ctx.call('admin/enrollment/resend', { offerId: b.dataset.id, link: true }), 'QR・リンクを作り直しました'); return true; } // メールは出ない
  if (a === 'trial-undecline') {
    if (!confirm(`${b.dataset.name}さんを入塾前に戻しますか？\n前の入塾の案内は戻りません。入塾するときは、案内を作り直してください。`)) return true;
    const r = await ctx.call('admin/trials/undecline', { studentId: b.dataset.id });
    if (r.ok) { list = null; hub = null; hubFor = ''; ctx.say('入塾前に戻しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'enroll-withdraw') {
    if (!confirm('入塾の案内を取り消しますか？（保護者のリンクと個別受講条件書の案は使えなくなります）')) return true;
    const r = await ctx.call('admin/enrollment/withdraw', { offerId: b.dataset.id });
    if (r.ok) { lastInvite = null; list = null; hub = null; hubFor = ''; ctx.say('案内を取り消しました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a !== 'trial-enroll') return false;
  if (!confirm('この生徒を入塾にしますか？（入塾日は今日。体験の授業は無料のまま残り、調整中の授業は確定できるようになります）')) return true;
  const r = await ctx.call('admin/trials/enroll', { studentId: b.dataset.id });
  if (r.ok) { list = null; hub = null; hubFor = ''; ctx.say('入塾にしました。契約者の画面でメールを入れて招待してください', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
