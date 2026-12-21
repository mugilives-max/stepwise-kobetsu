// 長い期間の行事（冬休み・出願期間など、3 日以上）は、月の表では初日と最終日だけに出す（2026-12-21 本人「冬休みで登録すると多い」）。
// 間の日は、選んだ日の一覧の上に薄い 1 行だけ（ほかの日には出さない）。データは期間のまま 1 件で持つ。テスト・授業ができない日は毎日出す（その日の授業に関わるため）
// 返り値: '' 短い行事（毎日出す）／ 'start' 初日 ／ 'mid' 間の日 ／ 'end' 最終日
export function spanMark(e, date) {
  if (e.kind !== 'event' || !e.dateTo || (Date.parse(e.dateTo) - Date.parse(e.date)) / 864e5 < 2) return '';
  return date === e.date ? 'start' : date === e.dateTo ? 'end' : 'mid';
}
export const SPAN_LABEL = { start: '開始', end: '終了' };
// 括弧の中（「出願期間（公立・2/9 正午まで）」など）は、狭いところでは省く
export const spanName = title => String(title || '').replace(/[（(][^）)]*[）)]/g, '').trim() || title;
export const spanUntil = e => `${spanName(e.title)}（${Number(e.dateTo.slice(5, 7))}/${Number(e.dateTo.slice(8))} まで）`;
// 月の表の帯。印（開始・終了）は、名前が長くて切れても残る。label は HTML（エスケープ済み）
export const spanBar = (label, mark) => mark ? `<span class="bar event edge ${mark}"><span>${label}</span><small>${SPAN_LABEL[mark]}</small></span>` : `<span class="bar event">${label}</span>`;
