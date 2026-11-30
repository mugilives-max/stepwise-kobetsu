// 公式 LINE のリッチメニュー（トーク画面の下のボタンの板）。2026-11-30 本人「公式ラインってリッチメニューとかあると思うんだけど、それ追加できないかな」
// → 「予定・連絡」「お支払い」「ホーム」「ログイン」の 4 つ、友だち全員（保護者ページはログインが要るので、つないでいない人に見えても困らない）。
// 画像は assets/line/richmenu.png（元は assets/line/richmenu.html、scripts/line-richmenu-image.mjs で作る）。本番の Pages から読んで LINE に上げる。
// 代表が「出す」を押すと、新しいメニューを作って全員の既定にし、前に出したメニュー（同じ名前）を消す。トークンは Worker の中だけで使う
import { fail, audit } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { FAMILY_URL } from './schedule.mjs';
import { lineReady } from './line.mjs';

export const RICHMENU_NAME = 'stepwise-main';
export const RICHMENU_IMAGE = 'https://www.stepwise-education.jp/assets/line/richmenu.png';
const W = 2500, H = 1686, half = { w: 1250, h: 843 };
// ボタンの場所と行き先（画像の 2 行 2 列と同じ並び）
export const AREAS = [
  { label: '予定・連絡', x: 0, y: 0, page: 'schedule' },
  { label: 'お支払い', x: 1, y: 0, page: 'money' },
  { label: 'ホーム', x: 0, y: 1, page: 'home' },
  { label: 'ログイン', x: 1, y: 1, page: '' },
];
export const richMenuBody = () => ({
  size: { width: W, height: H }, selected: true, name: RICHMENU_NAME, chatBarText: 'メニュー',
  areas: AREAS.map(a => ({ bounds: { x: a.x * half.w, y: a.y * half.h, width: half.w, height: half.h }, action: { type: 'uri', label: a.label, uri: FAMILY_URL + (a.page ? '#' + a.page : '') } })),
});

async function call(env, method, url, body, type = 'application/json') {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, ...(body !== undefined ? { 'Content-Type': type } : {}) }, body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
  const text = await r.text();
  if (!r.ok) fail('lineApi', `LINE がメニューを受け付けませんでした（${r.status}${text ? '：' + text.slice(0, 200) : ''}）`, 502);
  try { return text ? JSON.parse(text) : {}; } catch { return {}; }
}

export const lineRichMenuRoutes = {
  // 代表がリッチメニューを出す（作り直す）。画像は本番の Pages の assets/line/richmenu.png
  'admin/line/richmenu': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (!lineReady(c.env)) fail('notReady', '公式 LINE の設定がまだです', 503);
    const img = await fetch(RICHMENU_IMAGE);
    if (!img.ok) fail('noImage', `メニューの画像を読めませんでした（${img.status}）`, 502);
    const bytes = await img.arrayBuffer();
    const before = ((await call(c.env, 'GET', 'https://api.line.me/v2/bot/richmenu/list')).richmenus || []).filter(m => m.name === RICHMENU_NAME).map(m => m.richMenuId);
    const { richMenuId } = await call(c.env, 'POST', 'https://api.line.me/v2/bot/richmenu', richMenuBody());
    if (!richMenuId) fail('lineApi', 'LINE からメニューの番号が返りませんでした', 502);
    await call(c.env, 'POST', `https://api-data.line.me/v2/bot/richmenu/${encodeURIComponent(richMenuId)}/content`, bytes, 'image/png');
    await call(c.env, 'POST', `https://api.line.me/v2/bot/user/all/richmenu/${encodeURIComponent(richMenuId)}`);
    for (const id of before) await call(c.env, 'DELETE', `https://api.line.me/v2/bot/richmenu/${encodeURIComponent(id)}`);
    await audit(c, 'lineRichMenu', richMenuId, { removed: before.length });
    return { richMenuId, removed: before.length, buttons: AREAS.map(a => a.label) };
  },
};
