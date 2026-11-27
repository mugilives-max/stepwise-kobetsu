// 生徒・保護者のホームの「今週の授業」（2026-11-27 本人「生徒、保護者の画面にも、スタッフのホームに追加した 1 週間の予定のようなものを」）。
// スタッフのホーム・生徒の概要と同じ 7 日のカレンダー（日曜始まり、‹ › で週を動かす）。授業を押すと、予定の画面と同じ下から出る画面が開く（data-action="lesson"）。
// 下書きとお休み・取り消しは出さない。調整中（まだ決まっていない）は枠だけの印、実施済みは薄く。
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const SHOWN = ['proposed', 'decided', 'done'];

export function weekDates(today, off = 0) {
  const t = Date.parse(today + 'T00:00:00Z') + off * 7 * 864e5, sunday = t - new Date(t).getUTCDay() * 864e5;
  return WD.map((_, i) => new Date(sunday + i * 864e5).toISOString().slice(0, 10));
}
const weekName = off => off === 0 ? '今週' : off === -1 ? '先週' : off === 1 ? '来週' : `${Math.abs(off)}週間${off < 0 ? '前' : '後'}`;

// w = { off, lessons, error }（lessons は読んだ週の授業。まだなら読み込み中）。names = { studentId: 呼び名 }（きょうだいがいるときだけ渡す）
export function portalWeekBox(esc, today, w = {}, names = null) {
  const off = w.off || 0, days = weekDates(today, off);
  const list = (w.lessons || []).filter(l => days.includes(l.date) && SHOWN.includes(l.status)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const tent = l => l.status === 'proposed';
  const chip = l => `<button type="button" class="wk-l${l.status === 'done' ? ' done' : tent(l) ? ' tent' : ''}" data-action="lesson" data-id="${esc(l.id)}"><b>${esc(l.start)}</b>${esc(l.subject)}${names && names[l.studentId] ? `<small>${esc(names[l.studentId])}</small>` : ''}</button>`;
  const day = (d, i) => `<div class="wk-d${d === today ? ' today' : ''}${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}"><div class="wk-h"><span>${WD[i]}</span>${md(d)}</div>${list.filter(l => l.date === d).map(chip).join('')}</div>`;
  const move = (n, mark, label) => `<button type="button" class="wk-go" data-action="pwk-move" data-n="${n}" aria-label="${label}">${mark}</button>`;
  const bar = `<div class="wk-bar">${move(-1, '‹', '1週間前')}<div class="wk-range"><b>${md(days[0])}〜${md(days[6])}</b>${off ? '<button type="button" class="small-btn" data-action="pwk-move" data-n="0">今週</button>' : ''}</div>${move(1, '›', '1週間後')}</div>`;
  const open = list.filter(tent).length;
  const sum = w.error ? `<p class="notice error">${esc(w.error)}</p>` : !w.lessons ? '<p class="muted small">読み込んでいます…</p>'
    : `<span class="wk-n"><strong>${list.length}</strong>コマ</span>${open ? `<span class="tag warn">調整中 ${open}</span>` : ''}`;
  return `<div class="sec-title">${weekName(off)}の授業</div><div class="sheet wk"><div class="wk-sum">${sum}</div><div class="wk-cal">${bar}<div class="wk-days">${days.map(day).join('')}</div></div></div>`;
}
