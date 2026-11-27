// テストの日程（#tests・#tests/new・#tests/<ID>。cf/v2/test-sessions.mjs。2026-11-27 本人「模試とかをまとめて登録しておくような受け皿」）
// 北辰テストなどを 1 回だけ登録し、受ける生徒を選ぶ。選んだ生徒それぞれの予定（月の予定表・保護者や生徒のページ・結果待ち）に入り、代表のカレンダーには 1 つの予定で写る。
// 一覧は これから と 終わったもの（60 日）。行を押すと直す画面（日付・回・受ける生徒）
import { gradeOptions } from '/assets/v2/grade-options.js?v=20261114-newformat';

let list = null, students = null, editing = null;
export function resetTests() { list = null; students = null; editing = null; }
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const mdw = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${WD[new Date(d + 'T00:00:00Z').getUTCDay()]}）`;
const span = s => s.dateTo && s.dateTo !== s.date ? `${mdw(s.date)}〜${mdw(s.dateTo)}` : mdw(s.date);
const given = n => String(n || '').split(' ').slice(1).join(' ') || n;

function load(ctx) {
  if (!list) { list = { loading: true }; ctx.call('tests/sessions/list').then(r => { list = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (!students) { students = { loading: true }; ctx.call('students/list').then(r => { students = r.ok ? (r.families || []).flatMap(f => (f.students || []).map(s => ({ ...s, family: f.name }))).filter(s => s.status !== 'left' && !s.trial) : []; ctx.render(); }); }
  return list.loading || students.loading;
}

export function testsPage(ctx, id = '') {
  const { esc } = ctx;
  if (load(ctx)) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (list.error) return `<p class="notice error">${esc(list.error)}</p>`;
  if (id) return editPage(ctx, id);
  const ahead = list.sessions.filter(s => s.dateTo >= list.today), past = list.sessions.filter(s => s.dateTo < list.today).reverse();
  const row = s => `<a class="rec-row ts-row" href="#tests/${esc(s.id)}"><span class="k">${esc(span(s))}</span><span class="v" style="white-space:normal"><span class="lbl"><strong>${esc(s.title)}</strong></span><small class="muted" style="display:block">${s.members.length ? `${s.members.length}人（${esc(s.members.map(m => given(m.name)).join('・'))}）` : '受ける生徒はまだいません'}${s.results ? `・結果 ${s.results}人` : ''}</small></span><span class="go">›</span></a>`;
  let h = ctx.notice() + `<div class="row" style="margin:12px 0"><a class="small-btn primary" href="#tests/new" style="text-decoration:none">＋ テストを登録</a></div>`;
  h += '<div class="sec-title">これから</div>' + (ahead.length ? '<div class="group">' + ahead.map(row).join('') + '</div>' : '<p class="muted small">これからのテストはありません。北辰テストなどを登録すると、受ける生徒の予定と代表のカレンダーに入ります。</p>');
  if (past.length) h += '<div class="sec-title">終わったもの</div><div class="group">' + past.map(row).join('') + '</div>';
  return h;
}

function editPage(ctx, id) {
  const { esc } = ctx;
  const s = id === 'new' ? null : list.sessions.find(x => x.id === id);
  if (id !== 'new' && !s) return '<p class="notice error">テストの日程が見つかりません。</p><p><a href="#tests">一覧へ</a></p>';
  if (!editing || editing.id !== id) editing = { id, grade: s ? s.grade : '中3', picked: new Set(s ? s.members.map(m => m.studentId) : []) };
  const series = list.series || [];
  const seriesValue = s ? s.series : '北辰テスト';
  const locked = new Set(s ? s.members.filter(m => m.hasResult).map(m => m.studentId) : []);
  // 受ける生徒: 対象の学年の生徒を上に（新しく作るときは最初から印を付ける）
  const g = editing.grade, sorted = students.slice().sort((x, y) => (y.grade === g) - (x.grade === g) || String(x.grade).localeCompare(String(y.grade)));
  if (!s && !editing.touched) editing.picked = new Set(students.filter(x => g && x.grade === g).map(x => x.id));
  const box = st => `<label><input type="checkbox" name="studentIds" value="${esc(st.id)}"${editing.picked.has(st.id) ? ' checked' : ''}${locked.has(st.id) ? ' disabled' : ''} data-ts-pick="1"> ${esc(st.name)} <small class="muted">${esc(st.grade || '')}${locked.has(st.id) ? '・結果あり' : ''}</small></label>`;
  return ctx.notice() + `<form class="reg-form" data-form="ts-save" data-id="${esc(s ? s.id : '')}" data-version="${s ? s.version : ''}" style="margin-top:12px">
    <label>何の試験か<input name="series" list="ts-series" value="${esc(seriesValue)}" required maxlength="20"></label>
    <datalist id="ts-series">${series.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <label>回<input name="name" value="${esc(s ? s.name : '')}" placeholder="例: 3年7回" required maxlength="30"></label>
    <div class="row"><label style="flex:1">日付<input type="date" name="date" value="${esc(s ? s.date : '')}" required></label><label style="flex:1">終わる日（1 日だけなら空）<input type="date" name="dateTo" value="${esc(s && s.dateTo !== s.date ? s.dateTo : '')}"></label></div>
    <label>対象の学年（受ける生徒の候補を上に出す）<select name="grade" data-ts-grade="1">${gradeOptions(esc, editing.grade, 'すべて')}</select></label>
    <fieldset style="border:0;padding:0;margin:0"><legend style="font-weight:600;font-size:14px;margin-bottom:6px">受ける生徒</legend><div class="checks" style="flex-direction:column;gap:8px">${sorted.map(box).join('')}</div>
    ${locked.size ? '<p class="muted small">結果が入っている生徒は外せません。</p>' : ''}</fieldset>
    <div class="row"><button class="primary"${ctx.dis()}>${s ? '保存する' : '登録する'}</button><a href="#tests">一覧へ戻る</a>${s && !s.results ? `<span style="flex:1"></span><button type="button" class="danger" data-action="ts-delete" data-id="${esc(s.id)}"${ctx.dis()}>この日程を消す</button>` : ''}</div>
    <p class="muted small">保存すると、受ける生徒それぞれの予定（月の予定表・保護者や生徒のページ）に入ります。メールは届きません。代表のカレンダーには 1 つの予定で入ります。</p>
  </form>`;
}

export function testsInput(ctx, el) {
  if (!editing) return false;
  if (el.dataset.tsGrade) { editing.grade = el.value; if (editing.id === 'new' && !editing.touched) editing.picked = new Set(); ctx.render(); return true; }
  if (el.dataset.tsPick) { editing.touched = true; el.checked ? editing.picked.add(el.value) : editing.picked.delete(el.value); return true; }
  return false;
}

export async function testsSubmit(ctx, kind, el) {
  if (kind !== 'ts-save') return false;
  const f = new FormData(el), id = el.dataset.id;
  const body = { series: f.get('series'), name: f.get('name'), date: f.get('date'), dateTo: f.get('dateTo') || f.get('date'), grade: f.get('grade') || '', studentIds: [...editing.picked] };
  if (id) Object.assign(body, { id, version: Number(el.dataset.version) });
  const r = await ctx.call('tests/sessions/save', body);
  if (!r.ok) { if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error'); return true; }
  list = null; editing = null;
  const p = r.plan || {};
  ctx.say(`${r.session.title} を保存しました${p.add && p.add.length ? `（${p.add.length}人を足しました）` : ''}${p.remove && p.remove.length ? `（${p.remove.length}人を外しました）` : ''}`, 'ok');
  location.hash = '#tests';
  return true;
}

export async function testsClick(ctx, a, b) {
  if (a !== 'ts-delete') return false;
  if (!confirm('このテストの日程と、受ける生徒の予定を消しますか？')) return true;
  const r = await ctx.call('tests/sessions/delete', { id: b.dataset.id });
  if (r.ok) { list = null; editing = null; ctx.say('テストの日程を消しました', 'ok'); location.hash = '#tests'; } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
