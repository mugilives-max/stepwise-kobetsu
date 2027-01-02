// 生徒の画面（作り直し v2）。専用リンク（?k=）で開く。入口は ホーム・予定・学習（docs/UX_STRUCTURE.md 5）。
// ホーム（次の授業・今日やる宿題・次のテスト）、予定（授業を押すと下から出る画面で連絡）、学習（記録と宿題・成績）。
// 一覧は白い枠に 1 件 1 行、宿題は左の丸を押して「できた」（assets/v2/portal-ui.js）。
// 鍵は端末に保存して URL から消す。保護者が「保護者だけ」にした操作はできない。切り替える前は「準備中」の案内を出す（health の cutover.live で決める）。
import { spanMark, spanBar, spanName } from '/assets/v2/event-span.js?v=20261221-schoolev';
import { call, esc, liveState } from '/assets/v2/api.js';
import { sideHead, wireSide } from '/assets/v2/side-nav.js?v=20261128-portalside';
import { moveView } from '/assets/v2/motion.js?v=20261128-onemotion';
import { portalWeekBox, weekDates } from '/assets/v2/week-view.js?v=20270102-closed';
import { gradesView, gradesClickShared, uploadFile, openFile, newTab } from '/assets/v2/grades-view.js?v=20261129-inapp';
import { monthCalendar, shortTestTitle, gridStart, gridEnd } from '/assets/v2/calendar.js?v=20270102-holiday';
import { referral, referralBanner, referralRow, referralPage, referralClick } from '/assets/v2/referral.js?v=20261206-referral8';
import { tickets, ticketsBlock } from '/assets/v2/tickets.js?v=20261209-tickets2';
import { EVENT_KIND, lateQuote } from '/assets/v2/schedule-view.js?v=20261130-latelabel';
import { lessonRows, dayRows, meetingSheet, meetingChip, closedBar, nextLessonHero, notOver, lessonSheet, homeworkRows, recordCards, eventRows, eventSheet, wireSheets, keepSheet, picon, md, daysText } from '/assets/v2/portal-ui.js?v=20270102-closed';

const app = document.getElementById('app'), nav = document.getElementById('nav');
const KEY = 'sw2_student_k';
const params = new URLSearchParams(location.search);
// スタッフのプレビュー（?k=pv2.…）は、このタブだけで使う（端末に覚えている生徒の鍵には触れない）。書き込みはサーバーが断る
const PV_KEY = 'sw2_student_preview';
if (params.get('k')) { const v = params.get('k'); try { v.startsWith('pv2.') ? sessionStorage.setItem(PV_KEY, v) : localStorage.setItem(KEY, v); } catch {} history.replaceState(null, '', location.pathname + location.hash); }
const k = (() => { try { return sessionStorage.getItem(PV_KEY) || localStorage.getItem(KEY) || ''; } catch { return ''; } })();
const preview = k.startsWith('pv2.');
let sched = null, busy = false, notice = null, learning = null, grades = null;
let sheetState = null; // { kind: 'lesson', id, pick, note } | { kind: 'meeting', id }（見るだけ） | { kind: 'event' }
let cal = null, calData = {}; // 月の予定表と、月ごとに読んだ予定（ホームの週は 'w:日曜の日付' で同じ所に置く）
let wkOff = 0; // ホームの「今週の授業」の週（0 が今週）
const RANK = { proposed: 1, decided: 2, done: 3 };
function needCal(month) {
  if (!calData[month]) { calData[month] = { loading: true }; call('student/schedule', { k, from: gridStart(month), to: gridEnd(month) }).then(r => { calData[month] = r.ok ? r : { lessons: [], events: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); }
  return calData[month].loading;
}
const findLesson = id => { for (const src of [sched].concat(Object.values(calData))) { const l = src && src.lessons && src.lessons.find(x => x.id === id); if (l) return l; } return null; };
const findMeeting = id => { for (const src of [sched].concat(Object.values(calData))) { const m = src && src.meetings && src.meetings.find(x => x.id === id); if (m) return m; } return null; };
const say = (m, kd = '') => { notice = m ? { m, kd } : null; };
const noticeHtml = () => notice ? `<p class="notice ${notice.kd}" role="${notice.kd === 'error' ? 'alert' : 'status'}">${esc(notice.m)}</p>` : '';
async function run(task) { if (busy) return; busy = true; render(); try { await task(); } finally { busy = false; render(); } }
// 切り替える前だけ出す案内（health の cutover.live で決める）
const prepText = '<p class="notice small">準備中です。今は今までの専用リンク（マイページ）をお使いください。</p>';
const prep = () => { const s = liveState(render); return s.known && !s.live ? prepText : ''; };

async function load() { const r = await call('student/schedule', { k }); if (r.ok) sched = r; else { sched = { error: r.error.message }; } render(); }
// 入口（docs/UX_STRUCTURE.md 5）: ホーム・予定・学習。スマホでは画面の下。前の URL（#events・#grades）も開ける
const ICON = {
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  learning: '<path d="M4 5.5C4 4.7 4.7 4 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M20 5.5c0-.8-.7-1.5-1.5-1.5H13v16h5.5c.8 0 1.5-.7 1.5-1.5z"/>',
};
const TABS = [['home', 'ホーム'], ['schedule', '予定'], ['learning', '学習']];
const TITLE = { home: '', schedule: '予定', learning: '学習', referral: 'ご紹介' };
const loadReferral = () => referral(() => call('student/referral', { k }), render); // 紹介制度（assets/v2/referral.js）
const loadTickets = () => tickets(() => call('student/tickets', { k }), render); // チケット（assets/v2/tickets.js）
const loadingHtml = '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
const secTitle = (t, extra = '') => `<div class="sec-title">${t}${extra}</div>`;
function needLearning() { if (!learning) { learning = { loading: true }; call('student/learning', { k }).then(r => { learning = r.ok ? r : { records: [], homework: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); } return learning.loading; }
function needGrades() { if (!grades) { grades = { loading: true }; call('student/grades', { k }).then(r => { grades = r.ok ? r : { exams: [], files: [] }; if (!r.ok) say(r.error.message, 'error'); render(); }); } return grades.loading; }
// ホームの週の授業を読む（月の予定表と同じ API に期間を渡す）
// 前後の週も先に読んでおく（2026-11-27 本人「週を動かしたときに一瞬読み取りの時間がある」）。描き直すのは今見ている週が届いたときだけ
function homeWeek() {
  for (const off of [wkOff, wkOff - 1, wkOff + 1]) {
    const days = weekDates(sched.today, off), key = 'w:' + days[0];
    if (!calData[key]) { calData[key] = { loading: true }; call('student/schedule', { k, from: days[0], to: days[6] }).then(r => { calData[key] = r.ok ? r : { error: r.error.message }; if (weekDates(sched.today, wkOff)[0] === days[0]) render(); }); }
  }
  const d = calData['w:' + weekDates(sched.today, wkOff)[0]];
  return { off: wkOff, lessons: d.loading || d.error ? null : d.lessons, meetings: d.meetings || [], closures: d.closures || [], error: d.error };
}
const upcoming = () => sched.lessons.filter(l => notOver(l, sched.today) && ['proposed', 'decided'].includes(l.status));

// 取消料がかかる連絡は、保護者にも届く（cf/v2/schedule.mjs の lessonRequest。2026-12-29 本人）
const feeNotice = (l, s) => l.kind !== '体験' && (s.pick === 'cancel' || (s.pick === 'late' && !!s.lateMin && Number(lateQuote(l, s.lateMin).amount || 0) > 0));
function sheetHtml() {
  const s = sheetState; if (!s || !sched || sched.error) return '';
  if (s.kind === 'lesson') { const l = findLesson(s.id); return l ? lessonSheet(l, s, { canRequest: sched.permissions.reschedule, busy, sendLabel: feeNotice(l, s) ? '先生と保護者に連絡する' : '先生に連絡する' }) : ''; }
  if (s.kind === 'meeting') { const m = findMeeting(s.id); return m ? meetingSheet(m) : ''; }
  if (s.kind === 'event') return eventSheet([sched.me]);
  return '';
}
function renderBar(page) {
  const bar = document.querySelector('.top .in'); if (!bar) return;
  bar.querySelectorAll('.bar-title').forEach(x => x.remove());
  const title = sched && !sched.error ? (page === 'home' ? sched.me.name + 'さん' : TITLE[page] || '') : '';
  if (title) bar.firstElementChild.insertAdjacentHTML('afterend', `<div class="bar-title"><strong>${esc(title)}</strong></div>`);
  document.body.classList.toggle('has-bar', !!title);
}
function render() {
  const raw = location.hash.slice(1) || 'home', [p0, sub0] = raw.split('/');
  const page = p0 === 'events' ? 'schedule' : p0 === 'grades' ? 'learning' : p0, sub = p0 === 'grades' ? 'grades' : sub0;
  if (!k) { app.innerHTML = '<h1>マイページ</h1><p class="notice error">先生から届いた専用リンクを開いてください。</p>'; return; }
  if (!sched) { load(); app.innerHTML = loadingHtml; return; }
  if (sched.error) { app.innerHTML = `<h1>マイページ</h1><p class="notice error">${esc(sched.error)}</p>`; return; }
  nav.innerHTML = sideHead('生徒のマイページ') + TABS.map( // PC では左のメニュー（2026-11-27 本人「保護者と生徒の画面も左のメニューに」）
    ([key, l]) => `<a href="#${key}" class="${page === key ? 'on' : ''}"${page === key ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[key]}</svg><span>${l}</span></a>`).join('');
  document.body.classList.add('has-tabs');
  renderBar(page);
  // プレビューでは画面に帯を出さない（本物と同じ見え方を確かめるため。本人 2026-10-09）。見分けはタブの題名だけ
  if (preview && !document.title.startsWith('（プレビュー）')) document.title = `（プレビュー）${document.title}`;
  let h = '';
  if (page === 'schedule') {
    // 予定: 月の表（保護者と同じ）。日を押すとその日の一覧、授業を押すと下から出る画面
    if (!cal) cal = monthCalendar({ today: sched.today, onChange: () => render() });
    h += cal.bar(esc, sched.permissions.events ? `<button class="ibtn" data-action="add-event" aria-label="テスト・行事を知らせる" title="テスト・行事を知らせる">${picon('plus')}</button>` : '') + noticeHtml();
    if (needCal(cal.month)) h += loadingHtml;
    else {
      const d = calData[cal.month], lessons = d.lessons.filter(l => l.status !== 'held'), events = d.events, meetings = d.meetings || [];
      // 自動では決まらない（2026-11-24 本人「自動確定しないようにしましょう」）。保護者の承認を待っている授業の数だけ（これからのもの）
      const kari = lessons.filter(l => l.status === 'proposed' && l.asked && l.date >= sched.today);
      if (kari.length) h += `<p class="notice small" style="margin:0 0 6px">保護者の承認待ち ${kari.length}件</p>`;
      const cell = date => { const ls = lessons.filter(l => l.date === date && l.status in RANK), ms = meetings.filter(m => m.date === date);
        return { lines: closedBar(d.closures, date).concat(events.filter(e => e.date <= date && date <= e.dateTo && spanMark(e, date) !== 'mid').map(e => spanMark(e, date) ? spanBar(esc(spanName(e.title)), spanMark(e, date)) : `<span class="bar ${e.kind === 'unavailable' ? 'off' : e.kind}">${esc(e.kind === 'test' && e.title ? shortTestTitle(e.title) : e.title || EVENT_KIND[e.kind])}</span>`), ls.map(l => [l.start, 0, `<span class="nm t2 r${RANK[l.status]}"><small class="tm">${l.start}</small><b>${esc(l.subject)}</b></span>`]).concat(ms.map(m => [m.start, 1, meetingChip(m)])).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]).map(x => x[2])) /* 開始時刻と科目（2026-11-03 本人「スマホ版だと開始時刻が表示されない」。保護者・スタッフの表と同じ形） */, count: ls.length + ms.length }; };
      const day = (date, first) => cal.dayHead(date, first) + dayRows(date, lessons, events, { canDelete: e => sched.permissions.events && e.createdByKind === 'student', meetings, closures: d.closures || [], chosen: date === cal.sel });
      h += cal.html(esc, { cell, day });
    }
  } else if (page === 'learning') {
    const tab = sub === 'grades' ? 'grades' : 'records';
    h += `<div class="seg" style="margin-top:10px"><a href="#learning" class="${tab === 'records' ? 'on' : ''}">記録と宿題</a><a href="#learning/grades" class="${tab === 'grades' ? 'on' : ''}">成績</a></div>${noticeHtml()}`;
    if (tab === 'records') {
      if (needLearning()) h += loadingHtml;
      else { const hw = learning.homework.filter(w => w.status !== 'confirmed'); h += secTitle(`宿題${hw.length ? ` <span class="count">${hw.length}</span>` : ''}`) + homeworkRows(hw) + secTitle('授業の記録') + recordCards(learning.records, learning.homework); }
    } else h += needGrades() ? loadingHtml : gradesView(grades, { who: 'student', dis: busy ? ' disabled' : '' });
  } else if (page === 'referral') {
    h += noticeHtml() + referralPage(esc, loadReferral(), 'student');
  } else {
    // ホーム: 次の授業（大きく）・宿題（左の丸を押して「できた」）・次のテスト
    h += `${preview ? '' : prep()}${noticeHtml()}`;
    // 次の授業は、調整中・確認待ちも入れる（印で分かるように。2026-11-27 本人「調整中であっても、次回の授業には一応反映されるように…次回の授業がなしと表記されていたので来ない、という可能性もある」）
    const next = upcoming().slice().sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    h += portalWeekBox(esc, sched.today, homeWeek(), null, next[0]); // 1 週間の予定を先頭に（2026-11-27 本人「生徒や保護者もこれを先頭に」）。次の授業は週の下に 1 行（前の大きな枠をまとめた）
    const ref = loadReferral();
    h += referralBanner(ref, 'student'); // 紹介制度のバナー（閉じられる）
    h += secTitle('宿題');
    if (needLearning()) h += loadingHtml;
    else h += homeworkRows(learning.homework.filter(w => w.status !== 'confirmed'));
    const test = sched.events.filter(e => e.kind === 'test' && e.dateTo >= sched.today)[0];
    if (test) h += secTitle('次のテスト') + `<div class="group"><div class="evrow"><span class="t">${md(test.date)}</span><span class="b"><span class="nm">${esc(test.title || 'テスト')}</span><small>${esc(daysText(test.date, sched.today) || '今日')}</small></span><span></span></div></div>`;
    { const tk = ticketsBlock(esc, loadTickets(), { fee: false }); if (tk) h += secTitle('チケット') + tk; } // チケット（残りと期限。あるときだけ）
    h += referralRow(ref);
  }
  keepSheet(app, () => { app.innerHTML = h + sheetHtml(); });
  if (page === 'schedule' && cal) cal.afterRender(render);
  const box = app.querySelector('.bsheet');
  if (box && notice && notice.kd === 'error') box.querySelector('.bsheet-body').insertAdjacentHTML('afterbegin', noticeHtml());
}
const closeSheet = () => { sheetState = null; };
function captureSheetInputs() { const s = sheetState; if (s && s.kind === 'lesson') { const el = document.getElementById('change-note'); if (el) s.note = el.value; } }
app.addEventListener('submit', ev => {
  ev.preventDefault();
  const v = Object.fromEntries(new FormData(ev.target).entries());
  if (ev.target.dataset.form === 'gr-upload') {
    const file = ev.target.querySelector('input[type=file]').files[0]; if (!file) return;
    return run(async () => { const r = await uploadFile(file, v.note || '', meta => call('student/grades/upload', { ...meta, k })); if (r.ok) { grades = null; say('成績票を送りました', 'ok'); } else say(r.error.message, 'error'); });
  }
  run(async () => { const r = await call('student/events/add', { ...v, k }); if (r.ok) { sched = null; calData = {}; closeSheet(); say('先生に知らせました', 'ok'); } else say(r.error.message, 'error'); });
});
app.addEventListener('click', ev => {
  const b = ev.target.closest('[data-action]'); if (!b) return;
  const a = b.dataset.action;
  if (cal) { const c = cal.click(a, b); if (c === 'ignore') return; if (c) return render(); } // 'ignore': 取っ手・スワイプの直後の押し（描き直さない）
  if (gradesClickShared(a, b)) return render();
  if (referralClick(a, b, render, say)) return;
  if (a === 'lesson') { sheetState = { kind: 'lesson', id: b.dataset.id, pick: '', note: '' }; return render(); }
  if (a === 'meeting') { sheetState = { kind: 'meeting', id: b.dataset.id }; return render(); }
  if (a === 'pwk-move') { const n = Number(b.dataset.n); wkOff = n ? wkOff + n : 0; return render(); }
  if (a === 'pick') { captureSheetInputs(); sheetState.pick = b.dataset.c; return render(); }
  if (a === 'late-min') { captureSheetInputs(); sheetState.lateMin = Number(b.dataset.m); return render(); }
  if (a === 'close-sheet') { closeSheet(); return render(); }
  if (a === 'add-event') { sheetState = { kind: 'event' }; return render(); }
  if (a === 'gr-open') { const win = newTab(); run(async () => { const r = await openFile(() => call('files/link', { k, id: b.dataset.id }), win); if (!r.ok) say(r.error.message, 'error'); }); return; }
  captureSheetInputs();
  run(async () => {
    let r;
    if (a === 'send-change') { const s = sheetState; if (!s || s.kind !== 'lesson' || !s.pick) return; if (s.pick === 'late' && !s.lateMin) return say('遅れる分数を選んでください', 'error'); r = await call('student/lessons/request', { k, lessonId: s.id, kind: s.pick, note: (s.note || '').trim(), ...(s.pick === 'late' ? { lateMinutes: s.lateMin } : {}) }); if (r.ok) { closeSheet(); sched = null; calData = {}; return say((r.familyTold ? '先生と保護者に連絡しました' : '先生に連絡しました') + (r.fee ? `（キャンセル料 ${Number(r.fee.amount).toLocaleString('ja-JP')}円）` : ''), 'ok'); } }
    else if (a === 'withdraw') { if (!confirm('この連絡を取り下げますか？')) return; r = await call('student/lessons/withdraw', { k, requestId: b.dataset.id }); if (r.ok) { closeSheet(); sched = null; calData = {}; return say('連絡を取り下げました', 'ok'); } }
    else if (a === 'hw-done' || a === 'hw-undo') { r = await call('student/homework/report', { k, id: b.dataset.id, undo: a === 'hw-undo' }); if (r.ok) { learning = null; return say(a === 'hw-done' ? 'できたと先生に知らせました' : '取り消しました', 'ok'); } }
    else if (a === 'del-event') { r = await call('student/events/delete', { k, id: b.dataset.id }); if (r.ok) { sched = null; calData = {}; return say('消しました', 'ok'); } }
    if (r) say(r.error.message, 'error');
  });
});
wireSheets(app);
// 画面の移り変わり: ふわっと入れ替える（対応しているブラウザだけ。「視差効果を減らす」では付けない）
// 画面に戻ってきたとき: ホームなら描き直す（開いたまま授業が終わったとき、次の授業に移すため）。入力中・下から出る画面を開いているときはそのまま
document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible' || !sched || sched.error || (location.hash.slice(1) || 'home') !== 'home' || document.querySelector('.bsheet, .panel.open') || app.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return; render(); });
window.addEventListener('hashchange', () => {
  say(''); closeSheet();
  moveView(app, 'tab', render); // 入れ替え（assets/v2/motion.js。スタッフの画面と同じ時間と曲線）
});
render();
wireSide(nav, 'sw2_side_closed_student', render); // 左のメニューを畳む・開く（PC）
