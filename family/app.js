import { automaticDeadline } from '/assets/v2/notice-view.js?v=20261027-principles';
import { spanMark, spanBar, spanName } from '/assets/v2/event-span.js?v=20261221-schoolev';
import { safeFamilyTarget, targetParts, targetPurpose, familyTarget } from '/assets/v2/family-target.js?v=20261206-referral8';
import { referral, referralBanner, referralRow, referralPage, referralClick, resetReferral } from '/assets/v2/referral.js?v=20261206-referral8';
import { tickets, ticketsBlock, resetTickets } from '/assets/v2/tickets.js?v=20261209-tickets2';
import { openAgreementDocument } from '/assets/v2/agreement-document.js?v=20261130-docicon';
import { enrollPage, enrollTitle, enrollTodo, enrollCovers, enrollSubmit, enrollClick, enrollInput, enrollChange, resetEnroll } from '/family/enroll.js?v=20261218-group';
// 保護者の画面（作り直し v2）。入口は ホーム・予定・学習・お支払い（docs/UX_STRUCTURE.md 4）。子どもが2人以上なら上で切り替える。
// 一覧は白い枠に 1 件 1 行、操作（連絡・承認・振込の連絡・申請）は押すと下から出る画面で（assets/v2/portal-ui.js）。
// ログイン・招待・再設定、アカウント（右上）。切り替える前は「準備中」の案内を出す（health の cutover.live で決める）。
import { call, session, esc, liveState } from '/assets/v2/api.js';
import { sideHead, wireSide } from '/assets/v2/side-nav.js?v=20261128-portalside';
import { moveView } from '/assets/v2/motion.js?v=20261128-onemotion';
import { portalWeekBox, weekDates } from '/assets/v2/week-view.js?v=20270102-closed';
import { gradesView, gradesClickShared, uploadFile, openFile, newTab } from '/assets/v2/grades-view.js?v=20261129-inapp';
import { monthCalendar, shortTestTitle, gridStart, gridEnd, addDays } from '/assets/v2/calendar.js?v=20270102-holiday';
import { EVENT_KIND, endOf, mdw } from '/assets/v2/schedule-view.js?v=20261130-latelabel';
import { contractArchive, contractDocs, termsCard, conditionCard, specialCard, lessonRows, dayRows, meetingSheet, meetingChip, closedBar, nextLessonHero, notOver, lessonSheet, homeworkRows, recordCards, planGroups, planApprovalCard, togglePlanCond, planAckCard, planHistory, inquirySheet, invoiceRows, invoicePage, estimateRows, estimateSheet, feeRows, feeSheet, eventRows, eventSheet, wireSheets, keepSheet, ibox, picon, yen, md, monthLabel, daysText, given } from '/assets/v2/portal-ui.js?v=20270102-closed';

// スタッフのプレビュー（#preview=pv2.…）: 本物のログイン（sw2_family）には触れず、このタブだけで使う。書き込みはサーバーが断る
const PV_KEY = 'sw2_family_preview';
if (location.hash.startsWith('#preview=')) { try { sessionStorage.setItem(PV_KEY, decodeURIComponent(location.hash.slice(9))); } catch {} history.replaceState(null, '', location.pathname + '#home'); }
// 公式 LINE の専用リンク（#line-link=…。友だち追加のときに Stepwise が返事で送る。docs/LINE.md 3 章）: ログインすると、その LINE とこの家族がつながる
const LL_KEY = 'sw2_family_linelink';
const takeLink = () => { if (!location.hash.startsWith('#line-link=')) return false; try { sessionStorage.setItem(LL_KEY, decodeURIComponent(location.hash.slice(11))); } catch {} history.replaceState(null, '', location.pathname + '#account'); return true; };
takeLink(); // 開いたままのタブでリンクを開いたときは hashchange でも受け取る
// つないだ結果は、それだけを主題にした画面で出す（2026-11-29 本人「接続完了したのが分かりづらい…Thanksページみたいなイメージで…まだ手続きが必要なのかと思っちゃった」）
let linkView = null; // 'working' | { ok, name, msg }
// 保護者が送った・届けたことも、それだけの画面で「済んだ」と分かるように（2026-11-29 本人「ここもThanksページっぽい、連絡が完了したって分かりやすいページが必要かも」）
let doneView = null; // { title, lines: [], href, label }
const showDone = v => { doneView = v; try { window.scrollTo(0, 0); } catch {} };
const pendingLink = () => { try { return sessionStorage.getItem(LL_KEY) || ''; } catch { return ''; } };
const previewToken = (() => { try { return sessionStorage.getItem(PV_KEY) || ''; } catch { return ''; } })();
const store = previewToken ? { get: () => previewToken, set: () => {} } : session('sw2_family');
// プレビューでは画面に帯を出さない（本物と同じ見え方を確かめるため。本人 2026-10-09）。見分けはタブの題名だけ。押しても変わらないことはサーバーが保証する
const previewBar = () => { if (previewToken && me && !document.title.startsWith('（プレビュー）')) document.title = `（プレビュー）${document.title}`; return ''; };
const app = document.getElementById('app'), nav = document.getElementById('nav');
let me = null, busy = false, notice = null, sched = null, learning = null, money = null, grades = null, inviteInfo = null;
let cal = null, calData = {}; // 月の予定表と、月ごとに読んだ予定（{ 'YYYY-MM': 応答 }。ホームの週は 'w:日曜の日付'）
let wkOff = 0; // ホームの「今週の授業」の週（0 が今週）
let sheetState = null; // 下から出る画面: { kind: 'lesson', id, pick, note } | { kind: 'meeting', id }（見るだけ） | { kind: 'event' } | { kind: 'invoice', id } | { kind: 'fee', id, note } | { kind: 'inquiry', month, note }
const planCounts = {}; // 承認の画面で変えた回数 { [lineId]: n }
let contracts = null;
let line = null, lineCode = null; // 塾の公式 LINE（cf/v2/line.mjs、docs/LINE.md）: 結びついている LINE と、出した番号
const consentNames = {};
let termsChecked = false; // 規約の「同意します」の印（描き直しても消えないように）
const condChecked = {}; // 個別受講条件書の「同意します」の印（条件の id ごと）
const specialChecked = {}; // 特別単価の「承認します」の印

// ログインしていないときに開いた画面（メール・LINE のリンク。例 #confirm）。ログインや再設定のあと、その画面へ戻す
const NEXT_KEY = 'sw2_family_next';
const PAGES = ['home', 'schedule', 'confirm', 'learning', 'money', 'account', 'events', 'grades', 'enroll', 'plan', 'agree', 'contracts', 'referral'];
const decodeLink = v => {try{return decodeURIComponent(v);}catch{return '';}};
function route() {
  const h = location.hash;
  if (h.startsWith('#invite=')) return { page: 'invite', token: decodeLink(h.slice(8)) };
  if (h.startsWith('#reset=')) return { page: 'reset', token: decodeLink(h.slice(7)) };
  const target=safeFamilyTarget(h.slice(1));
  return { page: h==='#forgot' ? 'forgot' : targetParts(target).path, target };
}
const say = (m, k = '') => { notice = m ? { m, k } : null; };
const noticeHtml = () => notice ? `<p class="notice ${notice.k}" role="${notice.k === 'error' ? 'alert' : 'status'}">${esc(notice.m)}</p>` : '';
const dis = () => busy ? ' disabled' : '';
async function run(task) { if (busy) return; busy = true; render(); try { await task(); } finally { busy = false; render(); } }
// 切り替える前だけ出す案内（health の cutover.live で決める）
const prepText = '<p class="notice small">準備中です。今は <a href="/hogosha/">今までの保護者ページ</a> をお使いください。</p>';
const prep = () => { const s = liveState(render); return s.known && !s.live ? prepText : ''; };

let inviteEmail = ''; // 招待で入れたメール（パスワードの誤りで画面を描き直しても残す）
function newPasswordForm(kind, label, askEmail = false) {
  return `<form class="stack" data-form="${kind}">${askEmail ? `<label>メールアドレス（塾からのお知らせが届きます）<input type="email" name="email" value="${esc(inviteEmail)}" autocomplete="username" maxlength="200" required></label>` : ''}<label>新しいパスワード（12文字以上）<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <label>もう一度<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="128" required></label><button class="primary"${dis()}>${label}</button></form>`;
}
const helpLinks = '<p class="small">リンクが使えないときは、LINE または <a href="mailto:mugilives@gmail.com">mugilives@gmail.com</a> へご連絡ください。</p><p><a href="#home">ログインへ</a> · <a href="#forgot">パスワードを再設定する</a></p>';
function savedTarget(){try{return safeFamilyTarget(sessionStorage.getItem(NEXT_KEY)||'');}catch{return '';}}
let appliedTarget='', openedTarget='';
function applyTarget() {
  const r=route(); if(!me || !r.target || appliedTarget===r.target)return;
  const t=targetParts(r.target);
  if(['schedule','confirm'].includes(t.path)) {
    if(need('sched'))return;
    kid=t.student && kids().some(x=>x.id===t.student) ? t.student : '';
    if(t.month){cal=monthCalendar({today:sched.today,onChange:()=>render()});cal.month=t.month;cal.sel=t.month+'-01';}
  }
  appliedTarget=r.target;
}
function loginPage() {
  const to = route().target || savedTarget();
  return `${prep()}<h1>保護者ページ</h1>${pendingLink() ? '<p>ログインすると、この LINE で塾からのお知らせを受け取れるようになります。</p>' : to ? `<p>${esc(targetPurpose(to))}ためにログインしてください。</p>` : ''}${noticeHtml()}<form class="stack" data-form="login"><label>メールアドレス<input type="email" name="email" autocomplete="username" required></label>
    <label>パスワード<input type="password" name="password" autocomplete="current-password" required></label><button class="primary"${dis()}>${busy ? 'ログインしています…' : 'ログイン'}</button></form><p><a href="#forgot">パスワードを忘れたとき</a></p>`;
}
function invitePage(token) {
  if (!inviteInfo || inviteInfo.token !== token) { inviteInfo = { token, loading: true }; call('family/invite/info', { token }).then(r => { inviteInfo = { token, ...(r.ok ? r : { error: r.error.message }) }; render(); }); }
  if (inviteInfo.loading) return '<p class="muted">確かめています…</p>';
  if (inviteInfo.error) return `<h1>保護者ページの登録</h1><p class="notice error">${esc(inviteInfo.error)}</p>${helpLinks}`;
  return `<h1>保護者ページの登録</h1><p>${esc(inviteInfo.name)}${inviteInfo.needEmail ? '' : `（${esc(inviteInfo.email)}）`}</p>${noticeHtml()}${inviteInfo.needEmail ? '' : `<input type="email" value="${esc(inviteInfo.email)}" autocomplete="username" hidden>`}${newPasswordForm('invite', '登録してはじめる', inviteInfo.needEmail)}`;
}
// ---- 入口（docs/UX_STRUCTURE.md 4）: ホーム・予定・学習・お支払い。スマホでは画面の下。アカウントは右上 ----
const ICON = {
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  learning: '<path d="M4 5.5C4 4.7 4.7 4 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5c0-.8-.7-1.5-1.5-1.5H13v16h5.5c.8 0 1.5-.7 1.5-1.5z"/>',
  money: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  contracts: '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/><path d="M10 13l2 2 3-4"/>',
};
const TABS = [['home', 'ホーム'], ['schedule', '予定'], ['learning', '学習'], ['money', 'お支払い'], ['contracts', '契約']];
const TITLE = { home: 'ホーム', schedule: '予定', confirm: '予定', learning: '学習', money: 'お支払い', account: 'アカウント', enroll: '入塾のお申込み', plan: '受講計画の承認', agree: '同意のお願い', contracts: '契約', referral: 'ご紹介' };
// 前の URL（#events・#grades）も開けるように
const pageOf = p => p === 'events' ? 'schedule' : p === 'grades' ? 'learning' : p;

// 子どもの切り替え（2人以上のとき）。予定は「全員」も選べる。選んだ子どもはこのタブで覚える
const KID_KEY = 'sw2_family_kid';
let kid = (() => { try { return sessionStorage.getItem(KID_KEY) || ''; } catch { return ''; } })();
const kids = () => (sched && sched.students) || [];
const names = () => Object.fromEntries(kids().map(s => [s.id, s.name]));
function kidPicker(allowAll) {
  const ks = kids(); if (ks.length < 2) return '';
  if (!allowAll && !ks.some(s => s.id === kid)) kid = ks[0].id;
  const opts = (allowAll ? [['', '全員']] : []).concat(ks.map(s => [s.id, given(s.name)]));
  return '<div class="tabs2" role="tablist" aria-label="子ども">' + opts.map(([id, label]) => `<a href="javascript:void 0" role="tab" data-action="kid" data-id="${esc(id)}" class="${kid === id ? 'on' : ''}">${esc(label)}</a>`).join('') + '</div>';
}
const forKid = (rows, key = 'studentId') => !kid ? rows : rows.filter(x => x[key] === kid);
const multiKids = () => kids().length > 1;

// 読み込み（ホームは3つをいっしょに）
function need(...what) {
  const want = what.filter(w => !{ sched, learning, money, grades }[w]);
  for (const w of want) {
    if (w === 'sched') { sched = { loading: true }; call('family/schedule', {}, store.get()).then(r => { if (r.ok) sched = r; else if (r.error.code === 'needLogin') { store.set(''); me = null; } else { sched = { students: [], lessons: [], events: [], today: '' }; say(r.error.message, 'error'); } render(); }); }
    if (w === 'learning') { learning = { loading: true }; call('family/learning', {}, store.get()).then(r => { learning = r.ok ? r : { records: [], homework: [], students: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); }
    if (w === 'money') { money = { loading: true }; call('family/money', {}, store.get()).then(r => { money = r.ok ? r : { plans: [], fees: [], invoices: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); }
    if (w === 'grades') { grades = { loading: true }; call('family/grades', {}, store.get()).then(r => { grades = r.ok ? r : { students: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); }
  }
  return what.some(w => { const v = { sched, learning, money, grades }[w]; return !v || v.loading; });
}
const loading = '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
// ホームの週の授業を読む（月の予定表と同じ API に期間を渡す）
// 前後の週も先に読んでおく（2026-11-27 本人「週を動かしたときに一瞬読み取りの時間がある」）。描き直すのは今見ている週が届いたときだけ
function homeWeek() {
  for (const off of [wkOff, wkOff - 1, wkOff + 1]) {
    const days = weekDates(sched.today, off), key = 'w:' + days[0];
    if (!calData[key]) { calData[key] = { loading: true }; call('family/schedule', { from: days[0], to: days[6] }, store.get()).then(r => { calData[key] = r.ok ? r : { error: r.error.message }; if (weekDates(sched.today, wkOff)[0] === days[0]) render(); }); }
  }
  const d = calData['w:' + weekDates(sched.today, wkOff)[0]];
  return { off: wkOff, lessons: d.loading || d.error ? null : d.lessons, meetings: d.meetings || [], closures: d.closures || [], error: d.error };
}
const upcoming = () => sched.lessons.filter(l => notOver(l, sched.today) && ['proposed', 'decided'].includes(l.status));
const secTitle = (t, extra = '') => `<div class="sec-title">${t}${extra}</div>`;

// ホーム: 次の授業（大きく）・やること・近い授業・テスト・新しい記録
function homePage() {
  if (need('sched', 'learning', 'money')) return loading;
  let h = `${prep()}${noticeHtml()}`;
  // 次の授業は、調整中・確認待ちも入れる（印で分かるように。2026-11-27 本人「調整中であっても、次回の授業には一応反映されるように…次回の授業がなしと表記されていたので来ない、という可能性もある」）
  const next = upcoming().slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  // 1 週間の予定を先頭に（2026-11-27 本人「生徒や保護者もこれを先頭に」）。きょうだいがいるときは名前を添える
  h += portalWeekBox(esc, sched.today, homeWeek(), multiKids() ? Object.fromEntries(kids().map(s => [s.id, given(s.name)])) : null, next[0]); // 次の授業は週の下に 1 行（前の大きな枠をまとめた。2026-11-27 本人）
  // 紹介制度のバナー（閉じられる。assets/v2/referral.js）。入塾のお申込みの途中の家族には出さない
  const ref = enrollTodo(ectx()) ? { open: false } : loadReferral();
  h += referralBanner(ref, 'family');
  // やること（押すとその画面へ）。行の下は値（だれ・どの月・締め切り・金額）だけ
  const todo = [], { asks, acks } = planGroups(money.plans);
  const enroll = enrollTodo(ectx()), covers = enrollCovers(ectx()); if (enroll) todo.push(enroll); // 入塾のお申込み（いちばん上）。申込みで規約・条件書にもまとめて同意する
  if (money.terms && money.terms.needs && !covers.terms) todo.push(['#agree', 'file', '#c98a00', '共通規約への同意', '', 1]);
  const needConds = money.conditions ? money.conditions.items.filter(x => x.needs && !covers.students.has(x.studentId)) : [];
  if (needConds.length) todo.push(['#agree', 'file', '#c98a00', '個別受講条件書への同意', needConds.map(x => given(x.studentName) + 'さん').join('・'), needConds.length]);
  const needSpecials = money.specials ? money.specials.items.filter(x => x.status === 'proposed') : [];
  if (needSpecials.length) todo.push(['#agree', 'file', '#c98a00', '特別単価の承認', [...new Set(needSpecials.map(x => `${given(x.studentName)}さん`))].join('・'), needSpecials.length]);
  // 保護者が見るページ: 何の・誰のことかを言う（2026-10-27 本人「受講計画の承認」「授業日時の承認」「入金待ちのお支払い」「お子様の宿題」）。
  // 2行の薄い字にしない・金額は出さない。添える言葉は1行で「入金待ちのお支払い（9月）」のように（同日 本人）
  if (asks.length) todo.push(['#plan', 'plan', '#5b6672', '受講計画の承認', asks.map(([m]) => monthLabel(m)).join('・'), asks.length]);
  const asking = askingLessons(sched.lessons);
  const askBy = asking.map(automaticDeadline).filter(Boolean).sort()[0];
  if (asking.length) todo.push(['#confirm', 'calendar', '#e0a100', '授業日時の承認', askBy ? md(askBy) + 'まで' : '', asking.length]);
  const offered = sched.lessons.filter(l => l.offer && l.offer.status === 'open');
  if (offered.length) todo.push(['#' + familyTarget('schedule', { student: offered[0].studentId, month: offered[0].date.slice(0, 7), kind: 'lesson', refs: offered[0].id + '.' + offered[0].version }), 'calendar', '#e0a100', '日時の変更の案', offered.map(l => md(l.date)).join('・'), offered.length]);
  const due = money.invoices.filter(v => v.status === 'confirmed');
  if (due.length) todo.push(['#money', 'yen', '#c0392b', '入金待ちのお支払い', due.map(v => monthLabel(v.month)).join('・'), due.length]);
  // 宿題は保護者が対応することではないので、ここに置かない（下の「授業記録」と並べる。2026-10-27 本人）。見出しは「対応が必要なこと」（同日 本人「やることっていうのが名前として微妙」）
  h += secTitle('対応が必要なこと');
  h += todo.length ? '<div class="group">' + todo.map(([href, ic, color, label, note, n]) => `<a class="todo-row" href="${href}">${ibox(ic, color, label)}<span class="v"><span class="lbl">${esc(label)}${note ? `（${esc(note)}）` : ''}</span></span><span class="cnt">${n}</span><span class="go">›</span></a>`).join('') + '</div>' : '<p class="muted small">対応が必要なことはありません。</p>';
  const tests = sched.events.filter(e => e.kind === 'test' && e.dateTo >= sched.today).slice(0, 2);
  if (tests.length) h += secTitle('テスト') + eventRows(tests, { names: multiKids() ? names() : {}, today: sched.today });
  // チケット（残りと期限。あるときだけ。assets/v2/tickets.js）
  { const tk = ticketsBlock(esc, tickets(() => call('family/tickets', {}, store.get()), render), { names: multiKids(), given }); if (tk) h += secTitle('チケット') + tk; }
  // 授業記録と宿題（2026-10-27 本人「新しい授業の記録ってのは要らない…宿題は…下の方に移動して、「授業記録」というのと並べて」）
  const hw = learning.homework.filter(w => w.status === 'open');
  h += `<div class="home-links"><a class="todo-row" href="#learning">${ibox('book', '#2f6fd6', '授業記録')}<span class="v"><span class="lbl">授業記録</span></span><span></span><span class="go">›</span></a>`
    + `<a class="todo-row" href="#learning">${ibox('homework', '#7b4fd6', 'お子様の宿題')}<span class="v"><span class="lbl">お子様の宿題</span></span><span class="cnt">${hw.length || ''}</span><span class="go">›</span></a></div>`;
  return h + referralRow(ref);
}
const loadReferral = () => referral(() => call('family/referral', {}, store.get()), render);
// 予定: 月の表（スタッフと同じ動き）。子どもを選べる。日を押すとその日の一覧、授業を押すと下から出る画面で「変更・お休みの連絡」。テスト・行事を知らせるは上の帯の右
// 表の上: 確認待ちは日程の確認へのリンク、調整中は色の印（オレンジ）と件数だけ
const RANK = { proposed: 1, decided: 2, done: 3 };
function needCal(month) {
  if (!calData[month]) { calData[month] = { loading: true }; call('family/schedule', { from: gridStart(month), to: gridEnd(month) }, store.get()).then(r => { calData[month] = r.ok ? r : { lessons: [], events: [], students: [], today: '' }; if (!r.ok) failed(r); render(); }); }
  return calData[month].loading;
}
// 月の表に出す短い名前: 名（同じ名の子がいれば姓名）
const shortName = id => { const s = kids().find(k => k.id === id); if (!s) return ''; const g = given(s.name); return kids().filter(k => given(k.name) === g).length > 1 ? s.name : g; };
function schedulePage() {
  if (need('sched')) return loading;
  if (!cal) cal = monthCalendar({ today: sched.today, onChange: () => render() });
  const t=targetParts(route().target||'');
  // 公式 LINE のリッチメニューの「遅刻の連絡」「お休み・変更」（2026-11-30 本人「遅刻の連絡とかがショートカットできるとかそういうありがたさがほしい」）:
  // いちばん近い、その連絡ができる授業を開く（遅刻は「遅刻の連絡をする」を選んだ状態で）。無ければそう伝える
  if (t.do && openedTarget !== route().target) {
    openedTarget = route().target;
    const can = forKid(sched.lessons).filter(l => (l.choices || []).length && (t.do !== 'late' || l.choices.includes('late')) && Date.parse(l.date + 'T' + l.start + ':00+09:00') > Date.now())
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const l = can[0];
    if (l) { cal.month = l.date.slice(0, 7); cal.sel = l.date; sheetState = { kind: 'lesson', id: l.id, pick: t.do === 'late' ? 'late' : '', note: '' }; }
    else say(t.do === 'late' ? '今、遅刻の連絡ができる授業はありません（前日23時から授業の開始まで）。' : '今、連絡できる授業はありません。');
  }
  let h = `${kidPicker(true)}${cal.bar(esc, `<button class="ibtn" data-action="add-event" aria-label="テスト・行事を知らせる" title="テスト・行事を知らせる">${picon('plus')}</button>`)}${noticeHtml()}`;
  if (needCal(cal.month)) return h + loading;
  if(t.kind==='lesson' && t.refs.length && openedTarget!==route().target) {
    openedTarget=route().target;
    const found=calData[cal.month].lessons.find(l=>l.id===t.refs[0].id);
    if(found){cal.sel=found.date;sheetState={kind:'lesson',id:found.id,pick:'',note:''};}
    else h+='<p class="notice">この授業は変更・取り下げ済みか、この月にありません。</p>';
  }
  const d = calData[cal.month], multi = multiKids() && !kid, nm = names();
  const lessons = forKid(d.lessons).filter(l => l.status !== 'held'), events = forKid(d.events);
  const meetings = (d.meetings || []).filter(m => !kid || !m.studentId || m.studentId === kid); // 面談。子どもを選んでいるときは、その子の面談と、子どもを決めていない家族の面談
  const asking = askingLessons(lessons), adjusting = lessons.filter(l => l.status === 'proposed' && !l.asked && l.date >= d.today);
  // 承認待ち（この月に限らず）。選んで「承認する」
  const askAll = askingLessons(forKid(sched.lessons)), choosable = askAll.filter(l => !hasOpen(l)), picked = choosable.filter(l => askOn.has(l.id));
  if (askAll.length) {
    const months = [...new Set(askAll.map(l => l.date.slice(0, 7)))].sort().map(monthLabel).join('・'), allOn = choosable.length && picked.length === choosable.length;
    h += `<div class="ask-head notice small"><span>承認待ちの授業 ${askAll.length}件（${months}）。承認する授業を選んでください。</span>${choosable.length ? `<button type="button" class="small-btn" data-action="ask-all">${allOn ? '選択を外す' : 'すべて選ぶ'}</button>` : ''}</div>`;
    const pend = [...new Set(askAll.filter(l => l.planPending).map(l => l.date.slice(0, 7)))].sort();
    if (pend.length) h += `<p class="small" style="margin:4px 0">${pend.map(monthLabel).join('・')}の受講計画（科目・回数・料金）の承認もお願いします。<a href="#plan">受講計画を見る ›</a></p>`;
    const extra = askAll.filter(l => l.extraFee);
    if (extra.length) h += `<p class="small" style="margin:4px 0">受講計画の外の授業が${extra.length}回あります（${extra.map(l => esc(md(l.date)) + ' ' + esc(l.subject) + ' 1回 ' + yen(l.extraFee)).join('・')}）。承認すると、この授業料で受講します。</p>`;
  }
  if (adjusting.length) h += `<p style="margin:0 0 6px"><span class="tag warn">調整中 ${adjusting.length}件</span></p>`;
  const cell = date => {
    const ls = lessons.filter(l => l.date === date && l.status in RANK);
    const bars = [...new Set(events.filter(e => e.date <= date && date <= e.dateTo && spanMark(e, date) !== 'mid').map(e => spanMark(e, date) ? spanBar(esc(spanName(e.title)), spanMark(e, date)) : `<span class="bar ${e.kind === 'unavailable' ? 'off' : e.kind}">${esc(e.kind === 'test' && e.title ? shortTestTitle(e.title) : e.title || EVENT_KIND[e.kind])}</span>`))]; // きょうだいで同じ行事は 1 本
    // 授業ごとに時刻と科目（全員を出すときは科目の代わりに名。狭い表で切れないように）。2026-10-27 本人「時間帯もカレンダー上の表記で分かるようにしたい」
    const ms = meetings.filter(m => m.date === date);
    const chips = ls.map(l => { const on = askOn.has(l.id) && l.status === 'proposed'; return [l.start, 0, `<span class="nm t2 r${RANK[l.status]}${on ? ' on' : ''}"><small class="tm">${on ? '✓ ' : ''}${l.start}<span class="te">〜${endOf(l.start, l.minutes)}</span></small><b>${multi ? esc(shortName(l.studentId)) + `<span class="sj"> ${esc(l.subject)}</span>` : esc(l.subject)}</b></span>`]; })
      .concat(ms.map(m => [m.start, 1, meetingChip(m)])).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]).map(x => x[2]);
    return { lines: closedBar(d.closures, date).concat(bars, chips), count: ls.length + ms.length };
  };
  const pick = { on: askOn, can: l => choosable.some(x => x.id === l.id) };
  const day = (date, first) => cal.dayHead(date, first) + dayRows(date, lessons, events, { names: multi ? nm : {}, canDelete: e => e.createdByKind === 'family', pick, meetings, closures: d.closures || [], chosen: date === cal.sel });
  h += cal.html(esc, { cell, day, listAll: true });
  if (picked.length) h += `<div class="ask-go"><button class="primary wide" data-action="ask-send"${dis()}>承認する（${picked.length}件）</button></div>`;
  return h;
}
// 確認待ち（今日以降・始まっていない・連絡を出していない）
// 承認の確認に、受講計画を超える授業と授業料を出す（2026-10-27 本人「受講計画を超える授業ですが承認しますか？って確認を入れればいい」）
const overText = list => { const x = list.filter(l => l && l.extraFee && l.overPlan); return x.length ? `

受講計画を超える授業があります（${x.map(l => md(l.date) + ' ' + l.subject + ' 1回 ' + yen(l.extraFee)).join('・')}）。この授業料で承認しますか？` : ''; };
function askingLessons(lessons) { return lessons.filter(l => l.status === 'proposed' && l.asked && Date.parse(l.date+'T'+l.start+':00+09:00') > Date.now()); }
const hasOpen = l => (l.requests || []).some(r => r.status === 'open');
// 授業日時の承認は予定の画面で（2026-10-27 本人「この画面と予定の画面は統一されるべき…他の予定との兼ね合いも見たいでしょうし。つまり、「授業日程の承認」→「予定」ページへと移る」）。
// #confirm（ホームの「授業日時の承認」・メール・LINE のリンク）は、承認待ちの最初の月の予定を開く
const askOn = new Set(); // 承認する授業（押して選んだもの。チェックが付く）。選ばなかった授業は承認待ちのまま
function confirmToSchedule() {
  if (need('sched')) return loading;
  const first = askingLessons(forKid(sched.lessons)).map(l => l.date).sort()[0];
  if (!cal) cal = monthCalendar({ today: sched.today, onChange: () => render() });
  const t = route().target || '', next = t.replace(/^confirm/, 'schedule') || 'schedule';
  if (first && !targetParts(t).month) { cal.month = first.slice(0, 7); cal.sel = first; }
  history.replaceState(null, '', '#' + next); appliedTarget = next; // 子ども・月の指定はそのまま（予定の画面で同じものを読み直さない）
  return schedulePage();
}
// 学習: 子どもを選んで「記録と宿題」「成績」
function learningPage(sub) {
  if (need('sched')) return loading;
  const tab = sub === 'grades' ? 'grades' : 'records';
  let h = `${kidPicker(false)}<div class="seg" style="margin-top:8px"><a href="#learning" class="${tab === 'records' ? 'on' : ''}">記録と宿題</a><a href="#learning/grades" class="${tab === 'grades' ? 'on' : ''}">成績</a></div>${noticeHtml()}`;
  if (tab === 'records') {
    if (need('learning')) return h + loading;
    const hw = forKid(learning.homework).filter(w => w.status !== 'confirmed');
    h += secTitle(`宿題${hw.length ? ` <span class="count">${hw.length}</span>` : ''}`) + homeworkRows(hw);
    h += secTitle('授業の記録') + recordCards(forKid(learning.records), learning.homework);
    return h;
  }
  if (need('grades')) return h + loading;
  const st = grades.students.find(s => s.id === kid) || grades.students[0];
  return h + (st ? gradesView(st, { who: 'family', dis: dis() }) : '<p class="muted">まだ成績はありません。</p>');
}
function moneySelection() {
  const t=targetParts(route().target||''), match=x=>t.refs.some(r=>r.id===x.id), exact=x=>t.refs.some(r=>r.id===x.id && r.version===(x.version ?? x.no));
  let header='', plans=money.plans, invoices=money.invoices.filter(x=>x.status!=='void'), fees=money.fees, conds=money.conditions?.items||[], specials=money.specials?.items||[];
  if(!t.kind || !t.refs.length)return {header,plans,invoices,fees,conds,specials};
  header=['invoice','fee'].includes(t.kind)?'<p class="notice"><a href="#money">すべての請求・料金を見る ›</a></p>':''; // 承認・同意は専用の画面（#plan・#agree）なので、お支払いへのリンクは出さない
  if(t.kind==='plan') {
    plans=money.plans.filter(match);
    const stale=plans.some(l=>l.status==='proposed'&&!exact(l)) || plans.length!==t.refs.length;
    if(stale)header+='<p class="notice">お知らせ後に内容が変わったか、取り下げられています。古い案からは承認できません。</p>';
    plans=plans.filter(l=>l.status!=='proposed'||exact(l));
    invoices=[];fees=[];
  } else if(t.kind==='invoice') {
    invoices=money.invoices.filter(match);plans=[];fees=[];
    if(!invoices.length)header+='<p>この請求は表示できません。</p>';
  } else if(t.kind==='fee') {
    fees=money.fees.filter(match);plans=[];invoices=[];
    if(fees.length && openedTarget!==route().target){openedTarget=route().target;sheetState={kind:'fee',id:fees[0].id,note:''};}
    if(!fees.length)header+='<p>この料金は表示できません。</p>';
  } else if(t.kind==='condition') {
    const hit=conds.flatMap(x=>x.history||[]).find(match);
    if(!hit || hit.status!=='proposed' || !exact(hit)) {
      header+='<p class="notice">この条件書は同意済み、または更新・取り下げ済みです。</p>';
      conds=[];
    } else conds=conds.filter(x=>x.latest && match(x.latest));
    plans=[];invoices=[];fees=[];specials=[];
  } else if(t.kind==='special') {
    const hit=specials.find(match);
    if(!hit||hit.status!=='proposed'||!exact(hit))header+='<p class="notice">この提案は対応済み、または変更されています。</p>';
    specials=specials.filter(x=>match(x)&&(x.status!=='proposed'||exact(x)));
    plans=[];invoices=[];fees=[];
  }
  return {header,plans,invoices,fees,conds,specials};
}
// 2026-10-27 本人「受講計画書の承認は「お支払い」でするべきことではない」→「その形で作り直して」:
// 保護者が来る用事ごとに画面を分ける。承認（#plan）・同意（#agree）は「やること」とメールのリンクから、その 1 枚へ。
// お支払い（#money）は請求とキャンセル料だけ。契約・同意の控え（#contracts）はメニューの「契約」
const noneLeft = text => `<p class="muted" style="margin-top:16px">${text}</p><p><a href="#home">ホームへ</a></p>`;
// 受講計画書の承認（月ごとに 1 枚。先に共通規約・個別受講条件書への同意が要る）
function planPage() {
  if (need('money')) return loading;
  const multi = new Set(money.plans.map(l => l.studentId)).size > 1;
  const selected = moneySelection(), { asks } = planGroups(selected.plans);
  let h = noticeHtml() + selected.header;
  if (!asks.length) return h + noneLeft('承認をお願いしている受講計画書はありません。');
  const blocked = !!(money.terms && money.terms.needs) || (money.conditions?.items || []).some(x => x.needs);
  if (blocked) h += '<p class="notice">先に<a href="#agree">共通規約・個別受講条件書への同意</a>をお願いします。</p>';
  return h + asks.map(([m, ls]) => planApprovalCard(m, ls, { multi, counts: planCounts, consenterName: consentNames[m] || me.guardianName || '', dis: dis() || (blocked ? ' disabled' : '') })).join('');
}
// 同意のお願い（共通規約・個別受講条件書・特別単価合意書）
function agreePage() {
  if (need('money')) return loading;
  const selected = moneySelection(), covers = enrollCovers(ectx()), needTerms = !!(money.terms && money.terms.needs);
  const needConds = selected.conds.filter(x => x.needs && !covers.students.has(x.studentId)), needSpecials = selected.specials.filter(x => x.status === 'proposed');
  let h = noticeHtml() + selected.header;
  if (covers.terms) h += `<div class="group" style="margin:12px 0"><a class="todo-row" href="#enroll">${ibox('file', '#c0392b', '入塾のお申込み')}<span class="v"><span class="lbl">入塾のお申込み</span></span><span class="go">›</span></a></div>`;
  else if (needTerms) h += termsCard(money.terms, { busy, checked: termsChecked, consenterName: consentNames.terms || me.guardianName || '' });
  h += needConds.map(x => conditionCard(x, { busy, checked: !!condChecked[x.latest.id], consenterName: consentNames[x.latest.id] || me.guardianName || '' })).join('');
  h += needSpecials.map(x => specialCard(x, { busy, checked: !!specialChecked[x.id], consenterName: consentNames[x.id] || me.guardianName || '' })).join('');
  if (!covers.terms && !needTerms && !needConds.length && !needSpecials.length) h += noneLeft('同意をお願いしているものはありません。');
  return h;
}
// お支払い: 授業料の請求とキャンセル料だけ
function moneyPage() {
  if (need('money')) return loading;
  const multi = new Set(money.fees.map(f => f.studentId)).size > 1;
  const selected = moneySelection();
  // 1 件の請求（お知らせのリンク・一覧から）は 1 枚のページで
  const tk = targetParts(route().target || '').kind;
  if (tk === 'invoice' && selected.invoices.length === 1) { const v = selected.invoices[0]; return noticeHtml() + selected.header + invoicePage(v, { multi: multiKids() || new Set(v.items.map(i => i.studentName)).size > 1, busy }); }
  let h = noticeHtml() + selected.header;
  // 確定前の月は「見込み」を確定した請求の上に（点検の 1）。請求のリンクから来たときは出さない
  const est = targetParts(route().target || '').kind ? [] : (money.estimates || []);
  h += secTitle('授業料') + estimateRows(est) + invoiceRows(selected.invoices, { none: est.length ? '' : undefined });
  if (selected.fees.length) h += secTitle('キャンセル料') + feeRows(selected.fees, { multi });
  return h;
}
// 契約（メニュー。2026-10-30 本人）: 今の共通規約・個別受講条件書・特別単価合意書、決まった受講計画書、過去の控え
function contractsPage() {
  if (need('money')) return loading;
  const multi = new Set(money.plans.map(l => l.studentId)).size > 1, { others } = planGroups(money.plans);
  let h = noticeHtml();
  const docs = contractDocs(money);
  if (docs) h += secTitle('規約と条件書') + docs;
  if (others.length) h += secTitle('受講計画書') + planHistory(others, { multi });
  return h + '<p><button data-action="contracts-open">前の版も見る</button></p>' + contractArchive(contracts);
}

// LINE でお知らせを受け取る（段 1。2026-11-29）: 番号を出し、公式 LINE のトーク（かその家族のグループ）に送ってもらって結びつける。塾が始めるまで（LINE_FAMILY_OPEN）は出さない
function lineSection() {
  if (!line) { line = { loading: true }; call('family/line', {}, store.get()).then(r => { line = r.ok ? r : { open: false }; render(); }); }
  if (line.loading) return '';
  // 生徒本人の LINE（塾で保護者の了解をもらってつないだもの）。いつでも止められる
  const kidLine = (line.students || []).length ? '<h2>生徒さん本人の LINE</h2><p class="small">授業のお知らせが、生徒さん本人にも届いています（料金のお知らせは届きません）。</p><div class="choices">' + line.students.map(c => `<div class="choice" style="justify-content:space-between"><span>${esc(c.name)}さん：${esc(c.displayName || '名前なし')}</span><button class="small-btn" data-action="kidline-unlink" data-id="${esc(c.id)}" data-student="${esc(c.studentId)}" data-name="${esc(c.name)}"${dis()}>止める</button></div>`).join('') + '</div>' : '';
  if (!line.open) return kidLine;
  const KIND = { user: 'LINE', group: 'グループ LINE' };
  let h = '<h2>LINE でお知らせを受け取る</h2>';
  if (line.contacts.length) h += '<div class="choices">' + line.contacts.map(c => `<div class="choice" style="justify-content:space-between"><span>${KIND[c.kind] || ''}：${esc(c.displayName || '名前なし')}</span><button class="small-btn" data-action="line-unlink" data-id="${esc(c.id)}"${dis()}>外す</button></div>`).join('') + '</div>';
  if (lineCode) {
    const until = new Date(Date.parse(lineCode.expiresAt) + 9 * 3600e3).toISOString().slice(11, 16);
    h += `<ol class="small"><li>${lineCode.addUrl ? `<a href="${esc(lineCode.addUrl)}" target="_blank" rel="noopener">ステップワイズの公式 LINE を友だち追加する</a>` : '公式 LINE を友だち追加する'}</li><li>トークに、この番号を送る（${until} まで）<p class="serif" style="font-size:28px;letter-spacing:.2em;margin:6px 0">${esc(lineCode.code)}</p></li></ol><p class="small muted">ご家族のグループ LINE で受け取るときは、公式 LINE をそのグループに招いて、番号をグループに送ってください。</p>`;
  } else h += `<p class="small">${line.contacts.length ? 'ほかの LINE やグループでも受け取るとき：' : '授業のお知らせなどを LINE でお送りします。'}</p><p><button data-action="line-code"${dis()}>番号を出す</button></p>`;
  return h + kidLine;
}

function accountPage() {
  if (previewToken) return `<p class="muted">プレビューでは使えません。</p>`;
  need('sched');
  return `<p>${esc(me.name)}（${esc(me.email)}）</p>${noticeHtml()}${kids().length ? `<h2>生徒さん本人からのお休みの連絡</h2><div class="choices">${kids().map(k => `<label class="choice"><input type="checkbox" data-contact="${esc(k.id)}"${k.studentContact ? ' checked' : ''}${dis()}><span>${esc(k.name)}さん本人から受け付ける</span></label>`).join('')}</div>` : ''}${lineSection()}<h2>パスワードを変える</h2><form class="stack" data-form="password"><input type="email" value="${esc(me.email)}" autocomplete="username" hidden>
    <label>今のパスワード<input type="password" name="current" autocomplete="current-password" required></label><label>新しいパスワード（12文字以上）<input type="password" name="next" autocomplete="new-password" minlength="12" required></label>
    <label>もう一度<input type="password" name="confirm" autocomplete="new-password" minlength="12" required></label><button class="primary"${dis()}>変える</button></form><h2>ログアウト</h2><p><button data-action="logout"${dis()}>この端末からログアウト</button></p>`;
}
const findLesson = id => { for (const src of [sched].concat(Object.values(calData))) { const l = src && src.lessons && src.lessons.find(x => x.id === id); if (l) return l; } return null; };
const findMeeting = id => { for (const src of [sched].concat(Object.values(calData))) { const m = src && src.meetings && src.meetings.find(x => x.id === id); if (m) return m; } return null; };
// 下から出る画面
function sheetHtml() {
  const s = sheetState; if (!s || !me) return '';
  if (s.kind === 'lesson') { const l = findLesson(s.id); return l ? lessonSheet(l, s, { names: multiKids() ? names() : {}, canAgree: !previewToken, busy }) : ''; }
  if (s.kind === 'meeting') { const m = findMeeting(s.id); return m ? meetingSheet(m, { names: multiKids() ? names() : {} }) : ''; }
  if (s.kind === 'event') return eventSheet(kid ? kids().filter(x => x.id === kid) : kids());
  if (s.kind === 'estimate') { const e = money && (money.estimates || []).find(x => x.month === s.month); return e ? estimateSheet(e, { multi: e.students.length > 1 || multiKids() }) : ''; }
  if (s.kind === 'fee') { const f = money && money.fees && money.fees.find(x => x.id === s.id); return f ? feeSheet(f, { busy, note: s.note }) : ''; }
  if (s.kind === 'inquiry') return inquirySheet(s.month, s.note, busy);
  return '';
}
// 上の帯に画面の名前（スマホでは「ステップワイズ」の代わりに）
function renderBar(page) {
  const bar = document.querySelector('.top .in'); if (!bar) return;
  bar.querySelectorAll('.bar-title').forEach(x => x.remove());
  const title = me ? (page === 'enroll' ? enrollTitle() : TITLE[page]) : ''; // 入塾のお申込み / 契約の更新
  if (title) bar.firstElementChild.insertAdjacentHTML('afterend', `<div class="bar-title"><strong>${esc(title)}</strong></div>`);
  document.body.classList.toggle('has-bar', !!title);
  document.body.classList.toggle('page-home', page === 'home'); // PC ではホームの名前を出さない
}
function render() {
  applyTarget();
  // メールのリンク（#money?kind=plan など）は、用事の画面で開く
  const r = route(), kind0 = targetParts(r.target || '').kind, page0 = pageOf(r.page.split('/')[0]), sub = r.page.split('/')[1];
  const page = page0 === 'money' && kind0 === 'plan' ? 'plan' : page0 === 'money' && ['condition', 'special'].includes(kind0) ? 'agree' : page0;
  const tabs = me && page !== 'enroll' && !linkView && !doneView; // 入塾のお申込みの間・LINE をつないだ結果の画面は、それだけ
  // PC では左のメニュー（2026-11-27 本人「保護者と生徒の画面も左のメニューにして」）。いちばん上に名前と畳むボタン、アカウントはいちばん下（PC だけ。スマホは右上）
  const acctOn = page === 'account';
  nav.innerHTML = tabs ? sideHead('保護者ページ') + TABS.map(([k, l]) => `<a href="#${k}" class="${page === k ? 'on' : ''}"${page === k ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg><span>${l}</span></a>`).join('')
    + `<a href="#account" class="side-acct${acctOn ? ' on' : ''}"${acctOn ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.2-6 8-6s7 2 8 6"/></svg><span>アカウント</span></a>` : '';
  document.body.classList.toggle('has-tabs', tabs);
  const acct = document.getElementById('acct'); if (acct) acct.hidden = !me;
  if (!me && r.page !== 'home' && PAGES.includes(r.page.split('/')[0])) { try { sessionStorage.setItem(NEXT_KEY, r.target || r.page); } catch {} } // ログインのあとで戻る
  let h;
  if (r.page === 'invite') h = invitePage(r.token);
  else if (r.page === 'reset') h = `<h1>新しいパスワード</h1>${noticeHtml()}${newPasswordForm('reset', 'パスワードを変える')}${helpLinks}`;
  else if (!me) h = r.page === 'forgot' ? `<h1>パスワードの再設定</h1>${noticeHtml()}<form class="stack" data-form="forgot"><label>メールアドレス<input type="email" name="email" required></label><button class="primary"${dis()}>再設定のメールを送る</button></form><p><a href="#">ログインに戻る</a></p>` : loginPage();
  else if (linkView) h = linkDonePage();
  else if (doneView) h = donePage(doneView);
  else h = page === 'schedule' ? schedulePage() : page === 'confirm' ? confirmToSchedule() : page === 'learning' ? learningPage(sub || (r.page === 'grades' ? 'grades' : '')) : page === 'money' ? moneyPage() : page === 'plan' ? planPage() : page === 'agree' ? agreePage() : page === 'contracts' ? contractsPage() : page === 'account' ? accountPage() : page === 'enroll' ? enrollPage(ectx()) : page === 'referral' ? noticeHtml() + referralPage(esc, loadReferral(), 'family') : homePage();
  app.className = !me || linkView || doneView ? 'narrow' : '';
  renderBar(me && !linkView && !doneView ? page : '');
  keepSheet(app, () => { app.innerHTML = previewBar() + h + sheetHtml(); });
  if (me && page === 'schedule' && cal) cal.afterRender(render);
  const box = app.querySelector('.bsheet');
  if (box && notice && notice.k === 'error') box.querySelector('.bsheet-body').insertAdjacentHTML('afterbegin', noticeHtml()); // 下から出る画面の中でも見えるように
}
function signedIn(r) {
  store.set(r.auth); me = r.me; resetEnroll(); resetReferral(); resetTickets(); sched = null; calData = {}; cal = null; learning = null; money = null; contracts = null; line = lineCode = null; for (const k of Object.keys(consentNames)) delete consentNames[k]; grades = null; say('');
  // 規約のページ（/terms/…。ログインしている人だけが開ける。cf/site/terms-gate.mjs）から来たときは、その規約へ戻す
  let doc = ''; try { doc = sessionStorage.getItem('sw_terms_next') || ''; sessionStorage.removeItem('sw_terms_next'); } catch {}
  if (/^\/terms\/[\w./-]*$/.test(doc) && !doc.includes('..') && !pendingLink()) { location.href = doc; return; }
  let next = ''; try { next = sessionStorage.getItem(NEXT_KEY) || ''; sessionStorage.removeItem(NEXT_KEY); } catch {}
  location.hash = '#' + (pendingLink() ? 'account' : safeFamilyTarget(r.returnTo) || safeFamilyTarget(next) || 'home');
  if (pendingLink()) setTimeout(claimLine, 0);
}
// 専用リンクで開いたとき: ログインしていれば、その LINE とこの家族をつなぐ（1 回だけ）
async function claimLine() {
  const t = pendingLink(); if (!t || !me || previewToken) return;
  try { sessionStorage.removeItem(LL_KEY); } catch {}
  linkView = 'working'; render();
  const r = await call('family/line/claim', { token: t }, store.get());
  line = null;
  linkView = r.ok ? { ok: true, name: r.displayName || '' } : { ok: false, msg: r.error.message };
  render();
}
const MARK = { ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', ng: '<path d="M12 7v6"/><path d="M12 16.5v.5"/>' };
const lessonsAgreed = n => ({ title: `${n}件の授業を承認しました`, lines: ['予約になりました。ありがとうございます。前日23時まではお休みにできます。'], href: '#schedule', label: '予定を見る' });
const changeDone = r => { const k = r.request ? r.request.kind : 'move';
  return { href: '#schedule', label: '予定を見る', ...{
    move: { title: '日時の変更をお願いしました', lines: ['塾から代わりの日時をお知らせします。'] },
    rest: { title: 'お休みにしました', lines: ['塾にも伝わりました。'] },
    late: { title: '遅刻の連絡を受け付けました', lines: r.late ? [`${r.late.start}〜${r.late.end} の授業になります。`, r.fee ? `遅れる${r.late.minutes}分の取消料 ${yen(r.fee.amount)} は、次の請求に入ります。` : '塾にも伝わりました。'] : ['塾にも伝わりました。'] },
    cancel: { title: 'キャンセルの連絡を受け付けました', lines: [r.fee ? `キャンセル料 ${yen(r.fee.amount)} は、次の請求に入ります。` : '塾にも伝わりました。'] },
  }[k] }; };
function donePage(v) {
  const tail = v.more ? `<p>${esc(v.more)}</p><p><a class="btn primary wide" href="${esc(v.href)}">${esc(v.label)}</a></p>` : `<p class="muted">この画面は閉じて大丈夫です。</p><p><a href="${esc(v.href)}">${esc(v.label)}</a></p>`;
  return `<div class="ll-done" role="status"><div class="ll-mark ok"><svg viewBox="0 0 24 24" aria-hidden="true">${MARK.ok}</svg></div><h1>${esc(v.title)}</h1>${v.lines.map(t => `<p>${esc(t)}</p>`).join('')}${tail}</div>`;
}
// 同意・承認のあと：まだお願いが残っていれば「続けて」へ、なければホームへ（読み直して決める）
async function nextAfterConsent() {
  const r = await call('family/money', {}, store.get()); money = r.ok ? r : null;
  if (!money) return { href: '#home', label: 'ホームへ' };
  if ((money.terms && money.terms.needs) || (money.conditions?.items || []).some(x => x.needs) || (money.specials?.items || []).some(x => x.status === 'proposed')) return { href: '#agree', label: '続けて同意のお願いを見る', more: 'ほかにも同意をお願いしているものがあります。' };
  if (planGroups(money.plans).asks.length) return { href: '#plan', label: '続けて受講計画書を見る', more: '受講計画書の承認もお願いしています。' };
  return { href: '#home', label: 'ホームへ' };
}
function linkDonePage() {
  if (linkView === 'working') return '<div class="ll-done"><p class="muted">LINE とつないでいます…</p></div>';
  const v = linkView, mark = k => `<div class="ll-mark ${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${MARK[k]}</svg></div>`;
  return v.ok
    ? `<div class="ll-done" role="status">${mark('ok')}<h1>LINE とつながりました</h1><p>塾からのお知らせが、LINE${v.name ? '「' + esc(v.name) + '」' : ''}に届くようになりました。手続きはこれで終わりです。</p><p class="muted">この画面は閉じて大丈夫です。</p><p><a href="#home">保護者ページを見る</a></p></div>`
    : `<div class="ll-done" role="alert">${mark('ng')}<h1>LINE とつなげませんでした</h1><p>${esc(v.msg)}</p><p><a href="#home">保護者ページを見る</a></p></div>`;
}
const closeSheet = () => { sheetState = null; };
// 下から出る画面の入力は、描き直す前に読んでおく（描き直すと入力欄が作り直される）
function captureSheetInputs() {
  const s = sheetState; if (!s) return;
  const el = document.getElementById(s.kind === 'lesson' ? 'change-note' : s.kind === 'fee' ? 'relief-note' : s.kind === 'inquiry' ? 'inquiry-note' : '');
  if (el) s.note = el.value;
}
// 失敗したとき: ログインが切れていればログイン画面へ。それ以外は文を出す
// 入塾のお申込み（family/enroll.js）に渡す道具
function ectx() {
  return { esc, call: (route, body) => call(route, body, store.get()), render, run, say, dis, noticeHtml, failed: r => { failed(r); },
    applied: name => { me = { ...me, guardianName: name }; money = null; sched = null; contracts = null; } };
}
function failed(r) { if (r.error.code === 'needLogin' && me) { store.set(''); me = null; } say(r.error.message, 'error'); }

app.addEventListener('submit', ev => {
  ev.preventDefault();
  const el = ev.target, kind = el.dataset.form, v = Object.fromEntries(new FormData(el).entries());
  if (enrollSubmit(ectx(), kind)) return;
  if (kind === 'invite') inviteEmail = v.email || '';
  if ((kind === 'invite' || kind === 'reset') && v.password !== v.confirm) { say('2つのパスワードが一致しません', 'error'); return render(); }
  if (kind === 'password' && v.next !== v.confirm) { say('2つのパスワードが一致しません', 'error'); return render(); }
  run(async () => {
    let r;
    if (kind === 'login') { r = await call('family/login', v); if (r.ok) return signedIn(r); }
    else if (kind === 'forgot') { r = await call('family/reset/request', {...v,returnTo:savedTarget()}); if (r.ok) return say(r.message, 'ok'); }
    else if (kind === 'invite') { r = await call('family/invite/accept', { token: route().token, password: v.password, email: v.email || '' }); if (r.ok) return signedIn(r); }
    else if (kind === 'reset') { r = await call('family/reset/confirm', { token: route().token, password: v.password }); if (r.ok) return signedIn(r); }
    else if (kind === 'password') { r = await call('family/password', { current: v.current, next: v.next }, store.get()); if (r.ok) { el.reset(); return say('パスワードを変えました', 'ok'); } }
    else if (kind === 'gr-upload') {
      const file = el.querySelector('input[type=file]').files[0]; if (!file) return;
      r = await uploadFile(file, v.note || '', meta => call('family/grades/upload', { ...meta, studentId: v.studentId }, store.get()));
      if (r.ok) { grades = null; showDone({ title: '成績票を送りました', lines: ['塾に届きました。ありがとうございます。'], href: '#learning/grades', label: '成績を見る' }); return; }
      if (r.error && !r.error.code) r.error.code = 'client';
    } else if (kind === 'plan-approve') {
      // 月の計画をまとめて承認する（行ごとの回数は画面で選んだ値）。1 回の呼び出しで全部確かめてから書き、控えは 1 通（2026-12-01）
      const refs=JSON.parse(el.dataset.refs || '[]');
      const lines=refs.map(ref=>money.plans.find(l=>l.id===ref.id && l.version===ref.version)).filter(Boolean);
      if(lines.length!==refs.length){money=null;return say('表示後に内容が変わりました。もう一度ご確認ください','error');}
      if (!lines?.length) return;
      const zero = lines.filter(l => (planCounts[l.id] === undefined ? l.count : planCounts[l.id]) === 0);
      if (zero.length && !confirm(`${zero.map(l => l.subject).join('・')}を0回にします（この月はその授業を受けません）。よろしいですか？`)) return;
      const items = lines.map(l => ({ id: l.id, version: l.version, approvedCount: planCounts[l.id] === undefined ? l.count : planCounts[l.id] }));
      r = await call('family/plans/decideMany', { items, consenterName: v.consenterName }, store.get());
      money = null;
      if (r.ok) { lines.forEach(l => delete planCounts[l.id]); showDone({ title: `${monthLabel(el.dataset.month)}の受講計画書を承認しました`, lines: ['ありがとうございます。'], ...await nextAfterConsent() }); return; }
    } else if (kind === 'event') { r = await call('family/events/add', v, store.get()); if (r.ok) { sched = null; calData = {}; closeSheet(); showDone({ title: 'テスト・行事を知らせました', lines: ['塾に伝わりました。'], href: '#schedule', label: '予定を見る' }); return; } }
    if (!r) return;
    failed(r);
  });
});
app.addEventListener('input', ev => { if (enrollInput(ev)) return; if (ev.target.dataset?.consenter) consentNames[ev.target.dataset.consenter] = ev.target.value; });
app.addEventListener('change', ev => { if (enrollChange(ev)) return; if (ev.target.dataset && ev.target.dataset.contact) { const id = ev.target.dataset.contact, allow = ev.target.checked; run(async () => { const r = await call('family/students/contact', { studentId: id, allow }, store.get()); if (!r.ok) return failed(r); const k = kids().find(x => x.id === id); if (k) k.studentContact = allow; say(allow ? '生徒さん本人からも受け付けます' : '保護者からの連絡だけにしました', 'ok'); }); return; } if (ev.target.id === 'terms-agree') { termsChecked = ev.target.checked; return; } if (ev.target.dataset && ev.target.dataset.condAgree) { condChecked[ev.target.dataset.condAgree] = ev.target.checked; return; } if (ev.target.dataset && ev.target.dataset.specialAgree) { specialChecked[ev.target.dataset.specialAgree] = ev.target.checked; return; } const id = ev.target.dataset && ev.target.dataset.planCount; if (id) { planCounts[id] = Number(ev.target.value); render(); } });
app.addEventListener('click', ev => {
  const b = ev.target.closest('[data-action]'); if (!b) return;
  const a = b.dataset.action;
  if (cal) { const c = cal.click(a, b); if (c === 'ignore') return; if (c) return render(); } // 'ignore': 取っ手・スワイプの直後の押し（描き直さない）
  if (gradesClickShared(a, b)) return render();
  if (enrollClick(ectx(), a, b)) { ev.preventDefault(); return; }
  if (referralClick(a, b, render, say)) return;
  if (a === 'kid') { kid = b.dataset.id; try { sessionStorage.setItem(KID_KEY, kid); } catch {} ev.preventDefault(); return render(); }
  if (a === 'lesson') { sheetState = { kind: 'lesson', id: b.dataset.id, pick: '', note: '' }; return render(); }
  if (a === 'meeting') { sheetState = { kind: 'meeting', id: b.dataset.id }; return render(); }
  if (a === 'pwk-move') { const n = Number(b.dataset.n); wkOff = n ? wkOff + n : 0; return render(); }
  if (a === 'ask-pick') { const id = b.dataset.id; if (askOn.has(id)) askOn.delete(id); else askOn.add(id); return render(); }
  if (a === 'ask-all') {
    const ls = askingLessons(forKid(sched.lessons)).filter(l => !hasOpen(l)), all = ls.every(l => askOn.has(l.id));
    ls.forEach(l => all ? askOn.delete(l.id) : askOn.add(l.id));
    if (!all && ls.length && cal && !ls.some(l => l.date.slice(0, 7) === cal.month)) { cal.month = ls[0].date.slice(0, 7); cal.sel = ls[0].date; } // 選んだ授業の月を出す
    return render();
  }
  if (a === 'pick') { captureSheetInputs(); sheetState.pick = b.dataset.c; return render(); }
  if (a === 'late-min') { captureSheetInputs(); sheetState.lateMin = Number(b.dataset.m); return render(); }
  if (a === 'move-decline') { captureSheetInputs(); sheetState.pick = 'decline-offer'; sheetState.note = ''; return render(); }
  // 間違えて「ほかの日時を希望する」を押したら、承認のボタンに戻れる（2026-11-30 本人「承諾するボタンにアクセスできなくなる」）
  if (a === 'move-decline-back') { sheetState.pick = ''; sheetState.note = ''; return render(); }
  if (a === 'close-sheet') { closeSheet(); return render(); }
  if (a === 'add-event') { sheetState = { kind: 'event' }; return render(); }
  if (a === 'invoice') { const v = money && money.invoices.find(x => x.id === b.dataset.id); if (v) location.hash = '#' + familyTarget('money', { kind: 'invoice', refs: v.id + '.' + v.version }); return; } // 1 枚のページへ
  if (a === 'estimate') { sheetState = { kind: 'estimate', month: b.dataset.month }; return render(); }
  if (a === 'fee') { sheetState = { kind: 'fee', id: b.dataset.id, note: '' }; return render(); }
  if (a === 'plan-cond') { const id = b.dataset.id, open = togglePlanCond(id); app.querySelectorAll('[data-cond-row]').forEach(el => { if (el.dataset.condRow === id) el.classList.toggle('open', open); }); b.setAttribute('aria-expanded', String(open)); return; } // 受講計画書の承認：授業の条件を開く・閉じる（描き直さず、伸びて開く）
  if (a === 'plan-inquiry') { sheetState = { kind: 'inquiry', month: b.dataset.month, refs:JSON.parse(b.dataset.refs||'[]'), note: '' }; return render(); }
  if (a === 'agreement-doc') { openAgreementDocument(() => call('family/plans/document', { refs: JSON.parse(b.dataset.refs) }, store.get()), message => { say(message, 'error'); render(); }); return; }
  if (a === 'gr-open') { const win = newTab(); run(async () => { const r = await openFile(() => call('files/link', { id: b.dataset.id }, store.get()), win); if (!r.ok) say(r.error.message, 'error'); }); return; }
  captureSheetInputs();
  run(async () => {
    let r;
    if (a === 'ask-send') {
      const all = askingLessons(forKid(sched.lessons)).filter(l => !hasOpen(l)), ok = all.filter(l => askOn.has(l.id)), off = all.filter(l => !askOn.has(l.id));
      if (!ok.length) return;
      if (!confirm(`${ok.length}件をこの日時で承認します（予約になります。前日23時まではお休みにできます）。` + (off.length ? `
選ばなかった${off.length}件は、承認待ちのまま残ります。` : '') + overText(ok))) return;
      r = await call('family/lessons/agree', { lessons: ok.map(l => ({ id: l.id, version: l.version })) }, store.get());
      if (r.ok) { askOn.clear(); closeSheet(); sched = null; calData = {}; showDone(lessonsAgreed(r.decided)); return; }
    } else if (a === 'agree' || a === 'agree-all') {
      // 画面で見ている確認待ち（id と版）をそのまま送る。見ていたものと違えば、サーバーは何も確定しない
      const list = a === 'agree' ? [{id:b.dataset.id,version:Number(b.dataset.version)}] : JSON.parse(b.dataset.refs || '[]');
      if (!list.length) return;
      if (!confirm(`${list.length === 1 ? 'この授業' : list.length + '件の授業'}をこの日時で承認しますか？（予約になります。前日23時まではお休みにできます）` + overText(list.map(x => ((sched && sched.lessons) || []).find(l => l.id === x.id))))) return;
      r = await call('family/lessons/agree', { lessons: list.map(l => ({ id: l.id, version: l.version })) }, store.get());
      if (r.ok) { closeSheet(); sched = null; calData = {}; showDone(lessonsAgreed(r.decided)); return; }
    } else if (a === 'move-accept' || a === 'move-decline-send') {
      // 塾からの日時の案への返事（2026-11-30 本人 案 1）。承認すると授業が案の日時に動く
      const l = sheetState && findLesson(sheetState.id), o = l && l.offer; if (!o) return;
      const when = `${mdw(o.date)} ${o.start}〜${endOf(o.start, o.minutes)}`;
      if (a === 'move-accept' && !confirm(`${when} に変更します。よろしいですか？`)) return;
      const note = a === 'move-decline-send' ? (sheetState.note || '').trim() : '';
      if (a === 'move-decline-send' && !note) return say('ご都合のよい日時などを書いてください', 'error');
      r = await call('family/lessons/answerMove', { offerId: o.id, accept: a === 'move-accept', note }, store.get());
      if (r.ok) { closeSheet(); sched = null; calData = {}; showDone(a === 'move-accept'
        ? { title: '日時の変更を承認しました', lines: [`${when} の授業になりました。`, 'ありがとうございます。'], href: '#schedule', label: '予定を見る' }
        : { title: 'お返事を塾に伝えました', lines: ['塾から別の日時をお知らせします。', 'それまでは今の予定のままです。'], href: '#schedule', label: '予定を見る' }); return; }
    } else if (a === 'send-change') {
      const s = sheetState; if (!s || s.kind !== 'lesson' || !s.pick) return;
      if (s.pick === 'late' && !s.lateMin) return say('遅れる分数を選んでください', 'error');
      r = await call('family/lessons/request', { lessonId: s.id, kind: s.pick, note: (s.note || '').trim(), ...(s.pick === 'late' ? { lateMinutes: s.lateMin } : {}) }, store.get());
      if (r.ok) { closeSheet(); sched = null; calData = {}; showDone(changeDone(r)); return; }
    } else if (a === 'withdraw') { if (!confirm('この連絡を取り下げますか？')) return; r = await call('family/lessons/withdraw', { requestId: b.dataset.id }, store.get()); if (r.ok) { closeSheet(); sched = null; calData = {}; showDone({ title: '連絡を取り下げました', lines: ['この授業は、もとの予定のままです。'], href: '#schedule', label: '予定を見る' }); return; } }
    else if (a === 'hw-done' || a === 'hw-undo') { r = await call('family/homework/report', { id: b.dataset.id, undo: a === 'hw-undo' }, store.get()); if (r.ok) { learning = null; return say(a === 'hw-done' ? 'できたと先生に知らせました' : '取り消しました', 'ok'); } }
    else if (a === 'plan-ack-month') {
      const lines=JSON.parse(b.dataset.refs||'[]'); let completed=0;
      for (const l of (lines || [])) { r = await call('family/plans/ack', { id: l.id, version: l.version, ack: 'confirmed' }, store.get()); if (!r.ok) break; completed++; }
      money = null; if (r && r.ok) { showDone({ title: '受講計画書を確認しました', lines: ['ありがとうございます。'], href: '#home', label: 'ホームへ' }); return; }
      if(completed)return say(completed+'件は確認できました。残りは再確認してください：'+r.error.message,'error');
    } else if (a === 'send-inquiry') {
      const s = sheetState; const note = (s.note || '').trim(); if (!note) return say('内容を書いてください', 'error');
      const lines=s.refs||[]; let completed=0;
      for (const l of (lines || [])) { r = await call('family/plans/ack', { id: l.id, version: l.version, ack: 'inquiry', note }, store.get()); if (!r.ok) break; completed++; }
      money = null; if (r && r.ok) { closeSheet(); showDone({ title: 'お問い合わせを送りました', lines: ['塾からお返事します。'], href: '#home', label: 'ホームへ' }); return; }
      if(completed){closeSheet();return say(completed+'件は伝えました。残りは再確認してください：'+r.error.message,'error');}
    } else if (a === 'contracts-open') {
      contracts = { loading: true }; render();
      const result = await call('family/contracts', {}, store.get());
      contracts = result.ok ? result : { error: result.error.message };
    } else if (a === 'special-agree') { const id = b.dataset.id; if (!specialChecked[id]) return say('内容を確かめて「承認します」に印を付けてください', 'error'); if (!(consentNames[id] || me.guardianName || '').trim()) return say('承認する保護者の氏名を入れてください', 'error'); r = await call('family/specials/agree', { id, agree: true, consenterName: consentNames[id] || me.guardianName }, store.get()); if (r.ok) { money = contracts = null; delete specialChecked[id]; showDone({ title: '特別単価を承認いただきました', lines: ['ありがとうございます。控えは「契約」からいつでも開けます。'], ...await nextAfterConsent() }); return; }
    } else if (a === 'cond-agree') { const id = b.dataset.id; if (!condChecked[id]) return say('内容を確かめて「同意します」に印を付けてください', 'error'); if (!(consentNames[id] || me.guardianName || '').trim()) return say('同意する保護者の氏名を入れてください', 'error'); r = await call('family/conditions/agree', { id, agree: true, consenterName: consentNames[id] || me.guardianName }, store.get()); if (r.ok) { money = contracts = null; delete condChecked[id]; showDone({ title: '個別受講条件書に同意いただきました', lines: ['ありがとうございます。控えは「契約」からいつでも開けます。'], ...await nextAfterConsent() }); return; }
    } else if (a === 'terms-accept') { if (!termsChecked) return say('全文を読んで「同意します」に印を付けてください', 'error'); if (!(consentNames.terms || me.guardianName || '').trim()) return say('同意する保護者の氏名を入れてください', 'error'); r = await call('family/terms/accept', { version: b.dataset.version, agree: true, consenterName: consentNames.terms || me.guardianName }, store.get()); if (r.ok) { money = contracts = null; termsChecked = false; showDone({ title: '共通規約に同意いただきました', lines: ['ありがとうございます。控えは「契約」からいつでも開けます。'], ...await nextAfterConsent() }); return; } }
    else if (a === 'inv-report') { if (!confirm('振り込んだことを塾に知らせますか？')) return; r = await call('family/invoices/report', { id: b.dataset.id, version: Number(b.dataset.version) }, store.get()); if (r.ok) { closeSheet(); money = null; openedTarget = ''; showDone({ title: '振込のご連絡を受け付けました', lines: ['ありがとうございます。塾で入金を確認できたら、お知らせします。領収書もそのときから開けます。'], href: '#money', label: 'お支払いを見る' }); return; } }
    else if (a === 'send-relief') { const s = sheetState; const reason = (s.note || '').trim(); if (!reason) return say('事情を書いてください', 'error'); r = await call('family/fees/relief', { id: b.dataset.id, version: Number(b.dataset.version), reason }, store.get()); if (r.ok) { closeSheet(); money = null; showDone({ title: '申請を受け付けました', lines: ['塾で確認して、お返事をこのページ（お支払い）でお知らせします。'], href: '#money', label: 'お支払いを見る' }); return; } }
    else if (a === 'del-event') { r = await call('family/events/delete', { id: b.dataset.id }, store.get()); if (r.ok) { sched = null; calData = {}; return say('消しました', 'ok'); } }
    else if (a === 'line-code') { r = await call('family/line/code', {}, store.get()); if (r.ok) { lineCode = r; return render(); } }
    else if (a === 'kidline-unlink') { if (!confirm(`${b.dataset.name}さん本人への LINE のお知らせを止めますか？`)) return; r = await call('family/line/student/unlink', { id: b.dataset.id, studentId: b.dataset.student }, store.get()); if (r.ok) { line = null; return say('生徒さん本人への LINE のお知らせを止めました', 'ok'); } }
    else if (a === 'line-unlink') { if (!confirm('この LINE でのお知らせをやめますか？')) return; r = await call('family/line/unlink', { id: b.dataset.id }, store.get()); if (r.ok) { line = null; lineCode = null; return say('LINE でのお知らせをやめました', 'ok'); } }
    else if (a === 'logout') { await call('family/logout', {}, store.get()); store.set(''); me = null; money = contracts = null; line = lineCode = null; for (const k of Object.keys(consentNames)) delete consentNames[k]; resetEnroll(); resetReferral(); location.hash = ''; return say('ログアウトしました', 'ok'); }
    if (r) failed(r);
  });
});
wireSheets(app);
// 画面の移り変わり: ふわっと入れ替える（対応しているブラウザだけ。「視差効果を減らす」では付けない）
// 画面に戻ってきたとき: ホームなら描き直す（開いたまま授業が終わったとき、次の授業に移すため）。入力中・下から出る画面を開いているときはそのまま
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' || !sched || sched.error || route().page !== 'home' || document.querySelector('.bsheet, .panel.open') || app.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return; render(); });
app.addEventListener('click', ev => { const a = ev.target.closest && ev.target.closest('.ll-done a'); if (a && a.getAttribute('href') === location.hash) { ev.preventDefault(); doneView = null; if (linkView !== 'working') linkView = null; render(); } });
window.addEventListener('hashchange', () => {
  if (takeLink()) { say(''); closeSheet(); render(); if (me) claimLine(); return; }
  if (linkView && linkView !== 'working') linkView = null; // ほかの画面へ移ったら結果の画面を閉じる
  doneView = null;
  if(route().page==='money' || targetParts(route().target||'').refs.length){ money=null; contracts=null; }
  say(''); closeSheet(); appliedTarget='';openedTarget='';
  moveView(app, 'tab', render); // 入れ替え（assets/v2/motion.js。スタッフの画面と同じ時間と曲線）
});
(async function boot() {
  const auth = store.get();
  if (auth) { const r = await call('family/me', {}, auth); if (r.ok) me = r.me; else if (r.error.code === 'needLogin') { store.set(''); if (previewToken) say('プレビューの期限が切れました。管理画面から開き直してください', 'error'); } }
  render();
  if (me) claimLine();
})();
wireSide(nav, 'sw2_side_closed_family', render); // 左のメニューを畳む・開く（PC）
