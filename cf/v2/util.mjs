// v2 の共通の道具。エラーの形、ID・トークン、ハッシュ、時刻。
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';

// 利用者に返すエラー。code は画面が分岐に使う短い英字、message はそのまま見せる日本語
export class ApiError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.code = code; this.status = status; this.extra = extra;
  }
}
export const fail = (code, message, status, extra) => { throw new ApiError(code, message, status, extra); };

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n));
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const newId = prefix => prefix + '_' + hex(randomBytes(12));
// 推測できない長さのトークン（招待・再設定・ログイン）。prefix で用途が分かるようにする
export const newToken = prefix => prefix + '.' + base64url(randomBytes(32));
export const sha256Hex = text => hex(sha256(new TextEncoder().encode(String(text))));

// 長さに関係なく時間が一定の比較（パスワードのハッシュ・トークン）
export function sameText(a, b) {
  a = String(a || ''); b = String(b || '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// パスワード: PBKDF2-SHA256。今の保護者のパスワード（Apps Script で作ったもの）と同じ形なので、そのまま移せる。
// Workers の組み込みの PBKDF2 は 10 万回までしか使えないため、純粋な JavaScript で計算する（約 1.3 秒）。
let iterations = 600000;
export const PASSWORD_ITERATIONS = () => iterations;
// テストだけが呼ぶ（本番の処理からは呼ばない）
export function setPasswordIterationsForTest(n) { iterations = n; }

export const newSalt = () => hex(randomBytes(16));
export function hashPassword(pass, salt, count = iterations) {
  return 'pbkdf2-sha256$' + count + '$' + hex(pbkdf2(sha256, String(pass), String(salt), { c: count, dkLen: 32 }));
}
export function verifyPassword(pass, salt, stored) {
  const m = /^pbkdf2-sha256\$(\d+)\$([a-f0-9]{64})$/.exec(String(stored || ''));
  if (!m) return false;
  const count = Number(m[1]);
  if (!(count >= 1 && count <= 2000000)) return false;
  return sameText(hashPassword(pass, salt, count), stored);
}
export function passwordProblem(pass, email) {
  pass = String(pass || '');
  if (pass.length < 12 || pass.length > 128) return 'パスワードは12〜128文字にしてください';
  if (email && pass.toLowerCase() === String(email).toLowerCase()) return 'メールアドレスと同じパスワードは使えません';
  return '';
}

export const normEmail = v => String(v || '').trim().toLowerCase();
export const validEmail = v => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(String(v || '')) && String(v).length <= 254;
export const iso = ms => new Date(ms).toISOString();
// D1 は1回の問い合わせに渡せる値が100個まで（2026-10-27 授業が100件を超えて本番の予定が開かなくなった）。
// id の一覧で読むときは分けて読む。sql の「in」のところは {in} と書く。before / after は {in} の前後に渡す値。並びは呼ぶ側で直す
export async function selectIn(db, sql, ids, { before = [], after = [], size = 80 } = {}) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) {
    const part = ids.slice(i, i + size);
    out.push(...(await db.prepare(sql.replace('{in}', '(' + part.map(() => '?').join(', ') + ')')).bind(...before, ...part, ...after).all()).results);
  }
  return out;
}

// 監査の記録。お金・権限・ログインに関わる操作は必ず残す
// 在籍の記号 'left' の読み方。入塾しなかった生徒は「退会」と呼ばない（2026-12-26 本人。trial-decline.mjs）
// 入塾前の生徒（students.trial = 1。入塾の手続きが済んでいない人。体験を受けたかどうかとは別。2026-12-26 本人「そもそも体験生という区分がおかしいのかもね」）
// - 授業の種類は授業ごとに選ぶ。「体験」は無料・知らせなしでそのまま確定できる。ほかの種類は下書き・調整中までで、確定は入塾の手続きのあと
// - 受講計画は下書きまで。保護者に送る・承諾を記録するのは入塾の手続きのあと
export const isTrialKind = l => String((l && l.kind) || '') === '体験';
export const needKind = (s, kind) => { if (s.trial && !String(kind || '').trim()) fail('needKind', '入塾前の生徒の授業は、種類を選んでください（無料の体験なら「体験」、ほかは「通常」など）'); };
export const assertFirm = (s, lessons) => { if (s.trial && lessons.some(l => !isTrialKind(l))) fail('notEnrolled', '入塾の手続きが終わっていないので、体験のほかの授業は確定・承認のお願いができません。入塾の手続きが済むまでは、下書きか調整中にしておいてください', 409); };
export const assertPlanReady = s => { if (s.trial) fail('notEnrolled', [s.familyName, s.givenName].filter(Boolean).join(' ') + 'さんは入塾の手続きが終わっていないので、受講計画は下書きまでです。送る・承諾を記録するのは、入塾の手続きのあとにしてください', 409); };
export const leftWord = s => s.declinedOn ? '入塾を見送った' : '退会した';

export async function audit(c, action, target = '', detail = {}) {
  await c.db.prepare('insert into auditLog (at, actorKind, actorId, action, target, detail) values (?, ?, ?, ?, ?, ?)')
    .bind(iso(c.now), c.actor ? c.actor.kind : 'system', c.actor ? c.actor.id : '', action, String(target), JSON.stringify(detail)).run();
}

// 契約者（保護者本人）の名前。家族の呼び名（families.name）は読まない・書かない（2026-11-09 本人「古い家族の呼び名はシステム内から完全に廃止してよい」）。
// 保護者の氏名がまだない家族（体験の問い合わせだけの家族）は「生徒名さんの保護者」。a は families の表の別名
export const CONTRACTOR = a => `coalesce(nullif(${a}.guardianName, ''), (select x.familyName || ' ' || x.givenName || 'さんの保護者' from students x where x.familyId = ${a}.id order by x.createdAt limit 1), '')`;
