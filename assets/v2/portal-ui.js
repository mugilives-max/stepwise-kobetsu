import { automaticDeadline } from '/assets/v2/notice-view.js?v=20261027-principles';
import { invoiceDueText } from '/assets/v2/invoice-due.js?v=20261104-invoicedue';
import { agreementDocumentButtons } from '/assets/v2/agreement-document.js?v=20261130-docicon';
// 保護者・生徒の画面で共通に使う部品（作り直し v2）。
// 考え方（docs/UX_STRUCTURE.md 1）: 一覧は白い枠に 1 件 1 行、操作は押すと下から出る画面で。文字より印で分かるように。
// - 授業の一覧（日付ごと）と、授業を押したときの画面（変更・お休み・キャンセルの連絡）
// - 宿題の一覧（左の丸を押して「できた」）
// - 授業の記録（1 件 1 枚。保護者への一言は目立たせる）
// - 受講計画書（月ごとに 1 枚。承認は月に 1 回）、請求、キャンセル料
// - テスト・行事
import { esc } from '/assets/v2/api.js';
import { spanMark, spanUntil, SPAN_LABEL } from '/assets/v2/event-span.js?v=20261221-schoolev';
import { mdw, endOf, STATUS, REQUEST, choiceOf, EVENT_KIND, eventForm, LATE_MINUTES, lateQuote } from '/assets/v2/schedule-view.js?v=20261130-latelabel';
import { hwText, hwSubject } from '/assets/v2/learning-view.js?v=20261130-latelabel';
import { partText } from '/assets/v2/cancel-rate.js?v=20261028-r16b';
import { sheet, ICON } from '/staff/ui.js?v=20261124-noauto';
import { formOf, subjectGroups, subjectInfoHtml, formsText } from '/assets/v2/plan-view.js?v=20261027-r15';

export const yen = n => Number(n || 0).toLocaleString('ja-JP') + '円';
export const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8));
export const monthLabel = m => `${Number(m.slice(5, 7))}月`;
export const given = name => String(name || '').split(' ').pop();
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const wd = d => WD[new Date(d + 'T00:00:00Z').getUTCDay()];
export const icon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k] || ''}</svg>`;
export { sheet, ICON };
export const PORTAL_ICON = {
  ...ICON,
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  pin: '<path d="M12 21s-6-5.6-6-10.5a6 6 0 0 1 12 0C18 15.4 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.2"/>',
  book: '<path d="M4 6c2.5-1.2 5.3-1.2 8 .8 2.7-2 5.5-2 8-.8v12c-2.5-1.2-5.3-1.2-8 .8-2.7-2-5.5-2-8-.8z"/><path d="M12 6.8v12"/>',
  flag: '<path d="M6 21V4.5h10.5l-2 3.8 2 3.7H6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
};
export const picon = k => `<svg viewBox="0 0 24 24" aria-hidden="true">${PORTAL_ICON[k] || ''}</svg>`;
export const ibox = (k, color, label = '') => `<span class="ibox" style="background:${color}" role="img" aria-label="${esc(label)}">${picon(k)}</span>`;

// 日数の言い方（今日・明日・あと n 日）
export function daysText(date, today) {
  const n = Math.round((Date.parse(date) - Date.parse(today)) / 86400e3);
  return n === 0 ? '今日' : n === 1 ? '明日' : n > 1 ? `あと${n}日` : '';
}

// ---- 授業 ----
// まだ終わっていない授業か（日本時間）。今日の授業は、終わりの時刻までは「次の授業」に出し、終わったら次の授業に移す
export const notOver = (l, today) => l.date > today || (l.date === today && (!l.minutes || endOf(l.start, l.minutes) > new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16)));
const openRequest = l => (l.requests || []).find(r => r.status === 'open');
const statusText = l => {
  const r = openRequest(l);
  if (l.offer && l.offer.status === 'open') return ['<span class="tag ask">日時の変更の案・ご返事をお願いします</span>'];
  if (r) return [`<span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}">${REQUEST[r.kind]}・塾の返事待ち</span>`];
  const [cls, label] = STATUS[l.status] || ['gray', l.status];
  const t = [];
  // 調整中（相談中・締め切りなし）と確認待ち（「この日程で大丈夫」か締め切りで確定）
  // 2026-10-27 本人「確認待ち・ご返事が必要…誰が確認待ちなのか…誰の返事か…何の返事か分からない」→ 誰が何をするかを言う。保護者には「日程を確認してください」、生徒には「保護者の確認待ち」
  const student = typeof location !== 'undefined' && location.pathname.startsWith('/student');
  if (l.status === 'proposed') t.push(l.asked ? `<span class="tag ask">${student ? '保護者の承認待ち' : '承認してください'}${automaticDeadline(l) ? `（${md(l.confirmBy)}まで）` : ''}</span>` : '<span class="tag warn">調整中</span>');
  else if (l.status !== 'decided') t.push(`<span class="tag ${cls}">${label}</span>`);
  return t;
};
// 日付ごとにまとめた授業の一覧（白い枠）。行を押すと data-action="lesson" で下から出る画面
// pick: { on: Set, can: l => bool }。選べる授業（承認待ち）の行の左に、承認する授業を選ぶ印（2026-10-27 本人「この画面と予定の画面は統一されるべき…他の予定との兼ね合いも見たいでしょうし。つまり、「授業日程の承認」→「予定」ページへと移る」）
export function lessonRows(lessons, { names = {}, today = '', emptyText = 'これからの授業はありません。', bare = false, pick = null } = {}) {
  if (!lessons.length) return bare ? '' : `<p class="muted small">${emptyText}</p>`;
  let h = '', last = '';
  for (const l of lessons) {
    if (l.date !== last && !bare) { if (last) h += '</div>'; h += `<div class="day-head2${l.date === today ? ' today' : ''}">${mdw(l.date)}${l.date === today ? '<small>今日</small>' : ''}</div><div class="group">`; last = l.date; }
    const faded = ['rested', 'cancelled'].includes(l.status);
    const ck = pick && pick.can(l), on = ck && pick.on.has(l.id);
    if (ck) h += `<div class="lrow-pick"><button type="button" class="ck${on ? ' on' : ''}" data-action="ask-pick" data-id="${esc(l.id)}" aria-pressed="${on}" aria-label="${esc(md(l.date))} ${l.start} ${esc(l.subject)}を承認する授業に選ぶ">✓</button>`;
    h += `<button type="button" class="lrow pl${faded ? ' faded' : ''}" data-action="lesson" data-id="${esc(l.id)}"><span class="t">${l.start}<small>〜${endOf(l.start, l.minutes)}</small></span>
      <span class="b"><span class="nm">${names[l.studentId] ? `<b>${esc(given(names[l.studentId]))}</b> ` : ''}${esc(l.subject)}${l.kind && l.kind !== '通常' ? `<small>（${esc(l.kind)}）</small>` : ''}${l.deliveryMode === 'online' ? '<small class="muted">・オンライン</small>' : ''}</span>
      <span class="tags">${statusText(l).join('')}</span></span><span class="go">›</span></button>`;
    if (ck) h += '</div>';
  }
  return bare ? h : h + '</div>';
}
// 予定表の「選んだ日」の 1 日分: テスト・行事と授業を 1 つの白い枠に
// meetings: 面談（授業と同じ並びに、時刻の順で）
export function dayRows(date, lessons, events, { names = {}, canDelete = () => false, pick = null, meetings = [], closures = [], chosen = false } = {}) {
  const ls = lessons.filter(l => l.date === date), ms = meetings.filter(m => m.date === date), on = events.filter(e => e.date <= date && date <= e.dateTo), evs = on.filter(e => spanMark(e, date) !== 'mid');
  // 長い期間の行事（冬休みなど）の間の日は、選んだ日にだけ薄い 1 行
  const mids = chosen ? [...new Set(on.filter(e => spanMark(e, date) === 'mid').map(spanUntil))].map(t => `<p class="muted small" style="margin:4px 2px">${esc(t)}</p>`).join('') : '';
  const timed = ls.map(l => [l.start, 0, lessonRows([l], { names, bare: true, pick })]).concat(ms.map(m => [m.start, 1, meetingRow(m, { names })])).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]).map(x => x[2]).join('');
  const closed = closures.includes(date) ? '<div class="evrow"><span class="t"><small>終日</small></span><span class="b"><span class="nm">休校</span></span><span></span></div>' : ''; // 教室全体の休み
  if (!ls.length && !ms.length && !evs.length && !closed) return mids + '<p class="muted small" style="margin:4px 2px 10px">予定はありません。</p>';
  return mids + '<div class="group">' + closed + evs.map(e => `<div class="evrow"><span class="t"><small>${e.start ? e.start + '〜' + e.end : '終日'}</small></span><span class="b"><span class="nm">${esc(e.title || EVENT_KIND[e.kind])}${spanMark(e, date) ? ' ' + SPAN_LABEL[spanMark(e, date)] : ''}</span><small>${[names[e.studentId] ? esc(given(names[e.studentId])) : '', e.title ? EVENT_KIND[e.kind] : ''].filter(Boolean).join('・')}</small></span>${canDelete(e) ? `<button type="button" class="x" data-action="del-event" data-id="${esc(e.id)}" aria-label="消す">${picon('x')}</button>` : '<span></span>'}</div>`).join('') + timed + '</div>';
}
// ---- 面談 ----
// 保護者・生徒の予定に出す面談（2026-12-04 本人「保護者から見れるように」「加えて生徒からも見える必要がありますね」）。
// 見えるだけ（承認・変更の操作は無い）。出すのは日時・形式・Meet のリンクと「面談」という言葉だけ（題名と記録は塾の中のメモなので、サーバーが返さない）。
export function meetingRow(m, { names = {} } = {}) {
  return `<button type="button" class="lrow pl mt" data-action="meeting" data-id="${esc(m.id)}"><span class="t">${m.start}<small>〜${endOf(m.start, m.minutes)}</small></span>
    <span class="b"><span class="nm">${names[m.studentId] ? `<b>${esc(given(names[m.studentId]))}</b> ` : ''}面談${m.deliveryMode === 'online' ? '<small class="muted">・オンライン</small>' : ''}</span></span><span class="go">›</span></button>`;
}
export function meetingSheet(m, { names = {} } = {}) {
  let body = `<div class="ls-head"><strong>${names[m.studentId] ? esc(names[m.studentId]) + '　' : ''}面談</strong><span class="small muted">${m.deliveryMode === 'online' ? 'オンライン' : '対面'}${m.minutes ? `・${m.minutes}分` : ''}</span></div>`;
  if (m.deliveryMode === 'online' && m.meetUrl) body += `<a class="btn wide" href="${esc(m.meetUrl)}" target="_blank" rel="noopener">${picon('video')} Meet に参加する</a>`;
  return sheet(esc, `${mdw(m.date)} ${m.start}〜${endOf(m.start, m.minutes)}`, body, 'close-sheet');
}
// 月の表のマスに出す休校（教室全体の休み。管理画面の表と同じ形）
export const closedBar = (closures, date) => (closures || []).includes(date) ? ['<span class="bar off">休校</span>'] : [];
// 月の表のマスに出す面談（授業と同じ形で、時刻と「面談」）
export const meetingChip = m => `<span class="nm t2 mt"><small class="tm">${m.start}</small><b>面談</b></span>`;
// 次の授業（ホームの一番上）。押すと同じ下から出る画面
export function nextLessonHero(l, { names = {}, today = '' } = {}) {
  if (!l) return '<div class="hero empty"><span class="k">次の授業</span><strong>まだ決まっていません</strong></div>';
  const when = daysText(l.date, today);
  return `<button type="button" class="hero" data-action="lesson" data-id="${esc(l.id)}"><span class="k">次の授業${when ? `<b>${when}</b>` : ''}</span>
    <strong>${md(l.date)}<small>（${wd(l.date)}）</small> ${l.start}<small>〜${endOf(l.start, l.minutes)}</small></strong>
    <span class="s">${names[l.studentId] ? esc(given(names[l.studentId])) + '　' : ''}${esc(l.subject)}${l.deliveryMode === 'online' ? '・オンライン' : '・教室'}${l.status === 'proposed' ? (l.asked ? '<span class="tag ask">確認待ち</span>' : '<span class="tag warn">調整中</span>') : ''}</span></button>`;
}
// 授業を押したときの画面。state: { id, pick, note }。canRequest=false なら見るだけ。canAgree: 確認待ちに「この日程で大丈夫」を出す（保護者だけ）
// 状態は上の印で見せる。文で書くのは、締め切りで確定すること・料金がかかることだけ
export function lessonSheet(l, state, { names = {}, canRequest = true, canAgree = false, busy = false, sendLabel = '連絡する' } = {}) {
  const title = `${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)}`;
  const req = openRequest(l);
  let body = `<div class="ls-head"><strong>${names[l.studentId] ? esc(names[l.studentId]) + '　' : ''}${esc(l.subject)}${l.kind && l.kind !== '通常' ? `（${esc(l.kind)}）` : ''}</strong><span class="small muted">${l.deliveryMode === 'online' ? 'オンライン' : '教室で'}${l.minutes ? `・${l.minutes}分` : ''}</span><span class="tags">${statusText(l).join('') || '<span class="tag">確定</span>'}</span></div>`;
  if (l.meetUrl && l.status === 'decided') body += `<a class="btn wide" href="${esc(l.meetUrl)}" target="_blank" rel="noopener">${picon('video')} Meet に参加する</a>`;
  const o = l.offer && l.offer.status === 'open' ? l.offer : null;
  if (o && canRequest) {
    const declining = state.pick === 'decline-offer';
    body += `<section class="mv-offer"><div class="mv-k">塾からの日時の案</div>`
      + `<div class="mv-row was"><span class="mv-l">今の予定</span><span>${mdw(l.date)} ${l.start}〜${endOf(l.start, l.minutes)}</span></div>`
      // 今の予定から案へ変わることを、間の下向きの印で見せる（2026-11-30 本人「v v 的な記号があると変わるよってのが分かりやすいかも」）
      + '<div class="mv-arrow" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l6 5 6-5M6 13l6 5 6-5"/></svg></div>'
      + `<div class="mv-row now"><span class="mv-l">変更の案</span><strong>${mdw(o.date)} ${o.start}〜${endOf(o.start, o.minutes)}</strong></div>`
      // 塾の一言は、誰の言葉か分かるように名前を添えて吹き出しで（2026-11-30 本人「何なのか分からない。「教室からのメッセージ」とかあるといいかな。吹き出しとか」）
      + (o.note ? `<div class="mv-msg"><span class="mv-msg-k">塾からのメッセージ</span><p class="mv-note">${esc(o.note)}</p></div>` : '')
      + (declining
        ? `<input id="change-note" maxlength="500" value="${esc(state.note || '')}" placeholder="ご都合のよい日時など" autocomplete="off"><div class="row" style="margin-top:10px"><button class="primary wide" data-action="move-decline-send" data-id="${esc(o.id)}"${busy ? ' disabled' : ''}>${busy ? '送っています…' : '塾に伝える'}</button></div><button class="wide" data-action="move-decline-back" style="margin-top:8px"${busy ? ' disabled' : ''}>戻る</button>`
        : `<button class="primary wide" data-action="move-accept" data-id="${esc(o.id)}"${busy ? ' disabled' : ''}>この日時で承認する</button><button class="wide" data-action="move-decline" style="margin-top:8px"${busy ? ' disabled' : ''}>ほかの日時を希望する</button>`)
      + `<p class="small muted" style="margin:8px 0 0">承認いただくまでは、今の予定のままです。</p></section>`;
  }
  if (req) {
    body += `<div class="ls-req"><div><b>${REQUEST[req.kind]}</b>${req.note ? `<div class="small muted">${esc(req.note)}</div>` : ''}</div>${canRequest ? `<button data-action="withdraw" data-id="${esc(req.id)}"${busy ? ' disabled' : ''}>連絡を取り下げる</button>` : ''}</div>`;
    return sheet(esc, title, body, 'close-sheet');
  }
  if (canAgree && canRequest && l.status === 'proposed' && l.asked) body += `${l.extraFee ? `<p class="small">受講計画の外の授業です（1回 ${Number(l.extraFee).toLocaleString('ja-JP')}円）。承認すると、この授業料で受講します。</p>` : ''}<div style="margin:0 0 10px"><button class="primary wide" data-action="agree" data-id="${esc(l.id)}" data-version="${l.version}"${busy ? ' disabled' : ''}>承認する</button></div>`;
  const choices = canRequest ? (l.choices || []) : [];
  if (!choices.length) {
    const why = !canRequest ? '連絡は保護者の方からお願いします。' : ['rested', 'cancelled', 'done'].includes(l.status) ? '' : '授業が始まっているため、教室に直接お知らせください。';
    if (why) body += `<p class="small muted">${why}</p>`;
    return sheet(esc, title, body, 'close-sheet');
  }
  // 選んだ連絡の入力（分数・ひとこと・送る）は、その選択肢のすぐ下に出す（2026-11-30。遅刻の分数がキャンセルの下に離れて出ていた）
  const detail = c => {
    const offerRest = c === 'rest' && l.status === 'proposed';
    let d = '';
    // 遅刻の連絡: 分数を押して選ぶ。選ぶと、授業の時刻と取消料をその場で出す
    if (c === 'late') {
      d += `<div class="late-mins">${LATE_MINUTES.filter(m => m < Number(l.minutes)).map(m => `<button type="button" class="${state.lateMin === m ? 'on' : ''}" data-action="late-min" data-m="${m}" aria-pressed="${state.lateMin === m}">${m}分</button>`).join('')}</div>`;
      if (state.lateMin) { const q = lateQuote(l, state.lateMin); d += `<p class="late-sum"><b>${q.start}〜${q.end}</b> の授業になります。${q.amount !== null ? `遅れる${state.lateMin}分の取消料は <b>${Number(q.amount).toLocaleString('ja-JP')}円</b>です。` : ''}</p>`; }
    }
    d += offerRest ? '' : `<input id="change-note" maxlength="500" value="${esc(state.note || '')}" placeholder="${esc(choiceOf(l, c)[3])}" autocomplete="off">`;
    return `<div class="choice-detail">${d}<div class="row" style="margin-top:10px"><button class="${c === 'cancel' ? 'danger' : 'primary'} wide" data-action="send-change"${busy ? ' disabled' : ''}>${busy ? '送っています…' : sendLabel}</button></div></div>`;
  };
  body += `<h3>連絡する</h3><div class="choice-list">` + choices.map(c => { const [label, cost, how] = choiceOf(l, c); const on = state.pick === c;
    return `<button type="button" class="choice${on ? ' on' : ''}${c === 'cancel' ? ' danger' : ''}" data-action="pick" data-c="${c}" aria-pressed="${on}"><span class="b"><b>${esc(label)}</b>${on && how ? `<small>${esc(how)}</small>` : ''}</span><span class="cost">${esc(cost)}</span></button>${on ? detail(c) : ''}`; }).join('') + '</div>';
  return sheet(esc, title, body, 'close-sheet');
}

// ---- 宿題 ----
// 1 件 1 行。左の丸を押して「できた」。先生が確認すると緑の ✓
export function homeworkRows(list, { names = {}, canReport = true, emptyText = '今やる宿題はありません。' } = {}) {
  if (!list.length) return `<p class="muted small">${emptyText}</p>`;
  return '<div class="group">' + list.map(w => {
    const st = w.status, sub = hwSubject(w);
    const due = w.dueMode === 'none' ? '' : w.due ? `${md(w.due)}(${wd(w.due)})まで` : w.dueMode === 'nextLesson' ? '次の授業まで' : '';
    const check = w.checkResult === 'partial' && st === 'open' ? '<span class="tag warn">前回は一部だけ</span>' : w.checkResult === 'notDone' && st === 'open' ? '<span class="tag danger">前回はできていない</span>' : '';
    const btn = st === 'confirmed' ? `<span class="hw-dot done" role="img" aria-label="先生が確認しました">${picon('check')}</span>`
      : !canReport ? `<span class="hw-dot${st === 'reported' ? ' on' : ''}" role="img" aria-label="${st === 'reported' ? 'できたと報告済み' : '未完了'}">${st === 'reported' ? picon('check') : ''}</span>`
      : st === 'reported' ? `<button type="button" class="hw-dot on" data-action="hw-undo" data-id="${esc(w.id)}" aria-label="できたの報告を取り消す">${picon('check')}</button>`
      : `<button type="button" class="hw-dot" data-action="hw-done" data-id="${esc(w.id)}" aria-label="できた"></button>`;
    return `<div class="hw${st !== 'open' ? ' ' + st : ''}">${btn}<span class="b"><span class="nm">${esc(hwText(w))}</span><small>${names[w.studentId] ? esc(given(names[w.studentId])) + '・' : ''}${sub ? esc(sub) + '・' : ''}${esc(due)}${st === 'reported' ? '・先生の確認待ち' : ''}${check ? ' ' + check : ''}${w.reviewNote && st === 'open' ? `<span class="note">先生から: ${esc(w.reviewNote)}</span>` : ''}</small></span></div>`;
  }).join('') + '</div>';
}

// ---- 授業の記録（1 件 1 枚） ----
const CHECK_TEXT = { done: ['ok', 'やってきた'], partial: ['warn', '一部だけ'], notDone: ['danger', 'やってこなかった'] };
export function recordCards(records, homework = [], { names = {}, limit = 0 } = {}) {
  const list = limit ? records.slice(0, limit) : records;
  if (!list.length) return '<p class="muted small">授業の記録はまだありません。</p>';
  return list.map(r => {
    const checks = homework.filter(w => w.checkedRecordId === r.id && CHECK_TEXT[w.checkResult]);
    return `<article class="rcard"><div class="rc-head"><strong>${md(r.date)}<small>（${wd(r.date)}）</small> ${esc(r.subject)}${r.kind && r.kind !== '通常' ? `<small>（${esc(r.kind)}）</small>` : ''}</strong>${names[r.studentId] ? `<span class="tag gray">${esc(given(names[r.studentId]))}</span>` : ''}</div>
      ${r.range ? `<div class="rc-line">${ibox('book', '#2f6fde', '扱った範囲')}<span>${esc(r.range)}</span></div>` : ''}
      ${r.comment ? `<div class="rc-line">${ibox('comment', '#5b6672', '授業の様子')}<span class="pre">${esc(r.comment)}</span></div>` : ''}
      ${r.parentMessage ? `<div class="rc-line pm">${ibox('parent', '#138a8a', '保護者の方へ')}<span class="pre"><b>保護者の方へ</b>${esc(r.parentMessage)}</span></div>` : ''}
      ${checks.length ? `<div class="rc-line">${ibox('homework', '#7b4fd6', '宿題のチェック')}<span class="chk-list">${checks.map(w => `<span>${esc(hwText(w))} <span class="tag ${CHECK_TEXT[w.checkResult][0]}">${CHECK_TEXT[w.checkResult][1]}</span></span>`).join('')}</span></div>` : ''}
    </article>`;
  }).join('');
}

// ---- 受講計画書（月ごとに 1 枚） ----
const planMonth = l => l.startDate.slice(0, 7);
const groupByMonth = lines => { const m = new Map(); for (const l of lines) { const k = planMonth(l); if (!m.has(k)) m.set(k, []); m.get(k).push(l); } return [...m.entries()].sort((a, b) => a[0] < b[0] ? 1 : -1); };
const lineLabel = (l, multi) => `${multi ? `<b>${esc(given(l.studentName))}</b> ` : ''}${esc(l.subject)}${l.kind !== '通常' ? `（${esc(l.kind)}）` : ''}${l.parentId ? ' <span class="tag">追加</span>' : ''}${l.comment ? `<small class="muted">${esc(l.comment)}</small>` : ''}`;
const period = l => l.startDate.slice(8) === '01' && Number(l.endDate.slice(8)) >= 28 && l.startDate.slice(0, 7) === l.endDate.slice(0, 7) ? '' : `${md(l.startDate)}〜${md(l.endDate)}`;
// 科目ごとのまとまり（assets/v2/plan-view.js。管理画面のプレビューと同じまとめ方）。兄弟がいるときは 生徒＋科目。
// 中に 説明・目的ごとの回数、そのあとに行（授業・演習を言葉で）。lineHtml(l) は行の HTML（回数の選択などはそのまま）
const formLabel = l => { const f = formOf(l.kind); return `<span><span class="tag">${esc(f.form)}</span>${f.detail ? ` <span class="tag gray">${esc(f.detail)}</span>` : ''}${l.parentId ? ' <span class="tag">追加</span>' : ''}</span>`; };
const planSubjects = (lines, multi, lineHtml) => subjectGroups(lines, l => (multi ? l.studentId + '|' : '') + l.subject).map(g =>
  `<div class="pl-subj"><div class="pl-subj-head"><strong>${multi ? esc(given(g.lines[0].studentName)) + ' ' : ''}${esc(g.subject)}</strong><small>${esc(formsText(g.forms))}</small></div>${subjectInfoHtml(g, esc)}${g.lines.map(lineHtml).join('')}</div>`).join('');
// 承認をお願いしている月。counts: { [lineId]: 承認する回数 }（画面で変えた値）。2026-10-27 作り直し: 生徒・科目ごとの表
// （科目と 1 回の時間・授業料／回数／金額）と合計、書面、同意する人、承認する。種類のタグ・「見込み」・注意書きの段落は出さない（書面の「取り決め」）
// 承認の画面で条件を開いている行（科目を押すと開く・閉じる）
export const planCondOpen = new Set();
export const togglePlanCond = id => { if (planCondOpen.has(id)) planCondOpen.delete(id); else planCondOpen.add(id); return planCondOpen.has(id); };
export function planApprovalCard(month, lines, { multi, counts = {}, dis = '', consenterName = '' }) {
  const n = l => counts[l.id] === undefined ? l.count : counts[l.id];
  const total = lines.reduce((s, l) => s + n(l) * l.fee, 0);
  // 表は 科目・回数・金額 のまま 1 行。科目を押すと、その下に 期間・時間・単価 と 塾からのひとこと が開く（2026-11-30 本人「回数と料金はもとの形でいい。授業の条件は気になった時に展開できる形に」
  // 「授業1 回数 金額／期間・時間・単価／コメント／授業2 回数 金額」）
  const fullPeriod = l => period(l) || `${md(l.startDate)}〜${md(l.endDate)}`;
  // 2026-11-30 本人「見送るよりも0回の方が意味がはっきり」「展開するときの遷移アニメーションがあると良い」「三角形は展開できる感じが分かりづらい」「期間や単価はただ並んでるだけ」:
  // 回数は 0回 まで。右端の「詳細」の列のボタンで開く（2026-11-30 本人「科目、回数、金額の３つの行…そこに詳細を加えたら」「vも「詳細」とかにすればかなり分かりやすく」）。開く行はいつも置いておき、高さを 0 から伸ばす。中身は 期間・1回の時間・単価 を名前つきの 3 マス、塾からのひとことは引用の形
  const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  const rows = lines.map(l => { const open = planCondOpen.has(l.id), id = esc(l.id);
    return `<tr class="pa-row${open ? ' open' : ''}" data-cond-row="${id}"><th scope="row"><span class="pa-subj"><strong>${multi ? esc(given(l.studentName)) + ' ' : ''}${esc(l.subject)}</strong>${l.kind && l.kind !== '通常' ? `<span class="tag gray">${esc(l.kind)}</span>` : ''}${l.parentId ? '<span class="tag">追加</span>' : ''}</span></th>
    <td class="pa-dc"><button type="button" class="pa-more-btn" data-action="plan-cond" data-id="${id}" aria-expanded="${open}" aria-controls="pa-d-${id}" aria-label="${esc(l.subject)}の詳細">詳細${chevron}</button></td>
    <td class="n"><select name="count-${id}" data-plan-count="${id}" aria-label="${esc(l.subject)}の回数">${Array.from({ length: l.count - l.minCount + 1 }, (_, i) => l.count - i).map(k => `<option value="${k}"${n(l) === k ? ' selected' : ''}>${k}回</option>`).join('')}</select></td>
    <td class="amt">${yen(n(l) * l.fee)}</td></tr>`
    + `<tr class="pa-detail${open ? ' open' : ''}" data-cond-row="${id}" id="pa-d-${id}"><td colspan="4"><div class="pa-wrap"><div class="pa-in">`
    + `<div class="pa-facts"><div><span>期間</span><b>${fullPeriod(l)}</b></div><div><span>1回の時間</span><b>${esc(l.minutes)}分</b></div><div><span>1回の料金</span><b>${yen(l.fee)}</b><small>税込</small></div></div>`
    + (l.comment ? `<blockquote class="pa-note"><span>塾から</span>${esc(l.comment)}</blockquote>` : '')
    + (l.minCount ? `<p class="pa-min">日時が決まっている授業が ${l.minCount}回あるので、${l.minCount}回より少なくはできません。</p>` : '')
    + `</div></div></td></tr>`; }).join('');
  return `<form class="pcard plan-ask" data-form="plan-approve" data-refs="${esc(JSON.stringify(lines.map(l=>({id:l.id,version:l.version}))))}" data-month="${esc(month)}"><div class="pc-head"><strong>${monthLabel(month)}の受講計画書</strong></div>
    <table class="plan-tbl pa-tbl"><colgroup><col class="c-subj"><col class="c-dc"><col class="c-n"><col class="c-amt"></colgroup><thead><tr><th scope="col">科目</th><th scope="col" class="pa-dc">詳細</th><th scope="col" class="n">回数</th><th scope="col" class="amt">金額</th></tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><th scope="row" colspan="3">合計</th><td class="amt">${yen(total)}</td></tr></tfoot></table>
    <div class="row" style="margin:0 0 12px">${agreementDocumentButtons(lines,{label:'書面を見る',bare:true,icon:picon('file')})}</div>
    ${consenterField(month, consenterName)}<button class="primary wide"${dis}>この内容で承認する</button></form>`;
}
// 先生が記録した承諾（LINE など）を確かめてもらう月
export function planAckCard(month, lines, { multi, dis = '' }) {
  const via = lines[0].approvedVia, date = lines[0].consentDate;
  const rows = planSubjects(lines, multi, l => `<div class="pl"><span class="b">${formLabel(l)}${period(l) ? `<small class="muted">${period(l)}</small>` : ''}</span><span class="n"><small>${l.approvedCount}回・1回 ${yen(l.fee)}</small></span><span class="amt">${yen(l.approvedCount * l.fee)}</span></div>`);
  const total = lines.reduce((s, l) => s + l.approvedCount * l.fee, 0);
  return `<div class="pcard ack" data-month="${esc(month)}"><div class="pc-head"><strong>${monthLabel(month)}の受講計画書</strong><span class="tag">確かめてください</span></div>
    <p class="small muted">${esc(via)}でのご承諾・${esc(date)}</p>
    <div class="pl-list">${rows}</div><div class="pc-total"><span>合計（見込み）</span><strong>${yen(total)}</strong></div>
    ${agreementDocumentButtons(lines)}<div class="row"><button class="primary" data-action="plan-ack-month" data-refs="${esc(JSON.stringify(lines.map(l=>({id:l.id,version:l.version}))))}" data-month="${esc(month)}"${dis}>この内容で合っています</button><button data-action="plan-inquiry" data-refs="${esc(JSON.stringify(lines.map(l=>({id:l.id,version:l.version}))))}" data-month="${esc(month)}"${dis}>違うところがある</button></div></div>`;
}
// 決まった計画の一覧（月ごと）
export function planHistory(lines, { multi }) {
  const groups = groupByMonth(lines);
  if (!groups.length) return '';
  return '<div class="group">' + groups.map(([m, ls]) => {
    const total = ls.reduce((s, l) => s + (l.status === 'approved' ? l.approvedCount * l.fee : 0), 0);
    return `<details class="ph"><summary><span class="b"><b>${monthLabel(m)}</b><small>${ls.map(l => `${multi ? given(l.studentName) + ' ' : ''}${l.subject}${l.status === 'approved' ? ` ${l.approvedCount}回` : '（見送り）'}`).map(esc).join('・')}</small></span><span class="amt">${yen(total)}</span></summary>
      <div class="pl-list">${planSubjects(ls, multi, l => `<div class="pl"><span class="b">${formLabel(l)}${period(l) ? `<small class="muted">${period(l)}</small>` : ''}</span><span class="n"><small>${l.status === 'approved' ? `${l.approvedCount}回・1回 ${yen(l.fee)}<br>${esc(l.consentDate)}・${esc(l.approvedVia)}${l.familyAck === 'inquiry' ? '・問い合わせ中' : ''}` : '見送り'}</small></span><span class="amt">${l.status === 'approved' ? yen(l.approvedCount * l.fee) : ''}</span></div>`)}</div>${agreementDocumentButtons(ls)}${(rec => rec.length ? `<p class="small" style="margin:6px 0 0"><button type="button" class="text-btn" data-action="plan-inquiry" data-refs="${esc(JSON.stringify(rec.map(l => ({ id: l.id, version: l.version }))))}" data-month="${esc(m)}">内容が違うときは問い合わせる</button></p>` : '')(ls.filter(l => l.status === 'approved' && l.approvedBy === 'staff' && !l.familyAck))}</details>`;
  }).join('') + '</div>';
}
// 2026-10-26 本人「受講合意書の承認と確認で２つ出ていますが意味が分からない」→ 保護者にお願いするのは承認だけ。
// 塾が記録した承認（LINE など）は確認をお願いせず、決まった計画の一覧に出す（違うときだけ、その月から問い合わせる）
export function planGroups(plans) {
  const asks = plans.filter(l => l.status === 'proposed'), acks = [];
  const others = plans.filter(l => !asks.includes(l));
  return { asks: groupByMonth(asks), acks: groupByMonth(acks), others };
}
export const inquirySheet = (month, note, busy) => sheet(esc, `${monthLabel(month)}の受講計画書について`, `<textarea id="inquiry-note" rows="3" maxlength="500" placeholder="例: 英語は 4 回ではなく 3 回で話していました">${esc(note || '')}</textarea><div class="row" style="margin-top:10px"><button class="primary wide" data-action="send-inquiry" data-month="${esc(month)}"${busy ? ' disabled' : ''}>${busy ? '送っています…' : '塾に伝える'}</button></div>`, 'close-sheet');

// ---- 共通規約（同意が要るとき） ----
export function termsCard(terms, { busy = false, checked = false, consenterName = '' } = {}) {
  const t = terms.current;
  return `<div class="pcard ask" data-terms="${esc(t.version)}"><div class="pc-head"><strong>${esc(t.title || '共通規約')}</strong><span class="tag warn">同意をお願いします</span></div>
    <p class="small">${t.from ? `${ymdJa(t.from)}から適用されます。` : '同意した日から適用されます。'}${t.note ? esc(t.note) : ''}${terms.agreed.version ? '<br><span class="muted">以前の内容に同意済み</span>' : ''}</p>
    ${t.url ? `<a class="btn wide" href="${esc(t.url)}" target="_blank" rel="noopener">${picon('file')} 規約の全文を読む</a>` : '<p class="small muted">全文は教室からお渡しします。</p>'}
    ${consenterField('terms', consenterName)}<label class="agree"><input type="checkbox" id="terms-agree"${checked ? ' checked' : ''}> 全文を読み、内容に同意します</label>
    <button class="primary wide" data-action="terms-accept" data-version="${esc(t.version)}"${busy ? ' disabled' : ''}>同意する</button></div>`;
}
// 個別受講条件書（規約 第2条の個別受講条件書）: 同意をお願いするカードと、同意済みの 1 行
const condRow = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
const monthJa = m => m ? `${Number(m.slice(0, 4))}年${Number(m.slice(5, 7))}月` : '';
export function conditionCard(x, { busy = false, checked = false, consenterName = '' } = {}) {
  const c = x.latest;
  return `<div class="pcard ask" data-condition="${esc(c.id)}"><div class="pc-head"><strong>${esc(given(x.studentName))}さんの個別受講条件書${c.no > 1 ? `（第${c.no}版）` : ''}</strong><span class="tag warn">同意をお願いします</span></div>
    <dl class="cond-dl">${condRow('1回の授業料', `1回 ${c.minutes}分 <strong>${yen(c.fee)}</strong>（税込）`)}${condRow('実施形態', esc(c.deliveryLabel))}${condRow('人数', esc(c.groupSize))}${condRow('科目', esc(c.subjects))}${condRow('特記事項', esc(c.note))}${condRow('適用開始', monthJa(c.fromMonth))}</dl>
    ${x.agreed ? `<p class="small muted">同意すると、今の個別受講条件書（1回 ${x.agreed.minutes}分 ${yen(x.agreed.fee)}）は${monthJa(c.fromMonth)}からこの版に置き換わります。</p>` : ''}
    ${c.docFileId ? `<button type="button" class="btn wide" data-action="gr-open" data-id="${esc(c.docFileId)}">${picon('file')} 個別受講条件書（書面）を開く</button>` : ''}
    ${consenterField(c.id, consenterName)}<label class="agree"><input type="checkbox" data-cond-agree="${esc(c.id)}"${checked ? ' checked' : ''}> 内容を確かめ、この条件に同意します</label>
    <button class="primary wide" data-action="cond-agree" data-id="${esc(c.id)}"${busy ? ' disabled' : ''}>同意する</button></div>`;
}
export const conditionLine = items => (items || []).filter(x => x.agreed && !x.needs).map(x => `<p class="small muted">${esc(given(x.studentName))}さんの個別受講条件書${x.agreed.no > 1 ? ` 第${x.agreed.no}版` : ''}に同意済み（${esc(String(x.agreed.agreedAt).slice(0, 10))}）・1回 ${x.agreed.minutes}分 ${yen(x.agreed.fee)}・${esc(x.agreed.deliveryLabel)}${x.agreed.docFileId ? `　<button type="button" class="linkish" data-action="gr-open" data-id="${esc(x.agreed.docFileId)}">条件書を開く</button>` : ''}</p>`).join('');
// 特別単価合意書の承認（規約 第6条）: 承認をお願いするカードと、承認済みの 1 行
const ymdJa = v => v ? `${Number(v.slice(0, 4))}年${Number(v.slice(5, 7))}月${Number(v.slice(8))}日` : '';
export function specialCard(x, { busy = false, checked = false, consenterName = '' } = {}) {
  return `<div class="pcard ask" data-special="${esc(x.id)}"><div class="pc-head"><strong>${esc(given(x.studentName))}さんの特別単価「${esc(x.title)}」</strong><span class="tag warn">承認をお願いします</span></div>
    <dl class="cond-dl">${condRow('指導の目的', esc(x.purpose))}${condRow('内容と範囲', esc(x.content).replace(/\n/g, '<br>'))}${condRow('通常の授業との違い', esc(x.reason).replace(/\n/g, '<br>'))}${condRow('必要な準備', esc(x.prep))}${condRow('1回の時間と特別単価', `${x.minutes}分 <strong>${yen(x.fee)}</strong>（税込）`)}${condRow('対象期間', `${ymdJa(x.fromDate)} 〜 ${ymdJa(x.toDate)}`)}${condRow('特記事項', esc(x.note))}</dl>
    <p class="small muted">承認すると、この期間の受講計画書で「${esc(x.title)}」を、この特別単価を上限に提案できるようになります。回数は受講計画書で別に承認します。</p>
    ${x.docFileId ? `<button type="button" class="btn wide" data-action="gr-open" data-id="${esc(x.docFileId)}">${picon('file')} 特別単価合意書（書面）を開く</button>` : ''}
    ${consenterField(x.id, consenterName)}<label class="agree"><input type="checkbox" data-special-agree="${esc(x.id)}"${checked ? ' checked' : ''}> 内容を確かめ、この特別単価と料金を承認します</label>
    <button class="primary wide" data-action="special-agree" data-id="${esc(x.id)}"${busy ? ' disabled' : ''}>承認する</button></div>`;
}
export const specialLine = items => (items || []).filter(x => x.status === 'agreed').map(x => `<p class="small muted">${esc(given(x.studentName))}さんの特別単価「${esc(x.title)}」承認済み（${esc(String(x.agreedAt).slice(0, 10))}）・${x.minutes}分 ${yen(x.fee)}・${ymdJa(x.fromDate)}〜${ymdJa(x.toDate)}${x.docFileId ? `　<button type="button" class="linkish" data-action="gr-open" data-id="${esc(x.docFileId)}">条件書を開く</button>` : ''}</p>`).join('');
// 今の書類の一覧（契約の画面）。書類ごとに 同意・適用・終了 を同じ並びで見せる（2026-11-01 本人「何の書類なのか、いつ同意したのか、適用日はいつか、終了日はいつか…パッと分かるのが良い」）。
// 終わりの日は書類の書き方に合わせる: 規約は次の版に同意するまで（規約 第24条）、個別受講条件書は「条件変更日まで」（条件書の適用期間）
export function contractDocs({ terms, conditions, specials } = {}) {
  const day = v => ymdJa(String(v || '').slice(0, 10));
  const open = (label, attrs) => `<button type="button" class="btn sm" ${attrs}>${picon('file')} ${label}</button>`;
  const card = (title, who, rows, btn) => `<div class="pcard doc"><div class="pc-head"><span><strong>${title}</strong>${who ? `<small class="muted"> ${esc(who)}</small>` : ''}</span>${btn || ''}</div><dl class="cond-dl">${rows.map(([k, v]) => condRow(k, v)).join('')}</dl></div>`;
  const out = [];
  if (terms && terms.agreed && terms.agreed.version) {
    const t = terms.agreed;
    out.push(card(esc(t.title || '共通規約'), '', [['同意', day(t.at)], ['適用', day(t.from && t.from > String(t.at).slice(0, 10) ? t.from : t.at) + 'から'], ['終了', '次の版に同意するまで']],
      /^https:\/\//.test(t.url || '') ? `<a class="btn sm" href="${esc(t.url)}" target="_blank" rel="noopener">${picon('file')} 開く</a>` : ''));
  }
  for (const x of (conditions && conditions.items || []).filter(x => x.agreed)) {
    const c = x.agreed;
    out.push(card(`個別受講条件書${c.no > 1 ? ` 第${c.no}版` : ''}`, given(x.studentName) + 'さん', [['内容', `1回 ${c.minutes}分 ${yen(c.fee)}・${esc(c.deliveryLabel)}`], ['同意', day(c.agreedAt)], ['適用', c.fromMonth ? monthJa(c.fromMonth) + 'から' : day(c.agreedAt) + 'から'], ['終了', '条件変更日まで']],
      c.docFileId ? open('開く', `data-action="gr-open" data-id="${esc(c.docFileId)}"`) : ''));
  }
  for (const x of (specials && specials.items || []).filter(x => x.status === 'agreed')) {
    out.push(card(`特別単価合意書「${esc(x.title)}」`, given(x.studentName) + 'さん', [['内容', `1回 ${x.minutes}分 ${yen(x.fee)}`], ['同意', day(x.agreedAt)], ['適用', ymdJa(x.fromDate) + 'から'], ['終了', ymdJa(x.toDate) + 'まで']],
      x.docFileId ? open('開く', `data-action="gr-open" data-id="${esc(x.docFileId)}"`) : ''));
  }
  return out.join('');
}
export const termsLine = terms => terms && terms.agreed.version ? `<p class="small muted">共通規約に同意済み（${ymdJa(String(terms.agreed.at).slice(0, 10))}）${terms.agreed.url ? `・<a href="${esc(terms.agreed.url)}" target="_blank" rel="noopener">同意した版の全文</a>` : ''}</p>` : '';

// ---- 請求 ----
const INV = { confirmed: ['お支払い待ち', 'warn'], reported: ['入金を確認中', ''], paid: ['お支払い済み', 'ok'], void: ['取り消し済み', ''] };
// 確定前の月の見込み（点検の 1。2026-11-24 本人「請求額の件から直していこう」）: 確定した請求と同じ並びで、印だけ「見込み」
export function estimateRows(estimates) {
  if (!estimates || !estimates.length) return '';
  return '<div class="group">' + estimates.map(e => `<button type="button" class="irow" data-action="estimate" data-month="${esc(e.month)}"><span class="b"><b>${e.month.slice(0, 4)}年${monthLabel(e.month)}分</b><small><span class="tag gray">見込み</span>${e.planned ? ` 予定 ${e.planned}回を含む` : ''}</small></span><span class="amt">${yen(e.total)}</span><span class="go">›</span></button>`).join('') + '</div>';
}
export function estimateSheet(e, { multi }) {
  const by = {};
  for (const s of e.students) by[s.name] = (by[s.name] || []).concat(s.items);
  let body = `<div class="inv-total"><span class="tag gray">見込み</span><strong>${yen(e.total)}</strong></div>`;
  body += '<p class="small">月が終わったあと、教室が確定してお知らせします。お休み・キャンセルで変わります。</p>';
  body += Object.entries(by).map(([name, items]) => `${multi ? `<h3>${esc(name)}</h3>` : ''}<table class="itbl">${items.map(i => `<tr><td>${i.date ? md(i.date) : ''}</td><td>${esc(i.subject)}${i.label ? `<small class="muted"> ${esc(i.label)}</small>` : ''}${i.planned ? ' <span class="tag gray">予定</span>' : ''}</td><td class="r">${i.kind === 'lesson' && i.minutes ? i.minutes + '分' : ''}</td><td class="r">${yen(i.amount)}</td></tr>`).join('')}</table>`).join('');
  return sheet(esc, `${e.month.slice(0, 4)}年${monthLabel(e.month)}分の授業料（見込み）`, body, 'close-sheet');
}
export function invoiceRows(invoices, { none = 'まだ請求はありません。' } = {}) {
  if (!invoices.length) return none ? `<p class="muted small">${none}</p>` : '';
  return '<div class="group">' + invoices.map(v => { const [label, cls] = INV[v.status] || [v.status, ''];
    return `<button type="button" class="irow" data-action="invoice" data-id="${esc(v.id)}"><span class="b"><b>${v.month.slice(0, 4)}年${monthLabel(v.month)}分</b><small><span class="tag ${cls}">${label}</span>${v.status === 'paid' && v.paidOn ? ` ${md(v.paidOn)}` : ''}</small></span><span class="amt">${yen(v.total)}</span><span class="go">›</span></button>`; }).join('') + '</div>';
}
// 1 件の請求の中身。下から出る画面ではなく 1 枚のページで出す（2026-11-29 本人「10月分の授業料単体のページもあったほうがいい（下からせせり出るやつ単体じゃなくて）」）
export const invoiceTitle = v => `${v.month.slice(0, 4)}年${monthLabel(v.month)}分の授業料`;
export function invoicePage(v, opts) { return `<div class="inv-page"><h2>${invoiceTitle(v)}</h2>${invoiceBody(v, opts)}</div>`; }
export function invoiceSheet(v, opts) { return sheet(esc, invoiceTitle(v), invoiceBody(v, opts), 'close-sheet'); }
function invoiceBody(v, { multi, busy = false }) {
  const [label, cls] = INV[v.status] || [v.status, ''], by = {};
  for (const i of v.items) (by[i.studentName] = by[i.studentName] || []).push(i);
  // 振込の連絡のあと・入金の確認のあとは、いまどうなっているかを上に大きく（2026-11-30 本人「入金を確認中ってのがもっとわかりやすく伝わるような表示にしたい」）
  const jd = s => s ? md(new Date(Date.parse(s.length > 10 ? s : s + 'T00:00:00+09:00') + 9 * 3600e3).toISOString().slice(0, 10)) : '';
  let body = v.status === 'reported' ? `<div class="inv-state"><b>入金を確認しています</b><span>${v.reportedAt ? jd(v.reportedAt) + 'に' : ''}振込のご連絡をいただきました。ありがとうございます。塾で入金を確認できたら、お知らせします。</span></div>`
    : v.status === 'paid' ? `<div class="inv-state ok"><b>お支払いを確認しました</b><span>${v.paidOn ? jd(v.paidOn) + 'に' : ''}入金を確認しました。ありがとうございました。領収書は下から開けます。</span></div>` : '';
  body += `<div class="inv-total">${body ? '<span></span>' : `<span class="tag ${cls}">${label}</span>`}<strong>${yen(v.total)}</strong></div>`; // 状態のかたまりがあるときは印を重ねない
  if(v.status==='void')body+='<p class="notice">この請求は取り消されています。お支払いは不要です。理由：'+esc(v.voidReason||'')+'<br>お振込み済みの場合は教室へご連絡ください。</p>';
  else if(v.status==='reported')body+='<p class="small muted">支払期限：'+esc(v.dueText||invoiceDueText(v))+'<br>振込先：'+esc(v.bank||'請求書をご確認ください')+'</p>'; // 連絡のあとは控えとして小さく
  else if(v.status!=='paid')body+='<p><b>支払期限：'+esc(v.dueText||invoiceDueText(v))+'</b></p><p>振込先：'+esc(v.bank||'請求書をご確認ください')+'</p>'+(v.payNo?'<p>振込名義の頭に「<b>'+esc(v.payNo)+'</b>」を付けてください。</p>':'')+'<p class="small">振込手数料は保護者のご負担となります。</p>'; // 振込番号（12 月分から。cf/v2/pay-no.mjs）
  body += Object.entries(by).map(([name, items]) => `${multi ? `<h3>${esc(name)}</h3>` : ''}<table class="itbl">${items.map(i => `<tr><td>${i.date ? md(i.date) : ''}</td><td>${esc(i.subject)}${i.label ? `<small class="muted"> ${esc(i.label)}</small>` : ''}</td><td class="r">${i.kind === 'lesson' && i.minutes ? i.minutes + '分' : ''}</td><td class="r">${yen(i.amount)}</td></tr>`).join('')}</table>`).join('');
  if (v.invoiceDocId || v.receiptDocId) body += `<div class="row" style="margin:8px 0">${v.invoiceDocId ? `<button type="button" class="btn" data-action="gr-open" data-id="${esc(v.invoiceDocId)}">${picon('file')} 請求書を開く</button>` : ''}${v.receiptDocId ? `<button type="button" class="btn" data-action="gr-open" data-id="${esc(v.receiptDocId)}">${picon('file')} 領収書を開く</button>` : ''}</div>`;
  if (v.status === 'confirmed') body += `<button class="primary wide" data-action="inv-report" data-id="${esc(v.id)}" data-version="${v.version}"${busy ? ' disabled' : ''}>振り込みました</button>`;
  return body;
}

// ---- キャンセル料 ----
export function feeRows(fees, { multi }) {
  if (!fees.length) return '';
  return '<div class="group">' + fees.map(f => `<button type="button" class="irow" data-action="fee" data-id="${esc(f.id)}"><span class="b"><b>${md(f.date)} ${esc(f.start)} ${multi ? esc(given(f.studentName)) + ' ' : ''}${esc(f.subject)}</b><small>${f.invoiceId ? '請求済み' : f.reliefStatus === 'pending' ? '減額・免除を申請中' : f.reliefStatus ? '申請に回答あり' : f.amount === 0 && f.decision !== 'pending' ? '免除' : '次の請求に入ります'}</small></span><span class="amt">${yen(f.amount)}</span><span class="go">›</span></button>`).join('') + '</div>';
}
export function feeSheet(f, { busy = false, note = '' }) {
  let body = `<div class="inv-total"><span class="small muted">${(f.parts || []).length ? f.parts.map(p => esc(partText(p, f.date))).join('<br>') : 'キャンセル料'}</span><strong>${yen(f.amount)}</strong></div>`;
  if (f.note) body += `<p class="small muted">${esc(f.note)}</p>`;
  if (f.reliefStatus === 'pending') body += '<p class="small">減額・免除を申請中</p>';
  else if (f.reliefStatus) body += `<p class="small">申請への回答: ${esc(f.reliefResponse)}</p>`;
  else if (!f.invoiceId && f.amount > 0) body += `<h3>減額・免除を申請する</h3><p class="small muted">対象は、重篤な体調不良での受診や電車の運休など、やむを得ない事情のときです。通常の体調不良は対象外です。</p><textarea id="relief-note" rows="2" maxlength="1000" placeholder="事情を書いてください（例: 利用予定の路線が運休したため）">${esc(note)}</textarea><div class="row" style="margin-top:10px"><button class="primary wide" data-action="send-relief" data-id="${esc(f.id)}" data-version="${f.version}"${busy ? ' disabled' : ''}>${busy ? '送っています…' : '申請する'}</button></div>`;
  return sheet(esc, `${mdw(f.date)} ${esc(f.subject)} のキャンセル料`, body, 'close-sheet');
}

// ---- テスト・行事 ----
export function eventRows(events, { names = {}, canDelete = () => false, today = '' } = {}) {
  if (!events.length) return '<p class="muted small">知らせた予定はありません。</p>';
  return '<div class="group">' + events.map(e => `<div class="evrow"><span class="t">${md(e.date)}<small>${wd(e.date)}${e.dateTo !== e.date ? '〜' + md(e.dateTo) : ''}</small></span><span class="b"><span class="nm">${esc(e.title || EVENT_KIND[e.kind])}</span><small>${[names[e.studentId] ? esc(given(names[e.studentId])) : '', e.title ? EVENT_KIND[e.kind] : '', e.start ? e.start + '〜' + e.end : '', e.date >= today ? daysText(e.date, today) : ''].filter(Boolean).join('・')}</small></span>${canDelete(e) ? `<button type="button" class="x" data-action="del-event" data-id="${esc(e.id)}" aria-label="消す">${picon('x')}</button>` : '<span></span>'}</div>`).join('') + '</div>';
}
export const eventSheet = students => sheet(esc, 'テスト・行事を知らせる', eventForm(students), 'close-sheet');

// 下から出る画面の共通の動き: Esc で閉じる、閉じるときは滑って戻る（スタッフの画面と同じ）
export function wireSheets(app, { reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches } = {}) {
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') { const x = app.querySelector('.bsheet-head button.icon'); if (x) x.click(); } });
  let pass = false;
  document.addEventListener('click', ev => {
    if (pass || reduced()) return;
    const closer = ev.target.closest('.overlay, .bsheet-head [data-action]'); if (!closer) return;
    const box = document.querySelector('.bsheet'); if (!box) return;
    ev.stopImmediatePropagation(); ev.preventDefault();
    box.classList.add('closing'); document.querySelectorAll('.overlay').forEach(o => o.classList.add('closing'));
    setTimeout(() => { pass = true; closer.click(); pass = false; }, 210);
  }, true);
}
// 描き直しても開いている下から出る画面は動かさない（中のスクロールも保つ）
export function keepSheet(app, draw) {
  const was = app.querySelector('.bsheet'), label = was && was.getAttribute('aria-label'), top = was ? was.scrollTop : 0;
  draw();
  const now = app.querySelector('.bsheet');
  if (now && label === now.getAttribute('aria-label')) { now.classList.add('still'); now.scrollTop = top; }
}

const consentTime = value => {
  if (!value) return '記録なし';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return esc(value) + '（時刻の記録なし）';
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? esc(d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false })) + '（日本時間）' : esc(value);
};
const evidenceText = (r, at) => `承認者：${esc(r.consenterName || '記録なし')}<br>承認日時：${consentTime(at)}<br>経路：${esc(r.via || r.agreedVia || r.approvedVia || '記録なし')}<br>記録日時：${consentTime(r.recordedAt)}・記録者：${esc(r.recordedByName || '記録なし')}`;
export function contractArchive(data) {
  if (!data) return '';
  if (data.loading) return '<p class="small muted">契約・同意の控えを読み込んでいます…</p>';
  if (data.error) return `<p class="notice error">${esc(data.error)}</p>`;
  const doc = x => x.docFileId ? `<button type="button" class="linkish" data-action="gr-open" data-id="${esc(x.docFileId)}">当時の書面を開く</button>` : '<span class="muted">書面の記録なし</span>';
  const cs = (data.conditions?.items || []).flatMap(x => (x.history || []).map(c => ({...c,studentName:x.studentName})));
  const ss = [...(data.specials?.items || []), ...(data.specials?.past || [])];
  const terms = data.terms?.history || [];
  const status = {proposed:'提案',approved:'承認済み',declined:'見送り',agreed:'同意済み',replaced:'旧提案',ended:'終了'};
  const details = (name,rows) => '<details><summary>'+name+'（'+rows.length+'件）</summary>'+rows.join('')+'</details>';
  let h = '<section class="group" style="padding:12px"><h3>契約・同意の控え</h3>';
  h += details('規約への同意', terms.map(r=>`<div class="pcard"><strong>${esc(r.title || '共通規約')}${r.from ? `（${ymdJa(r.from)}から）` : ''}</strong><p class="small">${evidenceText(r,r.at)}</p>${/^https:\/\//.test(r.url||'') ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">この版の全文</a>` : ''}</div>`));
  h += details('個別受講条件書',cs.map(c=>`<div class="pcard"><strong>${esc(c.studentName)}${c.no > 1 ? `・第${c.no}版` : ''}（${esc(status[c.status]||c.status)}）</strong><p class="small">${esc(c.fromMonth)}から・${c.minutes}分 ${yen(c.fee)}<br>${esc(c.subjects)}・${esc(c.deliveryLabel)}・${esc(c.groupSize)}<br>規約 ${esc(c.termsVersion || '記録なし')}</p><p class="small">${evidenceText(c,c.agreedAt)}</p>${doc(c)}</div>`));
  h += details('特別単価合意書',ss.map(c=>`<div class="pcard"><strong>${esc(c.studentName)}・${esc(c.title)}${c.no > 1 ? ` 第${c.no}版` : ''}（${esc(status[c.status]||c.status)}）</strong><p class="small">${esc(c.fromDate)}〜${esc(c.toDate)}・${c.minutes}分 ${yen(c.fee)}<br>目的：${esc(c.purpose || '記録なし')}<br>規約 ${esc(c.termsVersion || '記録なし')}</p><p class="small">${evidenceText(c,c.agreedAt)}</p>${doc(c)}</div>`));
  h += details('受講計画書の履歴',(data.plans||[]).map(l=>{
    const cd=cs.find(c=>c.id===l.conditionId), sp=ss.find(c=>c.id===l.specialId);
    return `<div class="pcard"><strong>${esc(l.studentName)}・${esc(l.subject)} ${esc(l.kind)}（${esc(status[l.status]||l.status)}）</strong><p class="small">第${l.version}版・${esc(l.startDate)}〜${esc(l.endDate)}<br>${l.minutes}分・1回 ${yen(l.fee)}（税込）・提案 ${l.count}回${l.approvedCount==null?'':'・承認 '+l.approvedCount+'回'}<br>予定総額 ${yen((l.approvedCount ?? l.count)*l.fee)}<br>指導区分：${l.instructionType==='special'?'特別単価':l.instructionType==='regular'?'通常の単価':'記録なし'}<br>${esc(l.comment || '')}<br>規約 ${esc(l.termsVersion || '記録なし')}<br>個別受講条件書 ${cd?'第'+cd.no+'版':'記録なし'}・特別単価合意書 ${esc(sp?sp.title+' 第'+sp.no+'版':l.instructionType==='regular'?'該当なし':'記録なし')}<br>提案者：${esc(l.proposedByName || '記録なし')}・提案記録：${consentTime(l.proposedAt)}</p><p class="small">${evidenceText(l,l.consentedAt || l.consentDate)}</p>${agreementDocumentButtons([l],{label:'この版を印刷・PDF保存'})}</div>`;
  }));
  return h+'</section>';
}

const consenterField = (key,name) => `<label>承認・同意する保護者の氏名<input name="consenterName" data-consenter="${esc(key)}" maxlength="100" value="${esc(name)}" required autocomplete="name"></label>`;
