// チケット（保護者と生徒の画面で同じ部品。サーバーは cf/v2/tickets.mjs）。2026-12-09 本人が決めた形：
// 残りと期限をページに出すだけ（メール・LINE は増やさない）。使い切った・期限を過ぎたチケットは出さない。
// ホームに 1 つのまとまり：名前・期限・教科ごとの残り・1 回の授業料
let data = null; // { students } | { loading: true }
export function tickets(load, render) {
  if (!data) { data = { loading: true }; load().then(r => { data = r.ok ? r : { students: [] }; render(); }); }
  return data.loading ? { students: [] } : data;
}
export const resetTickets = () => { data = null; };
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';
// 教科ごとの残り。各教科のチケットは「各教科 n 回まで」と、使った教科の残り
const leftText = t => t.any
  ? `各教科 ${t.perSubject}回まで` + (t.rows.length ? '（' + t.rows.map(r => `${r.subject} 残り${r.left}回`).join('・') + '）' : '')
  : t.rows.map(r => `${r.subject} 残り${r.left}回`).join('・');
// ホームのまとまり（無ければ何も出さない）。names: きょうだいがいるときは名前を添える
// fee: 1 回の授業料を添える（保護者のページ。生徒のページには金額を出さない）
export function ticketsBlock(esc, r, { names = false, given = x => x, fee = true } = {}) {
  const rows = (r.students || []).flatMap(s => s.tickets.map(t => `<div class="evrow"><span class="t">〜${md(t.validUntil)}</span><span class="b"><span class="nm">${esc(t.title)}${names ? `（${esc(given(s.name))}さん）` : ''}</span><small>${esc(leftText(t))}${fee ? `・1回 ${yen(t.fee)}` : ''}</small></span><span></span></div>`));
  return rows.length ? `<div class="group">${rows.join('')}</div>` : '';
}
