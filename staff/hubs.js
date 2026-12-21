// スタッフの「室長業務」（2026-11-27 本人、前は「月の仕事」）と「設定」（docs/UX_STRUCTURE.md 3）。設定は アカウント・教室の運営（時給・授業の種類）・システム（スタッフ・移行）。
// 月の仕事は、月の流れの順（前月分の請求 → 翌月の受講計画書 → 翌月の予定表 → 前月分の給与）に、どこまで済んだかを出す（API monthly/overview）。
// 1 つの仕事が 1 行（色つきのアイコン・名前・時期・進み具合の印）。押すとその画面へ。今の時期の枠は青い縁。直すことがあるときだけ下に中身。
import { ICON } from '/staff/ui.js?v=20261124-noauto';

let overview = null;
export function resetMonthly() { overview = null; }
const mon = m => Number(m.slice(5)) + '月';
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const PERSON = '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>';
const SWAP = '<path d="M4 7h13l-3-3M20 17H7l3 3"/>';
const ibox = (k, color, label) => `<span class="ibox" style="background:${color}" role="img" aria-label="${label}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || (k === 'person' ? PERSON : k === 'swap' ? SWAP : '')}</svg></span>`;
// 進み具合の印: [ラベル, 数, 色, 0でも出す] を並べる
const chips = items => { const list = items.filter(([, n, , always]) => n || always); return list.length ? '<div class="tags">' + list.map(([label, n, cls]) => `<span class="tag ${cls}">${label} ${n}</span>`).join('') + '</div>' : ''; };

export const monthlyBar = () => ({ title: '室長業務', sub: overview && overview.now ? '' : '', right: '' });
export function monthlyPage(ctx) {
  const { esc } = ctx;
  if (!overview) { overview = { loading: true }; ctx.call('monthly/overview').then(r => { overview = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  let h = ctx.notice();
  if (overview.loading) return h + '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (overview.error) return h + `<p class="notice error">${esc(overview.error)}</p>`;
  const o = overview, b = o.billing, p = o.planning, s = o.schedule, y = o.payroll;
  // 1 つの仕事が 1 行: アイコン・名前・時期・進み具合の印。押すとその画面へ。下に出すのは直すことがあるときだけ
  // （2026-11-27 本人「余計な文章が多すぎる。一行で表現できるものが多い」。生徒・講師の人数、印と同じ中身の名前の列、0 の印は出さない）
  const step = (key, icon, color, when, title, href, marks, body = '') => `<section class="job${o.now === key ? ' now' : ''}"><a class="job-head" href="${href}">${ibox(icon, color, title)}<span class="v"><span class="lbl">${title}</span><small>${when}</small></span>${marks}<span class="go">›</span></a>${body ? `<div class="job-body">${body}</div>` : ''}</section>`;
  // 同じ文が並ぶときは 1 つにして件数を添える
  const once = list => { const n = {}; list.forEach(x => { n[x] = (n[x] || 0) + 1; }); return Object.entries(n).map(([x, k]) => k > 1 ? `${x}（${k}件）` : x); };
  const issues = rows => rows.length ? '<div class="small">' + rows.map(f => `<div><b>${esc(f.name)}</b>：${esc(once(f.issues).join(' / '))}</div>`).join('') + '</div>' : '';
  // 1. 前月分の請求
  h += step('billing', 'yen', '#c0392b', '3日 15時ごろ', `${mon(b.month)}分の請求`, '#billing',
    chips([['確定', b.confirmed, ''], ['確定できる', b.ready, 'ok'], ['確かめること', b.check.length, 'danger'], ['入金済み', b.paid, 'ok'], ['振込の連絡', b.reported, 'warn'], ['お支払い待ち', b.waiting, 'gray'], ['キャンセル料の判断', b.fees, 'danger'], ['合意の記録がない', b.unapproved.reduce((n, f) => n + f.n, 0), 'warn']]),
    issues(b.check));
  // 2. 翌月の受講計画書
  h += step('planning', 'plan', '#5b6672', '〜20日', `${mon(p.month)}の受講計画書`, '#plans',
    chips([['なし', p.none.length, 'gray'], ['下書き', p.draft, 'gray'], ['承認待ち', p.proposed.length, 'warn'], ['承認済み', p.approved, 'ok']]));
  // 3. 翌月の予定表
  h += step('planning', 'calendar', '#e0a100', '〜20日', `${mon(s.month)}の予定表`, '#schedule',
    chips([['予定なし', s.none.length, 'danger'], ['下書き', s.held.reduce((n, x) => n + x.n, 0), 'gray'], ['調整中', s.proposed, 'warn'], ['確定', s.decided, 'ok']]));
  // 4. 前月分の給与（時期は支払日）
  const unassigned = y.unassigned ? `<div class="small" style="color:var(--danger)">担当の講師がいない実施済みの授業 ${y.unassigned}件</div>` : '';
  if (!y.restricted) h += step('closing', 'payroll', '#2e9b5f', `支払日 ${md(y.payOn)}`, `${mon(y.month)}分の給与`, '#payroll',
    chips([['確定できる', y.ready, 'ok'], ['確かめること', y.check.length, 'danger'], ['支払い待ち', y.confirmed, 'warn'], ['支払い済み', y.paid, 'ok']]),
    issues(y.check) + unassigned);
  // テストの日程（模試などを 1 回だけ登録して、受ける生徒を選ぶ。2026-11-27 本人）
  h += `<section class="job"><a class="job-head" href="#tests">${ibox('calendar', '#7a5bd6', 'テストの日程')}<span class="v"><span class="lbl">テストの日程</span><small>北辰・英検など</small></span><span></span><span class="go">›</span></a></section>`;
  // 学校の行事・長期休み（学校に 1 回だけ登録して、当てはまる生徒の予定に出す。2026-12-21 本人）
  h += `<section class="job"><a class="job-head" href="#schools">${ibox('calendar', '#a23b3b', '学校の行事')}<span class="v"><span class="lbl">学校の行事</span><small>長期休み・終業式・公立入試など</small></span><span></span><span class="go">›</span></a></section>`;
  return h;
}

// 設定: 色つきのアイコンの行。押すとその画面へ
const row = (href, icon, color, title) => `<a class="todo-row" href="${href}">${ibox(icon, color, title)}<span class="v"><span class="lbl">${title}</span></span><span class="go">›</span></a>`;
export function settingsPage(ctx, me) {
  const { esc } = ctx, roles = me.roles;
  let h = ctx.notice();
  h += '<div class="group" style="margin-top:12px">' + row('#account', 'person', '#2f6fde', esc(me.name) + ' さん') + '</div>';
  if(me.contractType==='owner')h+='<div class="group">'+row('#employment','person','#2f6fde','講師の雇用・勤務')+'</div>';
  else if(me.contractType==='employee')h+='<div class="group">'+row('#employment','file','#2f6fde','自分の雇用・勤務')+'</div>';
  if(me.contractType==='owner'||me.contractType==='employee')h+='<div class="group">'+row('#rules','file','#7a5bd6','講師マニュアル')+'</div>'; // 雇用契約書 第9条7項
  if(me.employmentAccess===false)return h;
  if (roles.includes('manager')) h += '<div class="sec-title">教室の運営</div><div class="group">' + (me.contractType==='owner'?row('#rates', 'yen', '#2e9b5f', '時給と源泉徴収'):'') + row('#terms', 'file', '#c98a00', '共通規約') + row('#docs', 'file', '#5b6672', '書類のひな形') + row('#effects', 'mail', '#d0533c', '送信履歴と控え') + '</div>';
  // 検証環境（2026-10-19。本番とは別の、架空のデータで試す場所。docs/SYSTEM.md 6-0）は別のタブで開く
  const staging = `<a class="todo-row" href="https://stepwise-staging.stepwise-edu.workers.dev/" target="_blank" rel="noopener">${ibox('check', '#7a2e0e', '検証環境')}<span class="v"><span class="lbl">検証環境</span></span><span class="go">↗</span></a>`;
  if (roles.includes('sysadmin')) h += '<div class="sec-title">システム</div><div class="group">' + row('#staff', 'person', '#7b4fd6', 'スタッフ') + staging + '</div>';
  return h;
}
