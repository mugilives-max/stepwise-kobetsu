// スタッフの「ホーム」（docs/UX_STRUCTURE.md 3。2026-11-27 に「今日」から改名）。上の帯に「ホーム」と日付。事務員から（代表の番）、対応すること（色つきのアイコンと件数）と、今日・明日の授業（1枚の枠）。
// 始まった決定の授業は右の鉛筆の丸ボタンで「実施済みにして記録」へ。記録が済んだ授業は ✓
import { mdw, endOf, statusTag } from '/assets/v2/schedule-view.js?v=20261028-r16b';
import { iconBox, ICON } from '/staff/ui.js?v=20261124-noauto';
import { classWeekBox, weekDates } from '/staff/student-week.js?v=20261127-homeweek';

let today = null;
// 週のカレンダー（今週から何週ずれているか・読んだ週の授業。週の日曜の日付ごと）
let wkOff = 0, wkWeeks = {};
export function resetToday() { today = null; wkWeeks = {}; }
function homeWeek(ctx, day) {
  const days = weekDates(day, wkOff), from = days[0], mine = wkWeeks;
  if (!mine[from]) {
    mine[from] = {};
    ctx.call('schedule/staff/range', { from, to: days[6] }).then(r => {
      if (wkWeeks !== mine) return;
      mine[from] = r.ok ? { lessons: r.lessons, students: r.students } : { error: r.error.message };
      if (!r.ok) ctx.handleAuth(r);
      ctx.render();
    });
  }
  return { off: wkOff, ...mine[from] };
}
export const todayBar = () => today && today.today ? { title: 'ホーム', sub: mdw(today.today), right: '' } : null;
// 対応することのアイコン（種類ごと）
const TODO_ICON = { requests: ['mail', '#d0533c'], records: ['comment', '#2f6fde'], handover: ['memo', '#138a8a'], homework: ['homework', '#7b4fd6'], sheets: ['file', '#2e9b5f'], tests: ['accuracy', '#e0a100'], fees: ['yen', '#c0392b'], plans: ['plan', '#5b6672'], effects: ['mail', '#c0392b'] };
const ALERT_ICON = '<path d="M12 3.5 21.5 20h-19z"/><path d="M12 10v4.5M12 17.2v.3"/>';
const roundIcon = (k, label, cls = '') => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg><span class="sr">${label}</span>`;

export function todayPage(ctx, me) {
  const { esc } = ctx;
  if (!today) { today = { loading: true }; ctx.call('home/today').then(r => { today = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (today.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (today.error) return `<h1>ホーム</h1><p class="notice error">${esc(today.error)}</p>`;
  const t = today;
  let h = ctx.notice();
  // アラート（未公開・重複。cf/v2/alerts.mjs）: 授業が保護者に見えていない・同時に持てない重なり。対応することより上に、赤で
  const alerts = t.alerts || [];
  if (alerts.length) h += `<div class="sec-title">アラート <span class="count" style="background:var(--danger-soft);color:var(--danger)">${alerts.length}</span></div><div class="group">` + alerts.map(x =>
    `<a class="rec-row" href="${esc(x.link)}"><span class="ibox" style="background:var(--danger)" aria-hidden="true"><svg viewBox="0 0 24 24">${ALERT_ICON}</svg></span><span class="v" style="white-space:normal"><span class="lbl"><strong style="color:var(--danger)">${esc(x.label)}</strong> ${mdw(x.date)} ${esc(x.start)} ${esc(x.studentNames.join('・'))}</span><small class="muted" style="display:block">${esc(x.detail)}</small></span><span class="cnt"></span></a>`).join('') + '</div>';
  // 事務員から（docs/CLERK.md 5 章）: AI の事務員が代表に決めてほしいこと。行を押すと対象の画面へ、右の ✓ で済み。日誌は見出しの右から
  const asks = t.clerk || [];
  if (asks.length) h += `<div class="sec-title">事務員から <span class="count">${asks.length}</span><span style="flex:1"></span><a class="link small" href="#clerk">日誌</a></div><div class="group">` + asks.map(x => {
    const inner = `<span class="v" style="white-space:normal"><span class="lbl"><strong>${esc(x.title)}</strong></span>${x.body ? `<small style="display:block;white-space:pre-wrap">${esc(x.body)}</small>` : ''}${x.recommend ? `<small style="display:block;font-weight:600;color:var(--accent,#2b4c9b)">→ ${esc(x.recommend)}</small>` : ''}</span>`;
    return `<div class="lrow" style="grid-template-columns:minmax(0,1fr) auto">${x.link ? `<a class="b" style="color:inherit;text-decoration:none" href="${esc(x.link)}">${inner}</a>` : `<span class="b">${inner}</span>`}<button class="ibtn" data-action="clerk-done" data-id="${esc(x.id)}" aria-label="済みにする"${ctx.dis()}>${roundIcon('check', '済みにする')}</button></div>`; }).join('') + '</div>';
  // 対応すること
  const total = t.todo.reduce((n, x) => n + x.count, 0);
  // 何もなければ枠ごと出さない（空の見出しと「ありません」を置かない）
  if (t.todo.length) h += `<div class="sec-title">対応すること <span class="count">${total}</span></div><div class="group">` + t.todo.map(x => { const [ic, color] = TODO_ICON[x.key] || ['memo', '#5b6672'];
    return `<a class="rec-row" href="${esc(x.link)}"><span class="ibox" style="background:${color}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICON[ic]}</svg></span><span class="v"><span class="lbl">${esc(x.label)}</span></span><span class="cnt">${x.count}</span></a>`; }).join('') + '</div>';
  // 今週の授業（生徒の画面の概要と同じ 7 日のカレンダー。教室の全員）
  h += classWeekBox(esc, t.today, homeWeek(ctx, t.today));
  // 今日・明日の授業
  for (const [day, label] of [[t.today, '今日の授業'], [t.tomorrow, '明日の授業']]) {
    const ls = t.lessons.filter(l => l.date === day);
    h += `<div class="sec-title">${label}${ls.length ? ` <span class="count gray">${ls.length}</span>` : ''}</div>`;
    if (!ls.length) { h += '<p class="small">授業はありません。</p>'; continue; }
    h += '<div class="group">' + ls.map(l => {
      const started = Date.parse(l.date + 'T' + l.start + ':00+09:00') <= t.nowMs;
      let act = '';
      if (l.status === 'decided' && started) act = `<button class="ibtn primary" data-action="td-done" data-id="${esc(l.id)}" data-version="${l.version}" aria-label="実施済みにして記録"${ctx.dis()}>${roundIcon('pencil', '実施済みにして記録')}</button>`;
      else if (l.status === 'done' && l.needsRecord) act = `<a class="ibtn" href="#record=${encodeURIComponent(l.id)}" aria-label="記録を書く">${roundIcon('pencil', '記録を書く')}</a>`;
      else if (l.status === 'done') act = `<span class="ibtn ok" role="img" aria-label="記録済み">${roundIcon('check', '記録済み')}</span>`;
      else if (l.meetUrl) act = `<a class="ibtn" href="${esc(l.meetUrl)}" target="_blank" rel="noopener" aria-label="Meet を開く">${roundIcon('video', 'Meet')}</a>`;
      return `<div class="lrow"><span class="t">${l.start}<small>〜${endOf(l.start, l.minutes)}</small></span>
        <a class="b" href="#record=${encodeURIComponent(l.id)}"><span class="nm"><strong>${esc(l.studentName)}</strong> ${esc(l.subject)}${l.kind && l.kind !== '通常' ? '<small>（' + esc(l.kind) + '）</small>' : ''}</span>
        <span class="tags">${statusTag(l)}${l.deliveryMode === 'online' ? '<small class="muted">オンライン</small>' : ''}${ctx.isManager ? `<small class="muted">${esc(l.staffName || '担当未定')}</small>` : ''}</span></a>${act}</div>`;
    }).join('') + '</div>';
  }
  return h;
}

export async function todayClick(ctx, a, b) {
  if (a === 'hwk-move') { const n = Number(b.dataset.n); wkOff = n ? wkOff + n : 0; return true; }
  if (a === 'clerk-done') {
    const r = await ctx.call('clerk/notes/close', { ids: [b.dataset.id], status: 'done' });
    if (r.ok) { today = null; clerkLog = null; ctx.render(); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  if (a !== 'td-done') return false;
  const r = await ctx.call('schedule/lessons/done', { id: b.dataset.id, version: Number(b.dataset.version) });
  if (r.ok) { today = null; location.hash = '#record=' + encodeURIComponent(b.dataset.id); }
  else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}

// 事務員の日誌（#clerk。代表だけ）: この 14 日にやったこと・代表に聞いたこと。新しい順
let clerkLog = null;
export function resetClerk() { clerkLog = null; }
const KIND_LABEL = { did: 'やったこと', ask: '確認' }, STATUS_LABEL = { open: '未済', done: '済み', dismissed: '見送り' };
export function clerkPage(ctx) {
  const { esc } = ctx;
  if (!clerkLog) { clerkLog = { loading: true }; ctx.call('clerk/notes/list', { days: 14 }).then(r => { clerkLog = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (clerkLog.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (clerkLog.error) return `<p class="notice error">${esc(clerkLog.error)}</p>`;
  const log = clerkLog.log || [];
  if (!log.length) return ctx.notice() + '<p class="small" style="margin-top:20px">この 14 日の日誌はありません。</p>';
  const when = v => { const d = new Date(Date.parse(v) + 9 * 3600e3).toISOString(); return mdw(d.slice(0, 10)) + ' ' + d.slice(11, 16); };
  return ctx.notice() + '<div class="group">' + log.map(x => `<div class="lrow"><span class="t">${when(x.createdAt).split(' ')[1]}<small>${esc(when(x.createdAt).split(' ')[0])}</small></span>
    <${x.link ? `a href="${esc(x.link)}"` : 'span'} class="b" style="white-space:normal"><span class="nm"><strong>${esc(x.title)}</strong></span>${x.body ? `<small style="display:block;white-space:pre-wrap">${esc(x.body)}</small>` : ''}${x.recommend ? `<small style="display:block;font-weight:600">→ ${esc(x.recommend)}</small>` : ''}
    <span class="tags"><small class="muted">${KIND_LABEL[x.kind] || ''}</small>${x.kind === 'ask' ? `<small class="muted">${STATUS_LABEL[x.status] || ''}</small>` : ''}</span></${x.link ? 'a' : 'span'}></div>`).join('') + '</div>';
}
