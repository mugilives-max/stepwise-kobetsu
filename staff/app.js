import { bankPage, bankSubmit, bankClick, captureBank, resetBank } from '/staff/bank.js?v=20261026-p4';
import { rulesPage, rulesSubmit, resetRules } from '/staff/rules.js?v=20261025-layout';
import { employmentPage, workPage, employmentSubmit, employmentClick, captureEmployment, restoreEmployment, resetEmployment } from '/staff/employment.js?v=20261123-expense';
import { openAgreementDocument } from '/assets/v2/agreement-document.js?v=20261027-r15';
// スタッフの画面（作り直し v2、1段目）。ログイン・最初の設定・招待・再設定・アカウント・スタッフの管理。
// 2段目: 家族と生徒・移行の準備。3段目: 予定。4段目: 記録。5段目: 計画・請求（staff/billing.js）。6段目: 成績（staff/grades.js）。7段目: 給与（staff/payroll.js）。切り替えまでは今の管理画面（/kanri/）を使う。
import { call, session, esc } from '/assets/v2/api.js';
import { moveView, isMoving } from '/assets/v2/motion.js?v=20270102-switch';
import { familiesPage, familyDetailPage, familyBar, familiesBar, familiesSubmit, familiesClick, familiesInput, resetFamilies, leaveFamilies } from '/staff/families.js?v=20270102-linegroup';
import { schedulePage, scheduleAskPage, scheduleRequestsPage, scheduleSubmit, scheduleClick, resetSchedule, schedulePick, scheduleCreateChange, scheduleMeetingChange, scheduleIgnores } from '/staff/schedule.js?v=20270102-closed';
import { recordsPage, recordPage, recordBar, recordsSubmit, recordsClick, resetRecords, leaveRecords, captureRecordInputs, autosaveRecord, autosaveOnLeave } from '/staff/records.js?v=20261205-site';
import { plansPage, planFamilyPage, billingPage, billingSubmit, billingClick, resetBilling, leaveBilling } from '/staff/billing.js?v=20261226-bankauto';
import { studentsPage, studentsBar, studentHubBar, studentPage, studentsInput, resetStudents, studentsSubmit, studentsClick } from '/staff/students.js?v=20270102-closed';
import { todayPage, todayBar, todayClick, homeSubmit, resetToday, clerkPage, resetClerk, inboxChange, prepPage, resetPrep, remindPage, resetRemind, studentLinePage, resetStudentLines, payRemindPage, resetPayRemind, lineInboxPage, resetLineInbox, captureLineInputs, postSlot, postNavItem, lineSlot, lineNavItem } from '/staff/home.js?v=20270103-linenav';
import { testsPage, testsSubmit, testsClick, testsInput, resetTests } from '/staff/tests.js?v=20261127-tests';
import { schoolsPage, schoolsSubmit, schoolsClick, resetSchools } from '/staff/schools.js?v=20261221-schoolev';
import { monthlyPage, settingsPage, resetMonthly } from '/staff/hubs.js?v=20261221-schoolev';
import { payrollPage, ratesPage, payrollSubmit, payrollClick, payrollPrint, resetPayroll, leavePayroll, sampleStatementHtml } from '/staff/payroll.js?v=20261225-staffline';
import { sheet, rowButton, sliderInput } from '/staff/ui.js?v=20261124-noauto';
import { termsPage, docsPage, effectsPage, extrasSubmit, extrasClick, resetExtras, leaveExtras } from '/staff/extras.js?v=20261205-terms';
import { gradesOverviewPage, gradesStudentPage, gradesBar, gradesSubmit, gradesClick, resetGrades, leaveGrades, openGradeFile } from '/staff/grades.js?v=20261124-noauto';
import { gradesClickShared } from '/assets/v2/grades-view.js?v=20261105-glatest';
import { billingPick } from '/staff/billing.js?v=20261226-bankauto';

const store = session('sw2_staff');
const ROLE_LABEL = { teacher: '講師', manager: '教室管理者', sysadmin: 'システム管理者' };
const STATUS_LABEL = { invited: '招待中', active: '利用中', stopped: '停止' };
const app = document.getElementById('app'), nav = document.getElementById('nav');
let lastPage = '';
let me = null, busy = false, notice = null, staffList = null, shownLink = null, bootstrap = null, staffOpen = '', staffLine = null;

// 上の帯に出す画面の名前（本文には大見出しを置かない）
const PAGE_TITLE = { line: 'LINE の連絡', remind: '明日の知らせ', studentline: '生徒への知らせ', payremind: '期限を過ぎた授業料', prep: 'テスト前', tests: 'テストの日程', schools: '学校の行事', clerk: '事務員から', rules:'講師マニュアル', bank:'給与の振込先', employment:'雇用・勤務',work:'勤務の確認', monthly: '室長業務', settings: '設定', plans: '受講計画書', plansFamily: '受講計画書', scheduleAsk: '承認のお願い', scheduleRequests: '保護者からの連絡', billing: '請求', payroll: '給与', grades: '成績', families: '契約', rates: '時給と源泉徴収', kinds: '授業の種類と標準料金', staff: 'スタッフ', account: 'アカウント', records: '記録', terms: '共通規約', 'staff-stopped': '停止中のアカウント', 'employment-stopped': '停止中の講師', 'employment-new': '新しい講師を登録', docs: '書類のひな形', effects: '送信履歴と控え' };
const legacyToken = () => { try { return localStorage.getItem('sw_admt') || ''; } catch { return ''; } };
function route() {
  const h = location.hash;
  if(h.startsWith('#bank='))return {page:'bank',id:decodeURIComponent(h.slice(6))};
  if(h==='#bank')return {page:'bank'};
  if(h.startsWith('#employment='))return {page:'employment',id:decodeURIComponent(h.slice(12))};
  if(h.startsWith('#work=')){const [id,date]=h.slice(6).split('/');return {page:'work',id:decodeURIComponent(id),date};}
  if (h.startsWith('#invite=')) return { page: 'invite', token: decodeURIComponent(h.slice(8)) };
  if (h.startsWith('#reset=')) return { page: 'reset', token: decodeURIComponent(h.slice(7)) };
  if (h.startsWith('#plans/family=')) return { page: 'plansFamily', id: decodeURIComponent(h.slice(14)) }; // 契約者ごとの受講計画書
  if (h.startsWith('#family=')) { const [id, tab, kind] = h.slice(8).split('/'); return { page: 'family', id: decodeURIComponent(id), tab: tab || 'basic', kind: kind || '' }; }
  if (h.startsWith('#record=')) return { page: 'record', id: decodeURIComponent(h.slice(8)) };
  if (h.startsWith('#grades=')) return { page: 'gradesOf', id: decodeURIComponent(h.slice(8)) };
  if (h === '#schedule/requests') return { page: 'scheduleRequests' }; // 保護者からの連絡
  if (h === '#schedule/ask') return { page: 'scheduleAsk', id: '' }; // 承認のお願い（生徒の一覧）
  if (h.startsWith('#schedule/ask=')) return { page: 'scheduleAsk', id: decodeURIComponent(h.slice(14)) }; // 生徒ごとの承認のお願い
  if (h.startsWith('#schedule/day=')) return { page: 'schedule', day: h.slice(14, 24) }; // アラート（重複）から: その日を開く
  if (h.startsWith('#schedule/publish=')) return { page: 'schedule', publish: h.slice(18).split(',').filter(Boolean) }; // アラート（未公開）から: その授業だけを開いて見せる
  if (h === '#schedule/todo') return { page: 'schedule', open: 'todo' }; // 「ホーム」の対応することから: 予定の画面で一覧を開く
  if (h.startsWith('#line=')) return { page: 'line', id: decodeURIComponent(h.slice(6)) }; // LINE の連絡で相手を選んだ・契約者の画面の「LINE を送る」から: その相手のトーク
  if (h.startsWith('#clerk/')) return { page: 'clerk', tab: h.slice(7) };
  if (h.startsWith('#schools/')) return { page: 'schools', id: decodeURIComponent(h.slice(9)) }; // 学校の行事: #schools/new・#schools/<ID>
  if (h.startsWith('#tests/')) return { page: 'tests', id: decodeURIComponent(h.slice(7)) }; // テストの日程: #tests/new・#tests/<ID> // 事務員から: #clerk（お願い）・#clerk/inbox（提出箱）・#clerk/log（実行記録）
  if (h.startsWith('#student=')) { const [id, tab, sub] = h.slice(9).split('/'); return { page: 'student', id: decodeURIComponent(id), tab: tab || 'summary', sub: sub || '' }; }
  return { page: h.slice(1) || 'home' };
}
const say = (message, kind = '') => { notice = message ? { message, kind } : null; };
const noticeHtml = () => notice ? `<p class="notice ${notice.kind}" role="${notice.kind === 'error' ? 'alert' : 'status'}">${esc(notice.message)}</p>` : '';
const dis = () => busy ? ' disabled' : '';
const roleTags = roles => roles.map(r => `<span class="tag">${esc(ROLE_LABEL[r] || r)}</span>`).join('');

async function run(task) { if (busy) return; captureEmployment(); captureBank(); busy = true; render(); try { await task(); } finally { busy = false; render(); } }

// メニュー（docs/UX_STRUCTURE.md 3）: 教室管理者は ホーム・予定・生徒・契約者・室長業務・設定（2026-11-27「月の仕事」から改名）、講師は ホーム・予定・生徒・給与。スマホでは画面の下に出る
const ICON = {
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  families: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  students: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c1.9.7 3.1 2.4 3.5 5.2"/>',
  monthly: '<rect x="2.5" y="7" width="19" height="13" rx="2"/><path d="M8.5 7V5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v2"/><path d="M2.5 12.5h19"/><path d="M10.5 12.5v1.5h3v-1.5"/>', // 室長業務: かばん（2026-11-28 本人「室長業務のアイコンがあんまり気に入ってない。もう少しわかりやすいのを」。前はチェックの並び）
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  payroll: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
  employment: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4.5h6M9 10h6M9 14h6M9 18h3"/>',
};
function navItems() {
  if (!me) return [];
  if(me.employmentAccess===false)return [['employment','入職の手続き','employment'],['settings','設定']]; // 入職の手続き中は、手続きの画面だけ（給与明細は契約のあとに雇用・勤務の中から）
  const m = me.roles.includes('manager'), t = me.roles.includes('teacher');
  if (m) return [['home', 'ホーム'], ['schedule', '予定'], ['students', '生徒'], ['families', '契約者'], ['monthly', '室長業務'], ['settings', '設定']]; // 契約（2026-11-03 本人）
  if (t) return [['home', 'ホーム'], ['schedule', '予定'], ['students', '生徒'], ['payroll', '給与'], ['settings', '設定']];
  return [['home', 'ホーム'], ['settings', '設定']]; // システム管理者だけのとき
}
// いまの画面が、どの入口の下にあるか
function tabOf(page) {
  const m = me && me.roles.includes('manager');
  if (['family', 'families'].includes(page)) return m ? 'families' : 'students';
  if (['student', 'gradesOf', 'grades'].includes(page)) return 'students';
  if (['records', 'record', 'clerk', 'prep', 'remind', 'studentline', 'payremind', 'line'].includes(page)) return 'home';
  if (['plans', 'plansFamily', 'billing', 'tests', 'schools'].includes(page)) return 'monthly';
  if (page === 'scheduleAsk' || page === 'scheduleRequests') return 'schedule';
  if (page === 'payroll') return m ? 'monthly' : 'payroll';
  if (me && me.employmentAccess === false && ['bank', 'employment', 'work'].includes(page)) return 'employment'; // 入職の手続き中は、手続きの画面が入口（振込先・勤務の日はその下）
  if (['rules','bank','employment','work','staff','staff-stopped','employment-stopped','employment-new', 'account', 'rates', 'terms', 'effects'].includes(page)) return 'settings';
  return page;
}
// 戻る（入口の下の画面の左上）。来た道をたどる。直接開いたときは、その画面の入口へ
let trail = [], lastHash = location.hash || '#home';
function parentOf(r) {
  if (r.page === 'gradesOf') return '#student=' + encodeURIComponent(r.id) + '/grades/tests';
  if (r.page === 'family' && r.kind) return '#family=' + encodeURIComponent(r.id) + '/' + r.tab; // 契約書の種類の中からは「契約」の一覧へ
  if (r.page === 'student' && r.sub) return '#student=' + encodeURIComponent(r.id) + '/' + r.tab; // 資料の中の画面からは資料の入口へ
  if (r.page === 'tests' && r.id) return '#tests';
  if (r.page === 'schools' && r.id) return '#schools';
  if (r.page === 'plansFamily') return '#plans';
  if (r.page === 'scheduleAsk') return r.id ? '#schedule/ask' : '#schedule';
  if (r.page === 'scheduleRequests') return '#schedule';
  const t = tabOf(r.page);
  return t === r.page ? '' : '#' + t;
}
function backHtml(r) {
  if (!me || ['invite', 'reset', 'forgot'].includes(r.page)) return '';
  const top = parentOf(r); if (!top) return '';
  return `<a class="back" href="${esc(trail.at(-1) || top)}" aria-label="戻る"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></a>`;
}
// 戻るボタンは画面の上の帯の左（Claude のアプリと同じ丸いボタン）。入口の画面では出さない
function renderBack(r) {
  const bar = document.querySelector('.top .in'); if (!bar) return;
  const old = bar.querySelector('a.back'), html = backHtml(r);
  if (old) old.remove();
  if (html) bar.insertAdjacentHTML('afterbegin', html);
  document.body.classList.toggle('has-back', !!html);
  // 記録を書く画面: 上の帯に名前と日時・三本線（「ステップワイズ」は出さない）。下のメニューは隠して、その画面だけにする
  const info = !me ? null : r.page === 'record' ? recordBar() : r.page === 'home' ? todayBar() : r.page === 'students' ? studentsBar() : r.page === 'student' ? studentHubBar() : r.page === 'family' ? familyBar() : r.page === 'families' ? familiesBar() : r.page === 'gradesOf' ? gradesBar() : PAGE_TITLE[r.page] ? { title: r.page === 'employment' && me.employmentAccess === false ? '入職の手続き' : PAGE_TITLE[r.page], sub: '', right: '' } : null; // 上の帯に画面の名前
  bar.querySelectorAll('.bar-title, .bar-right').forEach(x => x.remove());
  if (info) {
    const back = bar.querySelector('a.back');
    (back || bar.firstElementChild).insertAdjacentHTML(back ? 'afterend' : 'beforebegin', info.center ? `<div class="bar-title bar-seg">${info.center}</div>` : `<div class="bar-title"><strong>${info.title}</strong><small>${info.sub}</small></div>`);
    bar.querySelector('.bar-title').insertAdjacentHTML('afterend', `<div class="bar-right">${info.right}</div>`);
  }
  document.body.classList.toggle('focus', r.page === 'record' && !!me);
  document.body.classList.toggle('page-home', r.page === 'home' && !!me); // 案A の紙の地（今はホームだけ）
  document.body.classList.toggle('has-bar', !!info);
  // ポスト（事務員から）は上の帯の右端に、どの画面にも（教室管理者だけ。記録を書く画面では出さない）
  bar.querySelectorAll('.post-slot').forEach(x => x.remove());
  if (me && me.roles.includes('manager') && me.employmentAccess !== false && r.page !== 'record') bar.insertAdjacentHTML('beforeend', lineSlot(ctx, r.page === 'line') + postSlot(ctx)); // LINE はポストの左
}
// 左のメニューを畳む・開く（PC）
try { if (localStorage.getItem('sw2_side_closed') === '1') document.body.classList.add('side-closed'); } catch {}
nav.addEventListener('click', ev => { if (!ev.target.closest('[data-side-toggle]')) return; const c = document.body.classList.toggle('side-closed'); try { localStorage.setItem('sw2_side_closed', c ? '1' : '0'); } catch {} renderNav(); });
// 書くと高さが伸びる入力欄
const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
function renderNav() {
  if (!me) { nav.innerHTML = ''; document.body.classList.remove('has-tabs'); return; }
  const pg = route().page, on = ['clerk', 'line'].includes(pg) ? pg : tabOf(pg);
  // PC では左の帯（Kura と同じ形。2026-11-27 本人「PC 版は上のバーではなく横に出てくるやつ。今のクラのシステムと同じような感じで」）。いちばん上に名前
  // 畳むボタン（アイコンだけの細い帯にする。選んだ形はこの端末に覚える。2026-11-27 本人「畳めるようにも」）。ポストは PC のときだけ左に（スマホ・タブレットは上の帯）
  const closed = document.body.classList.contains('side-closed');
  const head = `<div class="side-brand"><span class="side-name">ステップワイズ<small>スタッフ</small></span><button type="button" class="side-toggle" data-side-toggle aria-label="${closed ? 'メニューを開く' : 'メニューを畳む'}" title="${closed ? 'メニューを開く' : 'メニューを畳む'}" aria-expanded="${!closed}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>${closed ? '<path d="M13 10l2 2-2 2"/>' : '<path d="M16 10l-2 2 2 2"/>'}</svg></button></div>`;
  const post = me.roles.includes('manager') && me.employmentAccess !== false ? postNavItem(ctx, on === 'clerk') + lineNavItem(ctx, on === 'line') : '';
  nav.innerHTML = head + post + navItems().map(([k, label, icon]) => `<a href="#${k}" class="${on === k ? 'on' : ''}"${on === k ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[icon || k] || ''}</svg><span>${label}</span></a>`).join('');
  document.body.classList.add('has-tabs');
}

// ---------- ログインしていないときの画面 ----------
function loginPage() {
  let h = `<h1>ログイン</h1>${noticeHtml()}`;
  h += `<form class="stack" data-form="login"><label>メールアドレス<input type="email" name="email" autocomplete="username" required></label>
    <label>パスワード<input type="password" name="password" autocomplete="current-password" required></label>
    <button class="primary"${dis()}>${busy ? 'ログインしています…' : 'ログイン'}</button></form>
    <p><a href="#forgot">パスワードを忘れたとき</a></p>`;
  if (bootstrap && bootstrap.available) {
    h += `<h2>最初の設定</h2>`;
    h += legacyToken()
      ? `<p>まだ代表のアカウントがありません。</p><p><button data-action="bootstrap"${dis()}>代表のアカウントを作る</button></p>`
      : `<p class="small muted">まだ代表のアカウントがありません。今の管理画面（<a href="/kanri/">/kanri/</a>）にログインしてから、もう一度このページを開いてください。</p>`;
  }
  return h;
}
function forgotPage() {
  return `<h1>パスワードの再設定</h1>${noticeHtml()}
    <form class="stack" data-form="forgot"><label>メールアドレス<input type="email" name="email" autocomplete="username" required></label>
    <button class="primary"${dis()}>再設定のメールを送る</button></form><p><a href="#">ログインに戻る</a></p>`;
}
function newPasswordForm(kind, label) {
  return `<form class="stack" data-form="${kind}"><label>新しいパスワード（12文字以上）<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <label>もう一度<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <button class="primary"${dis()}>${label}</button></form>`;
}
let inviteInfo = null;
function invitePage(token) {
  if (!inviteInfo || inviteInfo.token !== token) {
    inviteInfo = { token, loading: true };
    call('staff/invite/info', { token }).then(r => { inviteInfo = { token, ...(r.ok ? r : { error: r.error.message }) }; render(); });
  }
  if (inviteInfo.loading) return '<p class="muted">確かめています…</p>';
  if (inviteInfo.error) return `<h1>アカウントの設定</h1><p class="notice error" role="alert">${esc(inviteInfo.error)}</p><p><a href="#">ログインへ</a></p>`;
  return `<h1>アカウントの設定</h1><p>${esc(inviteInfo.name)} さん（${esc(inviteInfo.email)}）のパスワードを決めてください。</p>${noticeHtml()}
    <input type="email" value="${esc(inviteInfo.email)}" autocomplete="username" hidden>${newPasswordForm('invite', 'パスワードを決めてはじめる')}`;
}
function resetPage() { return `<h1>新しいパスワード</h1>${noticeHtml()}${newPasswordForm('reset', 'パスワードを変える')}`; }

// ---------- ログインしたあとの画面 ----------
function accountPage() {
  return `<p style="margin-top:14px"><strong>${esc(me.name)}</strong>（${esc(me.email)}）</p><p>${roleTags(me.roles)}</p>${noticeHtml()}
    <h2>パスワードを変える</h2><form class="stack" data-form="password"><input type="email" value="${esc(me.email)}" autocomplete="username" hidden>
    <label>今のパスワード<input type="password" name="current" autocomplete="current-password" required></label>
    <label>新しいパスワード（12文字以上）<input type="password" name="next" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <label>もう一度<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="128" required></label>
    <button class="primary"${dis()}>変える</button></form>
    <h2>ログアウト</h2><p><button data-action="logout"${dis()}>この端末からログアウト</button></p>`;
}
const roleChecks = (name, chosen) => `<div class="checks">${Object.keys(ROLE_LABEL).map(r => `<label><input type="checkbox" name="${name}" value="${r}"${chosen.includes(r) ? ' checked' : ''}> ${ROLE_LABEL[r]}</label>`).join('')}</div>`;
// 停止したアカウントは、ふだんの一覧に出さず別のページ（#staff-stopped）に分ける。記録は残し、開けば「再開する」で戻せる
function staffPage(stopped = false) {
  if (!me.roles.includes('sysadmin')) return '<h1>スタッフ</h1><p class="notice error">システム管理者だけが使えます。</p>';
  if (!staffList) { loadStaff(); return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>'; }
  let h = noticeHtml();
  const list = staffList.filter(x => stopped ? x.status === 'stopped' : x.status !== 'stopped'), stoppedCount = staffList.filter(x => x.status === 'stopped').length;
  if (stopped) h += list.length ? '' : '<p style="margin-top:12px">停止中のアカウントはありません。</p>';
  else if(me.contractType==='owner')h+='<p><a href="#employment">講師の雇用・勤務 ›</a></p>';
  if (shownLink) h += `<div class="notice ok"><p>${esc(shownLink.name)} さんに招待のメールを送りました。届かないときは、このリンクを LINE などで渡してください（7日有効・1回だけ使えます）。</p><p class="copy">${esc(shownLink.url)}</p><button data-action="copy-link"${dis()}>リンクをコピー</button></div>`;
  if (list.length) h += '<div class="group" style="margin-top:12px">' + list.map(s => rowButton(esc, 'st-open', { id: s.id }, `${esc(s.name)} <span class="tag ${s.status === 'active' ? '' : s.status === 'invited' ? 'warn' : 'gray'}">${STATUS_LABEL[s.status] || s.status}</span>${s.roles.map(r => ` <span class="tag gray">${ROLE_LABEL[r] || r}</span>`).join('')}`, '')).join('') + '</div>';
  if (!stopped && stoppedCount) h += `<div class="group" style="margin-top:12px"><a class="todo-row" style="grid-template-columns:minmax(0,1fr) auto" href="#staff-stopped"><span class="v"><span class="lbl">停止中のアカウント <span class="tag gray">${stoppedCount}</span></span></span><span class="go" aria-hidden="true">›</span></a></div>`;
  if (!stopped) h += `<p style="margin-top:12px"><button data-action="st-open" data-id="new"${dis()}>＋ スタッフを招待する</button></p>`;
  if (staffOpen === 'new') {
    h += sheet(esc, 'スタッフを招待する', `<form class="stack" data-form="invite-staff"><div class="row"><label style="flex:1">姓<input name="familyName" maxlength="30" required></label><label style="flex:1">名<input name="givenName" maxlength="30"></label></div>
      <label>メールアドレス<input type="email" name="email" required></label><div><div class="small muted">役割</div>${roleChecks('roles', ['teacher'])}</div>
      <button class="primary"${dis()}>招待のメールを送る</button></form>`, 'st-close');
  } else if (staffOpen) {
    const s = staffList.find(x => x.id === staffOpen);
    if (s) h += sheet(esc, s.name, `<p class="small muted" style="margin-top:0">${esc(s.email)}・${STATUS_LABEL[s.status] || s.status}</p>
      <form class="stack" data-form="roles" data-id="${esc(s.id)}" data-version="${s.version}"><div class="row"><label style="flex:1">姓<input name="familyName" maxlength="30" value="${esc(s.familyName || s.name)}"></label><label style="flex:1">名<input name="givenName" maxlength="30" value="${esc(s.givenName || '')}"></label></div>
      <div><div class="small muted">役割</div>${roleChecks('roles', s.roles)}</div><button class="primary"${dis()}>名前と役割を保存</button></form>
      <div class="row" style="margin-top:14px">${s.status === 'invited' ? `<button data-action="reinvite" data-id="${esc(s.id)}" data-name="${esc(s.name)}"${dis()}>招待をやり直す</button>` : ''}
      ${s.status === 'stopped' ? `<button data-action="status" data-status="active" data-id="${esc(s.id)}" data-version="${s.version}"${dis()}>再開する</button>` : s.id === me.id ? '' : `<button class="danger" data-action="status" data-status="stopped" data-id="${esc(s.id)}" data-version="${s.version}"${dis()}>停止する</button>`}</div>${staffLineBox(s)}`, 'st-close');
  }
  return h;
}
// 講師の公式 LINE（代表だけ。給与の知らせが届く。docs/LINE.md 13 章）
const lineDay = v => { const d = new Date(Date.parse(v) + 9 * 3600e3); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
function staffLineBox(s) {
  if (me.contractType !== 'owner' || s.contractType !== 'employee' || s.status === 'stopped') return '';
  if (!staffLine) { staffLine = { loading: true }; call('admin/line/staff', {}, store.get()).then(r => { staffLine = r.ok ? r : { error: r.error.message }; render(); }); }
  let b;
  if (staffLine.loading) b = '<p class="muted">読み込んでいます…</p>';
  else if (staffLine.error) b = `<p class="notice error">${esc(staffLine.error)}</p>`;
  else if (!staffLine.ready) return '';
  else {
    const mine = staffLine.contacts.find(c => c.staffId === s.id), free = staffLine.contacts.filter(c => c.status === 'pending');
    if (mine) b = `<div class="row"><span style="flex:1">${esc(mine.displayName || '名前なし')}</span><button class="small-btn" data-action="sl-unlink" data-id="${esc(mine.id)}" data-name="${esc(s.name)}"${dis()}>外す</button></div><p class="small muted">給与のお知らせが、メールとこの LINE に届きます。</p>`;
    else {
      const sent = (staffLine.codes || []).find(k => k.staffId === s.id);
      b = sent ? `<p class="small">${lineDay(sent.sentAt)} に、友だち追加のリンクと合言葉をメールで送りました（${lineDay(sent.expiresAt)} まで有効）。講師が合言葉を公式 LINE に送ると、つながります。</p>` : '<p class="small muted">つながっていません。</p>';
      if (s.status === 'invited') b += sent ? '' : '<p class="small muted">招待をやり直すと、招待のメールに友だち追加のリンクと合言葉が入ります。</p>';
      else {
        b += `<p><button data-action="sl-invite" data-id="${esc(s.id)}" data-email="${esc(s.email)}"${dis()}>${sent ? 'LINE の案内を送り直す' : 'LINE の案内をメールで送る'}</button></p>`;
        if (free.length) b += `<details><summary class="small">友だちの一覧から選んでつなぐ</summary><div class="row" style="margin-top:8px"><select id="sl-pick" aria-label="つなぐ LINE" style="flex:1">${free.length > 1 ? '<option value="">選んでください</option>' : ''}${free.map(c => `<option value="${esc(c.id)}">${esc(c.displayName || '名前なし')}（${lineDay(c.addedAt)} 追加）</option>`).join('')}</select><button class="small-btn" data-action="sl-link" data-id="${esc(s.id)}" data-name="${esc(s.name)}"${dis()}>つなぐ</button></div><p class="small muted">まだだれともつながっていない友だちです。体験・相談の方も入っています。</p></details>`;
      }
    }
  }
  return `<div style="margin-top:18px"><div class="small muted">公式 LINE</div>${b}</div>`;
}
async function loadStaff() {
  const r = await call('admin/staff/list', {}, store.get());
  if (!r.ok) { if (r.error.code === 'needLogin') return signedOut(); say(r.error.message, 'error'); staffList = []; } else staffList = r.staff;
  render();
}
function signedOut() { store.set(''); me = null; staffLine = null; resetRules(); resetBank(); resetEmployment(); resetExtras(); resetFamilies(); resetSchedule(); resetRecords(); resetBilling(); resetGrades(); resetPayroll(); resetToday(); resetStudents(); say('ログインし直してください', 'error'); render(); }
// 各ページ（families.js など）に渡す共通の道具
const ctx = {
  call: (route, body = {}) => call(route, body, store.get()), esc, render: () => render(), dis: () => dis(), notice: () => noticeHtml(),
  say: (m, k) => say(m, k), handleAuth: r => { if (r && r.error && r.error.code === 'needLogin') { signedOut(); return true; } return false; },
  afterMigrate: () => { resetFamilies(); resetSchedule(); resetRecords(); resetBilling(); resetGrades(); resetToday(); resetStudents(); },
  refreshMe: async () => { const r = await call('staff/me', {}, store.get()); if (r.ok) me = r.me; }, // 契約が成立したら、講師のメニュー（業務画面）に切り替える
  get isOwner(){return !!me && me.contractType==='owner';},
  get isManager() { return !!me && me.roles.includes('manager'); },
  get me() { return me; },
};

function render() {
  renderNav();
  const r = route();
  let h;
  if (r.page === 'invite') h = invitePage(r.token);
  else if (r.page === 'reset') h = resetPage();
  else if (!me) h = r.page === 'forgot' ? forgotPage() : loginPage();
  else if(r.page==='bank')h=bankPage(ctx,me,r.id||'');
  else if(r.page==='employment')h=employmentPage(ctx,me,r.id||'');
  else if(r.page==='employment-stopped'&&me.contractType==='owner')h=employmentPage(ctx,me,'',{stopped:true});
  else if(r.page==='employment-new'&&me.contractType==='owner')h=employmentPage(ctx,me,'',{newForm:true});
  else if(r.page==='work')h=workPage(ctx,me,r.id,r.date);
  else if(r.page==='rules')h=rulesPage(ctx,me);
  else if(me.employmentAccess===false&&!['account','settings','payroll'].includes(r.page))h=employmentPage(ctx,me);
  else if (r.page === 'schedule' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = schedulePage(ctx, me, r);
  else if (r.page === 'scheduleAsk' && me.roles.includes('manager')) h = scheduleAskPage(ctx, r.id);
  else if (r.page === 'scheduleRequests' && me.roles.includes('manager')) h = scheduleRequestsPage(ctx);
  else if (r.page === 'records' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = recordsPage(ctx);
  else if (r.page === 'record' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = recordPage(ctx, r.id);
  else if (r.page === 'students' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = studentsPage(ctx);
  else if (r.page === 'student' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = studentPage(ctx, r.id, r.tab, r.sub);
  else if (r.page === 'grades' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = gradesOverviewPage(ctx);
  else if (r.page === 'payroll' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = payrollPage(ctx, me);
  else if (r.page === 'gradesOf' && (me.roles.includes('manager') || me.roles.includes('teacher'))) h = gradesStudentPage(ctx, r.id);
  else if (r.page === 'families' && me.roles.includes('manager')) h = familiesPage(ctx);
  else if (r.page === 'family' && me.roles.includes('manager')) h = familyDetailPage(ctx, r.id, r.tab, r.kind);
  else if (r.page === 'plans' && me.roles.includes('manager')) h = plansPage(ctx);
  else if (r.page === 'plansFamily' && me.roles.includes('manager')) h = planFamilyPage(ctx, r.id);
  else if (r.page === 'billing' && me.roles.includes('manager')) h = billingPage(ctx);
  else if (r.page === 'rates' && me.roles.includes('manager')) h = ratesPage(ctx);
  else if (r.page === 'terms' && me.roles.includes('manager')) h = termsPage(ctx);
  else if (r.page === 'docs' && me.roles.includes('manager')) h = docsPage(ctx);
  else if (r.page === 'effects' && me.roles.includes('manager')) h = effectsPage(ctx);
  else if (r.page === 'monthly' && me.roles.includes('manager')) h = monthlyPage(ctx);
  else if (r.page === 'clerk' && me.roles.includes('manager')) h = clerkPage(ctx, r.tab);
  else if (r.page === 'schools' && me.roles.includes('manager')) h = schoolsPage(ctx, r.id || '');
  else if (r.page === 'tests' && me.roles.includes('manager')) h = testsPage(ctx, r.id || '');
  else if (r.page === 'line' && me.roles.includes('manager')) h = lineInboxPage(ctx, r.id || ''); // LINE の連絡（公式 LINE の個別のトーク）
  else if (r.page === 'payremind' && me.roles.includes('manager')) h = payRemindPage(ctx); // 期限を過ぎた授業料（ホームの「対応すること」から）
  else if (r.page === 'studentline' && me.roles.includes('manager')) h = studentLinePage(ctx); // 生徒への知らせ（ホームの「対応すること」から。公式 LINE）
  else if (r.page === 'remind' && me.roles.includes('manager')) h = remindPage(ctx); // 明日の知らせ（ホームの「明日の知らせ」から。公式 LINE）
  else if (r.page === 'prep' && me.roles.includes('manager')) h = prepPage(ctx); // テスト前の生徒（ホームの「テスト前」から）
  else if (r.page === 'settings') h = settingsPage(ctx, me);
  else h = r.page === 'account' ? accountPage() : r.page === 'staff' ? staffPage() : r.page === 'staff-stopped' ? staffPage(true) : (me.roles.includes('manager') || me.roles.includes('teacher')) ? todayPage(ctx, me) : settingsPage(ctx, me);
  app.className = !me || ['invite', 'reset', 'forgot'].includes(r.page) ? 'narrow' : r.page === 'schedule' ? 'wide' : ''; // ホームはほかの画面と同じ幅（2026-11-27 本人「幅がでかすぎる」で 1200px をやめた）
  const was = app.querySelector('.bsheet, .panel.open'), wasLabel = was && was.getAttribute('aria-label'), wasBody = was && (was.querySelector('.panel-body') || was), wasTop = wasBody ? wasBody.scrollTop : 0;
  const wasLoading = /^\s*読み込んでいます/.test(app.textContent || '');
  app.innerHTML = h;
  restoreEmployment();
  if (wasLoading && !/^\s*読み込んでいます/.test(app.textContent || '') && !isMoving()) fadeIn(); // 移り変わりの途中なら、その動きで出る（2 段にしない）
  renderBack(r);
  app.querySelectorAll('textarea.grow').forEach(grow);
  const now = app.querySelector('.bsheet, .panel.open');
  if (now && wasLabel === now.getAttribute('aria-label')) { now.classList.add('still'); (now.querySelector('.panel-body') || now).scrollTop = wasTop; }
  if (now && notice && notice.kind === 'error') now.querySelector('.bsheet-body, .panel-body').insertAdjacentHTML('afterbegin', noticeHtml()); // 下から出る画面の中でも見えるように
  if (r.page === 'record') soonAutosave();
  // キーボード: 下から出る画面が開いたら閉じるボタンへ、閉じたら開いたボタンへ戻す（2026-10-13、計画全体のプレビューから）
  if (now && !was) { sheetOpener = lastClicked; const x = now.querySelector('.bsheet-head button.icon, .panel-head button.icon'); if (x) x.focus({ preventScroll: true }); }
  else if (!now && was && sheetOpener) { const back = app.querySelector(sheetOpener); sheetOpener = ''; if (back) back.focus({ preventScroll: true }); }
}
// 最後に押したボタン（下から出る画面を閉じたときに、フォーカスを戻す先）
let lastClicked = '', sheetOpener = '';
app.addEventListener('click', ev => { const b = ev.target.closest && ev.target.closest('button[data-action]'); if (b && !b.closest('.bsheet, .panel.open')) lastClicked = `[data-action="${CSS.escape(b.dataset.action)}"]` + ['id', 'key', 'sid', 'family'].filter(k => b.dataset[k]).map(k => `[data-${k}="${CSS.escape(b.dataset[k])}"]`).join(''); }, true);
// 記録の書きかけを、この端末に少し待ってから残す（書くたび・押すたび）
let autosaveTimer = 0;
const soonAutosave = () => { clearTimeout(autosaveTimer); autosaveTimer = setTimeout(() => { if (route().page === 'record') autosaveRecord(); }, 400); };
addEventListener('pagehide', () => { if (route().page === 'record') autosaveRecord(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && route().page === 'record') autosaveRecord(); });

// ---------- 操作 ----------
const form = el => Object.fromEntries(new FormData(el).entries());
const checked = (el, name) => Array.from(el.querySelectorAll(`input[name="${name}"]:checked`)).map(i => i.value);
function signedIn(r) {
  store.set(r.auth); me = r.me; inviteInfo = null; staffList = null; say('');
  const target = me.employmentAccess===false?'#employment':'#home';
  // 招待・再設定のリンクから入ったときは、その画面を履歴に残さない（戻るで使用済みの招待画面へ戻らないように）
  if (['invite', 'reset'].includes(route().page)) { trail = []; location.replace(location.pathname + location.search + target); } else location.hash = target;
}

app.addEventListener('submit', ev => {
  ev.preventDefault();
  const el = ev.target, kind = el.dataset.form, v = form(el);
  if (['invite', 'reset'].includes(kind) || kind === 'password') {
    const next = kind === 'password' ? v.next : v.password;
    if (next !== v.confirm) { say('2つのパスワードが一致しません', 'error'); return render(); }
  }
  const submitter = ev.submitter;
  captureRecordInputs(); // 記録の画面の書きかけを、描き直す前に覚えておく
  run(async () => {
    if (await homeSubmit(ctx, kind, el) || await testsSubmit(ctx, kind, el) || await schoolsSubmit(ctx, kind, el) || await rulesSubmit(ctx, kind, el) || await bankSubmit(ctx, kind, el) || await employmentSubmit(ctx, kind, el) || await studentsSubmit(ctx, kind, el, submitter) || await extrasSubmit(ctx, kind, el) || await familiesSubmit(ctx, kind, el) || await scheduleSubmit(ctx, kind, el) || await recordsSubmit(ctx, kind, el, { submitter }) || await billingSubmit(ctx, kind, el) || await gradesSubmit(ctx, kind, el) || await payrollSubmit(ctx, kind, el)) return;
    let r;
    if (kind === 'login') { r = await call('staff/login', v); if (r.ok) return signedIn(r); }
    else if (kind === 'forgot') { r = await call('staff/reset/request', v); if (r.ok) return say(r.message, 'ok'); }
    else if (kind === 'invite') { r = await call('staff/invite/accept', { token: route().token, password: v.password }); if (r.ok) return signedIn(r); }
    else if (kind === 'reset') { r = await call('staff/reset/confirm', { token: route().token, password: v.password }); if (r.ok) return signedIn(r); }
    else if (kind === 'password') { r = await call('staff/password', { current: v.current, next: v.next }, store.get()); if (r.ok) { el.reset(); return say('パスワードを変えました', 'ok'); } }
    else if (kind === 'invite-staff') {
      if (!confirm(`${v.email} に招待のメールを送りますか？`)) return;
      r = await call('admin/staff/invite', { familyName: v.familyName, givenName: v.givenName, email: v.email, roles: checked(el, 'roles') }, store.get());
      if (r.ok) { shownLink = { name: r.staff.name, url: r.inviteUrl }; staffList = null; staffOpen = ''; return say(''); }
    } else if (kind === 'roles') {
      r = await call('admin/staff/update', { id: el.dataset.id, version: Number(el.dataset.version), familyName: v.familyName, givenName: v.givenName, roles: checked(el, 'roles') }, store.get());
      if (r.ok) { staffList = null; staffOpen = ''; if (me && r.staff.id === me.id) me = { ...me, name: r.staff.name }; resetSchedule(); return say(r.staff.name + ' さんの名前と役割を保存しました', 'ok'); }
    }
    if (!r) return;
    if (r.error && r.error.code === 'needLogin' && me) return signedOut();
    say(r.error.message, 'error');
  });
});
document.addEventListener('click', ev => {
  if (ev.target.dataset && ev.target.dataset.slider) return sliderInput(ev.target); // まだ選んでいないスライダーの左端を押したとき（値が変わらず change が来ない）
  const b = ev.target.closest('[data-action]'); if (!b) return;
  const a = b.dataset.action;
  if (a === 'copy-link' && shownLink) { navigator.clipboard.writeText(shownLink.url).then(() => { say('リンクをコピーしました', 'ok'); render(); }); return; }
  if (a === 'copy') { navigator.clipboard.writeText(b.dataset.text || '').then(() => { say('コピーしました', 'ok'); render(); }); return; }
  // 成績票は、待たずに新しいタブを開いてから読む（あとから開くと止められる）
  if (a === 'doc-sample' && b.dataset.type === 'payslip') { const url = URL.createObjectURL(new Blob([sampleStatementHtml(esc)], { type: 'text/html' })); if (!window.open(url, '_blank')) location.href = url; return; }
  if (a === 'doc-sample') { const win = window.open('', '_blank'); run(async () => { const r = await ctx.call('admin/docs/sample', { type: b.dataset.type }); if (!r.ok) { if (win) win.close(); return say(r.error.message, 'error'); } const url = URL.createObjectURL(new Blob([r.html], { type: 'text/html' })); if (win && !win.closed) win.location.href = url; else location.href = url; }); return; }
  if (a === 'em-template') { openAgreementDocument(() => ctx.call('employment/contract/template', {}), message => { say(message, 'error'); render(); }); return; }
  if (a === 'rules-doc') { openAgreementDocument(() => ctx.call('employment/rules/document', {}), message => { say(message, 'error'); render(); }); return; }
  if (a === 'em-doc') { openAgreementDocument(() => ctx.call('employment/contract/document',{id:b.dataset.id}),message=>{say(message,'error');render();}); return; }
  if (a === 'agreement-doc') { openAgreementDocument(() => ctx.call('billing/plans/document', { refs: JSON.parse(b.dataset.refs) }), message => { say(message, 'error'); render(); }); return; }
  if (a === 'gr-open') { const win = window.open('', '_blank'); run(async () => { const r = await openGradeFile(ctx, b, win); if (!r.ok) say(r.error.message, 'error'); }); return; }
  if (gradesClickShared(a, b)) return render(); // 成績のグラフの帯・試験の ‹ ›
  // 保護者ページ・生徒ページのプレビュー: 新しいタブを先に開いてから、プレビューの鍵をもらって移す
  if (a === 'pv-open') { const win = window.open('', '_blank'); run(async () => { const r = await call('admin/preview/start', { kind: b.dataset.kind, id: b.dataset.id }, store.get()); if (r.ok) { if (win && !win.closed) win.location.href = r.url; else location.href = r.url; } else { if (win) win.close(); say(r.error.message, 'error'); } }); return; }
  if (a === 'pr-print' || a === 'pr-print-mine') { if (!payrollPrint(ctx, a, b, me)) { say('印刷の窓を開けませんでした。ポップアップを許可してください', 'error'); render(); } return; }
  if (a === 'st-open') { staffOpen = b.dataset.id; staffLine = null; shownLink = null; say(''); render(); return; }
  if (a === 'st-close') { staffOpen = ''; render(); return; }
  if (a === 'gr-resolve') { const sel = document.querySelector(`[data-resolve-exam="${b.dataset.id}"]`); b.dataset.exam = sel ? sel.value : ''; }
  if (scheduleIgnores(a)) return; // 取っ手・スワイプの直後の押し（描き直さない）
  captureRecordInputs(); captureLineInputs(); // 書きかけ（記録・LINE の文）を、描き直す前に覚えておく
  if (a === 'sl-link' || a === 'ln-link') b.dataset.pick = (document.getElementById(a === 'sl-link' ? 'sl-pick' : 'ln-pick') || {}).value || ''; // run は先に描き直して選んだ値を戻すので、その前に読む
  run(async () => {
    if (await testsClick(ctx, a, b) || await schoolsClick(ctx, a, b) || await bankClick(ctx,a,b) || await employmentClick(ctx,a,b) || await studentsClick(ctx, a, b) || await todayClick(ctx, a, b) || await extrasClick(ctx, a, b) || await familiesClick(ctx, a, b) || await scheduleClick(ctx, a, b) || await recordsClick(ctx, a, b) || await billingClick(ctx, a, b) || await gradesClick(ctx, a, b) || await payrollClick(ctx, a, b)) return;
    let r;
    if (a === 'bootstrap') {
      r = await call('staff/bootstrap', { legacyToken: legacyToken() });
      if (r.ok) { bootstrap = null; location.hash = '#invite=' + r.inviteUrl.split('#invite=')[1]; return; }
    } else if (a === 'logout') { await call('staff/logout', {}, store.get()); store.set(''); me = null; resetBank(); resetEmployment(); location.hash = ''; return say('ログアウトしました', 'ok'); }
    else if (a === 'sl-link') {
      const c = staffLine && staffLine.contacts ? staffLine.contacts.find(x => x.id === b.dataset.pick) : null; if (!c) return say('つなぐ LINE を選んでください', 'error');
      if (!confirm(`LINE「${c.displayName || '名前なし'}」を、講師の${b.dataset.name}さんとつなぎますか？\n\nつなぐと、給与のお知らせ（差引支給額が入ります）がこの LINE にも届きます。本人の LINE か確かめてください。つながったことを知らせる 1 通をこの LINE に送ります。`)) return;
      r = await call('admin/line/staff/link', { staffId: b.dataset.id, contactId: c.id }, store.get());
      if (r.ok) { staffLine = null; return say(r.notified ? 'LINE とつなぎました。つながったことを LINE で知らせました' : 'LINE とつなぎました（切り替え前のため、知らせは送っていません）', 'ok'); }
    } else if (a === 'sl-invite') {
      if (!confirm(`${b.dataset.email} に、公式 LINE の友だち追加のリンクと合言葉をメールで送りますか？\n\n講師が合言葉を公式 LINE に送ると、給与のお知らせがその LINE にも届くようになります。前に送った合言葉は使えなくなります。`)) return;
      r = await call('admin/line/staff/invite', { staffId: b.dataset.id, email: b.dataset.email }, store.get());
      if (r.ok) { staffLine = null; return say('LINE の案内のメールを送りました', 'ok'); }
    } else if (a === 'sl-unlink') {
      if (!confirm(`${b.dataset.name}さんの LINE を外しますか？ 給与のお知らせはメールだけになります。`)) return;
      r = await call('admin/line/staff/unlink', { id: b.dataset.id }, store.get());
      if (r.ok) { staffLine = null; return say('LINE を外しました', 'ok'); }
    }
    else if (a === 'reinvite') { if (!confirm(`${b.dataset.name}さんに招待のメールを送り直しますか？`)) return; r = await call('admin/staff/reinvite', { id: b.dataset.id }, store.get()); if (r.ok) { shownLink = { name: b.dataset.name, url: r.inviteUrl }; staffOpen = ''; return say(''); } }
    else if (a === 'status') {
      if (b.dataset.status === 'stopped' && !confirm('このスタッフを停止しますか？ ログイン中の端末もすぐに使えなくなります。')) return;
      r = await call('admin/staff/update', { id: b.dataset.id, version: Number(b.dataset.version), status: b.dataset.status }, store.get());
      if (r.ok) { staffList = null; staffOpen = ''; return say(r.staff.name + ' さんを' + STATUS_LABEL[r.staff.status] + 'にしました', 'ok'); }
    }
    if (r && r.error && r.error.code === 'needLogin' && me) return signedOut();
    if (r) say(r.error.message, 'error');
  });
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') { const x = app.querySelector('.bsheet-head button.icon, .panel.open .panel-head button.icon'); if (x) x.click(); } });
app.addEventListener('change', ev => { if (ev.target.dataset && ev.target.dataset.inbox) { inboxChange(ctx, ev.target); return; } if (ev.target.dataset && (ev.target.dataset.tsPick || ev.target.dataset.tsGrade) && testsInput(ctx, ev.target)) return; scheduleCreateChange(ev.target); scheduleMeetingChange(ev.target, esc); if(ev.target.closest('form[data-form^="bank-"]'))captureBank(); if (ev.target.closest('form[data-form^="em-"],form[data-form^="wk-"]')) captureEmployment(); if (ev.target.dataset && ev.target.dataset.slider) sliderInput(ev.target); if (ev.target.dataset && ev.target.dataset.pick) { billingPick(ev.target.dataset.pick, ev.target.checked); render(); return; } if (ev.target.dataset && ev.target.dataset.hpick) { schedulePick(ev.target.dataset.hpick, ev.target.checked); render(); return; } if (ev.target.type === 'file' && ev.target.closest('form[data-form=gr-attach]')) ev.target.closest('form').requestSubmit(); }); // 押しただけのときは change だけ来ることがある。成績票をつける: 選んだらすぐ送る
app.addEventListener('input', ev => { if (ev.target.classList && ev.target.classList.contains('ln-reply')) captureLineInputs(); /* LINE の書きかけ: 相手を切り替えても残す */ if(ev.target.closest('form[data-form^="bank-"]'))captureBank(); if (ev.target.closest('form[data-form^="em-"],form[data-form^="wk-"]')) captureEmployment(); if (route().page === 'record') soonAutosave(); if (ev.target.classList && ev.target.classList.contains('grow')) grow(ev.target); if (ev.target.dataset && ev.target.dataset.slider) return sliderInput(ev.target); const n = ev.target.dataset && ev.target.dataset.input; if (n && !studentsInput(ctx, n, ev.target)) familiesInput(ctx, n, ev.target); });
window.addEventListener('hashchange', () => {
  resetBank(); if(lastHash.startsWith('#bank')||location.hash.startsWith('#bank'))resetEmployment();
  // 「ホーム」「生徒」に戻ってきたら読み直す（記録を書いたあとなど）。同じ生徒の画面のタブを切り替えるときは読み直さない
  const pg = route().page, hash = location.hash || '#home';
  if (lastPage === 'record' && pg !== 'record') autosaveOnLeave(ctx); // 記録の画面を離れた: 書きかけを下書きとして自動で保存
  const navKind = pg === lastPage ? (hash !== lastHash && pg !== 'record' ? 'fade' : '') : trail.lastIndexOf(hash) >= 0 ? 'pop' : !parentOf(route()) ? 'tab' : 'push';
  if (pg !== lastPage) {
    const i = trail.lastIndexOf(hash);
    if (i >= 0) trail = trail.slice(0, i); // 戻ってきた
    else if (!parentOf(route()) || /^#(invite|reset|forgot)/.test(lastHash)) trail = []; // 入口を開いた・ログイン前の画面から来た
    else if (lastHash !== '#employment-new') trail.push(lastHash); // 登録のページには戻さない（登録後の戻るは一覧へ）
  }
  lastHash = hash; staffOpen = '';
  if (pg === 'home') resetToday();
  if (pg === 'clerk') resetClerk(); if (pg === 'tests') resetTests(); if (pg === 'schools') resetSchools(); if (pg === 'prep') resetPrep(); if (pg === 'remind') resetRemind(); if (pg === 'studentline') resetStudentLines(); if (pg === 'payremind') resetPayRemind(); if (pg === 'line' && lastPage !== 'line') resetLineInbox(); // 相手を切り替えるだけのときは読み直さない（書きかけも残す）
  if (pg === 'monthly') resetMonthly();
  if ((pg === 'student' && lastPage !== 'student') || pg === 'students') resetStudents();
  lastPage = pg;
  if (!['invite', 'reset'].includes(route().page)) inviteInfo = null; leaveFamilies(); leaveExtras(); leaveRecords(pg); leaveGrades(); leaveBilling(); leavePayroll(); say(''); moveTo(navKind); });
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function moveTo(kind) { if (!moveView(app, kind, render) && kind) fadeIn(); } // assets/v2/motion.js
// 中身をふわっと出す（読み込みが終わったとき・画面の移り変わりが使えないとき）
function fadeIn() { if (reduced()) return; app.classList.remove('fade-in'); void app.offsetWidth; app.classList.add('fade-in'); }
app.addEventListener('animationend', ev => { if (ev.target === app) app.classList.remove('fade-in'); });
// 下から出る画面・左から出るメニューを閉じるとき: 滑って戻ってから閉じる
let closingPass = false;
document.addEventListener('click', ev => {
  if (closingPass || reduced()) return;
  const closer = ev.target.closest('.overlay, .panel-overlay.open, .bsheet-head [data-action], .panel.open .panel-head [data-action], .panel.open .panel-foot [data-action]'); if (!closer) return;
  const box = document.querySelector('.bsheet, .panel.open'); if (!box) return;
  ev.stopImmediatePropagation(); ev.preventDefault();
  box.classList.add('closing'); document.querySelectorAll('.overlay, .panel-overlay.open').forEach(o => o.classList.add('closing'));
  setTimeout(() => { closingPass = true; closer.click(); closingPass = false; }, 210);
}, true);

(async function boot() {
  lastPage = route().page; // 直接開いた画面も「前の画面」として覚える（記録の画面を離れたときの自動保存のため）
  const auth = store.get();
  if (auth) { const r = await call('staff/me', {}, auth); if (r.ok) me = r.me; else if (r.error.code === 'needLogin') store.set(''); }
  if (!me) { const s = await call('staff/bootstrap/status'); bootstrap = s.ok ? s : null; }
  render();
})();
