// 生徒の概要の「今週の授業」。7 日分のカレンダーに授業を置き、合計と科目ごとのコマ数を上に出す（2026-11-05 本人「ぱっと見で分からない」）。
// 週は月の予定表と同じ日曜始まり。お休みと取り消しは数えない。
// ‹ › は予定表の頭に、週の日付を挟んで置く（2026-11-07 本人「一目見てこれがカレンダーの移動に効くんだってわかるのが大事」）。今週は生徒の画面の答えから、ほかの週は w.lessons（読んだ週の授業）から出す。
import { holidayName, holidayTag } from '/assets/v2/holidays.js?v=20270102-holiday';
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const ACTIVE = ['held', 'proposed', 'decided', 'done'];
const tentative = l => l.status === 'held' || l.status === 'proposed';

export function weekDates(today, off = 0) {
  const t = Date.parse(today + 'T00:00:00Z') + off * 7 * 864e5, sunday = t - new Date(t).getUTCDay() * 864e5;
  return WD.map((_, i) => new Date(sunday + i * 864e5).toISOString().slice(0, 10));
}
export function weekLessons(x, w = {}) {
  const days = weekDates(x.today, w.off), seen = new Set();
  return (w.off ? w.lessons || [] : [...x.past, ...x.upcoming]).filter(l => days.includes(l.date) && ACTIVE.includes(l.status) && !seen.has(l.id) && seen.add(l.id))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}
export const weekName = off => off === 0 ? '今週' : off === -1 ? '先週' : off === 1 ? '来週' : `${Math.abs(off)}週間${off < 0 ? '前' : '後'}`;
// 週の頭の ‹ 日付 › （act は押したときの名前。生徒の画面は wk-move、ホームは hwk-move）
function weekBar(days, off, act) {
  const move = (n, mark, label) => `<button type="button" class="wk-go" data-action="${act}" data-n="${n}" aria-label="${label}">${mark}</button>`;
  return `<div class="wk-bar">${move(-1, '‹', '1週間前')}<div class="wk-range"><b>${md(days[0])}〜${md(days[6])}</b>${off ? `<button type="button" class="small-btn" data-action="${act}" data-n="0">今週</button>` : ''}</div>${move(1, '›', '1週間後')}</div>`;
}

// スタッフのホームの「今週の授業」（2026-11-27 本人「この一週間のカレンダーをスタッフのホームにも」）。教室の全員の授業を同じ 7 日のカレンダーに置く。
// 押すとその日の予定の画面が開く（実施済み・記録・Meet はそこで）。同じ時刻の授業は 1 つにまとめ、月の予定表と同じ短い名前（姓。同じ姓がいれば名）を並べる。講師は自分の担当だけ（API schedule/staff/range）
export function classWeekBox(esc, today, w = {}) {
  const off = w.off || 0, days = weekDates(today, off);
  const students = w.students || [], fam = {};
  students.forEach(s => { const f = s.name.split(' ')[0]; fam[f] = (fam[f] || 0) + 1; });
  const short = Object.fromEntries(students.map(s => { const [f, g] = s.name.split(' '); return [s.id, fam[f] > 1 && g ? g : f]; }));
  const list = (w.lessons || []).filter(l => days.includes(l.date) && ACTIVE.includes(l.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const groups = []; for (const l of list) { const g = groups.find(x => x.date === l.date && x.start === l.start); if (g) g.items.push(l); else groups.push({ date: l.date, start: l.start, items: [l] }); }
  const open = list.filter(tentative).length;
  const chip = g => `<a class="wk-l${g.items.every(l => l.status === 'done') ? ' done' : g.items.some(tentative) ? ' tent' : ''}" href="#schedule/day=${g.date}"><b>${esc(g.start)}</b>${esc(g.items.map(l => short[l.studentId] || '').join('・'))}</a>`;
  const day = (d, i) => `<div class="wk-d${d === today ? ' today' : ''}${holidayName(d) ? ' hol' : i === 0 ? ' sun' : i === 6 ? ' sat' : ''}"><div class="wk-h"><span>${WD[i]}</span>${md(d)}</div>${holidayTag(d)}${groups.filter(g => g.date === d).map(chip).join('')}</div>`;
  const sum = w.error ? `<p class="notice error">${esc(w.error)}</p>` : !w.lessons ? '<p class="muted small">読み込んでいます…</p>'
    : `<span class="wk-n"><strong>${list.length}</strong>コマ</span>${open ? `<span class="tag warn">調整中 ${open}</span>` : ''}`;
  return `<div class="sec-title">${weekName(off)}の授業</div><div class="sheet wk"><div class="wk-sum">${sum}</div><div class="wk-cal">${weekBar(days, off, 'hwk-move')}<div class="wk-days">${days.map(day).join('')}</div></div></div>`;
}

export function weekBox(esc, x, w = {}) {
  const off = w.off || 0, days = weekDates(x.today, off), list = weekLessons(x, w), href = `#student=${encodeURIComponent(x.student.id)}/schedule`;
  const bySubject = {}; for (const l of list) bySubject[l.subject] = (bySubject[l.subject] || 0) + 1;
  const open = list.filter(tentative).length;
  const chip = l => `<a class="wk-l${l.status === 'done' ? ' done' : tentative(l) ? ' tent' : ''}" href="${href}"><b>${esc(l.start)}</b>${esc(l.subject)}${l.kind && l.kind !== '通常' ? `<small>${esc(l.kind)}</small>` : ''}</a>`;
  const day = (d, i) => `<div class="wk-d${d === x.today ? ' today' : ''}${holidayName(d) ? ' hol' : i === 0 ? ' sun' : i === 6 ? ' sat' : ''}"><div class="wk-h"><span>${WD[i]}</span>${md(d)}</div>${holidayTag(d)}${list.filter(l => l.date === d).map(chip).join('')}</div>`;
  // 次の授業はいつも、目立つ形で（2026-11-27 本人「ちょこっと記述があるだけで全然目立たない。一目で目立つように」）。調整中・確認待ち・下書きも印つきで
  const next = (x.upcoming || []).filter(l => ['held', 'proposed', 'decided'].includes(l.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))[0] || null;
  const bar = weekBar(days, off, 'wk-move');
  const sum = w.error ? `<p class="notice error">${esc(w.error)}</p>` : off && !w.lessons ? '<p class="muted small">読み込んでいます…</p>'
    : `<span class="wk-n"><strong>${list.length}</strong>コマ</span>${Object.entries(bySubject).map(([s, n]) => `<span class="wk-s">${esc(s)} <b>${n}</b></span>`).join('')}${open ? `<span class="tag warn">調整中 ${open}</span>` : ''}`;
  return `<h2>${weekName(off)}の授業</h2><div class="sheet wk"><div class="wk-sum">${sum}</div><div class="wk-cal">${bar}<div class="wk-days">${days.map(day).join('')}</div></div>${nextLine(esc, x, next)}</div>`;
}

// 週の下の次の授業（生徒・保護者のホームと同じ形。assets/v2/week-view.js）
const endOf2 = (st, m) => { const t = Number(st.slice(0, 2)) * 60 + Number(st.slice(3, 5)) + Number(m || 0); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
function nextLine(esc, x, next) {
  if (!next) return '<p class="wk-next-btn none"><span class="k">次の授業</span><span>まだ入っていません</span></p>';
  const tag = next.status === 'held' ? '下書き' : next.status === 'proposed' ? (next.asked ? '確認待ち' : '調整中') : '';
  return `<a class="wk-next-btn" href="#student=${encodeURIComponent(x.student.id)}/schedule"><span class="k">次の授業</span><b>${md(next.date)}（${WD[new Date(next.date + 'T00:00:00Z').getUTCDay()]}）${esc(next.start)}${next.minutes ? '〜' + endOf2(next.start, next.minutes) : ''}</b><span>${esc(next.subject)}${next.kind && next.kind !== '通常' ? `（${esc(next.kind)}）` : ''}${next.deliveryMode === 'online' ? '・オンライン' : next.deliveryMode === 'in_person' ? '・教室' : ''}</span>${tag ? `<span class="tag warn">${tag}</span>` : ''}</a>`;
}
