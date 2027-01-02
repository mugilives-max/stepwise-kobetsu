// 生徒・保護者のホームの「今週の授業」（2026-11-27 本人「生徒、保護者の画面にも、スタッフのホームに追加した 1 週間の予定のようなものを」）。
// スタッフのホーム・生徒の概要と同じ 7 日のカレンダー（日曜始まり、‹ › で週を動かす）。授業を押すと、予定の画面と同じ下から出る画面が開く（data-action="lesson"）。
// 下書きとお休み・取り消しは出さない。調整中（まだ決まっていない）は枠だけの印、実施済みは薄く。
import { holidayName, holidayTag } from '/assets/v2/holidays.js?v=20270102-holiday';
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const SHOWN = ['proposed', 'decided', 'done'];

export function weekDates(today, off = 0) {
  const t = Date.parse(today + 'T00:00:00Z') + off * 7 * 864e5, sunday = t - new Date(t).getUTCDay() * 864e5;
  return WD.map((_, i) => new Date(sunday + i * 864e5).toISOString().slice(0, 10));
}
const weekName = off => off === 0 ? '今週' : off === -1 ? '先週' : off === 1 ? '来週' : `${Math.abs(off)}週間${off < 0 ? '前' : '後'}`;

// w = { off, lessons, error }（lessons は読んだ週の授業。まだなら読み込み中）。names = { studentId: 呼び名 }（きょうだいがいるときだけ渡す）
// next: 次の授業（確定のほか調整中・確認待ちも。印を付ける。週の下に 1 行。押すと下から出る画面。2026-11-27 本人「生徒・保護者のホームで、このフォームに次の授業の日程を表示しておく」）
export function portalWeekBox(esc, today, w = {}, names = null, next = null) {
  const off = w.off || 0, days = weekDates(today, off);
  const list = (w.lessons || []).filter(l => days.includes(l.date) && SHOWN.includes(l.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const tent = l => l.status === 'proposed';
  const chip = l => `<button type="button" class="wk-l${l.status === 'done' ? ' done' : tent(l) ? ' tent' : ''}" data-action="lesson" data-id="${esc(l.id)}"><b>${esc(l.start)}</b>${esc(l.subject)}${names && names[l.studentId] ? `<small>${esc(names[l.studentId])}</small>` : ''}</button>`;
  // 面談（w.meetings）は授業と同じ並びに、時刻の順で。押すと日時・形式（オンラインは Meet）が出る（data-action="meeting"）。コマの数には入れない
  const mchip = m => `<button type="button" class="wk-l mt" data-action="meeting" data-id="${esc(m.id)}"><b>${esc(m.start)}</b>面談${names && names[m.studentId] ? `<small>${esc(names[m.studentId])}</small>` : ''}</button>`;
  const chips = d => list.filter(l => l.date === d).map(l => [l.start, 0, chip(l)]).concat((w.meetings || []).filter(m => m.date === d).map(m => [m.start, 1, mchip(m)])).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]).map(x => x[2]).join('');
  const day = (d, i) => `<div class="wk-d${d === today ? ' today' : ''}${holidayName(d) ? ' hol' : i === 0 ? ' sun' : i === 6 ? ' sat' : ''}"><div class="wk-h"><span>${WD[i]}</span>${md(d)}</div>${holidayTag(d)}${(w.closures || []).includes(d) ? '<span class="wk-off">休校</span>' : ''}${chips(d)}</div>`;
  const move = (n, mark, label) => `<button type="button" class="wk-go" data-action="pwk-move" data-n="${n}" aria-label="${label}">${mark}</button>`;
  const bar = `<div class="wk-bar">${move(-1, '‹', '1週間前')}<div class="wk-range"><b>${md(days[0])}〜${md(days[6])}</b>${off ? '<button type="button" class="small-btn" data-action="pwk-move" data-n="0">今週</button>' : ''}</div>${move(1, '›', '1週間後')}</div>`;
  const open = list.filter(tent).length;
  const sum = w.error ? `<p class="notice error">${esc(w.error)}</p>` : !w.lessons ? '<p class="muted small">読み込んでいます…</p>'
    : `<span class="wk-n"><strong>${list.length}</strong>コマ</span>${open ? `<span class="tag warn">調整中 ${open}</span>` : ''}`;
  const end = (s, m) => { const t = Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) + Number(m); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const nextLine = next ? `<button type="button" class="wk-next-btn" data-action="lesson" data-id="${esc(next.id)}"><span class="k">次の授業</span><b>${md(next.date)}（${WD[new Date(next.date + 'T00:00:00Z').getUTCDay()]}）${esc(next.start)}〜${end(next.start, next.minutes)}</b><span>${names && names[next.studentId] ? esc(names[next.studentId]) + '　' : ''}${esc(next.subject)}${next.deliveryMode === 'online' ? '・オンライン' : '・教室'}</span>${next.status === 'proposed' ? `<span class="tag warn">${next.asked ? '確認待ち' : '調整中'}</span>` : ''}</button>`
    : '<p class="wk-next-btn none"><span class="k">次の授業</span><span>まだ決まっていません</span></p>';
  return `<div class="sec-title">${weekName(off)}の授業</div><div class="sheet wk"><div class="wk-sum">${sum}</div><div class="wk-cal">${bar}<div class="wk-days">${days.map(day).join('')}</div></div>${nextLine}</div>`;
}
