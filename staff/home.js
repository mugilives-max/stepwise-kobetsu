// スタッフの「ホーム」（docs/UX_STRUCTURE.md 3。2026-11-27 に「今日」から改名）。上の帯に「ホーム」と日付。事務員から（代表の番）、対応すること（色つきのアイコンと件数）と、今週の授業（7 日のカレンダー）。
// 今日・明日の授業の一覧は、週のカレンダーと重なるので外した（2026-11-27 本人「今日の授業・明日の授業は不要」）。授業を押すとその日の予定の画面が開き、実施済み・記録はそこで
import { mdw, endOf, statusTag } from '/assets/v2/schedule-view.js?v=20261205-site';
import { iconBox, ICON } from '/staff/ui.js?v=20261124-noauto';
import { classWeekBox, weekDates } from '/staff/student-week.js?v=20270102-holiday';
import { uploadFile } from '/assets/v2/grades-view.js?v=20261105-glatest';

let today = null;
// 週のカレンダー（今週から何週ずれているか・読んだ週の授業。週の日曜の日付ごと）
let wkOff = 0, wkWeeks = {};
// テスト前の生徒（tests/prep・home/today の testPrep）を生徒ごとに。テストは近い順。14 日以内に始まるテストがあれば「対策の時期」
function prepStudents(prep) {
  const out = [];
  for (const x of prep) { let r = out.find(y => y.id === x.studentId); if (!r) out.push(r = { id: x.studentId, name: x.name, grade: x.grade, tests: [] }); r.tests.push(x); }
  for (const r of out) { r.tests.sort((a, b) => a.date.localeCompare(b.date)); r.now = r.tests[0].daysLeft <= 14; }
  return out.sort((a, b) => a.tests[0].date.localeCompare(b.tests[0].date) || a.name.localeCompare(b.name, 'ja'));
}
// テスト前の画面（#prep）: 誰がテスト前か。1 人 1 行（名前・いちばん近いテストと残りの日・ほかのテスト）。押すとその生徒の予定
let prepData = null;
export function resetPrep() { prepData = null; }
export function prepPage(ctx) {
  const { esc } = ctx;
  if (!prepData) { prepData = { loading: true }; ctx.call('tests/prep', {}).then(r => { prepData = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (prepData.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (prepData.error) return `<p class="notice error">${esc(prepData.error)}</p>`;
  const studs = prepStudents(prepData.prep || []), md2 = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
  if (!studs.length) return '<div class="home-a"><p class="muted">3 週間以内にテストのある生徒はいません。</p></div>';
  const when = t => t.daysLeft <= 0 ? '今日から' : `あと${t.daysLeft}日`;
  const row = x => { const t = x.tests[0], more = x.tests.slice(1);
    return `<a class="ha-row" href="#student=${encodeURIComponent(x.id)}/schedule"><span class="b"><span class="t">${esc(x.name)}<span class="ha-n">${esc(x.grade || '')}</span></span><span class="d">${esc(t.title)} ${md2(t.date)}${t.dateTo !== t.date ? '〜' + md2(t.dateTo) : ''}${more.length ? `・ほか ${more.map(m => esc(m.title) + ' ' + md2(m.date)).join('・')}` : ''}</span></span><span class="ha-when${x.now ? ' now' : ''}"><b>${when(t)}</b><small>${x.now ? '対策の時期' : 'そろそろ'}</small></span><span class="go" aria-hidden="true">›</span></a>`; };
  const near = studs.filter(x => x.now), soon = studs.filter(x => !x.now);
  const sec = (id, title, list) => list.length ? `<section class="ha-sec" aria-labelledby="${id}">${head(id, title, 0, `<span class="c">${list.length}人</span>`)}<div class="ha-box">${list.map(row).join('')}</div></section>` : '';
  return `<div class="home-a">${sec('pp-now', '対策の時期（14 日以内）', near)}${sec('pp-soon', 'そろそろ（3 週間以内）', soon)}</div>`;
}
// 明日の知らせ（#remind。公式 LINE。docs/LINE.md 段 3、cf/v2/line-remind.mjs）: 明日の確定した授業を家族ごとに。届け先と本文を見て、家族ごとに「送る」
let remindData = null;
export function resetRemind() { remindData = null; }
export function remindPage(ctx) {
  const { esc } = ctx;
  if (!remindData) { remindData = { loading: true }; ctx.call('line/remind/list', {}).then(r => { remindData = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (remindData.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (remindData.error) return `<p class="notice error">${esc(remindData.error)}</p>`;
  const fams = remindData.families || [];
  if (!fams.length) return `<div class="home-a"><p class="muted">${esc(remindData.day)}の確定した授業・面談はありません。</p></div>`;
  const who = f => esc([...f.students, ...(f.meetingCount ? ['面談' + (f.students.length ? '' : '（' + f.familyLabel + '）')] : [])].join('・')); // 面談だけの家族は契約者の名前
  const line = fams.filter(f => f.via), none = fams.filter(f => !f.via);
  const row = f => `<div class="ha-row rm-row"><span class="b"><span class="t">${who(f)}${f.sent ? '<small class="ha-done">送りました</small>' : ''}</span><span class="d">${esc(f.to)}</span><pre class="rm-text">${esc(f.text)}</pre></span>`
    + (f.sent ? '' : `<span class="row" style="flex:none"><button type="button" class="small-btn primary" data-action="remind-send" data-id="${esc(f.familyId)}"${ctx.dis()}>送る</button></span>`) + '</div>';
  let h = line.length ? `<section class="ha-sec" aria-labelledby="rm-line">${head('rm-line', `${esc(remindData.day)}の知らせ`, 0, `<span class="c">${line.length}家族</span>`)}<div class="ha-box">${line.map(row).join('')}</div></section>` : '';
  if (none.length) h += `<section class="ha-sec" aria-labelledby="rm-none">${head('rm-none', 'LINE なし', 0, `<span class="c">${none.length}家族</span>`)}<div class="ha-box">${none.map(f => `<div class="ha-row"><span class="b"><span class="t">${who(f)}</span><span class="d">公式 LINE がつながっていません</span></span></div>`).join('')}</div></section>`;
  return `<div class="home-a">${h}</div>`;
}
// 生徒への知らせ（#studentline。cf/v2/line-student.mjs）: LINE でつながった生徒に、決まった・変わった・なくなった授業を。文を見て、生徒ごとに「送る」
let studentLines = null;
export function resetStudentLines() { studentLines = null; }
export function studentLinePage(ctx) {
  const { esc } = ctx;
  if (!studentLines) { studentLines = { loading: true }; ctx.call('line/students/list', {}).then(r => { studentLines = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (studentLines.loading) return ctx.notice() + '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (studentLines.error) return `${ctx.notice()}<p class="notice error">${esc(studentLines.error)}</p>`;
  const list = studentLines.students;
  if (!list.length) return `${ctx.notice()}<div class="home-a"><p class="muted">生徒に伝えていない授業はありません。</p></div>`;
  const row = x => `<div class="ha-row rm-row"><span class="b"><span class="t">${esc(x.name)}${x.sending ? '<small class="ha-done">送っています</small>' : ''}</span><span class="d">${esc(x.to)}</span><pre class="rm-text">${esc(x.text)}</pre></span>`
    + (x.sending ? '' : `<span class="row" style="flex:none"><button type="button" class="small-btn primary" data-action="studentline-send" data-id="${esc(x.studentId)}"${ctx.dis()}>送る</button></span>`) + '</div>';
  return `${ctx.notice()}<div class="home-a"><section class="ha-sec" aria-labelledby="sl-list">${head('sl-list', '生徒への知らせ', 0, `<span class="c">${list.length}人</span>`)}<div class="ha-box">${list.map(row).join('')}</div></section></div>`;
}
// 期限を過ぎた授業料（#payremind。cf/v2/pay-remind.mjs）: 期限を過ぎて入金の分からない請求。届け先と本文を見て「送る」。期限の 5 日前の知らせは自動
let payRemind = null;
export function resetPayRemind() { payRemind = null; }
export function payRemindPage(ctx) {
  const { esc } = ctx;
  if (!payRemind) { payRemind = { loading: true }; ctx.call('billing/reminds/list', {}).then(r => { payRemind = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (payRemind.loading) return ctx.notice() + '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (payRemind.error) return `${ctx.notice()}<p class="notice error">${esc(payRemind.error)}</p>`;
  const list = payRemind.invoices || [], md2 = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
  if (!list.length) return `${ctx.notice()}<div class="home-a"><p class="muted">期限を過ぎた授業料はありません。</p></div>`;
  const row = v => `<div class="ha-row rm-row"><span class="b"><span class="t">${esc(v.familyLabel)}<span class="ha-n">${Number(v.month.slice(5))}月分 ${Number(v.total).toLocaleString('ja-JP')}円・期限 ${md2(v.dueDate)}</span>${v.lastDay ? `<small class="ha-done">${md2(v.lastDay)} に送りました</small>` : ''}</span>`
    + (v.credit ? '<span class="d">通帳に入金の候補があります</span></span><a class="small-btn" href="#billing">入金を確かめる</a>'
      : `<span class="d">${v.to ? esc(v.to) : '届け先がありません'}</span><pre class="rm-text">${esc(v.text)}</pre></span>${v.to && !v.sentToday ? `<span class="row" style="flex:none"><button type="button" class="small-btn primary" data-action="payremind-send" data-id="${esc(v.id)}"${ctx.dis()}>送る</button></span>` : ''}`) + '</div>';
  return `${ctx.notice()}<div class="home-a"><section class="ha-sec" aria-labelledby="pr-over">${head('pr-over', '入金を確認できていない請求', 0, `<span class="c">${list.length}件</span>`)}<div class="ha-box">${list.map(row).join('')}</div></section></div>`;
}
// LINE の連絡（#line。公式 LINE の個別のトーク。docs/LINE.md 8・12 章、cf/v2/line-inbox.mjs）: 相手ごとの一覧と、選んだ相手との 1 本のトーク
// （2026-12-04 本人「もっと使いやすい表示にならないかな。一般的なメッセージアプリみたいに」）。届いた文は左、こちらが送った文は右。書く欄はトークの下に 1 つで、AI・事務員の下書きがあれば入って出る
// 下書きは用件ごとに何通でも（2027-01-02 本人「下書きを一つしか持っておけない状態を改めた方がいい」）。欄の上に並べ、選んだ 1 通が欄に入る。送る・消すもその 1 通だけ
// 幅の広い画面は左右に並べ、スマホは一覧 → トーク（#line=相手）の 2 段（assets/v2/base.css の .ln-）
let lineBook = null; // 送る日時を選んでいるところ（相手・下書きか予約の ID・選んだ日時）
let lineInbox = null, lineTyped = {}, linePick = {}; // linePick：相手ごとに、選んだ下書き（'' は新しく書く）
export function resetLineInbox() { lineInbox = null; lineTyped = {}; linePick = {}; lineBook = null; }
const jst = s => new Date(Date.parse(s) + 9 * 3600e3).toISOString();
const lnDay = s => { const d = jst(s); return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); };
const lnTime = s => jst(s).slice(11, 16);
const lnDate = s => { const d = jst(s); return lnDay(s) + '（' + '日月火水木金土'[new Date(d.slice(0, 10) + 'T00:00:00Z').getUTCDay()] + '）'; };
// 押すと画面が描き直される（app.js の run）ので、その前に、書きかけの文を、相手の下書き 1 通ごとに覚えておく。覚えないと、直した文が下書きに戻る
// 覚えるのは「どの下書きの上に書いたか」（sig）つき。あとから下書きが置かれた・置き直されたら、その下書きを出す（空の書きかけが新しい下書きを隠さない。2026-12-05）
const typedKey = (id, draftId) => id + ' ' + draftId;
const keepTyped = () => { document.querySelectorAll('textarea.ln-reply').forEach(t => { lineTyped[typedKey(t.dataset.id, t.dataset.draft)] = { text: t.value, sig: t.dataset.sig || '' }; }); const at = document.getElementById('ln-at'); if (at && lineBook) lineBook.at = at.value; };
// 欄に出す下書き：選んだもの。選んでいない・もう無いときは、いちばん新しいもの。null は新しく書く
const draftOf = t => { const ds = t.drafts || [], p = linePick[t.id]; return p === '' ? null : ds.find(d => d.id === p) || ds[0] || null; };
const draftSig = d => d ? d.kind + ' ' + d.at : '';
const typedFor = (t, d) => { const k = lineTyped[typedKey(t.id, d ? d.id : '')], text = d ? d.text : ''; return k && k.sig === draftSig(d) && (k.text.trim() || !text) ? k.text : text; };
const draftName = (t, d) => d.subject || (d.kind === 'reply' ? (t.drafts.filter(x => x.kind === 'reply').length > 1 ? `${d.send.to} さんへの返事` : '返事') : `下書き ${lnDay(d.at)} ${lnTime(d.at)}`);
// 送る日時の予約（cf/v2/line-booking.mjs。10 分きざみ）。選んでいるあいだは「送る」を出さない（取り違えないように）。はじめは次の朝 8 時
const next8 = () => { const n = Date.now() + 9 * 3600e3, d = new Date(n).toISOString().slice(0, 10); return new Date(Date.parse(d + 'T08:00:00Z') > n + 600e3 ? n : n + 86400e3).toISOString().slice(0, 10) + 'T08:00'; };
const lnWhen = v => { const d = new Date(v + ':00Z'); return Number.isNaN(d.getTime()) ? '' : `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${'日月火水木金土'[d.getUTCDay()]}）${d.getUTCHours()}:${v.slice(14, 16)}`; };
const atRow = (ctx, label, attrs) => `<div class="ln-at"><input type="datetime-local" id="ln-at" step="600" value="${ctx.esc(lineBook.at)}" aria-label="送る日時"><button type="button" class="small-btn" ${attrs}${ctx.dis()}>${label}</button><button type="button" class="small-btn" data-action="line-at-close">やめる</button></div>`;
// 予約：トークの終わりに、送る文を全文で
function bookCard(ctx, t, k) {
  const { esc } = ctx, id = ` data-id="${esc(t.id)}" data-booking="${esc(k.id)}"`, wait = k.status === 'waiting', open = wait && lineBook && lineBook.booking === k.id;
  const bad = k.status === 'stopped' ? k.reason : k.halt ? k.halt + '。このままでは送りません' : '';
  return `<div class="ln-msg out ln-booked"><div class="ln-bubble"><p class="ln-when">${esc(k.when)} ${k.status === 'stopped' ? 'の予約は送っていません' : k.status === 'sending' ? 'の予約を送っています' : 'に送る予約'}${t.who === 'family' && k.kind === 'reply' ? `<small>${esc(k.to)} さんへの返事</small>` : ''}</p>${bad ? `<p class="ln-bad">${esc(bad)}</p>` : ''}${k.status === 'stopped' && (t.drafts || []).some(d => d.id === k.draftId) ? '' : esc(k.text)}</div></div>`
    + (open ? atRow(ctx, 'この日時に変える', `data-action="line-rebook"${id}`) : wait ? `<div class="ln-acts"><button type="button" class="small-btn" data-action="line-at-open"${id}${ctx.dis()}>日時を変える</button><button type="button" class="small-btn" data-action="line-unbook"${id}${ctx.dis()}>予約を取り消す</button></div>` : '');
}
export function captureLineInputs() { keepTyped(); }
// 今月の通数（cf/v2/line-quota.mjs）。LINE が返す数。少ないときは朱の札を付ける
const quotaLine = (ctx, q) => { const { esc } = ctx;
  if (!q) return '<p id="ln-quota" hidden></p>';
  const body = !q.known ? (q.error ? '確かめられません' : '確かめています…') : q.limit ? `${q.used} / ${q.limit} 通（残り ${q.left} 通）・月末の見込み ${q.forecast} 通` : `${q.used} 通（上限なし）`;
  return `<p id="ln-quota" class="small muted" style="flex:none;margin:8px 0 0" title="${esc(q.byType.map(x => x.label + ' ' + x.count).join('、'))}">今月の LINE：${esc(body)}${q.level ? ` <span class="tag danger">${q.level === 3 ? '使い切り' : '少ない'}</span>` : ''}${q.known && q.error ? `（${lnDay(q.at)} ${lnTime(q.at)} の数）` : ''}</p>`; };
// メニューの赤い丸を、いま読んだ一覧とそろえる
const lineSeen = threads => { if (today && !today.loading && !today.error) today.line = (threads || []).reduce((n, t) => n + (t.unread || 0), 0); };
export function lineInboxPage(ctx, sel = '') {
  const { esc } = ctx;
  if (!lineInbox) { lineInbox = { loading: true }; ctx.call('admin/line/messages', {}).then(r => { lineInbox = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); else lineSeen(r.threads); ctx.render(); const box = lineInbox;
    if (r.ok) ctx.call('admin/line/quota', {}).then(q => { if (!q.ok || lineInbox !== box) return; box.quota = q.quota; const el = document.getElementById('ln-quota'); if (el) el.outerHTML = quotaLine(ctx, q.quota); }); }); } // 通数だけ差し替える（書きかけの返事を描き直さない）
  if (lineInbox.loading) return ctx.notice() + '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (lineInbox.error) return `<p class="notice error">${esc(lineInbox.error)}</p>`;
  const list = lineInbox.threads || [];
  if (!list.length) return `${ctx.notice()}<div class="home-a"><p class="muted">公式 LINE の個別のトークは、まだありません。</p></div>`;
  const cur = list.find(t => t.id === sel) || null, shown = cur || list[0]; // 幅の広い画面では、選ぶ前からいちばん上の相手のトークを出す
  const today = lnDay(new Date().toISOString()), sub = t => t.who === 'group' ? 'グループ：' + t.group : t.who === 'family' ? t.students.join('・') : t.who === 'web' ? 'ホームページ・' + t.grade : t.who === 'staff' ? '講師' : t.who === 'student' ? '生徒' : '体験・相談';
  const item = t => { const last = t.items[t.items.length - 1];
    return `<a class="ln-item${t.id === shown.id ? ' on' : ''}" href="#line=${encodeURIComponent(t.id)}"${t.id === shown.id ? ' aria-current="true"' : ''}><span class="b"><span class="t">${esc(t.name)}<span class="ha-n">${esc(sub(t))}</span></span>`
      + `<span class="d">${t.ref ? '<b class="ln-tag">紹介</b>' : ''}${(t.drafts || []).length ? `<b class="ln-tag">下書き${t.drafts.length > 1 ? ' ' + t.drafts.length : ''}</b>` : ''}${(t.bookings || []).some(k => k.status === 'stopped' || k.halt) ? '<b class="ln-tag ln-bad">予約が止まっています</b>' : (t.bookings || []).length ? '<b class="ln-tag">予約</b>' : ''}${last ? esc(last.text.replace(/\s+/g, ' ').slice(0, 60)) : ''}</span></span>`
      + `<span class="ln-side"><small>${last ? (lnDay(last.at) === today ? lnTime(last.at) : lnDay(last.at)) : ''}</small>${t.unread ? `<span class="ln-badge" aria-label="まだ済んでいない連絡 ${t.unread}件">${t.unread}</span>` : ''}</span></a>`; };
  return `<div class="ln-wrap">${ctx.notice()}${quotaLine(ctx, lineInbox.quota)}<div class="ln-app${cur ? ' sel' : ''}"><div class="ln-list" role="navigation" aria-label="相手">${list.map(item).join('')}</div>${lineTalk(ctx, shown, shown.who === 'group' ? shown.students.join('・') : sub(shown))}</div></div>`; // 送った・消した・止まった理由もこの画面に出す
}
function lineTalk(ctx, t, sub) {
  const { esc } = ctx, id = esc(t.id), many = new Set(t.items.filter(m => m.dir === 'in').map(m => m.from)).size > 1; // 保護者が 2 人つながった家族は、だれの文かを出す
  let day = '', h = '';
  for (const m of t.items) {
    if (lnDate(m.at) !== day) { day = lnDate(m.at); h += `<p class="ln-day"><span>${day}</span></p>`; }
    h += `${many && m.dir === 'in' ? `<small class="ln-from">${esc(m.from)}</small>` : ''}<div class="ln-msg ${m.dir}"><p class="ln-bubble">${esc(m.text)}</p><time>${lnTime(m.at)}</time></div>`;
  }
  for (const k of t.bookings || []) h += bookCard(ctx, t, k);
  const ds = t.drafts || [], d = draftOf(t), send = d ? d.send : t.write, who = t.who === 'family' ? t.name : send ? send.to : t.name, toWhom = t.who === 'group' ? `グループ「${t.group}」` : `${who} さん`;
  const pick = (key, label, on) => `<button type="button" class="ln-pick" data-action="line-pick" data-id="${id}" data-draft="${esc(key)}" aria-pressed="${on}">${esc(label)}</button>`;
  const booking = send && lineBook && !lineBook.booking && lineBook.id === t.id && lineBook.draft === (d ? d.id : ''), mine = `data-id="${id}" data-draft="${esc(d ? d.id : '')}"`;
  const write = send ? `<div class="ln-write">`
      + (ds.length + (t.write ? 1 : 0) > 1 ? `<div class="ln-picks" role="group" aria-label="下書き">${ds.map(x => pick(x.id, draftName(t, x), x === d)).join('')}${t.write ? pick('', t.write.kind === 'reply' ? '返事を書く' : '新しく書く', !d) : ''}</div>` : '')
      + (d ? `<p class="ln-note"><span>${d.by === 'clerk' ? '事務員' : d.by === 'staff' ? '自分の下書き' : '会話の AI'}${d.subject || d.kind === 'reply' ? `　${lnDay(d.at)} ${lnTime(d.at)}` : ''}</span>${d.kind === 'out' ? `<button type="button" class="small-btn" data-action="line-drop" data-id="${id}" data-draft="${esc(d.id)}"${ctx.dis()}>下書きを消す</button>` : ''}</p>` : '')
      + `<div class="ln-row"><textarea class="ln-reply grow" rows="1" data-id="${id}" data-draft="${esc(d ? d.id : '')}" data-sig="${esc(draftSig(d))}" placeholder="${esc(toWhom)}へ" aria-label="${esc(toWhom)}に送る文">${esc(typedFor(t, d))}</textarea>`
      + (booking ? `</div>${atRow(ctx, '予約する', `data-action="line-book" ${mine}`)}</div>` : `<button type="button" class="small-btn primary" data-action="line-send" ${mine}${ctx.dis()}>送る</button></div><button type="button" class="ln-later" data-action="line-at-open" ${mine}${ctx.dis()}>日時を決めて送る</button></div>`)
    : (t.bookings || []).some(k => k.status !== 'stopped') ? '' : `<p class="ln-write ln-off">${t.who === 'web' ? 'ホームページのフォームから（返事は上の連絡先へ。ここからは送れません）' : t.blocked ? 'ブロックされています（返せません）' : ['family', 'group'].includes(t.who) ? '公式 LINE のつながりが外れています（送れません）' : '結びついていない方には、届いた連絡への返事だけ送れます'}</p>`;
  return `<section class="ln-talk" aria-label="${esc(t.name)} さんとのトーク"><header class="ln-head"><a class="small-btn ln-back" href="#line">‹ 一覧</a>`
    + `<span class="b"><span class="t">${esc(t.name)}<span class="ha-n">${esc(sub)}</span></span>${t.to ? `<span class="d">${esc(t.to)}</span>` : ''}${t.ref ? `<span class="d ln-ref">紹介：${esc(t.ref.name)}${t.ref.students.length ? '（' + esc(t.ref.students.join('・')) + '）' : ''}</span>` : ''}</span>`
    + (t.done.length ? `<button type="button" class="small-btn" data-action="line-done" data-id="${id}"${ctx.dis()}>済み</button>` : '') + '</header>'
    + `<div class="ln-scroll"><div class="ln-msgs">${h}</div></div>${write}</section>`;
}
export function resetToday() { today = null; wkWeeks = {}; }
// 前後の週も先に読んでおく（2026-11-27 本人「週を動かしたときに一瞬読み取りの時間がある。気持ち悪い」）。描き直すのは今見ている週が届いたときだけ
function homeWeek(ctx, day) {
  const mine = wkWeeks;
  for (const off of [wkOff, wkOff - 1, wkOff + 1]) {
    const days = weekDates(day, off), from = days[0];
    if (mine[from]) continue;
    mine[from] = {};
    ctx.call('schedule/staff/range', { from, to: days[6] }).then(r => {
      if (wkWeeks !== mine) return;
      mine[from] = r.ok ? { lessons: r.lessons, students: r.students } : { error: r.error.message };
      if (!r.ok) ctx.handleAuth(r);
      if (weekDates(day, wkOff)[0] === from) ctx.render();
    });
  }
  return { off: wkOff, ...mine[weekDates(day, wkOff)[0]] };
}
// 上の帯の右にポスト（提出箱）。押すとファイルを選んでそのまま提出箱へ。振り分け待ちがあれば件数の印（2026-11-27 本人「ポストのアイコンにして、画面の上の方に」）
const POST_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9.5C2 7 4 5 6.5 5H18c2.2 0 4 1.8 4 4v8Z"/><path d="M15 9h3v2"/><path d="M6.5 5C9 5 11 7 11 9.5V17a2 2 0 0 1-2 2"/><path d="M6 10h1"/></svg>'; // 郵便受け（Lucide の mailbox。ISC）
// 事務員から（お願い・提出箱・実行記録）はポストにまとめる（2026-11-27 本人「事務員からも、ポストのマークに統合」）。押すと #clerk。件数はお願いと振り分け待ちの合計
const postButton = (asks, inbox) => { const n = asks + inbox, what = [asks ? `確認待ち ${asks}件` : '', inbox ? `提出箱 振り分け待ち ${inbox}件` : ''].filter(Boolean).join('・');
  return `<a class="ibtn post-btn" href="#clerk" title="事務員から${what ? '（' + what + '）' : ''}" aria-label="事務員から${what ? '（' + what + '）' : ''}">${POST_ICON}${n ? `<span class="post-n">${n}</span>` : ''}</a>`; };
export const todayBar = () => today && today.today ? { title: 'ホーム', sub: '', right: '' } : null;
// ポストはどの画面にも（2026-11-27 本人「ポストはどの画面にも出しておいて」）。件数はホームの読み込み（home/today）から。
// 事務員からの画面を開いたあとは、その画面で読んだお願いの数を使う。まだ読んでいなければ、ここで一度だけ読む
function postCounts(ctx) {
  if (!today) { today = { loading: true }; ctx.call('home/today').then(r => { today = r.ok ? r : { error: r.error.message }; ctx.render(); }); }
  return { asks: clerkLog && clerkLog.asks ? clerkLog.asks.length : (today.clerk || []).length, inbox: today.inbox || 0 };
}
export function postSlot(ctx) { const n = postCounts(ctx); return postButton(n.asks, n.inbox).replace('class="ibtn post-btn"', 'class="ibtn post-btn post-slot"'); } // スマホ・タブレットの上の帯
// PC の左のメニューのポスト（2026-11-27 本人「ポストの位置は右上じゃなくて左側に」）。メニューの項目と同じ形で、件数の丸つき
export function postNavItem(ctx, on) { const n = postCounts(ctx), total = n.asks + n.inbox;
  return `<a href="#clerk" class="side-post${on ? ' on' : ''}"${on ? ' aria-current="page"' : ''} title="事務員から">${POST_ICON}<span>事務員から</span>${total ? `<span class="side-n">${total}</span>` : ''}</a>`; }
// LINE の連絡（#line）への入口。ポストと同じ場所に、いつでも出す（2027-01-03 本人「管理システムにラインの画面を追加したい」。前は、済んでいない連絡があるときだけホームに出ていた）。赤い丸は、まだ済んでいない連絡の数
const LINE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4c-5 0-9 3.1-9 7 0 3.4 3.1 6.3 7.3 6.9.6.1.8.5.7 1.1l-.2 1.6c0 .4.3.6.7.4 3.9-2.2 9.5-5.4 9.5-10 0-3.9-4-7-9-7Z"/><path d="M8 11h.01M12 11h.01M16 11h.01"/></svg>';
const lineCount = ctx => { postCounts(ctx); return today.line || 0; };
export function lineSlot(ctx, on) { const n = lineCount(ctx), what = 'LINE の連絡' + (n ? `（済んでいない連絡 ${n}件）` : '');
  return `<a class="ibtn post-btn post-slot line-slot" href="#line"${on ? ' aria-current="page"' : ''} title="${what}" aria-label="${what}">${LINE_ICON}${n ? `<span class="post-n">${n}</span>` : ''}</a>`; }
export function lineNavItem(ctx, on) { const n = lineCount(ctx);
  return `<a href="#line" class="side-post${on ? ' on' : ''}"${on ? ' aria-current="page"' : ''} title="LINE の連絡">${LINE_ICON}<span>LINE</span>${n ? `<span class="side-n" aria-label="済んでいない連絡 ${n}件">${n}</span>` : ''}</a>`; }
// 対応することのアイコン（種類ごと）
const TODO_ICON = { requests: ['mail', '#d0533c'], records: ['comment', '#2f6fde'], handover: ['memo', '#138a8a'], homework: ['homework', '#7b4fd6'], sheets: ['file', '#2e9b5f'], tests: ['accuracy', '#e0a100'], fees: ['yen', '#c0392b'], plans: ['plan', '#5b6672'], effects: ['mail', '#c0392b'] };
const ALERT_ICON = '<path d="M12 3.5 21.5 20h-19z"/><path d="M12 10v4.5M12 17.2v.3"/>';
const roundIcon = (k, label, cls = '') => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg><span class="sr">${label}</span>`;

// 見た目は案A「ノート」（2026-11-27 本人「案 A で進みましょう」。紙の地・藍の文字・明朝の見出し、朱はアラートだけ。https://claude.ai/artifact/RdqU2d2ccvyKCzzo7k5z7P）
// いちばん上に今日の帯（日付・今日のコマ数・次の授業）。上の帯の日付はここに移した
const WDJ = ['日', '月', '火', '水', '木', '金', '土'];
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function todayBand(esc, t) {
  const d = new Date(t.today + 'T00:00:00Z'), now = new Date((t.nowMs || Date.now()) + 9 * 3600e3).toISOString().slice(11, 16);
  const live = l => !['held', 'rested', 'cancelled'].includes(l.status);
  const list = (t.lessons || []).filter(live).sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start));
  const todays = list.filter(l => l.date === t.today);
  const next = list.find(l => l.status !== 'done' && (l.date > t.today || l.start >= now));
  // 同じ時刻の 1:2 は 1 つにまとめる
  const pair = next ? list.filter(l => l.date === next.date && l.start === next.start) : [];
  const who = pair.map(l => `${esc((l.studentName || '').split(' ')[0])}さん ${esc(l.subject)}`).join('・');
  return `<section class="ha-today" aria-label="今日"><div class="ha-date"><small>${d.getUTCFullYear()}年</small><b class="serif">${d.getUTCMonth() + 1}月${d.getUTCDate()}日<span>${WDJ[d.getUTCDay()]}曜日</span></b></div>`
    + `<div class="ha-stats"><a class="ha-stat" href="#schedule/day=${t.today}"><small>今日の授業</small><span class="n serif">${todays.length}<span>コマ</span></span></a>`
    + (next ? `<a class="ha-stat" href="#schedule/day=${next.date}"><small>次の授業${next.date === t.today ? '' : '（明日）'}</small><span class="nx">${esc(next.start)}　${who}</span></a>` : '')
    + '</div></section>';
}
// 事務員のお願いの種類（noteKey の頭。docs/CLERK.md 4 章）。代表がすることで分ける
const CLERK_GROUPS = [
  ['schedule', '日程の調整', ['unconfirmed', 'teacher-off', 'reschedule', 'past-unsettled']],
  ['check', '確かめること', ['unpublished', 'overlap', 'memo-consecutive']],
  ['exam', '未登録のテスト結果', ['exam-pending']],
];
function clerkGroups(asks) {
  const out = CLERK_GROUPS.map(([id, label]) => ({ id, label, items: [] })), other = { id: 'other', label: 'そのほか', items: [] };
  for (const x of asks) { const k = String(x.key || '').split(':')[0], i = CLERK_GROUPS.findIndex(g => g[2].includes(k)); (i < 0 ? other : out[i]).items.push(x); }
  return out.concat(other).filter(g => g.items.length);
}
// 題の頭（「：」の前。「アラート：」は外す）
const shortTitle = x => { const parts = String(x.title || '').split(/[：:]/).map(v => v.trim()).filter(Boolean); const t = parts[0] === 'アラート' && parts[1] ? parts[1] : parts[0] || ''; return t.replace(/（[^）]*）$/, '') || t; };
const head = (id, title, count, extra = '', shu = false) => `<div class="ha-head"><h2 id="${id}">${title}</h2>${count ? `<span class="c${shu ? ' shu' : ''}">${count}件</span>` : ''}${extra}</div>`;

export function todayPage(ctx, me) {
  const { esc } = ctx;
  if (!today) { today = { loading: true }; ctx.call('home/today').then(r => { today = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (today.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (today.error) return `<h1>ホーム</h1><p class="notice error">${esc(today.error)}</p>`;
  const t = today;
  let h = ctx.notice() + todayBand(esc, t);
  // 今週の授業をいちばん上に（2026-11-27 本人「順番としては今週の予定が一番上」）。生徒の画面の概要と同じ 7 日のカレンダー。教室の全員
  h += `<section class="ha-sec ha-week">${classWeekBox(esc, t.today, homeWeek(ctx, t.today))}</section>`;
  // テスト前（cf/v2/test-prep.mjs）: 回数を数えるのではなく、テストが近づいて「そろそろ対策を」の時期が分かるように
  // （2026-11-27 本人「足りないかどうかを確認するんじゃなくて、テスト前が近づいているから、そろそろ対策していかないといけないなっていうのを把握したい」）。
  // 3 週間以内に始まるテストを日付の順に。14 日以内は「対策の時期」、それより前は「そろそろ」。同じテストの日程（北辰など）は 1 行にまとめて名前を並べる
  const prep = t.testPrep || [], md2 = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8)), first = n => n.split(' ').slice(1).join(' ') || n;
  // 週の下は 1 列: アラート → テスト前 → 対応すること（2026-11-28 本人「やっぱりホーム画面、今のところは直列でいい」。11/27 に試した 2 列はやめた）
  let L = '', R = '', P = '';
  // ホームでは人数だけ（2026-11-27 本人「全員表示してたらわけわかんなくなる。テスト前の生徒が何人いるかが分かって、押したら誰がテスト前なのかが分かる」）。押すと #prep
  const studs = prepStudents(prep);
  if (studs.length) { const near = studs.filter(x => x.now).length, soon = studs.length - near, f = studs[0].tests[0];
    P = `<section class="ha-sec" aria-labelledby="ha-prep">${head('ha-prep', 'テスト前', 0, `<span class="c">${studs.length}人</span>`)}<div class="ha-box">`
      + `<a class="ha-row" href="#prep"><span class="b"><span class="t">${near ? `対策の時期 ${near}人` : ''}${near && soon ? '・' : ''}${soon ? `そろそろ ${soon}人` : ''}</span><span class="d">いちばん近いテスト: ${esc(f.title)} ${md2(f.date)}（${f.daysLeft <= 0 ? '今日から' : `あと${f.daysLeft}日`}）</span></span><span class="go" aria-hidden="true">›</span></a></div></section>`; }
  // アラート（未公開・重複。cf/v2/alerts.mjs）: 授業が保護者に見えていない・同時に持てない重なり。対応することより上に、朱で
  const alerts = t.alerts || [];
  if (alerts.length) L += `<section class="ha-sec" aria-labelledby="ha-alert">${head('ha-alert', 'アラート', alerts.length, '', true)}<div class="ha-box ha-alert">` + alerts.map(x =>
    `<a class="ha-row" href="${esc(x.key === 'unpublished' && x.lessonIds && x.lessonIds.length ? '#schedule/publish=' + x.lessonIds.join(',') : x.link)}"><span class="ha-tag">${esc(x.label)}</span><span class="b"><span class="t">${x.title ? esc(x.title) : `${mdw(x.date)} ${esc(x.start)}　${esc(x.studentNames.join('・'))}`}</span>${x.detail ? `<span class="d">${esc(x.detail)}</span>` : ''}</span><span class="go" aria-hidden="true">›</span></a>`).join('') + '</div></section>';
  // 事務員から: ホームには出さない。上の帯のポストから（件数の丸つき）
  // 対応すること: 名前と件数のタイル。何もなければ枠ごと出さない
  const total = t.todo.reduce((n, x) => n + x.count, 0);
  if (t.todo.length) R += `<section class="ha-sec" aria-labelledby="ha-todo">${head('ha-todo', '対応すること', total)}<div class="ha-tiles">`
    + t.todo.map(x => `<a class="ha-tile" href="${esc(x.link)}"><span>${esc(x.label)}</span><span class="n serif">${x.count}</span></a>`).join('') + '</div></section>';
  // ホームページ（cf/v2/site-stats.mjs）: この 7 日に開かれた回数と、押された回数。前の 7 日との差を小さく添える。まだ 1 回も開かれていなければ出さない
  const s = t.site;
  if (s && (s.week.view || s.prev.view || s.week.form)) {
    const dif = k => { const d = s.week[k] - s.prev[k]; return d ? `<small>${d > 0 ? '+' : '−'}${Math.abs(d)}</small>` : ''; };
    R += `<section class="ha-sec" aria-labelledby="ha-site">${head('ha-site', 'ホームページ', '')}<div class="ha-tiles ha-site">`
      + [['view', '開かれた数'], ['line', 'LINE'], ['map', '地図'], ['form', 'フォーム']].map(([k, l]) => `<div class="ha-tile"><span>${l}</span><span class="n serif">${s.week[k]}${dif(k)}</span></div>`).join('')
      + `</div><p class="ha-site-note">この 7 日（${Number(s.from.slice(5, 7))}/${Number(s.from.slice(8))} から）。小さい数字は前の 7 日との差。検索から ${s.src.search}・SNS から ${s.src.sns}・直接 ${s.src.direct}・ほか ${s.src.other}</p></section>`;
  }
  L += P; // アラートが先、テスト前が後
  h += L + R;
  return `<div class="home-a">${h}</div>`;
}

export async function todayClick(ctx, a, b) {
  if (a === 'clerk-open') { const id = b.dataset.id; if (clerkOpen.has(id)) clerkOpen.delete(id); else clerkOpen.add(id); ctx.render(); return true; } // 事務員からのお願い: 題を押すと中身
  if (a === 'hwk-move') { const n = Number(b.dataset.n); wkOff = n ? wkOff + n : 0; return true; }
  // LINE の連絡: 送るのは、届け先と本文の確認を通ったときだけ。届いた連絡が済んでいない相手には返事（その人の LINE へ）、ほかはこちらから送る連絡（家族の保護者 1 人ずつ）
  if (a === 'line-pick') { linePick[b.dataset.id] = b.dataset.draft; ctx.render(); return true; } // 欄に出す下書きを選ぶ（書きかけは 1 通ごとに覚えている）
  if (a === 'line-at-open') { const k = ((((lineInbox && lineInbox.threads) || []).find(x => x.id === b.dataset.id) || {}).bookings || []).find(x => x.id === b.dataset.booking);
    lineBook = { id: b.dataset.id, draft: b.dataset.draft || '', booking: b.dataset.booking || '', at: k ? jst(k.sendAt).slice(0, 16) : next8() }; ctx.render(); return true; }
  if (a === 'line-at-close') { lineBook = null; ctx.render(); return true; }
  // 予約：相手・日時・全文を見て、はいで予約する
  if (a === 'line-book' || a === 'line-rebook' || a === 'line-unbook') {
    const t = lineInbox && lineInbox.threads ? lineInbox.threads.find(x => x.id === b.dataset.id) : null; if (!t) return true;
    const key = b.dataset.draft || '', d = key ? (t.drafts || []).find(x => x.id === key) : null, k = b.dataset.booking ? (t.bookings || []).find(x => x.id === b.dataset.booking) : null, s = d ? d.send : t.write;
    if (a === 'line-book' ? (key && !d) || !s : !k) return true;
    let r, done;
    if (a === 'line-unbook') {
      if (!confirm(`${k.when} の予約を取り消しますか？（何も送りません。文は下書きに残ります）\n\n${k.text}`)) return true;
      r = await ctx.call('admin/line/unbook', { bookingId: k.id }); done = '予約を取り消しました';
    } else {
      const text = k ? k.text : String(typedFor(t, d)).trim(), at = lineBook ? lineBook.at : '', when = lnWhen(at), kind = k ? k.kind : s.kind, contactId = k ? (k.kind === 'out' ? k.contactId : '') : s.kind === 'out' ? s.contactId : '';
      if (!text) { ctx.say('送る文を書いてください', 'error'); return true; }
      if (!when) { ctx.say('送る日時を選んでください', 'error'); return true; }
      const g = contactId ? await ctx.call('admin/line/group', { contactId }) : null;
      if (g && !g.ok) { if (!ctx.handleAuth(g)) ctx.say(g.error.message, 'error'); return true; }
      const to = kind === 'reply' ? `${k ? k.to : s.to} さん（公式 LINE の個別のトーク）` : `${t.name} さんの ${g ? g.to : k ? k.to : s.to} `;
      const note = g ? `グループの全員が読めます。${g.members ? `LINE の通数を ${g.members} 通使います。` : 'グループの人数は確かめられませんでした（LINE の通数は人数分かかります）。'}` : 'それまでに新しい連絡が届いたら、送らずにメールで知らせます。';
      if (!confirm(`${to}に、${when} に送る予約を${k ? `しますか？（今の予約は ${k.when}）` : 'しますか？'}\n${note}\n\n${text}`)) return true;
      r = await ctx.call('admin/line/book', { sendAt: at, seen: t.done, ...(g ? { members: g.members } : {}), ...(k ? { bookingId: k.id } : { kind: s.kind, id: s.id, draftId: key, ...(d ? { draftAt: d.at } : {}), familyId: t.familyId || t.id, contactId: s.contactId, text, confirm: s.confirm }) });
      done = r.ok ? `${r.booking.when} に送る予約をしました` : '';
    }
    if (r.ok) { ctx.say(done, 'ok'); lineBook = null; history.replaceState(history.state, '', '#line=' + encodeURIComponent(t.id)); /* 並びが変わっても、予約したトークを出したままに */ if (a === 'line-book') { delete lineTyped[typedKey(t.id, key)]; delete linePick[t.id]; } lineInbox = null; today = null; }
    else if (!ctx.handleAuth(r)) { ctx.say(r.error.message, 'error'); if (r.error.code !== 'badTime') { lineInbox = null; lineBook = null; } }
    ctx.render(); return true;
  }
  if (a === 'line-send' || a === 'line-done' || a === 'line-drop') {
    const t = lineInbox && lineInbox.threads ? lineInbox.threads.find(x => x.id === b.dataset.id) : null; if (!t) return true;
    const key = b.dataset.draft || '', d = key ? (t.drafts || []).find(x => x.id === key) : null; if (key && !d) return true; // 押したボタンの下書き
    const plans = (t.bookings || []).filter(k => k.status === 'waiting' && k.kind === 'reply' && (a === 'line-done' || k.to === ((d ? d.send : t.write) || {}).to)), off = plans.length ? `\n${plans.map(k => k.when).join('・')} に送る返事の予約は取り消しになります。` : ''; // 先に返すと、予約した返事は要らなくなる
    let r, done = '';
    if (a === 'line-send') {
      const text = String(typedFor(t, d)).trim(), s = d ? d.send : t.write;
      if (!s) return true;
      if (!text) { ctx.say('送る文を書いてください', 'error'); return true; }
      if (s.kind === 'reply') {
        if (!confirm(`${s.to} さん（公式 LINE の個別のトーク）に、この返事を送りますか？${off}\n\n${text}`)) return true;
        r = await ctx.call('admin/line/messages/reply', { id: s.id, text, confirm: s.confirm }); done = `${s.to} さんに送りました`;
      } else {
        // グループは、今のグループ名と人数を LINE に聞いてから確認に出す（人数分の通数を使う）
        const g = s.contactId ? await ctx.call('admin/line/group', { contactId: s.contactId }) : null;
        if (g && !g.ok) { if (!ctx.handleAuth(g)) ctx.say(g.error.message, 'error'); return true; }
        const to = g ? g.to : s.to, q = lineInbox.quota, note = g ? `\n\nグループの全員が読めます。${g.members ? `LINE の通数を ${g.members} 通使います${q && q.known && q.limit ? `（今月の残り ${q.left} 通）` : ''}。` : 'グループの人数は確かめられませんでした（LINE の通数は人数分かかります）。'}` : '';
        if (!confirm(`${t.name} さんの ${to} に、この文を送りますか？${note}\n\n${text}`)) return true;
        r = await ctx.call('admin/line/outbox/send', { familyId: t.familyId || t.id, contactId: s.contactId, ...(g ? { members: g.members } : {}), id: s.id, text, confirm: s.confirm }); done = `${t.name} さんの ${to} に送りました`;
      }
    } else if (a === 'line-done') {
      if (!confirm(t.who === 'web' ? `${t.name} さんの問い合わせを済みにしますか？（連絡先へ返事をしたあとに。何も送りません）` : `${t.name} さんの連絡を済みにしますか？（公式アカウントのチャットで返したときなど。何も送りません）${off}`)) return true;
      for (const id of t.done) { r = await ctx.call(t.who === 'web' ? 'admin/site/inquiries/done' : 'admin/line/messages/done', { id }); if (!r.ok) break; }
      done = '済みにしました';
    } else {
      if (!d || !confirm(`${t.name} さんあてのこの下書きを消しますか？（何も送りません）\n\n${d.text}`)) return true;
      r = await ctx.call('admin/line/outbox/drop', { familyId: t.familyId || t.id, id: d.id, confirm: d.send.confirm }); done = '下書きを消しました';
    }
    if (r.ok && r.droppedDrafts) done += `（同じ文の下書き ${r.droppedDrafts} 件も消しました）`;
    if (r.ok) { ctx.say(done, 'ok'); if (a !== 'line-done') { delete lineTyped[typedKey(t.id, key)]; delete linePick[t.id]; } lineInbox = null; today = null; }
    else if (!ctx.handleAuth(r)) { ctx.say(r.error.message, 'error'); lineInbox = null; }
    ctx.render(); return true;
  }
  if (a === 'remind-send') {
    const f = remindData && remindData.families ? remindData.families.find(x => x.familyId === b.dataset.id) : null; if (!f) return true;
    if (!confirm(`${f.to} に、この知らせを送りますか？\n\n${f.text}`)) return true;
    const r = await ctx.call('line/remind/send', { date: remindData.date, familyId: f.familyId, confirm: f.confirm });
    if (r.ok) { ctx.say(`${f.to} に送りました`, 'ok'); remindData = null; today = null; } else if (!ctx.handleAuth(r)) { ctx.say(r.error.message, 'error'); remindData = null; }
    ctx.render(); return true;
  }
  if (a === 'studentline-send') {
    const x = studentLines && studentLines.students ? studentLines.students.find(s => s.studentId === b.dataset.id) : null; if (!x) return true;
    if (!confirm(`生徒の${x.name}さんの ${x.to} に、この知らせを送りますか？\n\n${x.text}`)) return true;
    const r = await ctx.call('line/students/send', { studentId: x.studentId, confirm: x.confirm });
    if (r.ok) { ctx.say(`${x.name}さんに送りました`, 'ok'); studentLines.students = studentLines.students.filter(s => s !== x); today = null; } else if (!ctx.handleAuth(r)) { ctx.say(r.error.message, 'error'); studentLines = null; }
    ctx.render(); return true;
  }
  if (a === 'payremind-send') {
    const v = payRemind && payRemind.invoices ? payRemind.invoices.find(x => x.id === b.dataset.id) : null; if (!v) return true;
    if (!confirm(`通帳に入金がないことを確かめましたか？\n${v.to} に、この知らせを送ります。\n\n${v.subject}\n\n${v.text}`)) return true;
    const r = await ctx.call('billing/reminds/send', { id: v.id, confirm: v.confirm });
    if (r.ok) { ctx.say(`${r.to} に送りました`, 'ok'); payRemind = null; today = null; } else if (!ctx.handleAuth(r)) { ctx.say(r.error.message, 'error'); payRemind = null; }
    ctx.render(); return true;
  }
  if (a === 'inbox-dismiss') {
    const r = await ctx.call('inbox/dismiss', { fileId: b.dataset.id });
    if (r.ok) { inboxList = null; today = null; ctx.render(); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  // 話で答える: 会話の AI への頼み方をコピーする（Kura の「話で答える」と同じ）
  if (a === 'clerk-talk') {
    const x = clerkLog && clerkLog.asks ? clerkLog.asks.find(n => n.id === b.dataset.id) : null; if (!x) return true;
    const ask = `Stepwise の事務員からのお願い（${x.id}）に答えたい。「${x.title}」。list_clerk_notes で中身と選択肢を見せて、私の答えを answer_clerk_ask で記録して。操作が要るなら、起きることを見せてから進めて。`;
    try { await navigator.clipboard.writeText(ask); ctx.say('頼み方をコピーしました。Claude の会話に貼って答えてください', 'ok'); } catch { ctx.say(ask, ''); }
    ctx.render(); return true;
  }
  if (a === 'clerk-work-withdraw') {
    if (!confirm('この依頼を取り下げますか？')) return true;
    const r = await ctx.call('clerk/work/withdraw', { id: b.dataset.id });
    if (r.ok) { clerkLog = null; ctx.say('取り下げました', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    ctx.render(); return true;
  }
  if (a === 'clerk-done') {
    const r = await ctx.call('clerk/notes/close', { ids: [b.dataset.id], status: 'done' });
    if (r.ok) { today = null; clerkLog = null; ctx.render(); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
    return true;
  }
  return false;
}

// 事務員の実行記録（#clerk。代表だけ）: この 14 日にやったこと・代表に聞いたこと。新しい順
let clerkLog = null;
const clerkOpen = new Set(); // 開いているお願い（題を押して中身を見ている）
export function resetClerk() { clerkLog = null; inboxList = null; }
const KIND_LABEL = { did: 'やったこと', ask: '確認' }, STATUS_LABEL = { open: '未済', done: '済み', dismissed: '見送り' };
let inboxList = null;
// 代表から事務員への依頼（cf/v2/clerk.mjs の clerkWork）。頼んだ時点で承認済み。事務員は毎朝、上から進め、済んだら実行記録に、できなければ理由をつけて戻す
const WORK_KIND = a => a && a.type === 'confirmInvoice' ? '請求の確定' : '';
function workPart(ctx, work, back) {
  const { esc } = ctx;
  let h = `<section class="ha-sec cw-add" aria-labelledby="cw-h"><div class="ha-head"><h2 id="cw-h">事務員に頼む</h2></div>`
    + `<form class="cw-form" data-form="clerk-work-add"><input name="title" id="cw-title" maxlength="120" placeholder="例：北辰の成績票を取り込んで、テストの結果を登録して" autocomplete="off"><input name="body" id="cw-body" maxlength="2000" placeholder="詳しく（任意）" autocomplete="off">`
    + `<label class="cw-date">この日に<input name="dueDate" id="cw-date" type="date"></label><button class="primary"${ctx.dis()}>頼む</button></form></section>`;
  if (work.length || back.length) h += `<section class="ha-sec" aria-labelledby="cw-list">${head('cw-list', '頼んでいること', work.length)}<div class="ha-box">`
    + back.map(w => `<div class="ha-row cw-row back"><div class="b"><span class="t">${esc(w.title)}<span class="tag danger">戻ってきた</span></span><span class="d small">${esc(w.result)}</span></div></div>`).join('')
    + work.map(w => `<div class="ha-row cw-row"><div class="b"><span class="t">${esc(w.title)}${WORK_KIND(w.action) ? `<span class="tag">${WORK_KIND(w.action)}</span>` : ''}</span>`
      + `<span class="d small">${w.dueDate ? `${mdw(w.dueDate)}に・` : ''}事務員が次の朝に進めます${w.body ? '　' + esc(w.body) : ''}</span></div><button type="button" class="small-btn" data-action="clerk-work-withdraw" data-id="${esc(w.id)}"${ctx.dis()}>取り下げる</button></div>`).join('')
    + '</div></section>';
  return h;
}
// 事務員に頼む（フォームの送信。staff/app.js の送信の振り分けから）
export async function homeSubmit(ctx, kind, el) {
  if (kind !== 'clerk-work-add') return false;
  const v = Object.fromEntries(new FormData(el).entries());
  if (!String(v.title || '').trim()) { ctx.say('何をしてほしいかを入れてください', 'error'); return true; }
  const r = await ctx.call('clerk/work/add', { title: v.title, body: v.body || '', dueDate: v.dueDate || '' });
  if (r.ok) { clerkLog = null; ctx.say('事務員に頼みました。次の朝から進めます', 'ok'); } else if (!ctx.handleAuth(r)) ctx.say(r.error.message, 'error');
  return true;
}
export function clerkPage(ctx, tab = '') {
  const clerkTab = tab === 'log' || tab === 'inbox' ? tab : 'asks';
  const { esc } = ctx;
  if (!clerkLog) { clerkLog = { loading: true }; ctx.call('clerk/notes/list', { days: 14 }).then(r => { clerkLog = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  if (clerkLog.loading) return '<p class="muted" style="margin-top:20px">読み込んでいます…</p>';
  if (clerkLog.error) return `<p class="notice error">${esc(clerkLog.error)}</p>`;
  const asks = clerkLog.asks || [], log = clerkLog.log || [];
  // 「お願い」は「事務作業」に（2026-11-30 本人「名前だけは『事務作業』とか…」「aiにやってほしい内容を基本的に入れていきたいね。その器が欲しい」）。
  // 上に代表から事務員への依頼（頼む欄と、頼んでいること・戻ってきたこと）、下に事務員からの確認待ち（今までのお願い）
  const work = clerkLog.work || [], back = (clerkLog.workDone || []).filter(w => w.status === 'returned');
  let h = ctx.notice() + `<div class="seg" style="margin-top:12px"><a href="#clerk" class="${clerkTab === 'asks' ? 'on' : ''}">事務作業 ${asks.length + work.length}</a><a href="#clerk/inbox" class="${clerkTab === 'inbox' ? 'on' : ''}">提出箱</a><a href="#clerk/log" class="${clerkTab === 'log' ? 'on' : ''}">実行記録</a></div>`;
  if (clerkTab === 'inbox') return h + inboxTab(ctx);
  if (clerkTab === 'asks') {
    h += workPart(ctx, work, back);
    if (!asks.length) return h + '<p class="small" style="margin-top:20px">事務員からの確認待ちはありません。</p>';
    h += head('cg-asks', '確認待ち', asks.length);
    // 種類ごとに見出し。1 件ずつ題だけ（2026-11-28 本人「表示するのはタイトルだけにしてほしい」）。題を押すとその場で開いて、選択肢（推すものに ★）・おすすめ・経緯・対象の画面へのリンク
    // 答えは会話で（2026-11-29 本人「web からの入力は極力減らし、web 入力はあくまでも補助的に」。Kura と同じ形）: 画面は見るだけ。「話で答える」で頼み方をコピーし、会話の AI が mcp/clerk/notes/answer で書く
    return h + '<div class="home-a" style="padding-top:8px">' + clerkGroups(asks).map(g => `<section class="ha-sec">${head('cg-' + g.id, g.label, g.items.length)}<div class="ha-box">` + g.items.map(x => {
      const open = clerkOpen.has(x.id), opts = x.options || [];
      const more = open ? `<div class="ha-more">${opts.length ? `<ol class="ha-opts">${opts.map(o => `<li${o.recommended ? ' class="star"' : ''}><span class="ha-opt-l">${esc(o.label)}</span>${o.recommended ? '<span class="sr">（おすすめ）</span>' : ''}${o.does ? `<small class="ha-does">${esc(o.does)}</small>` : ''}</li>`).join('')}</ol>` : ''}${x.recommend ? `<p class="rec">→ ${esc(x.recommend)}</p>` : ''}${x.body ? `<p class="d small" style="white-space:pre-wrap">${esc(x.body)}</p>` : ''}${x.answer ? `<p class="ha-ans">答え：${esc(x.answer)}<small>事務員が対応します</small></p>` : ''}<div class="ha-acts">${x.answer ? '' : `<button type="button" class="ha-talk" data-action="clerk-talk" data-id="${esc(x.id)}">話で答える</button>`}${x.link ? `<a class="ha-go" href="${esc(x.link)}">開く ›</a>` : ''}</div></div>` : '';
      return `<div class="ha-row ha-ask${open ? ' open' : ''}"><div class="b"><button type="button" class="ha-title" data-action="clerk-open" data-id="${esc(x.id)}" aria-expanded="${open}"><span class="t">${esc(x.title)}${x.answer ? '<small class="ha-done">答え済み</small>' : ''}</span></button>${more}</div></div>`; }).join('') + '</div></section>').join('') + '</div>';
  }
  if (!log.length) return h + '<p class="small" style="margin-top:20px">この 14 日の実行記録はありません。</p>';
  const when = v => { const d = new Date(Date.parse(v) + 9 * 3600e3).toISOString(); return mdw(d.slice(0, 10)) + ' ' + d.slice(11, 16); };
  return h + '<div class="group">' + log.map(x => `<div class="lrow"><span class="t">${when(x.createdAt).split(' ')[1]}<small>${esc(when(x.createdAt).split(' ')[0])}</small></span>
    <${x.link ? `a href="${esc(x.link)}"` : 'span'} class="b" style="white-space:normal"><span class="nm"><strong>${esc(x.title)}</strong></span>${x.body ? `<small style="display:block;white-space:pre-wrap">${esc(x.body)}</small>` : ''}${x.recommend ? `<small style="display:block;font-weight:600">→ ${esc(x.recommend)}</small>` : ''}
    <span class="tags"><small class="muted">${KIND_LABEL[x.kind] || ''}</small>${x.kind === 'ask' ? `<small class="muted">${STATUS_LABEL[x.status] || ''}</small>` : ''}</span></${x.link ? 'a' : 'span'}></div>`).join('') + '</div>';
}

// ---- 提出箱（cf/v2/inbox.mjs） ----
// 入れる: 写真・PDF を選ぶだけ（いくつでも）。写真は送る前に小さくする（uploadFile）
const inboxButton = ctx => `<label class="ha-add">ファイルを入れる<input type="file" accept="image/*,application/pdf" multiple data-inbox="1" hidden${ctx.dis()}></label>`;
export async function inboxChange(ctx, input) {
  const files = [...(input.files || [])]; if (!files.length) return;
  let ok = 0, err = '';
  ctx.say(`${files.length}件を送っています…`, '');
  ctx.render();
  for (const f of files) { const r = await uploadFile(f, '', meta => ctx.call('inbox/upload', meta)); if (r.ok) ok++; else { err = (r.error && r.error.message) || '送れませんでした'; if (ctx.handleAuth(r)) return; } }
  input.value = '';
  today = null; inboxList = null; clerkLog = null;
  ctx.say(ok ? `${ok}件を提出箱に入れました。事務員が名前を付けて振り分けます${err ? `（${files.length - ok}件は送れませんでした: ${err}）` : ''}` : err, ok ? 'ok' : 'error');
  ctx.render();
}
const INBOX_STATUS = { new: ['振り分け待ち', 'warn'], filed: ['振り分け済み', 'ok'], dismissed: ['見送り', 'gray'] };
function inboxTab(ctx) {
  const { esc } = ctx;
  if (!inboxList) { inboxList = { loading: true }; ctx.call('inbox/list').then(r => { inboxList = r.ok ? r : { error: r.error.message }; if (!r.ok) ctx.handleAuth(r); ctx.render(); }); }
  let h = `<div class="row" style="margin:12px 0">${inboxButton(ctx)}</div>`;
  if (inboxList.loading) return h + '<p class="muted">読み込んでいます…</p>';
  if (inboxList.error) return h + `<p class="notice error">${esc(inboxList.error)}</p>`;
  const items = inboxList.items || [];
  if (!items.length) return h + '<p class="small">提出箱は空です。成績票や学校の書類の写真・PDF を入れると、事務員が名前を付けて生徒の「資料」に振り分けます。</p>';
  const when = v => { const d = new Date(Date.parse(v) + 9 * 3600e3).toISOString(); return mdw(d.slice(0, 10)) + ' ' + d.slice(11, 16); };
  return h + '<div class="home-a" style="padding-top:0"><div class="ha-box">' + items.map(x => {
    const [label, cls] = INBOX_STATUS[x.status] || [x.status, 'gray'];
    const sub = x.status === 'filed' ? `${esc(x.studentName)}・${esc(x.kindLabel)}${x.name !== x.originalName ? `（入れたときの名前 ${esc(x.originalName)}）` : ''}` : `${when(x.createdAt)}に入れた`;
    return `<div class="ha-row"><span class="b"><span class="t">${esc(x.name)} <span class="tag ${cls}">${label}</span></span><span class="d">${sub}</span></span><span class="row" style="flex:none"><button type="button" class="small-btn" data-action="gr-open" data-id="${esc(x.fileId)}">開く</button>${x.status === 'new' ? `<button type="button" class="small-btn" data-action="inbox-dismiss" data-id="${esc(x.fileId)}"${ctx.dis()}>見送る</button>` : ''}</span></div>`;
  }).join('') + '</div></div>';
}
