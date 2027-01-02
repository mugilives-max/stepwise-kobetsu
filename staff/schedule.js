import { automaticDeadline } from '/assets/v2/notice-view.js?v=20261027-principles';
// スタッフの画面: 予定（3段目）。月の予定表・選んだ日の授業・連絡への対応・授業を作る・休み・面談。
// 授業の入れ方は2通り（2026-10-27 本人「大雑把に言えば２通りでいい…スムーズであるというのが何よりも大事」）:
//   ① LINE・対面で合意した → 「確定」で入れる  ② 塾から日程を送る → 保護者が保護者ページで「承認する」（締め切り・自動確定なし）
// 前からの下書き・調整中は「対応すること」から進められる
// 教室管理者はすべて、講師は自分の担当の授業と自分の休みだけ。
import { STATUS, REQUEST, EVENT_KIND, mdw, endOf, statusTag, requestTags, stageLabel } from '/assets/v2/schedule-view.js?v=20261205-site';
import { nowLocal } from '/assets/v2/cancel-rate.js?v=20261028-r16b';
import { spanMark, spanBar, spanName, spanUntil, SPAN_LABEL } from '/assets/v2/event-span.js?v=20261221-schoolev';
import { RANK, startChips } from '/assets/v2/month-chips.js?v=20261120-mixpair';
import { dayNum, holidayTag, holidayLabel, holidayGap } from '/assets/v2/holidays.js?v=20270102-holiday';

let month = null, data = null, sel = null, sheet = null, families = null, loadedFor = '';
let wantPublish = null; // アラート（未公開）から来たとき、読み込みのあとでその授業だけの画面を開く（2026-11-27 本人「押すと下書きが全部出る画面に移るのは感覚と違う。価値もない」）
let wantTodo = false, loading = false; // loading: 「更新」で読み直している間 // 「ホーム」から来たとき、読み込みのあとで対応することの一覧を開く
// スマホ（ライフベアの形）: はじめは月全体。日付を押すと、その週が一番上まで滑り上がり、下から一覧が出る（2週分）。同じ日をもう一度押すか取っ手で月全体に戻る
let calOpen = true, wasOpen = true, calH = null, calTop = null, shownSel = '';
const phone = () => matchMedia('(max-width: 719px)').matches;
// 新しい決まりの取消料（規約案 第4〜7条）の授業か。授業の日が cancelRuleFrom 以降で、その生徒の適用の月に入っている（家族ごと。cf/v2/plan-calc.mjs usesRate と同じ）
const rateRule = l => { const m = data && data.rateMonths && data.rateMonths[l.studentId]; return !!(data && data.cancelRuleFrom && m && l.date >= data.cancelRuleFrom && l.date.slice(0, 7) >= m); };
// sheet: 下から出る画面。{ kind: 'lesson', id, edit, cancel, tardy, decide } / { kind: 'create' } / { kind: 'off' } / { kind: 'meeting' } / { kind: 'todo' } / { kind: 'line', title, text }（LINE に貼る文）
const ymOf = d => d.slice(0, 7);
const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)); return t.toISOString().slice(0, 7); };
const gridStart = ym => { const first = new Date(ym + '-01T00:00:00Z'); return new Date(first - first.getUTCDay() * 86400e3).toISOString().slice(0, 10); };
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
export function resetSchedule() { data = null; loadedFor = ''; sheet = null; cache = {}; }
// 「対応すること」で印を外した授業（下書き・調整中）。既定は全部入れる
const unpicked = new Set();
// 取っ手・スワイプのすぐあとの日のマスの押しは、描き直す前に捨てる（描き直すと広がる途中の窓が戻ってちらつく。2026-11-30）
export const scheduleIgnores = a => a === 'sch-day' && Date.now() - swipeAt < 400;
export function schedulePick(id, on) { if (on) unpicked.delete(id); else unpicked.add(id); }
// 下書き（今日以降は全部。古い応答なら表示中の月の分）と、調整中（今日以降は全部）
// アラートから開いた画面では、その授業だけを扱う（見えていない下書きをまとめて出さない）
const inScope = l => !sheet || sheet.kind !== 'publish' || sheet.ids.includes(l.id);
const heldLessons = () => data.heldAll || data.lessons.filter(l => l.status === 'held');
const adjustingLessons = () => data.adjustingAll || data.lessons.filter(l => l.status === 'proposed' && !l.asked && l.date >= data.today);
// まだ確定していない授業のうち、確認待ちで 5 日以内のものと、日付を過ぎたもの（調整中で今日以降のものは「調整中」にまとめて出す）。自動では確定しない（2026-11-24 本人）
const unsettledLessons = () => (data.unsettledAll || []).filter(l => l.asked || l.date < data.today);
const soon = l => l.date <= addDays(data.today, 5); // 5 日以内（調整中のままなら確認をお願いするか、合意を記録して確定）
// 月ごとに読んだ予定をとっておく（スワイプで月を変えたとき、すぐ出せるように。前後の月は先に読んでおく）。予定を変えたら捨てる
let cache = {}, swipeAt = 0, slideIn = '', gradeOf = {};

function prefetchNear(ctx) {
  for (const m of [addMonths(month, -1), addMonths(month, 1)]) {
    if (cache[m]) continue;
    const from = gridStart(m); ctx.call('schedule/staff/range', { from, to: addDays(from, 41) }).then(r => { if (r.ok && !cache[m]) cache[m] = r; });
  }
}
async function load(ctx) {
  const from = gridStart(month), to = addDays(from, 41);
  loadedFor = month;
  const r = await ctx.call('schedule/staff/range', { from, to });
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); const t = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); data = { lessons: [], openRequests: [], events: [], unavailability: [], meetings: [], students: [], staff: [], kinds: ['通常'], today: t, error: true }; if (!sel) sel = t; } // 読めなくても画面は出す（エラーを見せる）
  else { data = r; cache[month] = r; if (!sel) sel = r.today; prefetchNear(ctx); }
  ctx.render();
}

// 月の表に出す短い名前: 姓。同じ姓の生徒がいれば名
function shortNames() {
  const fam = {}; data.students.forEach(s => { const f = s.name.split(' ')[0]; fam[f] = (fam[f] || 0) + 1; });
  return Object.fromEntries(data.students.map(s => { const [f, g] = s.name.split(' '); return [s.id, fam[f] > 1 && g ? g : f]; }));
}

// 1 人の生徒の予定（生徒の画面の「予定」タブ。2026-11-03 本人「普通に生徒のカレンダーを表示したい」）: 同じ予定表を、その生徒の授業・テスト・面談だけにして描く。
// 読み込みと操作（授業を押したときの画面など）は予定表と共通。マスには名前の代わりに科目を出す
let only = '', fullData = null;
const onlyView = (d, sid) => { const fam = (d.students.find(s => s.id === sid) || {}).familyId, mine = l => l.studentId === sid;
  return { ...d, lessons: d.lessons.filter(mine), events: d.events.filter(mine), openRequests: d.openRequests.filter(mine), meetings: d.meetings.filter(m => fam && m.familyId === fam),
    unavailability: d.unavailability.filter(o => !o.staffId), heldAll: d.heldAll && d.heldAll.filter(mine), adjustingAll: d.adjustingAll && d.adjustingAll.filter(mine) }; };
export function schedulePage(ctx, me, r = {}) {
  only = r.student || '';
  try { return monthPage(ctx, me, r); } finally { if (fullData) { data = fullData; fullData = null; } } // 描いたら全員の予定に戻す（操作は全員の予定で探す）
}
function monthPage(ctx, me, r) {
  const { esc } = ctx, manager = me.roles.includes('manager');
  // 「ホーム」の対応すること（連絡・調整中）から来たら、対応することの一覧を開く。閉じたあとまた開かないよう、アドレスは #schedule に戻す
  if (r.open === 'todo') { wantTodo = true; history.replaceState(null, '', '#schedule'); }
  if (r.publish && r.publish.length) { wantPublish = r.publish; history.replaceState(null, '', '#schedule'); }
  // 「ホーム」のアラート（重複）から来たら、その日を選んで開く。アドレスは #schedule に戻す
  if (/^\d{4}-\d{2}-\d{2}$/.test(r.day || '')) { sel = r.day; month = r.day.slice(0, 7); sheet = null; history.replaceState(null, '', '#schedule'); }
  if (!month) month = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
  if ((!data || loadedFor !== month) && cache[month]) { data = cache[month]; loadedFor = month; prefetchNear(ctx); } // 先に読んであった月はすぐ出す
  if (!data || loadedFor !== month) { if (loadedFor !== month) load(ctx); return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>'; }
  if (only) { fullData = data; data = onlyView(data, only); }
  if (wantPublish) { sheet = { kind: 'publish', ids: wantPublish }; wantPublish = null; }
  if (wantTodo) { wantTodo = false; sheet = { kind: 'todo' }; } // 読み込みが済んでから開く（読み込み前の初期化で閉じられないように）
  gradeOf = only ? {} : Object.fromEntries(data.students.map(s => [s.id, s.grade || '']));
  const nameOf = Object.fromEntries(data.students.map(s => [s.id, s.name])), staffOf = Object.fromEntries(data.staff.map(s => [s.id, s.name])), short = shortNames();
  const held = {}; heldLessons().forEach(l => { held[l.studentId] = (held[l.studentId] || 0) + 1; });
  const adjusting = {}; adjustingLessons().forEach(l => { adjusting[l.studentId] = (adjusting[l.studentId] || 0) + 1; });
  const todo = manager ? data.openRequests.length + new Set(Object.keys(held).concat(Object.keys(adjusting))).size + unsettledLessons().length : 0;
  // 上の帯: 月の切り替え・今日・対応すること・作る
  let h = `<div class="sch-bar"><button class="icon" data-action="sch-month" data-n="-1" aria-label="前の月">‹</button><strong class="sch-month">${Number(month.slice(0, 4))}年${Number(month.slice(5))}月</strong><button class="icon" data-action="sch-month" data-n="1" aria-label="次の月">›</button>
    <button class="small-btn" data-action="sch-today">今日</button><button class="small-btn" data-action="sch-reload"${loading ? ' disabled' : ''}>${loading ? '読み込み中' : '更新'}</button><span style="flex:1"></span>
    ${manager && data.openRequests.length ? `<button class="small-btn warn" data-action="skr-list">保護者からの連絡 ${data.openRequests.length}</button>` : ''}
    ${manager && askCount() ? `<button class="small-btn" data-action="ska-list">承認のお願い ${askCount()}</button>` : ''}
    ${todo ? `<button class="small-btn warn" data-action="sch-sheet" data-k="todo">対応すること ${todo}</button>` : ''}
    <button class="small-btn primary" data-action="sch-sheet" data-k="${manager ? 'create' : 'off'}">＋ ${manager ? '授業' : '休み'}</button></div>`;
  if (!data.live) h += '<p class="small muted" style="margin:2px 0 6px">切り替え前：Google カレンダーへの登録と保護者へのメールはしません。</p>';
  h += ctx.notice();
  h += '<div class="sch">';
  // 月の表
  h += `<div class="cal-win">`;
  h += '<div class="month2">' + ['日', '月', '火', '水', '木', '金', '土'].map((w, i) => `<div class="wd${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}">${w}</div>`).join('');
  const start = gridStart(month);
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i === 35 && ymOf(d) !== month) break; // 6週目がまるごと次の月なら描かない
    const ls = data.lessons.filter(l => l.date === d && l.status in RANK);
    // テスト・行事の帯に誰のかを添える（2人まで。3人以上は人数。2026-10-31 本人「期末テスト（佐藤）が欲しい」）。
    // 括弧は幅を食うので、面談と同じく空けて並べる（2026-11-01 本人「面談と同じような表示に」）。人数は「（4）」（2026-12-21 本人「×4 よりも（4）の方が分かりやすい」）
    // テストは学年ごとに 1 本の帯で「中3北辰」（2026-11-20 本人「北辰×3 ではなく学年とテスト名」）。1 人だけのテストは名前も添える（「中3期末 佐藤」）
    const whose = g => { if (only) return ''; const n = g.items.map(e => short[e.studentId] || '').filter(Boolean);
      if (g.kind === 'test') return g.items.length === 1 && n.length ? ' ' + esc(n[0]) : '';
      return n.length && n.length <= 2 ? ' ' + esc(n.join('・')) : g.items.length > 1 ? `（${g.items.length}）` : ''; };
    const bars = groupEvents(data.events.filter(e => e.date <= d && d <= e.dateTo && e.kind !== 'unavailable'), gradeOf).filter(g => spanMark(g, d) !== 'mid').map(g => g.kind === 'event' ? (spanMark(g, d) ? spanBar(esc(spanName(g.title)), spanMark(g, d)) : spanBar(esc(bandLabel(g)) + whose(g), '')) : `<span class="bar ${g.kind}">${esc(bandLabel(g))}${whose(g)}</span>`)
      .concat(data.unavailability.filter(o => o.date === d && !(o.staffId && data.unavailability.some(x => x.date === d && !x.staffId && !x.start))).map(o => `<span class="bar off">${o.staffId ? '休み' : '休校'}</span>`))
      .concat(data.meetings.filter(m => m.date === d).map(m => `<span class="bar meeting">面談${m.withLabel ? ' ' + esc(String(m.withLabel).split(/[\s　]/)[0]) : ''}</span>`));
    // 開始時刻と名前だけ。同じ開始時刻は1行に「13:00 一郎・佐藤」。色は授業ごとの段階（assets/v2/month-chips.js）
    const chips = startChips(ls, l => only ? l.subject : short[l.studentId] || '', esc);
    // マスに出す行の数（2026-10-27 本人「授業が多すぎて表示がうまくできない」）: パソコンは5つ、スマホは2つまで出し、それより多いときは「+n」（途中で切らない）
    const lines = bars.concat(chips), cap = phone() ? 3 : 6, shown = lines.length > cap ? lines.slice(0, cap - 1) : lines, more = lines.length - shown.length;
    h += `<button class="cell${ymOf(d) !== month ? ' out' : ''}${d === sel ? ' sel' + (shownSel && shownSel !== sel ? ' enter' : '') : ''}${d === data.today ? ' today' : ''}" data-action="sch-day" data-date="${d}" aria-label="${mdw(d)}${holidayLabel(d)} 授業${ls.length}件">`
      + `${dayNum(d)}${shown.join('')}${more > 0 ? `<span class="more">+${more}</span>` : ''}</button>`;
  }
  h += '</div></div>' + holidayGap(month);
  if (!calOpen || !phone()) h += `<div class="cal-handle" role="separator" aria-label="押すか下へ引くと月全体に戻る"><span></span></div>`; // 取っ手: 下へ引くか、押すと閉じる（月全体へ）
  const changed = shownSel && shownSel !== sel; shownSel = sel;
  const showDay = !calOpen || !phone(), leaving = calOpen && !wasOpen && phone();
  const agenda = phone() && (showDay || leaving);
  if (showDay || leaving) h += `<div class="sch-day${agenda ? ' agenda' : ''}${changed && showDay && !wasOpen ? ' enter' : ''}${leaving ? ' leaving' : ''}">${dayPanel(ctx, me, manager, nameOf, staffOf, agenda)}</div>`;
  h += '</div>';
  animCal(ctx);
  if (sheet) h += sheetHtml(ctx, me, manager, nameOf, staffOf, held, adjusting);
  return h;
}

// スマホの一覧（agenda）: 高さを画面の下まで、選んだ日を一番上に。スクロールで一番上に来た日を「選んだ日」にし、表の印と窓（2週分）も合わせる。描き直さない
function bindAgenda() {
  const day = document.querySelector('.sch-day.agenda'), win = document.querySelector('.cal-win');
  if (!day || !win || day.classList.contains('leaving')) return;
  const fit = () => { if (!day.isConnected) return; const nav = document.querySelector('nav#nav'), navH = nav && getComputedStyle(nav).position === 'fixed' ? nav.offsetHeight : 0; day.style.height = Math.max(180, innerHeight - day.getBoundingClientRect().top - navH - 4) + 'px'; };
  fit(); setTimeout(fit, 450); // カレンダーが2週分に縮み終わったあとにもう一度
  const head = day.querySelector(`.agenda-day[data-day="${sel}"]`); if (head) day.scrollTop = head.offsetTop;
  let ticking = false;
  day.onscroll = () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      let cur = null; for (const el of day.querySelectorAll('.agenda-day')) { if (el.offsetTop <= day.scrollTop + 8) cur = el; else break; }
      const d = cur && cur.dataset.day; if (!d || d === sel) return;
      sel = d; shownSel = d;
      win.querySelectorAll('.cell.sel').forEach(c => c.classList.remove('sel', 'enter'));
      const cell = win.querySelector(`.cell[data-date="${d}"]`); if (!cell) return; cell.classList.add('sel');
      const wd = win.querySelector('.wd'), wdH = wd ? wd.offsetHeight : 0;
      if (cell.offsetTop < win.scrollTop + wdH || cell.offsetTop + cell.offsetHeight > win.scrollTop + win.clientHeight) { const top = Math.max(0, cell.offsetTop - wdH); win.scrollTo({ top, behavior: 'smooth' }); calTop = top; }
    });
  };
}
// スマホ: カレンダーの窓の高さと位置を、前の形から新しい形へ 0.38秒で動かす（最初は速く、最後はゆっくり）。一覧は下から出入りする
let animPending = false;
function animCal(ctx) {
  setTimeout(() => { bindDrag(ctx); bindSwipe(ctx); bindAgenda(); }, 0); // 描くたびに、取っ手と月の表に指の動きを付ける（動きの途中でも）
  if (animPending) return; animPending = true; // 続けて描き直しても、最後に描いた画面で1回だけ動かす
  requestAnimationFrame(() => {
    animPending = false;
    const win = document.querySelector('.cal-win'); if (!win) return;
    if (!phone()) { win.style.maxHeight = ''; wasOpen = calOpen; return; }
    const wd = win.querySelector('.wd'), cell = win.querySelector('.cell.sel') || win.querySelector('.cell.today') || win.querySelector('.cell');
    const wdH = wd ? wd.offsetHeight : 0, rowH = cell ? cell.offsetHeight : 74, full = win.scrollHeight;
    const toH = calOpen ? full : wdH + 2 * rowH, toTop = calOpen ? 0 : Math.max(0, (cell ? cell.offsetTop : 0) - wdH);
    const fromH = calH === null ? toH : calH, fromTop = calTop === null ? toTop : calTop;
    const day = document.querySelector('.sch-day'), opening = !calOpen && wasOpen;
    calH = toH; calTop = toTop; wasOpen = calOpen;
    const done = () => { win.style.maxHeight = calOpen ? 'none' : toH + 'px'; win.scrollTop = toTop; };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || (Math.abs(fromH - toH) < 2 && Math.abs(fromTop - toTop) < 2)) { done(); if (day && day.classList.contains('leaving')) day.remove(); return; }
    const ms = 380, ease = q => 1 - Math.pow(1 - q, 3), t0 = performance.now();
    win.style.maxHeight = fromH + 'px'; win.scrollTop = fromTop;
    const step = now => { const q = Math.min(1, (now - t0) / ms), e = ease(q); win.style.maxHeight = fromH + (toH - fromH) * e + 'px'; win.scrollTop = fromTop + (toTop - fromTop) * e; if (q < 1) requestAnimationFrame(step); else done(); };
    requestAnimationFrame(step);
    if (day && opening) day.animate([{ transform: 'translateY(60vh)', opacity: .6 }, { transform: 'none', opacity: 1 }], { duration: ms, easing: 'cubic-bezier(.32, .72, 0, 1)' });
    if (day && day.classList.contains('leaving')) day.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(60vh)', opacity: 0 }], { duration: 300, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }).onfinish = () => day.remove();
    win.addEventListener('scroll', () => { if (!calOpen) calTop = win.scrollTop; }, { passive: true });
  });
}
// 月の表を左右にスワイプ: 指に付いて動き、2割以上か素早く払えば次（左へ）・前（右へ）の月へ滑って替わる。足りなければ戻る
const EASE = 'cubic-bezier(.32, .72, 0, 1)';
function bindSwipe(ctx) {
  const win = document.querySelector('.cal-win'), grid = win && win.querySelector('.month2'); if (!grid) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (slideIn && !still) grid.animate([{ transform: `translateX(${slideIn === 'next' ? 60 : -60}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: EASE });
  slideIn = '';
  let x0 = null, y0 = 0, dx = 0, horiz = null, lastX = 0, lastT = 0, v = 0;
  win.onpointerdown = e => { if (e.pointerType === 'mouse') return; x0 = lastX = e.clientX; y0 = e.clientY; dx = 0; v = 0; horiz = null; lastT = e.timeStamp; };
  win.onpointermove = e => {
    if (x0 === null) return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (horiz === null && Math.abs(ddx) + Math.abs(ddy) > 10) horiz = Math.abs(ddx) > Math.abs(ddy) * 1.2;
    if (!horiz) return;
    dx = ddx; v = (e.clientX - lastX) / Math.max(1, e.timeStamp - lastT); lastX = e.clientX; lastT = e.timeStamp;
    grid.style.transform = `translateX(${dx}px)`; grid.style.opacity = String(1 - Math.min(.5, Math.abs(dx) / win.offsetWidth * .7));
  };
  const end = () => {
    if (x0 === null) return; x0 = null; if (!horiz) return; swipeAt = Date.now();
    const W = win.offsetWidth, go = Math.abs(dx) > W * .2 || (Math.abs(v) > .4 && Math.abs(dx) > 24), dir = dx < 0 ? 'next' : 'prev';
    const a = grid.animate([{ transform: `translateX(${dx}px)`, opacity: Number(grid.style.opacity || 1) }, go ? { transform: `translateX(${dx < 0 ? -W : W}px)`, opacity: 0 } : { transform: 'none', opacity: 1 }],
      { duration: still ? 1 : go ? 200 : 240, easing: go ? 'cubic-bezier(.4, 0, 1, 1)' : EASE, fill: 'forwards' });
    let finished = false; // 動きが止まっても（画面が描かれていないときなど）、少し待てば必ず月を替える
    const fin = () => {
      if (finished) return; finished = true;
      if (!go) { grid.style.transform = ''; grid.style.opacity = ''; a.cancel(); return; }
      month = addMonths(month, dir === 'next' ? 1 : -1); sel = month + '-01'; sheet = null;
      calOpen = true; wasOpen = true; calH = null; calTop = null; slideIn = dir; ctx.render();
    };
    a.onfinish = fin; setTimeout(fin, (still ? 1 : go ? 200 : 240) + 150);
  };
  win.onpointerup = end; win.onpointercancel = end;
}
// 取っ手を下へ引く: 引いた分だけカレンダーが広がり、一覧は薄くなる。約70px 以上か、素早く払ったら閉じて月全体へ。足りなければ元へ戻る
function bindDrag(ctx) {
  const hd = document.querySelector('.cal-handle'), win = document.querySelector('.cal-win'), day = document.querySelector('.sch-day');
  if (!hd || !win || !day || calOpen || !phone()) return;
  let y0 = null, dy = 0, lastY = 0, lastT = 0, v = 0, twoH = 0, full = 0, top0 = 0;
  const apply = d => { const q = Math.min(1, d / Math.max(1, full - twoH)); win.style.maxHeight = twoH + (full - twoH) * q + 'px'; win.scrollTop = top0 * (1 - q); day.style.opacity = String(1 - q * 0.7); };
  hd.onpointerdown = e => { y0 = lastY = e.clientY; lastT = e.timeStamp; dy = 0; v = 0; twoH = win.offsetHeight; full = win.scrollHeight; top0 = win.scrollTop; try { hd.setPointerCapture(e.pointerId); } catch {} hd.classList.add('grab'); };
  hd.onpointermove = e => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); v = (e.clientY - lastY) / Math.max(1, e.timeStamp - lastT); lastY = e.clientY; lastT = e.timeStamp; apply(dy); };
  const end = e => {
    if (y0 === null) return; y0 = null; hd.classList.remove('grab'); swipeAt = Date.now(); // 取っ手を離した押しは、日のマスに届かせない
    const close = dy > 70 || (v > 0.5 && dy > 16) || (dy < 6 && e && e.type === 'pointerup'), // 押しただけでも月全体へ（2026-10-27 本人「タップするだけで下にバーが下がるように」）
      fromD = dy, toD = close ? Math.max(1, full - twoH) : 0, ms = close ? 260 : 220, t0 = performance.now(), ease = q => 1 - Math.pow(1 - q, 3);
    const step = now => {
      const q = Math.min(1, (now - t0) / ms); apply(fromD + (toD - fromD) * ease(q));
      if (q < 1) return requestAnimationFrame(step);
      if (close) { calOpen = true; wasOpen = true; calH = full; calTop = 0; swipeAt = Date.now(); ctx.render(); } else { day.style.opacity = ''; } // 広げた直後に指の下へ来たマスを選ばない
    };
    requestAnimationFrame(step);
  };
  hd.onpointerup = end; hd.onpointercancel = end;
}
// 選んだ日の一覧と、そのあとの6日（1行ずつ。押すと下から詳しい画面）
// スマホで週の表示のとき（agenda）は、表の範囲の日をすべて並べ、一覧の中でスクロールして前後の日も見られる。
// スクロールに合わせて、表の選んだ日も動く（bindAgenda。2026-10-30 本人「下から出てくるバーの中でスクロールして、前後の予定も見れるようにしたい」）
function dayPanel(ctx, me, manager, nameOf, staffOf, agenda = false) {
  const last = addDays(gridStart(month), 41);
  if (agenda) {
    const first = gridStart(month), n = ymOf(addDays(first, 35)) !== month ? 35 : 42; let h = '';
    for (let i = 0; i < n; i++) { const d = addDays(first, i); h += `<section class="agenda-day" data-day="${d}">${oneDay(ctx, me, manager, nameOf, staffOf, d, true)}</section>`; }
    return h;
  }
  let h = oneDay(ctx, me, manager, nameOf, staffOf, sel, true);
  for (let i = 1; i <= 6; i++) { const d = addDays(sel, i); if (d > last) break; h += oneDay(ctx, me, manager, nameOf, staffOf, d, false); }
  return h;
}
function oneDay(ctx, me, manager, nameOf, staffOf, d, first) {
  const { esc } = ctx;
  const ls = data.lessons.filter(l => l.date === d).sort((a, b) => a.start.localeCompare(b.start)), offs = data.unavailability.filter(o => o.date === d), evs = groupEvents(data.events.filter(e => e.date <= d && d <= e.dateTo && spanMark(e, d) !== 'mid'), gradeOf), mts = data.meetings.filter(m => m.date === d);
  let h = first ? `<div class="day-title"><strong>${mdw(d)}</strong>${holidayTag(d)}<span style="flex:1"></span>${manager ? `<button class="small-btn" data-action="sch-sheet" data-k="create" data-date="${d}">${d < data.today ? '＋ 実施した授業を登録' : '＋ この日に授業'}</button>` : ''}</div>`
    : `<button class="day-band" data-action="sch-day" data-date="${d}">${mdw(d)}${holidayTag(d)}</button>`;
  // 長い期間（冬休みなど）の間の日は、選んだ日にだけ薄い 1 行で「冬休み（1/7 まで）4人」
  if (d === sel) groupEvents(data.events.filter(e => spanMark(e, d) === 'mid' && e.date <= d && d <= e.dateTo)).forEach(g => { h += `<p class="muted small" style="margin:6px 2px">${esc(spanUntil(g))}${only ? '' : g.items.length > 1 ? ` ${g.items.length}人` : ' ' + esc(g.items[0].studentName || '')}</p>`; });
  if (!ls.length && !offs.length && !evs.length && !mts.length) return h + `<p class="muted small"${first ? '' : ' style="margin:4px 2px 8px"'}>予定はありません。</p>`;
  h += '<div class="rows">';
  // テストは「中3北辰　北辰テスト（3年6回）」だけ。押すと受ける生徒・期間の詳細（2026-11-20 本人「一覧の行に生徒名を全部並べない」）
  evs.filter(g => g.kind === 'test').forEach(g => { h += `<button class="ev test" data-action="sch-ev-open" data-ids="${esc(g.items.map(e => e.id).join(','))}"><span class="t">${g.start ? g.start + '〜' : '終日'}</span><span class="b">${esc(bandLabel(g))}　${esc(g.title)}</span><span class="go">›</span></button>`; });
  evs.filter(g => g.kind !== 'test').forEach(g => {
    // 学校の行事（室長業務 → 学校の行事）は、押すとその画面へ。生徒ごとには消せない
    const mark = spanMark(g, d), school = g.items.every(e => e.schoolEventId), names = g.items.map(e => e.studentName).filter(Boolean);
    const body = `<span><strong>${esc(g.title)}</strong>${mark ? ' ' + SPAN_LABEL[mark] : ''}</span><small class="muted">${esc(names.join('・'))}</small>`;
    if (school) { h += manager ? `<a class="ev event" href="#schools" style="text-decoration:none"><span class="t">終日</span><span class="b">${body}</span><span class="go">›</span></a>` : `<div class="ev event"><span class="t">終日</span><span class="b">${body}</span><span></span></div>`; return; }
    if (g.kind === 'event') { h += `<div class="ev event"><span class="t">${g.start ? g.start + '〜' : '終日'}</span><span class="b">${body}</span>${manager ? `<button class="x" data-action="sch-ev-del" data-ids="${esc(g.items.map(e => e.id).join(','))}" data-n="${g.items.length}" aria-label="消す"${ctx.dis()}>×</button>` : ''}</div>`; return; }
    h += `<div class="ev ${g.kind}"><span class="t">${g.start ? g.start + '〜' : '終日'}</span><span class="b">${EVENT_KIND[g.kind]}：${esc(names.join('・'))} ${esc(g.title)}</span>${manager ? `<button class="x" data-action="sch-ev-del" data-ids="${esc(g.items.map(e => e.id).join(','))}" data-n="${g.items.length}" aria-label="消す"${ctx.dis()}>×</button>` : ''}</div>`; });
  offs.forEach(o => { h += `<div class="ev off"><span class="t">${o.start ? o.start + '〜' + o.end : '終日'}</span><span class="b">${o.staffId ? '休み：' + esc(staffOf[o.staffId] || '') : o.start ? '休み：教室全体' : '休校'} ${esc(o.note)}</span>${manager || o.staffId === me.id ? `<button class="x" data-action="sch-off-del" data-id="${esc(o.id)}" aria-label="消す"${ctx.dis()}>×</button>` : ''}</div>`; });
  // 面談は授業の行と同じ形：時刻は 2 段、1 行目は相手と「面談」、2 行目に題名（2026-11-27 本人「見た目が整っていない」）
  mts.forEach(m => {
    const note = String(m.title || '').replace(/^面談\s*/, '').replace(/^[（(](.*)[）)]$/, '$1');
    // 押すと面談の画面（記録を書く・取りやめる。2026-11-27 本人「面談の記録を残せる場所」）
    h += `<button class="ev meeting" data-action="sch-mt-open" data-id="${esc(m.id)}"><span class="t">${m.start}<small>〜${endOf(m.start, m.minutes)}</small></span>`
      + `<span class="b"><span><strong>${esc(m.withLabel || m.withName || '')}</strong> 面談${m.deliveryMode === 'online' ? ' <small class="muted">オンライン</small>' : ''}${m.record ? ' <span class="tag gray">記録</span>' : ''}</span>${note ? `<small class="muted">${esc(note)}</small>` : ''}</span>`
      + `<span class="go">›</span></button>`;
  });
  ls.forEach(l => {
    h += `<button class="lesson s-${l.status}" data-action="sch-open" data-id="${esc(l.id)}"><span class="t">${l.start}<small>〜${endOf(l.start, l.minutes)}</small></span>`
      + `<span class="b"><span><strong>${esc(nameOf[l.studentId] || '')}</strong> ${esc(l.subject)}${l.kind !== '通常' ? '<small>（' + esc(l.kind) + '）</small>' : ''}${l.deliveryMode === 'online' ? ' <small class="muted">オンライン</small>' : ''}</span>`
      + `<span class="tags">${statusTag(l)}${requestTags(l)}<small class="muted">${esc(staffOf[l.staffId] || '担当未定')}</small></span></span><span class="go">›</span></button>`;
  });
  return h + '</div>';
}

// 下から出る画面（パソコンでは真ん中に出る）
function sheetHtml(ctx, me, manager, nameOf, staffOf, held, adjusting) {
  const { esc } = ctx;
  let title = '', body = '';
  if (sheet.kind === 'lesson') {
    const l = lessonById(sheet.id); if (!l) { sheet = null; return ''; }
    const past = l.date <= data.today, mine = manager || l.staffId === me.id;
    title = `${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)}`;
    body = `<div class="stack" style="margin:0"><div><strong style="font-size:17px">${esc(nameOf[l.studentId] || '')}</strong> ${esc(l.subject)}${l.kind !== '通常' ? '（' + esc(l.kind) + '）' : ''}</div>
      <div>${statusTag(l)}${l.autoDone ? '<span class="tag gray">自動</span>' : ''}${manager && (l.requests || []).some(r => r.status === 'open') && !sheet.edit ? '' : requestTags(l)}${l.lateStart ? '<span class="tag gray">当日の時間変更</span>' : ''}${l.lostMinutes ? `<span class="tag warn">遅刻 ${l.lostMinutes}分</span>` : ''}${l.noCharge ? '<span class="tag gray">請求しない</span>' : ''}${l.ticket ? '<span class="tag gray">チケット</span>' : ''}</div>
      <div class="small muted">担当 ${esc(staffOf[l.staffId] || '未定')}・${l.deliveryMode === 'online' ? 'オンライン' : '対面'}${l.meetUrl ? `・<a href="${esc(l.meetUrl)}" target="_blank" rel="noopener">Meet を開く</a>` : ''}${l.note ? '<br>メモ：' + esc(l.note) : ''}${['decided', 'done'].includes(l.status) && l.agreement ? '<br>確定のもと：' + esc(l.agreement) : ''}${l.voided && !l.history ? `<br>取り消し：${esc(jstText(l.voidedAt))}${l.voidReason ? '・' + esc(l.voidReason) : ''}` : ''}</div>`;
    if (sheet.edit) {
      const ask = manager ? (l.requests || []).filter(r => r.status === 'open' && r.note) : [];
      body += ask.map(r => `<blockquote class="req-note" style="margin:4px 0"><span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}" style="margin-right:6px">${REQUEST[r.kind]}</span>${esc(r.note)}</blockquote>`).join('') + editForm(ctx, l);
    }
    else if (sheet.offer) {
      const ask = (l.requests || []).filter(r => r.status === 'open' && r.kind === 'move' && r.note);
      body += ask.map(r => `<blockquote class="req-note" style="margin:4px 0"><span class="tag warn" style="margin-right:6px">${REQUEST[r.kind]}</span>${esc(r.note)}</blockquote>`).join('') + offerForm(ctx, l);
    }
    else if (sheet.decide) body += decideForm(ctx, l);
    else if (sheet.cancel) body += cancelForm(ctx, l);
    else if (sheet.tardy) body += tardyForm(ctx, l);
    else if (sheet.swap) body += swapForm(ctx, l);
    else if (sheet.void) body += voidForm(ctx, l);
    else {
      const main = [], sub = [], danger = [];
      const future = l.date >= data.today;
      if (manager && future && l.status === 'held') main.push(`<button data-action="sch-show-one" data-id="${esc(l.id)}"${ctx.dis()}>調整中として見せる</button>`);
      if(manager && future && l.status==='proposed' && l.asked && l.confirmBy && (!['sent','external'].includes(l.noticeState) || !automaticDeadline(l))) main.push('<p class="notice">自動確定を保留中（通知の確認待ち）</p><button data-action="sch-renotify" data-id="'+esc(l.id)+'">再案内・回答期間を確認</button>');
      if (manager && future && (l.status === 'held' || (l.status === 'proposed' && !l.asked))) main.push(`<button data-action="sch-ask-one" data-id="${esc(l.id)}"${ctx.dis()}>保護者に承認をお願いする</button>`);
      if (manager && ['held', 'proposed'].includes(l.status)) main.push(`<button class="primary" data-action="sch-decide" data-id="${esc(l.id)}"${ctx.dis()}>確定する</button>`);
      if (l.status === 'decided' && past && mine) main.push(`<button class="primary" data-action="sch-done" data-id="${esc(l.id)}"${ctx.dis()}>実施済みにする</button>`);
      if (['decided', 'done'].includes(l.status) && past && mine) main.push(`<a class="btn" href="#record=${encodeURIComponent(l.id)}">記録を書く</a>`);
      if (manager && (['held', 'proposed', 'decided'].includes(l.status) || (l.status === 'done' && !l.locked))) sub.push(`<button data-action="sch-edit" data-id="${esc(l.id)}"${ctx.dis()}>日時・内容を直す</button>`);
      if (manager && l.status === 'proposed') sub.push(`<button data-action="sch-unsend" data-id="${esc(l.id)}"${ctx.dis()}>下書きに戻す</button>`);
      // その場で、この授業の代わりに授業をした（規約下書き 第11条3項）
      if (manager && l.status === 'decided' && Date.now() < Date.parse(l.date + 'T' + l.start + ':00+09:00')) sub.push(`<button data-action="sch-swap" data-id="${esc(l.id)}"${ctx.dis()}>代わりに実施した</button>`);
      if (manager && (['proposed', 'decided'].includes(l.status) || (l.status === 'done' && !l.locked))) sub.push(`<button data-action="sch-rest" data-id="${esc(l.id)}"${ctx.dis()}>お休みにする</button>`);
      if (['decided', 'done'].includes(l.status) && mine && rateRule(l) && Date.now() >= Date.parse(l.date + 'T' + l.start + ':00+09:00')) sub.push(`<button data-action="sch-tardy" data-id="${esc(l.id)}"${ctx.dis()}>${l.lostMinutes ? '遅刻を直す' : '遅刻を記録'}</button>`);
      // 登録の取り消し（2026-12-05 本人）: お休み（生徒が休んだ記録）とは別に、登録そのものを無かったことにする。実施済みも。請求・給与に入った授業はサーバーが理由を返す
      if (manager && !l.voided && ['proposed', 'decided', 'done'].includes(l.status)) sub.push(`<button data-action="sch-void" data-id="${esc(l.id)}"${ctx.dis()}>登録の取り消し</button>`);
      if (manager && l.undoTo) main.push(`<button data-action="sch-unrest" data-id="${esc(l.id)}"${ctx.dis()}>${STATUS[l.undoTo][1]}に戻す</button>`);
      if (manager && l.voided) main.push(`<button data-action="sch-unvoid" data-id="${esc(l.id)}"${ctx.dis()}>登録に戻す</button>`);
      // 請求しない（2026-11-03 本人）: 決定・実施済みで、まだ請求していない授業
      if (manager && ['decided', 'done'].includes(l.status) && !l.locked) sub.push(`<button data-action="sch-charge" data-id="${esc(l.id)}" data-v="${l.noCharge ? '' : '1'}"${ctx.dis()}>${l.noCharge ? '請求に戻す' : '請求しない'}</button>`);
      // チケットを使う・外す（2026-12-09 本人。cf/v2/tickets.mjs）: 期限内のチケットがある生徒の、まだ請求していない授業。使うと、その回はチケットの 1 回の授業料
      if (manager && !l.locked && !l.voided && l.kind !== '体験' && ['held', 'proposed', 'decided', 'done'].includes(l.status) && (l.ticket || (data.students.find(x => x.id === l.studentId) || {}).ticket)) sub.push(`<button data-action="sch-ticket" data-id="${esc(l.id)}" data-v="${l.ticket ? '' : '1'}"${ctx.dis()}>${l.ticket ? 'チケットを外す' : 'チケットを使う'}</button>`);
      if (manager && (l.status === 'decided' || (l.status === 'done' && !l.locked))) danger.push(`<button class="danger" data-action="sch-cancel" data-id="${esc(l.id)}"${ctx.dis()}>キャンセルにする</button>`);
      if (manager && l.status !== 'done') danger.push(`<button class="danger" data-action="sch-delete" data-id="${esc(l.id)}"${ctx.dis()}>削除（入力ミス）</button>`);
      // 済んでいない連絡（日時の変更・遅れる・キャンセル）があれば、それを主題にする（2026-11-30 本人「いま日時変更をお願いされてるんだから、それを主題とした内容が表示されるべき」）。
      // 連絡の中身・誰から・いつと、その連絡への操作を上に。授業のほかの操作は下に畳む
      const open = manager ? (l.requests || []).filter(r => r.status === 'open') : [];
      if (open.length) {
        const jst = t => new Date(Date.parse(t) + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/');
        const o = l.offer, when = x => `${mdw(x.date)} ${x.start}〜${endOf(x.start, x.minutes)}`;
        const offerState = r => r.kind !== 'move' || l.status !== 'decided' || !o ? ''
          : o.status === 'open' ? `<div class="req-offer"><span class="tag ask">返事待ち</span> 案 <b>${esc(when(o))}</b> を送りました</div>`
          : `<div class="req-offer"><span class="tag danger">見送り</span> 案 ${esc(when(o))} は見送られました${o.answerNote ? `<blockquote class="req-note">${esc(o.answerNote)}</blockquote>` : ''}</div>`;
        const acts = r => r.kind === 'move' && l.status === 'decided' ? (o && o.status === 'open'
            ? `<button data-action="sch-offer" data-id="${esc(l.id)}"${ctx.dis()}>別の案を出す</button><button data-action="sch-offer-withdraw" data-id="${esc(o.id)}"${ctx.dis()}>案を取り下げる</button>`
            : `<button class="primary" data-action="sch-offer" data-id="${esc(l.id)}"${ctx.dis()}>${o ? '別の日時を提案する' : '新しい日時を提案する'}</button><button data-action="sch-resolve" data-id="${esc(r.id)}"${ctx.dis()}>このままにして済みにする</button>`)
          : r.kind === 'move' ? `<button class="primary" data-action="sch-edit" data-id="${esc(l.id)}"${ctx.dis()}>日時を直す</button><button data-action="sch-resolve" data-id="${esc(r.id)}"${ctx.dis()}>このままにして済みにする</button>`
          : r.kind === 'late' ? `<button class="primary" data-action="sch-edit" data-id="${esc(l.id)}"${ctx.dis()}>開始の時刻を直す</button><button data-action="sch-resolve" data-id="${esc(r.id)}"${ctx.dis()}>了解して済みにする</button>`
          : `<button class="primary" data-action="sch-resolve" data-id="${esc(r.id)}"${ctx.dis()}>確認して済みにする</button>`;
        body += open.map(r => `<section class="req-focus"><div class="req-title"><span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}">${REQUEST[r.kind]}</span><span class="small muted">${r.fromKind === 'family' ? '保護者' : r.fromKind === 'student' ? '生徒' : 'スタッフ'}・${esc(jst(r.receivedAt))}</span></div>`
          + `${r.note ? `<blockquote class="req-note">${esc(r.note)}</blockquote>` : ''}${offerState(r)}<div class="row">${acts(r)}</div></section>`).join('')
          + `<details class="small req-more"><summary class="muted">この授業のそのほかの操作</summary><div class="stack" style="margin-top:8px">${[...main, ...sub, ...danger].length ? `<div class="row">${[...main, ...sub, ...danger].join('')}</div>` : ''}</div></details>`;
      } else
      body += (main.length ? `<div class="row">${main.join('')}</div>` : '') + (sub.length ? `<div class="row">${sub.join('')}</div>` : '')
        + (danger.length ? `<details class="small"><summary class="muted">そのほかの操作</summary><div class="row" style="margin-top:8px">${danger.join('')}</div></details>` : '');
      if (manager && l.history) body += historyHtml(ctx, l, staffOf);
    }
    body += '</div>';
  } else if (sheet.kind === 'event') {
    const items = sheet.ids.map(id => data.events.find(e => e.id === id)).filter(Boolean); if (!items.length) { sheet = null; return ''; }
    const e0 = items[0], g = { kind: e0.kind, title: e0.title, grade: gradeOf[e0.studentId] || '' };
    title = bandLabel(g);
    const period = (e0.date === e0.dateTo ? mdw(e0.date) : `${mdw(e0.date)}〜${mdw(e0.dateTo)}`) + (e0.start ? ` ${e0.start}${e0.end ? '〜' + e0.end : '〜'}` : '（終日）');
    body = `<div class="stack" style="margin:0"><div><strong style="font-size:17px">${esc(e0.title || EVENT_KIND[e0.kind])}</strong> <span class="tag gray">${esc(EVENT_KIND[e0.kind])}</span></div>
      <div class="small muted">${esc(period)}</div>
      <div><div class="small muted">受ける生徒（${items.length}人）</div><div>${items.map(e => esc(nameOf[e.studentId] || e.studentName || '')).join('<br>')}</div></div>
      ${manager ? `<details class="small"><summary class="muted">そのほかの操作</summary><div class="row" style="margin-top:8px"><button class="danger" data-action="sch-ev-del" data-ids="${esc(items.map(e => e.id).join(','))}" data-n="${items.length}"${ctx.dis()}>${items.length > 1 ? `${items.length}人分を消す` : '消す'}</button></div></details>` : ''}</div>`;
  } else if (sheet.kind === 'create') { title = '授業を作る'; body = createForm(ctx, me); }
  else if (sheet.kind === 'off') { title = '休みを登録'; body = offForm(ctx, me, manager); }
  else if (sheet.kind === 'meeting') { title = '面談を登録'; body = meetingForm(ctx); }
  else if (sheet.kind === 'mt') {
    const m = (data.meetings || []).find(x => x.id === sheet.id); if (!m) { sheet = null; return ''; }
    title = `${mdw(m.date)} ${m.start}〜${endOf(m.start, m.minutes)}`;
    const rec = m.record;
    body = `<div class="stack" style="margin:0"><div><strong style="font-size:17px">${esc(m.withLabel || m.withName || '')}</strong> ${esc(m.title || '面談')}</div>
      <div class="small muted">${esc(staffOf[m.staffId] || '')}・${m.deliveryMode === 'online' ? 'オンライン' : '対面'}${m.meetUrl ? `・<a href="${esc(m.meetUrl)}" target="_blank" rel="noopener">Meet を開く</a>` : ''}</div>
      ${sheet.write || !rec ? `<form class="stack" data-form="sch-mt-rec" data-id="${esc(m.id)}" data-version="${rec ? rec.version : ''}" style="margin:0"><label>面談の記録<textarea name="body" rows="7" maxlength="4000" required>${esc(rec ? rec.body : '')}</textarea></label><div class="row"><button class="primary"${ctx.dis()}>保存</button>${rec ? '<button type="button" data-action="sch-mt-write">やめる</button>' : ''}</div></form>`
        : `<div><div class="row" style="align-items:center"><strong style="flex:1">面談の記録</strong><button type="button" class="small-btn" data-action="sch-mt-write">直す</button></div><p class="mt-rec">${esc(rec.body)}</p></div>`}
      ${m.familyId ? `<p class="small" style="margin:0">${(data.students || []).filter(s => s.familyId === m.familyId).map(s => `<a href="#student=${encodeURIComponent(s.id)}/grades/meetings">これまでの面談の記録</a>`).slice(0, 1).join('')}</p>` : ''}
      <details class="small"><summary class="muted">そのほかの操作</summary><div class="row" style="margin-top:8px"><button class="danger" data-action="sch-mt-cancel" data-id="${esc(m.id)}"${ctx.dis()}>面談を取りやめる</button></div></details></div>`;
  }
  else if (sheet.kind === 'todo') {
    title = '対応すること';
    body = (data.openRequests.length ? `<h2 style="margin-top:0">生徒・保護者からの連絡（${data.openRequests.length}件）</h2><div class="list">` + data.openRequests.map(r => `<div><div><span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}">${REQUEST[r.kind]}</span> <strong>${esc(r.studentName)}</strong> ${mdw(r.date)} ${r.start} ${esc(r.subject)}
      <div class="small">${esc(r.note || '')}<span class="muted">（${r.fromKind === 'family' ? '保護者' : r.fromKind === 'student' ? '生徒' : 'スタッフ'}・${esc(new Date(Date.parse(r.receivedAt) + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' '))}）</span></div>
      ${r.kind === 'cancel' ? `<div class="small muted">${rateRule(r) ? 'キャンセル料は連絡の時刻で計算済み（請求）' : 'キャンセル料は請求で決める'}</div>` : ''}</div>
      <div class="row"><button data-action="sch-goto" data-date="${r.date}" data-id="${esc(r.lessonId || '')}">授業を開く</button><button data-action="sch-resolve" data-id="${esc(r.id)}"${ctx.dis()}>済みにする</button></div></div>`).join('') + '</div>' : '')
      + (unsettledLessons().length ? `<h2${data.openRequests.length ? '' : ' style="margin-top:0"'}>まだ確定していない授業</h2><div class="list">` + unsettledLessons().map(l => `<div><div><strong>${esc(l.studentName)}</strong> ${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)} ${esc(l.subject)} <span class="tag ${l.date < data.today ? 'danger' : 'warn'}">${l.date < data.today ? '日付を過ぎた' : '確認待ち'}</span></div>
      <div class="row"><button data-action="sch-goto" data-date="${l.date}" data-id="${esc(l.id)}">授業を開く</button></div></div>`).join('') + '</div>' : '')
      + (Object.keys(held).length ? `<h2>下書き</h2>` + Object.keys(held).map(sid => stageGroup(ctx, sid, nameOf, 'held')).join('') : '')
      + (Object.keys(adjusting).length ? `<h2>調整中</h2>` + Object.keys(adjusting).map(sid => stageGroup(ctx, sid, nameOf, 'adjusting')).join('') : '');
  } else if (sheet.kind === 'publish') {
    // アラート（未公開）の授業だけ。保護者のページに出ていない下書きを、その場で調整中として見せるか承認をお願いする
    const ls = heldLessons().filter(inScope), sids = [...new Set(ls.map(l => l.studentId))];
    if (!ls.length) { sheet = null; return ''; }
    title = '保護者に見せていない授業';
    body = sids.map(sid => stageGroup(ctx, sid, nameOf, 'held')).join('');
  } else if (sheet.kind === 'moveMany') { title = 'まとめて日時を直す'; body = moveManyHtml(ctx); }
  else if (sheet.kind === 'line') {
    title = sheet.title || 'LINE に貼る文';
    body = `<p class="small" style="margin:0 0 6px">保護者にメールを送りました。LINE に貼る文：</p>
      <textarea class="line-copy" readonly>${esc(sheet.text)}</textarea><div class="row" style="margin-top:8px"><button class="primary" data-action="sch-copy">コピーする</button><button data-action="sch-close">閉じる</button></div>`;
  }
  const tabs = (manager && ['create', 'off', 'meeting'].includes(sheet.kind)) ? `<div class="seg">${[['create', '授業'], ['off', '休み'], ['meeting', '面談']].map(([k, lb]) => `<button class="${sheet.kind === k ? 'on' : ''}" data-action="sch-sheet" data-k="${k}">${lb}</button>`).join('')}</div>` : '';
  return `<div class="overlay" data-action="sch-close"></div><section class="bsheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"></div><div class="bsheet-head"><strong>${esc(title)}</strong><button class="icon" data-action="sch-close" aria-label="閉じる">×</button></div>${tabs}<div class="bsheet-body">${body}</div></section>`;
}

// 下書き・調整中（生徒ごと）。授業ごとに印を付けて、印のある授業だけを進める
function stageGroup(ctx, sid, nameOf, stage) {
  const { esc } = ctx, mine = (stage === 'held' ? heldLessons() : adjustingLessons()).filter(l => l.studentId === sid && inScope(l)), picked = mine.filter(l => !unpicked.has(l.id));
  const trial = !!(data.students.find(x => x.id === sid) || {}).trial;
  const rows = mine.map(l => `<label class="small" style="display:flex;gap:8px;align-items:center;padding:4px 0"><input type="checkbox" data-hpick="${esc(l.id)}"${unpicked.has(l.id) ? '' : ' checked'} style="width:auto">
    <span>${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)} ${esc(l.subject)}${l.kind && l.kind !== '通常' ? ` <span class="tag gray">${esc(l.kind)}</span>` : ''}${/^MCP で保存/.test(l.note || '') ? ' <span class="tag">AI が保存</span>' : ''}${soon(l) ? ' <span class="tag warn">5日以内</span>' : ''}</span></label>`).join('');
  const n = picked.length, dis = n ? ctx.dis() : ' disabled';
  const free = picked.every(l => l.kind === '体験'); // 入塾前: 体験だけなら確定にできる。ほかの種類は入塾の手続きのあと
  const buttons = (stage === 'held' ? `<button data-action="sch-show" data-sid="${esc(sid)}"${dis}>選んだ ${n}件を調整中として見せる</button>` : '')
      + (trial ? (n && !free ? '<span class="small muted">体験のほかの授業の確定は、入塾の手続きのあと</span>' : `<button class="primary" data-action="sch-ask" data-sid="${esc(sid)}" data-stage="${stage}"${dis}>選んだ ${n}件を確定にする</button>`)
        : `<button class="primary" data-action="sch-ask" data-sid="${esc(sid)}" data-stage="${stage}"${dis}>選んだ ${n}件の承認をお願いする</button>`);
  return `<div class="held-group" style="margin:8px 0;padding:10px 12px;border:1px solid var(--line);border-radius:10px"><div style="display:flex;align-items:center;gap:8px"><strong>${esc(nameOf[sid] || '')}</strong>${trial ? ' <span class="tag gray">入塾前</span>' : ''}</div>${rows}
    <div class="row" style="margin-top:6px">${buttons}</div></div>`;
}
// 確定する: 合意の記録（LINE・電話・面談で合意したとき。規約 r9 第14条1項）
function decideForm(ctx, l) {
  return `<form class="stack" data-form="sch-decide" data-id="${ctx.esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <label>合意の記録<input name="agreement" maxlength="200" placeholder="例: LINE 10/16 お母さんと合意"></label>
    <p class="small muted" style="margin:0">カレンダーに入ります。保護者へのメールは送りません。</p>
    <div class="row"><button class="primary"${ctx.dis()}>確定する</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}

const minutesOptions = v => [30, 45, 60, 90, 120, 150, 180, 210, 240, 270, 300, 360, 390, 420, 480].map(m => `<option value="${m}"${m === Number(v) ? ' selected' : ''}>${m >= 120 ? `${m}分（${Math.floor(m / 60)}時間${m % 60 ? m % 60 + '分' : ''}）` : m + '分'}</option>`).join('');
const staffOptions = (ctx, v) => '<option value="">未定</option>' + data.staff.filter(s => s.teacher).map(s => `<option value="${ctx.esc(s.id)}"${s.id === v ? ' selected' : ''}>${ctx.esc(s.name)}</option>`).join('');
const kindOptions = (ctx, v) => [...new Set([...data.kinds, ...(v ? [v] : [])])].map(k => `<option${k === v ? ' selected' : ''}>${ctx.esc(k)}</option>`).join('');
// 授業を作るときの初期値（2026-11-24 本人の承認「点検の 21」）: その生徒のこの120日の授業から、同じ曜日でその日にまだ入っていない時刻の授業。同じ曜日がなければいちばん新しい授業
function usualFor(sid, date) {
  const slots = (data.usual || {})[sid] || [];
  if (!slots.length) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return slots[0];
  const dow = new Date(date + 'T00:00:00Z').getUTCDay(), same = slots.filter(x => x.dow === dow).sort((a, b) => a.start.localeCompare(b.start));
  const taken = new Set(data.lessons.filter(l => l.studentId === sid && l.date === date && ['held', 'proposed', 'decided', 'done'].includes(l.status)).map(l => l.start));
  return same.find(x => !taken.has(x.start)) || same[0] || slots[0];
}
const FILL = ['start', 'minutes', 'subject', 'kind', 'deliveryMode', 'staffId'];
// 生徒か日付を変えたら、自分で変えていない欄だけ入れ直す（staff/app.js の change から）
export function scheduleCreateChange(el) {
  const f = el.closest('form[data-form="sch-create"]');
  if (!f || !data) return;
  if (['studentId', 'kind'].includes(el.name)) syncTrial(f);
  if (!['studentId', 'date'].includes(el.name)) { if (FILL.includes(el.name)) f.dataset['set' + el.name] = '1'; return; }
  const u = usualFor(f.elements.studentId.value, f.elements.date.value);
  if (!u) return;
  for (const k of FILL) {
    const input = f.elements[k], v = String(u[k] ?? '');
    if (!input || f.dataset['set' + k] || (k === 'kind' && ![...input.options].some(o => o.value === v)) || (k === 'staffId' && ![...input.options].some(o => o.value === v))) continue;
    input.value = v;
  }
  syncTrial(f);
}
// 入塾前の生徒を選んだとき（2026-12-26 本人）: 種類に「体験」を出し、入れ方は種類で決まる（体験＝そのまま確定、ほか＝調整中。確定は入塾のあと）
const TRIAL_HINT = { free: '体験は無料です。そのまま確定で入ります（お知らせなし）。', wait: '入塾前なので、調整中で入ります（お知らせなし）。確定は入塾の手続きのあとです。', past: '入塾前の生徒は、体験のほかの授業を実施済みで登録できません。' };
const isTrial = sid => !!((data && data.students || []).find(x => x.id === sid) || {}).trial;
function syncTrial(f) {
  const kind = f.elements.kind, trial = isTrial(f.elements.studentId.value), has = [...kind.options].find(o => o.value === '体験'), hint = f.querySelector('.trial-hint'), seg = f.querySelector('.send-seg');
  if (trial && !has) kind.add(new Option('体験', '体験'));
  if (!trial && has && !data.kinds.includes('体験')) has.remove(); // 選んでいたら先頭（通常）に戻る
  hint.style.display = trial ? 'block' : 'none'; hint.textContent = kind.value === '体験' ? TRIAL_HINT.free : seg ? TRIAL_HINT.wait : TRIAL_HINT.past;
  if (seg) seg.style.display = trial ? 'none' : '';
}
function createForm(ctx, me) {
  const { esc } = ctx, past = !!sel && sel < data.today;
  const first = data.students.find(x => !x.trial) || data.students[0], u = first ? usualFor(first.id, sel) || {} : {};
  const staffPick = u.staffId && data.staff.some(x => x.id === u.staffId && x.teacher) ? u.staffId : me.id;
  return `<form class="stack" data-form="sch-create" style="margin:0">
    <label>生徒<select name="studentId" required>${data.students.map(s => `<option value="${esc(s.id)}"${s.ticket ? ' data-ticket="1"' : ''}${first && s.id === first.id ? ' selected' : ''}>${esc(s.name)}${s.trial ? '（入塾前）' : ''}</option>`).join('')}</select></label>
    <p class="small muted trial-hint" style="${first && first.trial ? 'display:block' : ''}">${first && first.trial ? (past ? TRIAL_HINT.past : TRIAL_HINT.wait) : ''}</p>
    <label class="checks ticket-pick"><label><input type="checkbox" name="ticket" value="1"> チケットを使う</label></label>
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${sel || ''}" required></label><label style="flex:1">開始<input type="time" name="start" value="${esc(u.start || '17:00')}" step="300" required></label><label style="flex:1">長さ<select name="minutes">${minutesOptions(u.minutes || 90)}</select></label></div>
    <div class="row"><label style="flex:1">科目<input name="subject" maxlength="30" required placeholder="数学" value="${esc(u.subject || '')}"></label><label style="flex:1">種類<select name="kind">${kindOptions(ctx, data.kinds.includes(u.kind) ? u.kind : '通常')}${first && first.trial && !data.kinds.includes('体験') ? '<option>体験</option>' : ''}</select></label>
      <label style="flex:1">形式<select name="deliveryMode"><option value="in_person">対面</option><option value="online"${(u.deliveryMode || (first && first.deliveryMode)) === 'online' ? ' selected' : ''}>オンライン</option></select></label></div>
    <div class="row"><label style="flex:1">担当<select name="staffId">${staffOptions(ctx, staffPick)}</select></label><label style="flex:1">くり返し<select name="repeat">${[1, 2, 3, 4, 5, 8, 12].map(n => `<option value="${n}">${n === 1 ? 'この日だけ' : '毎週×' + n + '回'}</option>`).join('')}</select></label></div>
    ${past ? '<input type="hidden" name="send" value="done"><p class="small muted">実施済みとして登録します。</p>'
      : '<div class="send-seg" role="radiogroup" aria-label="入れ方"' + (first && first.trial ? ' style="display:none"' : '') + '><label><input type="radio" name="send" value="decide" checked> 確定で入れる<small>LINE・対面で合意した</small></label><label><input type="radio" name="send" value="ask"> 保護者に承認をお願いする<small>メールで日程を送る</small></label></div>'}
    <div class="row"><button class="primary"${ctx.dis()}>作る</button></div></form>`;
}
// 一緒に動かせる授業: 同じ家族の、同じ日の、まだ終わっていない授業（2026-12-09 本人。同じ日の 2 コマを 1 件ずつ動かすと、保護者にお知らせが 2 通届いた）
const MOVABLE = ['held', 'proposed', 'decided'];
const familyOf = sid => ((data.students || []).find(s => s.id === sid) || {}).familyId || '';
const moveMates = l => !MOVABLE.includes(l.status) || !familyOf(l.studentId) ? [] : data.lessons.filter(x => x.id !== l.id && x.date === l.date && MOVABLE.includes(x.status) && !x.voided && familyOf(x.studentId) === familyOf(l.studentId))
  .sort((x, y) => x.start.localeCompare(y.start));
const toMin = hm => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
const hmOf = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const whenText = x => `${mdw(x.date)} ${x.start}〜${endOf(x.start, x.minutes)}`;
function editForm(ctx, l) {
  const after = Date.now() > Date.parse(l.date + 'T23:00:00+09:00') - 86400e3;
  const mates = moveMates(l), sib = mates.some(x => x.studentId !== l.studentId), nameOf = sid => ((data.students || []).find(s => s.id === sid) || {}).name || '';
  return `<form class="stack sch-edit" data-form="sch-update" data-id="${ctx.esc(l.id)}" data-version="${l.version}"${l.status === 'decided' ? ` data-mail-if-moved="${ctx.esc(l.date)}|${ctx.esc(l.start)}|${l.minutes}"` : ''} style="margin:8px 0 0">
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${l.date}"></label><label style="flex:1">開始<input type="time" name="start" value="${l.start}" step="300"></label><label style="flex:1">長さ<select name="minutes">${minutesOptions(l.minutes)}</select></label></div>
    ${mates.length ? `<fieldset class="move-with"><legend>同じ日の授業も一緒に動かす</legend>${mates.map(x => `<label><input type="checkbox" data-with="${ctx.esc(x.id)}"> ${x.start}〜${endOf(x.start, x.minutes)} ${sib ? ctx.esc(nameOf(x.studentId)) + ' ' : ''}${ctx.esc(x.subject)}</label>`).join('')}</fieldset>` : ''}
    <div class="row"><label style="flex:1">科目<input name="subject" maxlength="30" value="${ctx.esc(l.subject)}"></label><label style="flex:1">種類<select name="kind">${kindOptions(ctx, l.kind)}${isTrial(l.studentId) && l.kind !== '体験' && !data.kinds.includes('体験') ? '<option>体験</option>' : ''}</select></label>
      <label style="flex:1">形式<select name="deliveryMode"><option value="in_person"${l.deliveryMode === 'in_person' ? ' selected' : ''}>対面</option><option value="online"${l.deliveryMode === 'online' ? ' selected' : ''}>オンライン</option></select></label></div>
    <label>担当<select name="staffId">${staffOptions(ctx, l.staffId)}</select></label>
    <label>メモ（スタッフだけ）<input name="note" maxlength="1000" value="${ctx.esc(l.note || '')}"></label>
    ${l.status === 'proposed' && l.asked ? '<p class="small muted" style="margin:0">日時を変えると調整中に戻ります（締め切りを外す・メールなし）。</p>' : l.status === 'proposed' ? '<p class="small muted" style="margin:0">日時を変えても保護者へのメールは出ません。</p>' : l.status === 'decided' ? '<p class="small muted" style="margin:0">日時を変えると、その場で確定し、保護者にお知らせが届きます（LINE・電話などで合意済みのとき）。合意がまだなら「新しい日時を提案する」。</p>' : ''}
    ${l.status === 'decided' && after ? (rateRule(l)
      ? `<label class="checks"><label><input type="checkbox" name="lateStart"> 生徒の申し出で開始を遅らせる（遅らせた分の取消料がかかります）</label></label>
        <label>申し出を受けた時刻（空なら連絡の時刻か今）<input type="datetime-local" name="receivedAt"></label>`
      : '<label class="checks"><label><input type="checkbox" name="lateStart"> 当日の開始時刻の変更として記録する（料金は変えない）</label></label>') : ''}
    <div class="row"><button class="primary"${ctx.dis()}>保存</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
// 日時の変更の案（確定した授業）。保護者が承認したら日時が変わる。承認までは今の日時のまま
function offerForm(ctx, l) {
  const o = l.offer && l.offer.status === 'open' ? l.offer : null, d = o || l;
  return `<form class="stack sch-edit" data-form="sch-offer" data-id="${ctx.esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <div class="row"><label>日付<input type="date" name="date" value="${d.date}"></label><label>開始<input type="time" name="start" value="${d.start}" step="300"></label><label>長さ<select name="minutes">${minutesOptions(d.minutes)}</select></label></div>
    <label>保護者への一言（なくてもよい）<input name="note" maxlength="500" value="" placeholder="例：27日は空きがないため、28日はいかがでしょうか"></label>
    <p class="small muted" style="margin:0">保護者に案が届き、承認されると日時が変わります。承認までは今の日時のままです。${o ? '前の案は取り下げます。' : ''}</p>
    <div class="row"><button class="primary"${ctx.dis()}>案を送る</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
// 登録の取り消し: 押す前に、起きることを 1 行で確かめる。保護者には何も届かない
const jstText = t => t ? new Date(Date.parse(t) + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') : '';
function voidForm(ctx, l) {
  return `<form class="stack" data-form="sch-void" data-id="${ctx.esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <p class="small" style="margin:0">請求・回数・カレンダーから外れます。保護者への連絡は出ません。</p>
    <label>理由（なくてもよい）<input name="reason" maxlength="200" placeholder="例：来られなくなった"></label>
    <div class="row"><button class="danger"${ctx.dis()}>登録を取り消す</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
// 授業の履歴（cf/v2/lesson-history.mjs）: 直したことがある授業だけ。新しい順に、左に日時、右に「何から何へ」・理由・だれが。
// 理由は押して選ぶだけ（選ばなくてもよい）。いちばん新しい直しにだけ選ぶ所を出す（日時の変更はよくあるので、押したときに開く）
const REASONS = { rest: ['体調不良', '生徒の都合', '塾の都合', '行っていなかった'], void: ['行っていなかった', '入力の間違い', '生徒の都合', '塾の都合'], charge: ['塾の都合', '生徒の都合', '入力の間違い'], move: ['生徒の都合', '体調不良', '塾の都合', '入力の間違い'] };
function historyHtml(ctx, l, staffOf) {
  const { esc } = ctx, arrow = '<span class="to" aria-label="から">→</span>';
  const st = s => s === 'voided' ? '取り消し' : (STATUS[s] || ['', s])[1];
  const show = { status: st, subject: v => v, kind: v => v, deliveryMode: v => v === 'online' ? 'オンライン' : '対面', staffId: v => staffOf[v] || '担当未定' };
  const line = c => {
    if (c.k === 'charge') return c.to ? '請求しない' + arrow + '請求する' : '請求する' + arrow + '請求しない';
    if (c.k === 'when') return c.from ? `<span class="nb">${whenText(c.from)}</span>${arrow}<span class="nb">${whenText(c.to)}</span>` : '日時の変更';
    return (c.from ? esc(show[c.k](c.from)) + arrow : '') + esc(show[c.k](c.to));
  };
  return `<section class="lh"><h3>履歴</h3><ol>${l.history.slice().reverse().map(e => {
    const open = e.ask && (sheet.reason || (!e.reason && e.ask !== 'move'));
    return `<li><time>${esc(jstText(e.at).replace(/^0/, '').replace('/0', '/'))}</time><div><div>${e.changes.map(c => `<div class="ch">${line(c)}</div>`).join('')}</div>`
      + `<div class="small muted">${[e.reason && !open ? `<span class="why">${esc(e.reason)}</span>` : '', e.swap ? `${mdw(e.swap.date)} ${esc(e.swap.start)} に代わりに実施` : '', e.amount ? `キャンセル料 ${yen(e.amount)}` : '', esc(e.who)].filter(Boolean).join('・')}${e.ask && !open ? `<button class="link" data-action="sch-why-open">理由を${e.reason ? '直す' : '選ぶ'}</button>` : ''}</div>`
      + (open ? `<div class="why-pick" role="group" aria-label="理由">${REASONS[e.ask].map(r => `<button class="small-btn${r === e.reason ? ' on' : ''}" aria-pressed="${r === e.reason}" data-action="sch-why" data-id="${esc(l.id)}" data-event="${e.id}" data-v="${r === e.reason ? '' : r}"${ctx.dis()}>${r}</button>`).join('')}</div>` : '') + '</div></li>';
  }).join('')}</ol></section>`;
}
// キャンセル（新しい決まり）: 連絡を受けた時刻で取消料が決まる。LINE などで受けた時刻を入れる
function cancelForm(ctx, l) {
  return `<form class="stack" data-form="sch-cancel" data-id="${ctx.esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <p class="small" style="margin:0">キャンセル料は連絡を受けた時刻で決まります（前日23時〜開始3時間前は25%、開始時刻で100%まで上がる）。前日23時までの連絡は「お休みにする」。</p>
    <label>連絡を受けた時刻<input type="datetime-local" name="receivedAt" value="${nowLocal()}"></label>
    <label class="checks"><label><input type="checkbox" name="noNotice"> 連絡がなかった（無断欠席。100%）</label></label>
    <div class="row"><button class="danger"${ctx.dis()}>キャンセルにする</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
// 遅刻（新しい決まり）: 予定の時刻に終わる。遅れた分は授業料に入れず、遅れるという連絡を受けた時刻の率で取消料
// 代わりに実施した: 行った授業（今日まで・予定の授業の長さまで）を入れる。予定の授業はお休みになり、保護者にメール 1 通
function swapForm(ctx, l) {
  const { esc } = ctx, t = new Date(Date.now() + 9 * 3600e3), hm = String(t.getUTCHours()).padStart(2, '0') + ':' + String(Math.floor(t.getUTCMinutes() / 5) * 5).padStart(2, '0');
  const mins = [30, 45, 60, 90, 120, 150, 180, 210, 240].filter(m => m <= Number(l.minutes));
  if (!mins.includes(Number(l.minutes))) mins.push(Number(l.minutes));
  return `<form class="stack" data-form="sch-swap" data-id="${esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <div class="row"><label style="flex:1">行った日<input type="date" name="date" value="${data.today}" max="${data.today}" required></label><label style="flex:1">開始<input type="time" name="start" value="${hm}" step="300" required></label><label style="flex:1">長さ<select name="minutes">${mins.map(m => `<option value="${m}"${m === Number(l.minutes) ? ' selected' : ''}>${m}分</option>`).join('')}</select></label></div>
    <div class="row"><label style="flex:1">科目<input name="subject" maxlength="30" required value="${esc(l.subject)}"></label><label style="flex:1">形式<select name="deliveryMode"><option value="in_person"${l.deliveryMode === 'online' ? '' : ' selected'}>対面</option><option value="online"${l.deliveryMode === 'online' ? ' selected' : ''}>オンライン</option></select></label><label style="flex:1">担当<select name="staffId">${staffOptions(ctx, l.staffId)}</select></label></div>
    <p class="small muted" style="margin:0">この授業（${mdw(l.date)} ${l.start}）はお休みになります。保護者にメールでお知らせします。</p>
    <div class="row"><button class="primary"${ctx.dis()}>実施済みで入れる</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
function tardyForm(ctx, l) {
  return `<form class="stack" data-form="sch-tardy" data-id="${ctx.esc(l.id)}" data-version="${l.version}" style="margin:8px 0 0">
    <p class="small" style="margin:0">終わりは予定どおり ${endOf(l.start, l.minutes)}。遅れた分は授業料でなく取消料になります（0分で取り消し）。</p>
    <label>遅れた分数<input type="number" name="lateMinutes" min="0" max="${l.minutes - 1}" step="1" value="${l.lostMinutes || ''}" required inputmode="numeric"></label>
    <label>遅れるという連絡を受けた時刻（なければ空）<input type="datetime-local" name="receivedAt"></label>
    <div class="row"><button class="primary"${ctx.dis()}>記録する</button><button type="button" data-action="sch-edit-cancel">やめる</button></div></form>`;
}
function offForm(ctx, me, manager) {
  return `<form class="stack" data-form="sch-off" style="margin:0">${manager ? `<label>だれの休み<select name="staffId"><option value="">教室全体（休校。保護者・生徒の予定にも出る）</option>${data.staff.map(s => `<option value="${ctx.esc(s.id)}"${s.id === me.id ? ' selected' : ''}>${ctx.esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${sel || ''}" required></label><label style="flex:1">開始（終日なら空）<input type="time" name="start"></label><label style="flex:1">終了<input type="time" name="end"></label></div>
    <label>メモ（生徒には見せない）<input name="note" maxlength="100"></label><div class="row"><button class="primary"${ctx.dis()}>登録する</button></div></form>`;
}
// 面談の「生徒」の欄（2026-12-04 本人「足す」）: きょうだいのいる家族だけ出す。決めなければ家族の面談（保護者と、その家族の生徒みんなの予定に出る）。
// 生徒を選ぶと、保護者とその生徒の予定にだけ出る（きょうだいには出ない）。生徒が 1 人の家族は、決めなくても同じなので欄を出さない
const meetingKids = fid => { const f = (families || []).find(x => x.id === fid); return f ? (f.students || []).filter(s => s.status !== 'left') : []; };
const meetingKidOptions = (esc, kids) => '<option value="">決めない（家族の面談）</option>' + kids.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
// 相手（家族）を変えたら、生徒の欄を入れ直す（staff/app.js の change から）
export function scheduleMeetingChange(el, esc) {
  const f = el.closest('form[data-form="sch-meeting"]');
  if (!f || el.name !== 'familyId') return;
  const kids = meetingKids(el.value), box = f.querySelector('.mt-kid');
  f.elements.studentId.innerHTML = meetingKidOptions(esc, kids);
  box.style.display = kids.length > 1 ? '' : 'none';
}
function meetingForm(ctx) {
  if (!families) { ctx.call('admin/families/list').then(r => { families = r.ok ? r.families : []; ctx.render(); }); return '<p class="muted">読み込んでいます…</p>'; }
  return `<form class="stack" data-form="sch-meeting" style="margin:0"><label>相手<select name="familyId">${families.map(f => `<option value="${ctx.esc(f.id)}">${ctx.esc(f.name)}</option>`).join('')}<option value="">登録していない人（問い合わせ・体験前）</option></select></label>
    ${(kids => `<label class="mt-kid"${kids.length > 1 ? '' : ' style="display:none"'}>生徒<select name="studentId">${meetingKidOptions(ctx.esc, kids)}</select></label>`)(meetingKids(families[0] ? families[0].id : ''))}
    <label class="mt-with">名前<input name="withName" maxlength="60" placeholder="例: 田中さん（体験前の面談）"></label>
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${sel || ''}" required></label><label style="flex:1">開始<input type="time" name="start" value="19:00" step="300" required></label><label style="flex:1">長さ<select name="minutes">${[15, 20, 30, 45, 60].map(m => `<option value="${m}"${m === 30 ? ' selected' : ''}>${m}分</option>`).join('')}</select></label></div>
    <div class="row"><label style="flex:1">形式<select name="deliveryMode"><option value="in_person">対面</option><option value="online">オンライン（Meet）</option></select></label><label style="flex:2">題名<input name="title" value="面談" maxlength="60"></label></div>
    <div class="row"><button class="primary"${ctx.dis()}>登録する</button></div></form>`;
}

const yen = n => Number(n).toLocaleString('ja-JP') + '円';
const lessonById = id => (data && data.lessons ? data.lessons.find(l => l.id === id) : null); // ほかの画面のボタン（data-id つき）でも落ちないように
const values = el => Object.fromEntries(new FormData(el).entries());
// ---- 承認のお願い（#schedule/ask・#schedule/ask=<生徒>）----
// 2026-11-30 本人「対応することってわかりづらいので、それとは別に承諾のお願いを出せるようにしてほしい」。受講計画書の契約者ごとのページと同じ形：
// 一覧は生徒ごとに 1 行（まだ承認をお願いしていない今日以降の下書き・調整中。体験は除く）。押すと生徒のページで、授業・届け先・届く文を見てから「承認をお願いする」
let askPrev = null, askDone = ''; // askDone: 送ったあと、一覧に戻って出す一言（画面を移ると消える一言の代わり）
const askable = () => [...heldLessons(), ...adjustingLessons()].filter(l => l.date >= data.today && !(data.students.find(s => s.id === l.studentId) || {}).trial);
const askCount = () => new Set(askable().map(l => l.studentId)).size;
export function scheduleAskPage(ctx, sid = '') {
  const { esc } = ctx;
  if (!month) month = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
  if ((!data || loadedFor !== month) && cache[month]) { data = cache[month]; loadedFor = month; }
  if (!data || loadedFor !== month) { if (loadedFor !== month) load(ctx); return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>'; }
  const all = askable().sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start)), nameOf = Object.fromEntries(data.students.map(s => [s.id, s.name]));
  let h = ctx.notice() + (askDone && !sid ? `<p class="notice ok" role="status">${esc(askDone)}</p>` : '');
  if (sid) askDone = '';
  if (!sid) {
    const by = new Map(); for (const l of all) (by.get(l.studentId) || by.set(l.studentId, []).get(l.studentId)).push(l);
    if (!by.size) return h + '<p class="muted" style="margin-top:16px">承認をお願いする授業はありません。</p>';
    return h + `<div class="pl-rows" style="margin-top:12px">${[...by].map(([id, ls]) => `<button type="button" class="pl-stu-row" data-action="ska-open" data-sid="${esc(id)}"><strong>${esc(nameOf[id] || '')}</strong><span class="pl-what">${esc(mdw(ls[0].date))}${ls.length > 1 ? '〜' + esc(mdw(ls[ls.length - 1].date)) : ''}</span><span class="pl-cnt">${ls.length}件</span><span class="go" aria-hidden="true">›</span></button>`).join('')}</div>`;
  }
  const mine = all.filter(l => l.studentId === sid), picked = mine.filter(l => !unpicked.has(l.id));
  h += `<h2 class="pl-fam-title">${esc(nameOf[sid] || '')}</h2>`;
  if (!mine.length) return h + '<p class="muted">承認をお願いする授業はありません。</p><p><a href="#schedule/ask">一覧へ</a></p>';
  h += `<div class="list ska-list">${mine.map(l => `<label class="ska-row"><input type="checkbox" data-hpick="${esc(l.id)}"${unpicked.has(l.id) ? '' : ' checked'}><span class="ska-when">${esc(mdw(l.date))} ${l.start}〜${endOf(l.start, l.minutes)}</span><span class="ska-what">${esc(l.subject)}${l.kind && l.kind !== '通常' ? ` <span class="tag gray">${esc(l.kind)}</span>` : ''}</span><span class="tag ${l.status === 'held' ? 'gray' : 'warn'}">${l.status === 'held' ? '下書き' : '調整中'}</span></label>`).join('')}</div>`;
  const key = sid + '|' + picked.map(l => l.id + '.' + l.version).join(',');
  if (picked.length && (!askPrev || askPrev.key !== key)) { askPrev = { key, loading: true }; ctx.call('schedule/lessons/askPreview', { studentId: sid, lessonIds: picked.map(l => l.id) }).then(r => { if (askPrev && askPrev.key === key) { askPrev = r.ok ? { key, ...r } : { key, error: r.error.message }; ctx.render(); } }); }
  const p = askPrev || {};
  h += `<section class="pl-sec pl-send"><div class="pl-sec-head"><h3>承認のお願い</h3></div>`
    + (!picked.length ? '<p class="muted small">お願いする授業にチェックを付けてください。</p>'
      : p.loading ? '<p class="muted small">届く文を用意しています…</p>' : p.error ? `<p class="notice error">${esc(p.error)}</p>`
      : `<p class="small">届け先：<b>${esc(p.via || '届け先がありません（メールも LINE もない）')}</b></p><pre class="rm-text pl-msg">${esc(p.subject + '\n\n' + p.text)}</pre>`)
    + `<button class="primary wide" data-action="ska-send" data-sid="${esc(sid)}"${picked.length && p.via ? ctx.dis() : ' disabled'}>選んだ ${picked.length}件の承認をお願いする</button></section>`;
  return h;
}
// ---- 保護者からの連絡（#schedule/requests）----
// 2026-11-30 本人（「対応すること」が分かりづらい）→「両方作る」。生徒・保護者からの、まだ済んでいない連絡（日時の変更・遅れる・キャンセル）を 1 件ずつ。
// 授業を開いて日時を直すか、「済みにする」。お休みは受け付けた時点で済みになるので出ない
export function scheduleRequestsPage(ctx) {
  const { esc } = ctx;
  if (!month) month = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
  if ((!data || loadedFor !== month) && cache[month]) { data = cache[month]; loadedFor = month; }
  if (!data || loadedFor !== month) { if (loadedFor !== month) load(ctx); return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>'; }
  const rs = data.openRequests;
  if (!rs.length) return ctx.notice() + '<p class="muted" style="margin-top:16px">対応する連絡はありません。</p>';
  return ctx.notice() + `<div class="skr-list">${rs.map(r => `<div class="skr-row"><div class="skr-head"><span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}">${REQUEST[r.kind]}</span><strong>${esc(r.studentName)}</strong><span class="skr-when">${mdw(r.date)} ${r.start} ${esc(r.subject)}</span></div>`
    + `${r.note ? `<p class="skr-note">${esc(r.note)}</p>` : ''}${r.offer ? `<p class="small" style="margin:2px 0">${r.offer.status === 'open' ? `<span class="tag ask">返事待ち</span> 案 ${mdw(r.offer.date)} ${r.offer.start} を送りました` : `<span class="tag danger">見送り</span> 案 ${mdw(r.offer.date)} ${r.offer.start} は見送られました${r.offer.answerNote ? '：' + esc(r.offer.answerNote) : ''}`}</p>` : ''}<p class="small muted" style="margin:2px 0 8px">${r.fromKind === 'family' ? '保護者' : r.fromKind === 'student' ? '生徒' : 'スタッフ'}・${esc(new Date(Date.parse(r.receivedAt) + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/'))}</p>`
    + `<div class="row"><button class="primary" data-action="skr-goto" data-date="${r.date}" data-id="${esc(r.lessonId || '')}">授業を開く</button><button data-action="skr-resolve" data-id="${esc(r.id)}"${ctx.dis()}>済みにする</button></div></div>`).join('')}</div>`;
}
async function askSend(ctx, sid) {
  const ids = askable().filter(l => l.studentId === sid && !unpicked.has(l.id)).map(l => l.id), name = (data.students.find(s => s.id === sid) || {}).name || '';
  if (!ids.length) return true;
  if (!confirm(`${name}さんの授業 ${ids.length}件の承認を、保護者に${(askPrev && askPrev.via) || 'メール'}でお願いしますか？`)) return true;
  let r = await ctx.call('schedule/lessons/ask', { studentId: sid, lessonIds: ids });
  if (!r.ok && r.error && r.error.needForce && confirm(r.error.message)) r = await ctx.call('schedule/lessons/ask', { studentId: sid, lessonIds: ids, force: true });
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  ids.forEach(x => unpicked.delete(x)); data = null; loadedFor = ''; cache = {};
  askDone = `${name}さんの授業 ${r.asked}件の承認をお願いしました（${(askPrev && askPrev.via) || ''}）`.replace('（）', ''); location.hash = '#schedule/ask'; askPrev = null;
  return true;
}
// 直したあと、その授業の画面を開いたままにする（結果・理由・元に戻すがその場で見える）
async function stay(ctx, r, okMessage, id) {
  if (!r.ok) return after(ctx, r, okMessage);
  cache = {}; ctx.say(okMessage, 'ok'); sheet = { kind: 'lesson', id };
  await load(ctx); return true;
}
async function after(ctx, r, okMessage) {
  if (r.ok) { data = null; loadedFor = ''; cache = {}; if (sheet && sheet.kind === 'lesson') sheet = null; if (okMessage) ctx.say(okMessage, 'ok'); return true; }
  if (r.error && r.error.needForce && confirm(r.error.message)) return 'force';
  if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}

const askNote = () => '（保護者が承認すると確定します）';
// 段階を進める: show 調整中として見せる（メールなし）/ ask 確認をお願いする（メール 1 通・LINE に貼る文を出す）。入塾前の生徒の体験は確定にする
async function stageMove(ctx, how, sid, ids, rest) {
  const st = data.students.find(x => x.id === sid) || {}, trial = !!st.trial && how === 'ask';
  const ask = trial ? `${st.name || ''}さんの体験の授業 ${ids.length}件を確定にして、Google カレンダーに入れますか？（メールは送りません）`
    : how === 'show' ? `${st.name || ''}さんの授業 ${ids.length}件を調整中として、保護者・生徒のページに出しますか？（メールは送りません）`
    : `${st.name || ''}さんの授業 ${ids.length}件の承認を、保護者に${st.notifyVia || 'メール'}でお願いしますか？`;
  if (!confirm(ask + (rest ? `\n印を外した ${rest}件はそのまま残ります。` : ''))) return true;
  let r = await ctx.call(how === 'show' ? 'schedule/lessons/show' : 'schedule/lessons/ask', { studentId: sid, lessonIds: ids });
  if (!r.ok && r.error && r.error.needForce && confirm(r.error.message)) r = await ctx.call('schedule/lessons/ask', { studentId: sid, lessonIds: ids, force: true });
  if (r.ok) ids.forEach(x => unpicked.delete(x));
  await after(ctx, r, r.ok ? (r.trial ? `${r.sent}件を確定にしました` : how === 'show' ? `${r.shown}件を調整中として見せました（メールなし）` : `${r.asked}件の承認をお願いしました${askNote(r)}`) + (r.left ? `（下書き ${r.left}件は残っています）` : '') : '');
  if (r.ok && r.lineText && !st.notifyVia) sheet = { kind: 'line', title: '承認をお願いしました', text: r.lineText }; // LINE でつながった家族には LINE が自動で届くので、貼る文は出さない
  return true;
}

// まとめて日時を直す下見（何も書かない・送らない）。講師の休みなどに入るときは、1 件ずつ直すのと同じく先に確かめる
async function moveManyPreview(ctx, id, items) {
  let force = false, r = await ctx.call('schedule/lessons/moveMany', { items, dryRun: true });
  if (!r.ok && r.error && r.error.needForce) { if (!confirm(r.error.message)) return true; force = true; r = await ctx.call('schedule/lessons/moveMany', { items, dryRun: true, force }); }
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  sheet = { kind: 'moveMany', id, items, force, plan: r };
  return true;
}
// 保存の前の確かめ: 変わる授業・保護者に届く文（1 通）・取消料
function moveManyHtml(ctx) {
  const { esc } = ctx, p = sheet.plan, one = new Set(p.lessons.map(x => x.studentId)).size === 1;
  const via = p.mail ? (p.mail.channel === 'line' ? '公式 LINE' : 'メール') : '';
  const late = p.lessons.some(x => x.late);
  return `<div class="stack move-many" style="margin:0"><strong style="font-size:17px">${one ? esc(p.lessons[0].student) : esc([...new Set(p.lessons.map(x => x.student))].join('・'))}</strong>
    <div class="list">${p.lessons.map(x => `<div><div>${one ? '' : esc(x.student) + ' '}<strong>${esc(x.subject)}</strong>${x.becomes !== x.stage ? ' <span class="tag warn">調整中に戻る</span>' : x.stage !== 'decided' ? ` <span class="tag gray">${x.stage === 'draft' ? '下書き' : x.stage === 'asking' ? '確認待ち' : '調整中'}</span>` : ''}</div>
      <div class="move-when">${x.moved ? `<span class="muted">${esc(whenText(x.before))}</span> → <b>${esc(whenText(x.after))}</b>` : esc(whenText(x.after))}</div></div>`).join('')}</div>
    ${p.mail ? `<section class="mail-preview"><h3>保護者に届く${via} 1 通</h3><div class="small muted">${esc(p.mail.to)}</div><blockquote class="req-note"><b>${esc(p.mail.subject)}</b>\n\n${esc(p.mail.body)}</blockquote></section>`
      : `<p style="margin:0">${p.noContact ? '保護者の連絡先がないため、お知らせは届きません。' : '保護者へのメールは出ません。'}</p>`}
    <p style="margin:0">取消料はかかりません。${late ? '<span class="small muted">前日23時を過ぎた授業があります。生徒の申し出で開始を遅らせた記録（取消料）は、1 件ずつ直します。</span>' : ''}</p>
    <div class="row"><button class="primary" data-action="sch-many-go"${ctx.dis()}>${p.mail ? `保存して${via}を送る` : '保存する'}</button><button type="button" data-action="sch-edit" data-id="${esc(sheet.id)}">戻る</button></div></div>`;
}

export async function scheduleSubmit(ctx, kind, el) {
  const v = values(el);
  if (kind === 'sch-create') {
    if (v.send !== 'done' && isTrial(v.studentId)) v.send = v.kind === '体験' ? 'decide' : 'show';
    const body = { studentId: v.studentId, date: v.date, start: v.start, minutes: Number(v.minutes), subject: v.subject, kind: v.kind, deliveryMode: v.deliveryMode, staffId: v.staffId, repeat: v.send === 'done' ? 1 : Number(v.repeat), send: v.send || 'hold', hold: v.send === 'hold', done: v.send === 'done', ...(v.ticket && ((data && data.students || []).find(x => x.id === v.studentId) || {}).ticket ? { ticket: true } : {}) };
    if (v.send === 'ask' && !confirm(`保護者に日程の承認のお願いを${((data && data.students || []).find(x => x.id === v.studentId) || {}).notifyVia || 'メール'}で送ります。よろしいですか？`)) return true;
    let r = await ctx.call('schedule/lessons/create', body);
    if ((await after(ctx, r, '')) === 'force') r = await ctx.call('schedule/lessons/create', { ...body, force: true });
    if (r.ok) {
      sheet = r.lineText ? { kind: 'line', title: '承認をお願いしました', text: r.lineText } : null; cache = {}; sel = v.date;
      ctx.say(r.trial ? `体験の授業を${r.created}件、確定で入れました` : r.done ? `${r.created}件を実施済みで登録しました` : r.decided ? `${r.created}件を確定しました` : r.held ? `${r.created}件を下書きで作りました` : r.shown ? `${r.created}件を調整中として見せました（メールなし）` : `${r.created}件の承認をお願いしました${askNote(r)}`, 'ok'); data = null; loadedFor = '';
    }
    return true;
  }
  if (kind === 'sch-update') {
    const body = { id: el.dataset.id, version: Number(el.dataset.version), date: v.date, start: v.start, minutes: Number(v.minutes), subject: v.subject, kind: v.kind, deliveryMode: v.deliveryMode, staffId: v.staffId, note: v.note, lateStart: v.lateStart === 'on', receivedAt: v.receivedAt || '' };
    // 同じ日の授業も一緒に動かす: 同じだけ（日数・分）ずらし、保存の前に、変わる授業・届け先・届く文を 1 つの画面で確かめる（お知らせは家族に 1 通）
    const withIds = [...el.querySelectorAll('[data-with]:checked')].map(x => x.dataset.with), l0 = lessonById(el.dataset.id);
    if (withIds.length && l0 && (v.date !== l0.date || v.start !== l0.start)) {
      if (v.lateStart === 'on') { ctx.say('「開始を遅らせる」の記録は、1 件ずつ直してください（一緒に動かす印を外す）', 'error'); return true; }
      const days = Math.round((Date.parse(v.date + 'T00:00:00Z') - Date.parse(l0.date + 'T00:00:00Z')) / 86400e3), mins = toMin(v.start) - toMin(l0.start);
      const { lateStart, receivedAt, ...main } = body; void lateStart; void receivedAt;
      const items = [main, ...withIds.map(lessonById).filter(Boolean).map(x => ({ id: x.id, version: x.version, date: addDays(x.date, days), start: hmOf(toMin(x.start) + mins) }))];
      if (items.some(x => toMin(x.start) < 0 || toMin(x.start) >= 1440 || !/^\d\d:\d\d$/.test(x.start))) { ctx.say('一緒に動かす授業の時刻が、その日に収まりません', 'error'); return true; }
      return moveManyPreview(ctx, el.dataset.id, items);
    }
    const was = (el.dataset.mailIfMoved || '').split('|'); // 確定した授業の日時が変わるときだけメールが届く
    if (was.length === 3 && (v.date !== was[0] || v.start !== was[1] || Number(v.minutes) !== Number(was[2])) && !confirm(`確定した授業の日時が変わるので、保護者にお知らせが${((data.students || []).find(x => x.id === (lessonById(el.dataset.id) || {}).studentId) || {}).notifyVia || 'メール'}で届きます。保存しますか？`)) return true;
    let r = await ctx.call('schedule/lessons/update', body);
    const saved = x => x.ok && x.fee ? `保存しました（開始を遅らせた分の取消料 ${yen(x.fee.amount)}）` : x.ok && x.backToAdjusting ? '保存しました（調整中に戻しました）' : '保存しました';
    if ((await after(ctx, r, saved(r))) === 'force') { r = await ctx.call('schedule/lessons/update', { ...body, force: true }); await after(ctx, r, saved(r)); }
    if (r.ok) { sel = v.date; sheet = null; }
    return true;
  }
  if (kind === 'sch-offer') {
    const l = lessonById(el.dataset.id) || {}, via = ((data.students || []).find(x => x.id === l.studentId) || {}).notifyVia || 'メール';
    const body = { id: el.dataset.id, version: Number(el.dataset.version), date: v.date, start: v.start, minutes: Number(v.minutes), note: v.note || '' };
    if (!confirm(`保護者に日時の変更の案を${via}で送りますか？`)) return true;
    let r = await ctx.call('schedule/lessons/offerMove', body);
    const msg = x => x.ok ? (x.sent ? '変更の案を送りました（承認されると日時が変わります）' : '案を作りましたが、保護者の連絡先がないため届いていません') : '';
    if ((await after(ctx, r, msg(r))) === 'force') { r = await ctx.call('schedule/lessons/offerMove', { ...body, force: true }); await after(ctx, r, msg(r)); }
    if (r.ok) sheet = { kind: 'lesson', id: el.dataset.id };
    return true;
  }
  if (kind === 'sch-swap') {
    const body = { id: el.dataset.id, version: Number(el.dataset.version), date: v.date, start: v.start, minutes: Number(v.minutes), subject: v.subject, deliveryMode: v.deliveryMode, staffId: v.staffId };
    const ok = r => r.ok ? (sel = v.date, '代わりに実施した授業を入れました。保護者にお知らせしました') : '';
    if (!confirm('実施済みで入れて、保護者にお知らせのメールを送りますか？')) return true;
    let r = await ctx.call('schedule/lessons/swap', body);
    if (await after(ctx, r, ok(r)) === 'force') { r = await ctx.call('schedule/lessons/swap', { ...body, force: true }); await after(ctx, r, ok(r)); }
    return true;
  }
  if (kind === 'sch-decide') {
    const body = { id: el.dataset.id, version: Number(el.dataset.version), agreement: v.agreement || '' };
    // 受講計画を超える授業は、確かめてから確定する（needForce）
    if (await after(ctx, await ctx.call('schedule/lessons/decide', body), '確定しました') === 'force') await after(ctx, await ctx.call('schedule/lessons/decide', { ...body, force: true }), '確定しました');
    return true;
  }
  if (kind === 'sch-cancel') {
    if (!confirm('キャンセルにして、保護者にお知らせのメールを送りますか？')) return true;
    const r = await ctx.call('schedule/lessons/cancel', { id: el.dataset.id, version: Number(el.dataset.version), receivedAt: v.receivedAt || '', noNotice: v.noNotice === 'on' });
    await stay(ctx, r, r.ok && r.fee ? `キャンセルにしました（キャンセル料 ${yen(r.fee.amount)}）` : 'キャンセルにしました', el.dataset.id);
    return true;
  }
  if (kind === 'sch-void') {
    await after(ctx, await ctx.call('schedule/lessons/void', { id: el.dataset.id, version: Number(el.dataset.version), reason: v.reason || '' }), '登録を取り消しました');
    return true;
  }
  if (kind === 'sch-tardy') {
    const l = lessonById(el.dataset.id) || {}, via = ((data && data.students || []).find(x => x.id === l.studentId) || {}).notifyVia || 'メール';
    if (Number(v.lateMinutes || 0) > 0 && !confirm(`遅刻を記録して、保護者に取消料のお知らせを${via}で送りますか？`)) return true;
    const r = await ctx.call('schedule/lessons/tardy', { id: el.dataset.id, version: Number(el.dataset.version), lateMinutes: Number(v.lateMinutes || 0), receivedAt: v.receivedAt || '' });
    await after(ctx, r, r.ok ? (r.fee ? `遅刻を記録しました（取消料 ${yen(r.fee.amount)}）` : '遅刻の記録を取り消しました') : '');
    return true;
  }
  if (kind === 'sch-off') { const r = await ctx.call('schedule/unavailability/add', v); await after(ctx, r, '休みを登録しました'); if (r.ok) sheet = null; return true; }
  if (kind === 'sch-mt-rec') {
    const r = await ctx.call('meetings/records/save', { meetingId: el.dataset.id, body: new FormData(el).get('body') || '', ...(el.dataset.version ? { version: Number(el.dataset.version) } : {}) });
    if (r.ok) { const id = el.dataset.id; await after(ctx, r, '面談の記録を保存しました'); sheet = { kind: 'mt', id }; } else await after(ctx, r);
    return true;
  }
  if (kind === 'sch-meeting') { const r = await ctx.call('schedule/meetings/create', { ...v, minutes: Number(v.minutes) }); await after(ctx, r, '面談を登録しました'); if (r.ok) sheet = null; return true; }
  return false;
}

export async function scheduleClick(ctx, a, b) {
  const id = b.dataset.id, l = id ? lessonById(id) : null;
  if (a === 'ska-list') { location.hash = '#schedule/ask'; return true; }
  if (a === 'skr-list') { location.hash = '#schedule/requests'; return true; }
  if (a === 'skr-goto') { sel = b.dataset.date; sheet = b.dataset.id ? { kind: 'lesson', id: b.dataset.id } : null; if (ymOf(sel) !== month) { month = ymOf(sel); data = null; } location.hash = '#schedule'; return true; }
  if (a === 'skr-resolve') { const r = await ctx.call('schedule/requests/resolve', { id }); if (r.ok) { data = null; loadedFor = ''; cache = {}; ctx.say('済みにしました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  if (a === 'ska-open') { location.hash = '#schedule/ask=' + encodeURIComponent(b.dataset.sid); return true; }
  if (a === 'ska-send') return askSend(ctx, b.dataset.sid);
  if (a === 'sch-month') { month = addMonths(month, Number(b.dataset.n)); sel = month + '-01'; data = null; sheet = null; slideIn = Number(b.dataset.n) > 0 ? 'next' : 'prev'; calOpen = true; wasOpen = true; calH = calTop = null; return true; } // 矢印でもスワイプと同じく滑って替わる
  if (a === 'sch-today') { const t = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); sel = t; if (ymOf(t) !== month) { month = ymOf(t); data = null; } return true; }
  if (a === 'sch-day') {
    if (Date.now() - swipeAt < 400) return true; // スワイプした指を離したときの押し
    const d = b.dataset.date;
    if (b.classList.contains('day-band')) { sel = d; window.scrollTo({ top: 0, behavior: 'smooth' }); return true; }
    if (phone() && calOpen) { sel = d; calOpen = false; } // 月全体から日を押した: その週を上へ、一覧を下から
    else if (phone() && d === sel) calOpen = true; // 選んでいる日をもう一度: 月全体に戻る
    else sel = d;
    return true;
  }
  if (a === 'sch-reload') { if (loading) return true; loading = true; cache = {}; ctx.say(''); ctx.render(); await load(ctx); loading = false; return true; } // MCP などで変えたあと、開いたままの画面で確かめる（2026-11-20 本人）
  if (a === 'sch-ev-open') { sheet = { kind: 'event', ids: String(b.dataset.ids || '').split(',').filter(Boolean) }; return true; }
  if (a === 'sch-goto') { sel = b.dataset.date; sheet = b.dataset.id ? { kind: 'lesson', id: b.dataset.id } : null; if (ymOf(sel) !== month) { month = ymOf(sel); data = null; } return true; }
  if (a === 'sch-sheet') { if (b.dataset.date) sel = b.dataset.date; sheet = { kind: b.dataset.k }; return true; } // 一覧の日ごとの「＋」は、その日で作る
  if (a === 'sch-open') { sheet = { kind: 'lesson', id }; return true; }
  if (a === 'sch-close') { sheet = null; return true; }
  if (a === 'sch-edit') { sheet = { kind: 'lesson', id, edit: true }; return true; }
  if (a === 'sch-offer') { sheet = { kind: 'lesson', id, offer: true }; return true; }
  // まとめて日時を直す: 確かめの画面（届け先と届く文を見せている。ボタンの名前が「保存してメールを送る」）で押したときだけ、本当に保存して送る
  if (a === 'sch-many-go' && sheet && sheet.kind === 'moveMany') {
    const s0 = sheet, r = await ctx.call('schedule/lessons/moveMany', { items: s0.items, force: s0.force });
    if (r.ok && r.stopped) { data = null; loadedFor = ''; cache = {}; sheet = null; ctx.say(`${r.moved}件を保存したところで止まりました（${r.stopped.message}）。残りは読み直してから直してください`, 'error'); return true; }
    await after(ctx, r, r.ok ? `${r.moved}件を保存しました` + (r.mails ? '（保護者へのお知らせ 1 通）' : r.backToAdjusting ? '（調整中に戻しました）' : '') : '');
    if (r.ok) { sel = s0.items[0].date; sheet = null; }
    return true;
  }
  if (a === 'sch-offer-withdraw') { if (!confirm('この案を取り下げますか？（保護者へのお知らせは出ません）')) return true; const keep = sheet && sheet.kind === 'lesson' ? sheet.id : ''; await after(ctx, await ctx.call('schedule/lessons/withdrawMove', { offerId: id }), '案を取り下げました'); if (keep) sheet = { kind: 'lesson', id: keep }; return true; }
  if (a === 'sch-tardy') { sheet = { kind: 'lesson', id, tardy: true }; return true; }
  if (a === 'sch-swap') { sheet = { kind: 'lesson', id, swap: true }; return true; }
  if (a === 'sch-void') { sheet = { kind: 'lesson', id, void: true }; return true; }
  if (a === 'sch-unvoid' && l) {
    if (!confirm('この登録を戻しますか？ 取り消す前の状態に戻り、請求と回数に入ります（保護者への連絡は出ません）。')) return true;
    await after(ctx, await ctx.call('schedule/lessons/unvoid', { id: l.id, version: l.version }), '登録に戻しました'); return true;
  }
  if (a === 'sch-unrest' && l) {
    if (l.restByFamily && !confirm('保護者・生徒からの連絡でお休みになった授業です。元に戻しますか？（保護者への連絡は出ません）')) return true;
    return stay(ctx, await ctx.call('schedule/lessons/unrest', { id: l.id, version: l.version }), `${STATUS[l.undoTo][1]}に戻しました`, l.id);
  }
  if (a === 'sch-why-open' && sheet) { sheet = { ...sheet, reason: true }; return true; }
  if (a === 'sch-why' && l) {
    const r = await ctx.call('schedule/lessons/reason', { id: l.id, eventId: Number(b.dataset.event), reason: b.dataset.v });
    if (r.ok) { l.history = r.history; cache = {}; sheet = { kind: 'lesson', id: l.id }; } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a === 'sch-cancel' && l && rateRule(l)) { sheet = { kind: 'lesson', id, cancel: true }; return true; } // 新しい決まり: 連絡を受けた時刻を入れる画面
  if (a === 'sch-edit-cancel') { sheet = sheet && sheet.id ? { kind: 'lesson', id: sheet.id } : null; return true; }
  if (a === 'sch-decide' && l) {
    if (!confirm('LINE・対面などで保護者と合意した日時として確定しますか？')) return true;
    const body = { id: l.id, version: l.version };
    if (await after(ctx, await ctx.call('schedule/lessons/decide', body), '確定しました') === 'force') await after(ctx, await ctx.call('schedule/lessons/decide', { ...body, force: true }), '確定しました');
    return true;
  }
  if (a === 'sch-copy') { const t = document.querySelector('.line-copy'); try { await navigator.clipboard.writeText(t.value); ctx.say('コピーしました', 'ok'); } catch { t.select(); ctx.say('選んだ文をコピーしてください', ''); } return true; }
  if (a === 'sch-unsend' && l) {
    if (!confirm('この授業を下書きに戻しますか？ 保護者・生徒のページから消えます（メールは送りません）。')) return true;
    await after(ctx, await ctx.call('schedule/lessons/unsend', { id: l.id, version: l.version }), '下書きに戻しました'); return true;
  }
  if(a==='sch-renotify'&&l) {
    const via=prompt('案内方法を入力してください：email / LINE / 電話 / 対面','email');
    if(!via)return true;
    if(via==='email'&&!confirm('保護者に再案内のメールを送りますか？'))return true;
    let note='';
    if(via!=='email') {
      const preview=await ctx.call('schedule/lessons/renotify',{studentId:l.studentId,lessonIds:[l.id],via,preview:true});
      if(!preview.ok){ctx.say(preview.error.message,'error');return true;}
      note=prompt(preview.lineText+'\n\n上の内容と回答期限を実際に案内してから、その日時・方法を記録してください。');
    }
    if(via!=='email'&&!note)return true;
    const r=await ctx.call('schedule/lessons/renotify',{studentId:l.studentId,lessonIds:[l.id],refs:[{id:l.id,version:l.version}],via,note});
    if(r.ok){data=null;cache={};sheet={kind:'line',title:'再案内の内容・回答期限',text:r.lineText};ctx.say('回答期限を更新しました。案内内容を確認してください','ok');}
    else ctx.say(r.error.message,'error');
    return true;
  }
  if ((a === 'sch-show-one' || a === 'sch-ask-one') && l) return stageMove(ctx, a === 'sch-show-one' ? 'show' : 'ask', l.studentId, [l.id], 0);
  const simple = { 'sch-done': ['schedule/lessons/done', '実施済みにしました'], 'sch-rest': ['schedule/lessons/rest', 'お休みにしました'], 'sch-cancel': ['schedule/lessons/cancel', 'キャンセルにしました'], 'sch-delete': ['schedule/lessons/delete', '削除しました'] };
  if (simple[a] && l) {
    if (a === 'sch-delete' && !confirm('この授業を削除しますか？ 入力ミスのときだけ使ってください（記録は残りません）。お休み・キャンセルは別のボタンです。')) return true;
    if (a === 'sch-cancel' && !confirm('この授業をキャンセル（キャンセル料の対象）にして、保護者にお知らせのメールを送りますか？ 前日23時までの連絡なら「お休みにする」を使ってください。')) return true;
    await (['sch-rest', 'sch-cancel'].includes(a) ? stay : after)(ctx, await ctx.call(simple[a][0], { id: l.id, version: l.version }), simple[a][1], l.id); return true;
  }
  if (a === 'sch-charge' && l) {
    const off = !!b.dataset.v;
    if (off && !confirm('この授業を請求しないようにしますか？ 授業の記録と回数はそのまま残ります。')) return true;
    return stay(ctx, await ctx.call('schedule/lessons/charge', { id: l.id, version: l.version, noCharge: off }), off ? '請求しないにしました' : '請求に戻しました', l.id);
  }
  if (a === 'sch-ticket' && l) {
    const use = !!b.dataset.v, r = await ctx.call('schedule/lessons/ticket', { id: l.id, version: l.version, use });
    await after(ctx, r, use ? (r.ok ? `${r.ticket.title}を使います（この回は ${Number(r.ticket.fee).toLocaleString('ja-JP')}円）` : '') : 'チケットを外しました'); return true;
  }
  if (a === 'sch-resolve') { const keep = sheet && sheet.kind === 'lesson' ? sheet.id : ''; await after(ctx, await ctx.call('schedule/requests/resolve', { id }), '済みにしました'); if (keep) sheet = { kind: 'lesson', id: keep }; return true; }
  if (a === 'sch-show' || a === 'sch-ask') {
    const sid = b.dataset.sid, stage = a === 'sch-show' ? 'held' : b.dataset.stage;
    const mine = (stage === 'adjusting' ? adjustingLessons() : heldLessons()).filter(l => l.studentId === sid && inScope(l)), ids = mine.filter(l => !unpicked.has(l.id)).map(l => l.id);
    if (!ids.length) return true;
    return stageMove(ctx, a === 'sch-show' ? 'show' : 'ask', sid, ids, mine.length - ids.length);
  }
  if (a === 'sch-off-del') { await after(ctx, await ctx.call('schedule/unavailability/delete', { id }), '休みを消しました'); return true; }
  if (a === 'sch-ev-del') {
    const ids = String(b.dataset.ids || id || '').split(',').filter(Boolean), n = Number(b.dataset.n || ids.length);
    if (!confirm(n > 1 ? `${n} 人分の共有予定をまとめて消しますか？` : 'この共有予定を消しますか？')) return true;
    let last = { ok: true }; for (const x of ids) { last = await ctx.call('schedule/events/delete', { id: x }); if (!last.ok) break; }
    if (last.ok && sheet && sheet.kind === 'event') sheet = null;
    await after(ctx, last, n > 1 ? `${n} 人分を消しました` : '消しました'); return true;
  }
  if (a === 'sch-mt-open') { sheet = { kind: 'mt', id }; return true; }
  if (a === 'sch-mt-write') { if (sheet && sheet.kind === 'mt') sheet = { ...sheet, write: !sheet.write }; return true; }
  if (a === 'sch-mt-cancel') { if (!confirm('この面談を取りやめますか？')) return true; const r = await ctx.call('schedule/meetings/cancel', { id }); if (r.ok && sheet && sheet.kind === 'mt') sheet = null; await after(ctx, r, '面談を取りやめました'); return true; }
  return false;
}

// 同じ種類・題名・期間・時刻の共有予定（たとえば中 3 全員の北辰テスト）を 1 つにまとめる。items に各生徒の分
// テストは学年ごとに分ける（中3 と中2 が同じ日に北辰を受けるなら 2 本）。grades: 生徒 ID → 学年
function groupEvents(events, grades = {}) {
  const by = new Map();
  for (const e of events) {
    const grade = e.kind === 'test' ? grades[e.studentId] || '' : '';
    const k = [e.kind, e.title || '', e.date, e.dateTo, e.start || '', e.end || '', grade, e.schoolEventId ? 'school' : ''].join('|'); // 学校の行事は、同じ名前・期間なら学校が違っても 1 本
    if (!by.has(k)) by.set(k, { kind: e.kind, title: e.title, date: e.date, dateTo: e.dateTo, start: e.start, end: e.end, grade, items: [] });
    by.get(k).items.push(e);
  }
  return [...by.values()];
}
// テストの帯の名前: 学年＋縮めたテスト名（「2学期期末テスト」→「中3期末」、「北辰テスト（3年6回）」→「中3北辰」。2026-11-01・11-20 本人）
const testShort = t => String(t || '').replace(/[（(][^）)]*[）)]/g, '').replace(/^[0-9０-９一二三]学期/, '').replace(/テスト$/, '').trim() || t;
function bandLabel(g) { return g.kind === 'test' ? (g.grade || '') + (testShort(g.title) || 'テスト') : g.title || ''; }
