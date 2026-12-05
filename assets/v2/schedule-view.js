import { automaticDeadline } from '/assets/v2/notice-view.js?v=20261027-principles';
// 作り直し（v2）の予定の部品。スタッフ・保護者・生徒の画面で共通に使う（言葉と色をそろえる）。
import { esc } from '/assets/v2/api.js';
import { cancelRate, cancelAmount, ratePct } from '/assets/v2/cancel-rate.js?v=20261028-r16b';

// 段階（2026-10-14 本人決定）: 下書き（塾だけ）→ 調整中（お互いに見える・締め切りなし）→ 確認待ち（締め切りあり。proposed で asked）→ 確定
export const STATUS = {
  held: ['gray', '下書き'], proposed: ['warn', '調整中'], decided: ['', '確定'], done: ['ok', '実施済み'], rested: ['gray', 'お休み'], cancelled: ['danger', 'キャンセル'],
};
export const ASKING = ['ask', '承認待ち']; // 保護者の承認待ち（2026-10-27）
export const VOIDED = ['gray', '取り消し']; // 登録の取り消し（塾の画面だけ。保護者・生徒のページには出ない）
export const stageLabel = l => l.voided ? VOIDED[1] : l.status === 'proposed' && l.asked ? ASKING[1] : (STATUS[l.status] || ['', l.status])[1];
const byText = l => automaticDeadline(l) ? ' ' + Number(l.confirmBy.slice(5, 7)) + '/' + Number(l.confirmBy.slice(8)) + 'まで' : '';
export const REQUEST = { move: '日時の変更のお願い', rest: 'お休みの連絡', late: '遅刻の連絡', cancel: 'キャンセル' };
// [ボタン, 料金, 選んだときに出す一言（料金・取り消せない結果だけ。無いときは空）, 入力欄の例]
export const CHOICE = {
  move: ['日時の変更をお願いする', '無料', '決まるまでは今の日時のままです。', '希望の日時など（必須）'],
  rest: ['お休みにする', '無料', '', '理由（必須）'],
  late: ['遅刻の連絡をする', '', '遅れる分数を選んでください。送った時点で反映され、授業は予定の時刻に終わります。授業料は行った時間の分です。', '備考（任意）'],
  cancel: ['キャンセルする', '1,000円', '前日23時を過ぎているため、キャンセル料（1回1,000円）がかかります。授業の開始後は授業料相当額です。急病などの事情があれば理由に書いてください。先生が確認し、減額・免除することがあります。', '理由（必須）'],
};
// 新しい決まりの授業（feeBase がある）: 今この時点で連絡した場合の金額を出す（規約案 第4〜6条）
const yen = n => Number(n).toLocaleString('ja-JP') + '円';
function rateChoice(l, c) {
  const rate = cancelRate(l.date, l.start, Date.now());
  if (c === 'cancel') { const amount = cancelAmount(l.feeBase, l.minutes, l.minutes, rate);
    return [CHOICE.cancel[0], yen(amount), `今キャンセルすると、キャンセル料は ${yen(amount)}（授業料の ${ratePct(rate)}%）です。キャンセル料は、連絡を受けた時刻で決まります（前日23時〜開始3時間前は25%、そこから開始時刻の100%まで上がります）。急な病気で受診した・電車の運休や15分以上の遅れなどで、分かってから30分以内のご連絡なら、資料を添えて免除を申請できます。`, CHOICE.cancel[3]]; }
  if (c === 'late') return [CHOICE.late[0], '', `遅れる分数を選んでください。送った時点で反映され、授業は予定の時刻に終わります。遅れる分は、今の時刻の負担率（${ratePct(rate)}%）で取消料がかかります。`, CHOICE.late[3]];
  return CHOICE[c];
}
export const choiceOf = (l, c) => l.feeBase !== undefined && (c === 'cancel' || c === 'late') ? rateChoice(l, c) : CHOICE[c];
// 遅刻の連絡の分数と、その分数で送ったときの授業の時刻・取消料（今の時刻で計算。新しい決まりの授業だけ金額）
export const LATE_MINUTES = [10, 15, 20, 30, 45, 60];
export const lateQuote = (l, mins) => ({ start: endOf(l.start, mins), end: endOf(l.start, l.minutes), amount: l.feeBase !== undefined ? cancelAmount(l.feeBase, l.minutes, mins, cancelRate(l.date, l.start, Date.now())) : null });
export const EVENT_KIND = { test: 'テスト', event: '行事', unavailable: '授業ができない日' };
const WD = ['日', '月', '火', '水', '木', '金', '土'];
export const mdw = d => { const t = new Date(d + 'T00:00:00Z'); return (t.getUTCMonth() + 1) + '/' + t.getUTCDate() + '(' + WD[t.getUTCDay()] + ')'; };
export const endOf = (start, minutes) => { const m = Number(start.slice(0, 2)) * 60 + Number(start.slice(3)) + Number(minutes); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
export const statusTag = l => { if (l.voided) return `<span class="tag ${VOIDED[0]}">${VOIDED[1]}</span>`; if (l.status === 'proposed' && l.asked) return `<span class="tag ${ASKING[0]}">${ASKING[1]}${byText(l)}</span>`; const [cls, label] = STATUS[l.status] || ['gray', l.status]; return `<span class="tag ${cls}">${label}</span>`; };
export const requestTags = l => (l.requests || []).filter(r => r.status === 'open').map(r => `<span class="tag ${r.kind === 'cancel' ? 'danger' : 'warn'}">${REQUEST[r.kind]}</span>`).join('');

export function eventList(events, { names = {}, canDelete = () => false } = {}) {
  if (!events.length) return '<p class="muted">共有した予定はありません。</p>';
  return '<div class="list">' + events.map(e => `<div><div><span class="tag ${e.kind === 'unavailable' ? 'gray' : e.kind === 'test' ? 'warn' : ''}">${EVENT_KIND[e.kind]}</span> ${mdw(e.date)}${e.dateTo !== e.date ? '〜' + mdw(e.dateTo) : ''}${e.start ? ' ' + e.start + '〜' + e.end : ''} ${esc(names[e.studentId] || '')} ${esc(e.title)}</div>
    <div>${canDelete(e) ? `<button data-action="del-event" data-id="${esc(e.id)}">消す</button>` : ''}</div></div>`).join('') + '</div>';
}
export function eventForm(students) {
  return `<form class="stack" data-form="event">${students.length > 1 ? `<label>だれの予定<select name="studentId">${students.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></label>` : `<input type="hidden" name="studentId" value="${esc(students[0] ? students[0].id : '')}">`}
    <label>種類<select name="kind"><option value="test">テスト</option><option value="event">行事</option><option value="unavailable">授業ができない日</option></select></label>
    <div class="row"><label style="flex:1">日付<input type="date" name="date" required></label><label style="flex:1">終わりの日（任意）<input type="date" name="dateTo"></label></div>
    <div class="row"><label style="flex:1">時間（任意）<input type="time" name="start"></label><label style="flex:1">〜<input type="time" name="end"></label></div>
    <label>内容<input name="title" maxlength="60" placeholder="例: 2学期中間テスト"></label><button class="primary">共有する</button></form>`;
}
