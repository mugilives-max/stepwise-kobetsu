// 紹介制度の 1 段目：見せる・たどる（0059_referrals.sql）。お金の計算は変えない（請求の行は 2 段目。代表が確かめてから）。
// 2026-11-24 本人が決めた中身：紹介された家庭は無料の体験授業が 4 回（11/24 は「最初の 1 か月（4 回）無料」。12/6 に本人が体験として出すと決めた）、紹介した家庭は入会が決まったら授業料から 1 回分（4,500 円）を引く。友達どうしの 1:2 は約束しない。
// - 家族ごとに紹介の印（でたらめな 8 文字）を 1 つ。印から家族の名前・生徒は外の人に分からない（site/referral は「使える印か」だけを返す）
// - 紹介のリンクは トップページ ?ref=印#contact。フォームの問い合わせには印が付いて届き、どの家族の紹介かが台帳に残る（site-inquiry.mjs）
// - 公式 LINE で相談する方は、トークで印を伝える。結びついていない方のトークに印があれば、代表の画面で紹介元を出す（台帳には書かず、読むときに照らす）
// - 保護者・生徒に見せるのは REFERRAL_OPEN が "1" か、その日付（YYYY-MM-DD、日本時間）になってから。保護者にメール・LINE は送らない
//  family/referral  … 保護者：見せるか（open）と、この家族の印
//  student/referral … 生徒：同じ（家族の印）
//  site/referral    … だれでも：その印が使えるか（家族のことは返さない）
import { iso, CONTRACTOR, selectIn } from './util.mjs';
import { requireFamily } from './family.mjs';
import { todayJst, studentByLink } from './schedule.mjs';

// まぎらわしい字（0 O 1 I L）を使わない 31 文字。公式 LINE の結びつけの番号（数字 6 桁）とは形が違う
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', LEN = 8;
const CODE_RE = /(?<![A-Z0-9])[A-HJKMNP-Z2-9]{8}(?![A-Z0-9])/g;
const upper = v => String(v == null ? '' : v).replace(/[Ａ-Ｚａ-ｚ０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).toUpperCase();
// 文の中の印らしいもの（全角・小文字でもよい）
export const codesIn = text => [...new Set(upper(text).slice(0, 5000).match(CODE_RE) || [])];
export const cleanCode = v => { const s = upper(v).trim(); return s.length === LEN && codesIn(s)[0] === s ? s : ''; };
function newCode() {
  const max = 256 - 256 % ALPHABET.length; let s = '';
  while (s.length < LEN) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < max && s.length < LEN) s += ALPHABET[b % ALPHABET.length];
  return s;
}

export function referralOpen(env, now) {
  const v = String((env && env.REFERRAL_OPEN) || '').trim();
  return v === '1' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && v <= todayJst(now));
}
export async function codeOfFamily(c, familyId) {
  for (let i = 0; i < 5; i++) {
    const have = await c.db.prepare('select code from referralCodes where familyId = ?').bind(familyId).first();
    if (have) return have.code;
    await c.db.prepare('insert or ignore into referralCodes (familyId, code, createdAt) values (?, ?, ?)').bind(familyId, newCode(), iso(c.now)).run(); // 印がほかの家族と重なったら入らないので、もう一度
  }
  return '';
}
export async function familyOfCode(c, code) {
  const s = cleanCode(code); if (!s) return '';
  const r = await c.db.prepare('select familyId from referralCodes where code = ?').bind(s).first();
  return r ? r.familyId : '';
}
const view = async (c, familyId) => { const open = referralOpen(c.env, c.now); return { open, code: open ? await codeOfFamily(c, familyId) : '' }; };

// 代表の画面：相手の並び（line-inbox.mjs の threads）に紹介元を付ける。フォームは台帳の refFamilyId、公式 LINE は結びついていない方のトークの中の印
export async function withReferrers(c, list) {
  const want = new Map(); // thread → 印の候補
  for (const t of list) if (t.who === 'inquiry') { const codes = t.items.filter(m => m.dir === 'in').flatMap(m => codesIn(m.text)); if (codes.length) want.set(t, codes); }
  const all = [...new Set([...want.values()].flat())];
  const byCode = new Map((all.length ? await selectIn(c.db, 'select code, familyId from referralCodes where code in {in}', all) : []).map(r => [r.code, r.familyId]));
  for (const [t, codes] of want) { const hit = codes.find(x => byCode.has(x)); if (hit) t.refFamilyId = byCode.get(hit); }
  const ids = [...new Set(list.map(t => t.refFamilyId).filter(Boolean))];
  const names = await referrerNames(c, ids);
  return list.map(({ refFamilyId, ...t }) => refFamilyId && names.has(refFamilyId) ? { ...t, ref: names.get(refFamilyId) } : t);
}
export async function referrerNames(c, ids) {
  const fams = await selectIn(c.db, `select f.id, ${CONTRACTOR('f')} name from families f where f.id in {in}`, ids);
  const kids = await selectIn(c.db, "select familyId, familyName, givenName from students where status <> 'left' and familyId in {in} order by createdAt", ids);
  return new Map(fams.map(f => [f.id, { familyId: f.id, name: f.name || '', students: kids.filter(k => k.familyId === f.id).map(k => [k.familyName, k.givenName].filter(Boolean).join(' ')) }]));
}

export const referralRoutes = {
  'family/referral': async (c, b) => view(c, (await requireFamily(c, b)).id),
  'student/referral': async (c, b) => view(c, (await studentByLink(c, b)).familyId),
  'site/referral': async (c, b) => ({ valid: !!(await familyOfCode(c, b.code)) }),
};
