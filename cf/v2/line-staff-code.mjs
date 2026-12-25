// 講師が公式 LINE を自分でつなぐための合言葉（docs/LINE.md 13 章。0064_line_staff.sql）
// 2026-12-25 本人「招待用のメールに合言葉と公式ラインのリンクを渡して、合言葉を送ったら連携されるってのはどうでしょうか」
// - 招待メール（staff.mjs・employment.mjs）と、登録済みの講師への案内メール（line.mjs の admin/line/staff/invite）に入れる
// - トークに届いた合言葉を確かめてつなぐのは line.mjs の onEvent
import { sha256Hex, iso } from './util.mjs';
import { lineReady } from './line-send.mjs';

const CODE_DAYS = 7; // 招待のリンクと同じ
const CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 読み違えやすい 0・O・1・I・L は使わない
const LETTERS = /[A-Z]/, DIGITS = /[2-9]/;
export function newCode() {
  for (;;) {
    let s = '';
    while (s.length < 8) for (const n of crypto.getRandomValues(new Uint8Array(16))) if (n < 248 && s.length < 8) s += CHARS[n % 31];
    if (LETTERS.test(s) && DIGITS.test(s)) return s; // ふつうの単語・番号と見分けられるように、文字と数字を必ず両方入れる
  }
}
// 届いた文が合言葉の形なら、そろえて返す（全角・小文字・空白・ハイフン・「合言葉：」つきでも通す）
export function staffCodeOf(text) {
  const s = String(text || '').normalize('NFKC').trim().replace(/^合言葉\s*[:は]?\s*/, '').replace(/[\s\-‐‑–—ー−]/g, '').toUpperCase();
  return s.length === 8 && [...s].every(ch => CHARS.includes(ch)) && LETTERS.test(s) && DIGITS.test(s) ? s : '';
}
export const addFriendUrl = env => env.LINE_OA_ID ? 'https://line.me/R/ti/p/' + encodeURIComponent(String(env.LINE_OA_ID)) : '';

// 案内を送れるか: 公式 LINE が使えて、宛先があり、まだつながっていない
export async function canGuideStaff(c, who) {
  if (!lineReady(c.env || {}) || !addFriendUrl(c.env || {}) || !who.email) return false;
  return !await c.db.prepare("select 1 from lineContacts where staffId = ? and status = 'linked'").bind(who.id).first();
}
export const guideText = (env, code) => `【公式 LINE の連携】\n給与のお知らせを LINE でも受け取れます。\n1. 塾の公式 LINE を友だち追加する\n${addFriendUrl(env)}\n2. トークに、次の合言葉をそのまま送る\n合言葉：${code.slice(0, 4)}-${code.slice(4)}\n\n合言葉はあなた専用で、${CODE_DAYS}日以内に1回だけ使えます。ほかの人に教えないでください。\n友だち追加のあと、保護者向けのあいさつとリンクが届きますが、そのリンクは使いません。`;
// 合言葉を作り（前の合言葉は使えなくなる）、メールに入れる文を返す。もうつながっている・公式 LINE が使えないときは null
export async function staffLineGuide(c, who) {
  if (!await canGuideStaff(c, who)) return null;
  const code = newCode(), codeHash = sha256Hex(code), now = iso(c.now);
  await closeStaffCodes(c, who.id);
  await c.db.prepare('insert into lineStaffCodes (codeHash, staffId, email, expiresAt, createdAt) values (?, ?, ?, ?, ?)').bind(codeHash, who.id, who.email, iso(c.now + CODE_DAYS * 86400e3), now).run();
  return { codeHash, text: guideText(c.env, code) };
}
export const closeStaffCodes = (c, staffId) => c.db.prepare("update lineStaffCodes set usedAt = ? where staffId = ? and usedAt = ''").bind(iso(c.now), staffId).run();
const LIVE = "select k.*, s.name, s.status staffStatus from lineStaffCodes k join staff s on s.id = k.staffId where k.usedAt = '' and k.expiresAt > ? and s.status in ('invited', 'active') and s.contractType = 'employee' and s.email = k.email";
// 今も使える合言葉（送る直前の確かめ・トークに届いたとき）
export const liveStaffCode = (db, codeHash, nowIso) => db.prepare(LIVE + ' and k.codeHash = ?').bind(nowIso, codeHash).first();
export const liveStaffCodes = async (db, nowIso) => (await db.prepare(LIVE).bind(nowIso).all()).results;
// 送信の控えに出すとき、合言葉を伏せる（控えは教室管理者も見る。合言葉で LINE をつなぐと給与の額が届く）
export const hideStaffCode = body => String(body).replace(/(合言葉：)[0-9A-Z]{4}-[0-9A-Z]{4}/g, '$1…');
