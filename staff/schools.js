// 学校の行事（#schools・#schools/new・#schools/<ID>。cf/v2/school-events.mjs。2026-12-21 本人「学校ごとでよい」）
// 終業式・冬休み・公立入試などを、学校（またはすべての学校）と学年に 1 回だけ登録する。当てはまる生徒の予定に自動で出る。
// 一覧は学校ごと。行を押すと直す画面。生徒ごとのもの（私立入試・定期テスト・本人の都合）は、今までどおり生徒の予定へ
import { gradeOptions } from '/assets/v2/grade-options.js?v=20261114-newformat';

let list = null;
export function resetSchools() { list = null; }
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const mdw = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${WD[new Date(d + 'T00:00:00Z').getUTCDay()]}）`;
const span = e => e.dateTo !== e.date ? `<span style="white-space:nowrap">${mdw(e.date)}〜</span><wbr><span style="white-space:nowrap">${mdw(e.dateTo)}</span>` : mdw(e.date);
const ALL = 'すべての学校';

export function schoolsPage(ctx, id = '') {
  const { esc } = ctx;
  if (!list) { list = { loading: true }; ctx.call('schools/events/list').then(r => { list = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (list.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (list.error) return `<p class="notice error">${esc(list.error)}</p>`;
  if (id) return editPage(ctx, id);
  const row = e => `<a class="rec-row" href="#schools/${esc(e.id)}" style="grid-template-columns:minmax(5.5em,11.5em) minmax(0,1fr) auto"><span class="k">${span(e)}</span><span class="v" style="white-space:normal"><span class="lbl"><strong>${esc(e.title)}</strong></span>${e.grade ? ` <small class="muted">${esc(e.grade)}</small>` : ''}</span><span class="go">›</span></a>`;
  const block = (title, sub, events) => `<div class="sec-title">${esc(title)}${sub ? ` <small class="muted" style="font-weight:400">${esc(sub)}</small>` : ''}</div>` + (events.length ? '<div class="group">' + events.map(row).join('') + '</div>' : '<p class="muted small">登録はありません。</p>');
  const now = list.events.filter(e => e.dateTo >= list.today), names = [...new Set([...list.schools.map(s => s.school), ...now.map(e => e.school).filter(Boolean)])];
  let h = ctx.notice() + '<div class="row" style="margin:12px 0"><a class="small-btn primary" href="#schools/new" style="text-decoration:none">＋ 行事を登録</a></div>';
  if (now.some(e => !e.school)) h += block(ALL, '', now.filter(e => !e.school));
  names.forEach(n => { const s = list.schools.find(x => x.school === n); h += block(n, s ? s.students.map(x => x.name).join('・') : '今は生徒がいません', now.filter(e => e.school === n)); });
  if (list.noSchool.length) h += `<p class="small muted">学校が未登録の生徒：${esc(list.noSchool.join('・'))}</p>`;
  return h;
}

function editPage(ctx, id) {
  const { esc } = ctx, e = id === 'new' ? null : list.events.find(x => x.id === id);
  if (id !== 'new' && !e) return '<p class="notice error">学校の行事が見つかりません。</p><p><a href="#schools">一覧へ</a></p>';
  const box = (v, label, sub) => `<label><input type="checkbox" name="schools" value="${esc(v)}"> ${esc(label)}${sub ? ` <small class="muted">${esc(sub)}</small>` : ''}</label>`;
  const kind = e ? e.kind : 'event';
  return ctx.notice() + `<form class="reg-form" data-form="se-save" data-id="${esc(e ? e.id : '')}" data-version="${e ? e.version : ''}" style="margin-top:12px">
    ${e ? `<p style="margin:0"><strong>${esc(e.school || ALL)}</strong></p>` : `<fieldset style="border:0;padding:0;margin:0"><legend style="font-weight:600;font-size:14px;margin-bottom:6px">学校</legend><div class="checks" style="flex-direction:column;gap:8px">${list.schools.map(s => box(s.school, s.school, s.students.map(x => x.name).join('・'))).join('')}${box('', ALL, '公立入試など')}</div></fieldset>`}
    <label>種類<select name="kind"><option value="event"${kind === 'event' ? ' selected' : ''}>行事</option><option value="break"${kind === 'break' ? ' selected' : ''}>長期休み</option></select></label>
    <label>内容<input name="title" value="${esc(e ? e.title : '')}" placeholder="例: 冬休み・終業式" required maxlength="60"></label>
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${esc(e ? e.date : '')}" required></label><label style="flex:1">終わる日（1 日だけなら空）<input type="date" name="dateTo" value="${esc(e && e.dateTo !== e.date ? e.dateTo : '')}"></label></div>
    <label>対象の学年<select name="grade">${gradeOptions(esc, e ? e.grade : '', 'すべて')}</select></label>
    <div class="row"><button class="primary"${ctx.dis()}>${e ? '保存する' : '登録する'}</button><a href="#schools">一覧へ戻る</a>${e ? `<span style="flex:1"></span><button type="button" class="danger" data-action="se-delete" data-id="${esc(e.id)}"${ctx.dis()}>この行事を消す</button>` : ''}</div>
  </form>`;
}

export async function schoolsSubmit(ctx, kind, el) {
  if (kind !== 'se-save') return false;
  const f = new FormData(el), id = el.dataset.id, one = { kind: f.get('kind'), title: f.get('title'), date: f.get('date'), dateTo: f.get('dateTo') || f.get('date') }, grade = f.get('grade') || '';
  if (!id && !f.getAll('schools').length) { ctx.say('学校を選んでください', 'error'); return true; }
  const r = await ctx.call('schools/events/save', id ? { id, version: Number(el.dataset.version), grade, ...one } : { schools: f.getAll('schools'), grade, events: [one] });
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  if (!r.events.length) { ctx.say('この行事はもう登録されています', 'error'); return true; }
  list = null;
  const who = [...new Set(r.events.flatMap(e => e.students))];
  ctx.say(`${one.title} を保存しました（${who.length ? who.length + '人の予定に出ます' : '当てはまる生徒は今いません'}）`, 'ok');
  location.hash = '#schools';
  return true;
}

export async function schoolsClick(ctx, a, b) {
  if (a !== 'se-delete') return false;
  if (!confirm('この学校の行事を消しますか？ 生徒の予定からも消えます。')) return true;
  const r = await ctx.call('schools/events/delete', { id: b.dataset.id });
  if (r.ok) { list = null; ctx.say('学校の行事を消しました', 'ok'); location.hash = '#schools'; } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
