// 塾の公式 LINE で送る（docs/LINE.md 段 2「押して送る」）。2026-11-29 本人「段 2 に進む」
// - 送るのは日程の確認のお願い（notice.type = 'schedule'）だけ。LINE でつながった保護者（kind user）がいる家族には、メールの代わりに LINE で送る
//   （11/28 の決まり：最初の型は日程の連絡。つながった家族はメールを止める。金額の知らせは保護者 1 人へ。グループは段 3 の前日の知らせから）
// - 送る前に、代表の画面（確認の一言）と会話の AI の preview に「LINE（名前）」と出す。届け先が変わっても押す前に分かる
// - 送るのは effects（送信の控え）から。X-Line-Retry-Key に控えの鍵を入れるので、同じ控えを送り直しても二重には届かない
import { sha256Hex } from './util.mjs';

export const lineReady = env => !!(env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN);
// LINE で送る型。保護者 1 人ずつへ（金額の知らせはグループに送らない。11/28 の決まり）。段 3 で請求のお知らせを足した
// 2026-11-29 本人「事務メッセージのやり取りをこの公式ラインに寄せていく」→「推奨どおり」: 日程の変更・キャンセル・代わりの日時（lesson）、受講計画書の承認のお願い（plan）、
// 条件書（condition）・特別単価（special）のお知らせ、キャンセル料（fee）、請求の取消し（invoiceVoid）も LINE へ。招待・パスワードの再設定はメールのまま（ログインの鍵）
// 入金確認（receipt）は LINE だけ（つながっていない家族にはメールを増やさない。familyNotice の lineOnly。2026-11-29 本人「両方足して」）
export const LINE_TYPES = new Set(['schedule', 'invoice', 'lesson', 'plan', 'condition', 'special', 'fee', 'invoiceVoid', 'receipt', 'payRemind', 'reportAck', 'requestAck', 'moveOffer']);
// 承諾の控え（契約の書面を渡したしるし）は、LINE とメールの両方に送る（consent-evidence.mjs の copyMail が alsoLine を付ける）

// その家族の、LINE でつながった保護者（グループは含めない）
export async function lineRecipients(c, familyId) {
  if (!lineReady(c.env || {}) || !familyId) return [];
  return (await c.db.prepare("select lineId, displayName from lineContacts where familyId = ? and kind = 'user' and status = 'linked' order by linkedAt").bind(familyId).all()).results;
}
// 講師に届く LINE（代表がスタッフの画面でつないだもの。docs/LINE.md 13 章）。利用中でない講師には送らない
const STAFF_SQL = "select l.lineId, l.displayName from lineContacts l join staff s on s.id = l.staffId where l.staffId = ? and l.kind = 'user' and l.status = 'linked' and s.status = 'active' order by l.linkedAt";
export async function staffLineRecipients(c, staffId) {
  if (!lineReady(c.env || {}) || !staffId) return [];
  return (await c.db.prepare(STAFF_SQL).bind(staffId).all()).results;
}
export async function staffStillLinked(db, staffId, ids) {
  if (!staffId || !Array.isArray(ids) || !ids.length) return false;
  const now = (await db.prepare(STAFF_SQL).bind(staffId).all()).results.map(r => r.lineId);
  return ids.every(id => now.includes(id));
}
// 生徒本人の LINE（docs/LINE.md 15 章。line-student.mjs）。在籍中の生徒だけ
const STUDENT_SQL = "select l.lineId, l.displayName from lineContacts l join students s on s.id = l.studentId join families f on f.id = s.familyId where l.studentId = ? and l.kind = 'user' and l.status = 'linked' and s.status = 'enrolled' and f.status = 'active'";
export const studentLine = async (c, studentId) => lineReady(c.env || {}) && studentId ? c.db.prepare(STUDENT_SQL).bind(studentId).first() : null;
export async function studentStillLinked(db, studentId, ids) { const r = studentId ? await db.prepare(STUDENT_SQL).bind(studentId).first() : null; return !!r && ids.length === 1 && ids[0] === r.lineId; }
// 生徒に届いたら、伝えた授業の姿を残す（effects.mjs の deliverLine から）
export async function markStudentTold(db, item, at) {
  if (!item.told || !item.studentId) return;
  const q = [...item.told.del.map(id => db.prepare('delete from lineStudentLessons where lessonId = ?').bind(id)),
    ...item.told.set.map(l => db.prepare('insert into lineStudentLessons (lessonId, studentId, date, start, minutes, subject, deliveryMode, toldAt) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict(lessonId) do update set studentId = excluded.studentId, date = excluded.date, start = excluded.start, minutes = excluded.minutes, subject = excluded.subject, deliveryMode = excluded.deliveryMode, toldAt = excluded.toldAt')
      .bind(l.id, item.studentId, l.date, l.start, l.minutes, l.subject || '', l.deliveryMode || '', at))];
  if (q.length) await db.batch(q);
}
export const QUOTA_OUT = '今月の LINE の通数を使い切ったため送れませんでした';
// 前日・当日の朝の知らせの届け先：代表が「授業のお知らせも送る」にしたグループ LINE があればグループ（lessonNotice。つないだだけでは送らない。line-group.mjs）、なければ保護者 1 人ずつ
export async function remindRecipients(c, familyId) {
  if (!lineReady(c.env || {}) || !familyId) return { kind: '', list: [] };
  const rows = (await c.db.prepare("select kind, lineId, displayName, lessonNotice from lineContacts where familyId = ? and status = 'linked' order by linkedAt").bind(familyId).all()).results;
  const groups = rows.filter(r => r.kind === 'group' && Number(r.lessonNotice) === 1).slice(0, 1); // LINE の multicast はグループに使えない。送るのは 1 つのグループだけ
  return groups.length ? { kind: 'group', list: groups } : { kind: 'user', list: rows.filter(r => r.kind === 'user') };
}
export const remindLabel = r => r.list.length ? (r.kind === 'group' ? 'グループ LINE（' : 'LINE（') + r.list.map(x => x.displayName || '名前なし').join('・') + '）' : '';
export const lineLabel = list => 'LINE（' + list.map(x => x.displayName || '名前なし').join('・') + '）';

// 送る直前にも、まだ同じ家族とつながっているかを確かめる（外した・ブロックされたら送らない）
export async function stillLinked(db, familyId, ids) {
  if (!Array.isArray(ids) || !ids.length) return false;
  const rows = (await db.prepare(`select lineId from lineContacts where familyId = ? and status = 'linked' and lineId in (${ids.map(() => '?').join(', ')})`).bind(familyId, ...ids).all()).results;
  return rows.length === ids.length;
}

// 控えの鍵から、LINE の再送の鍵（UUID の形）を作る。同じ控えなら同じ鍵
export const retryKey = key => { const h = sha256Hex('line:' + key); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) & 3]}${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// 1 件送る。結果は sent / failed / unknown（届いたか分からない）
export async function pushLine(env, item, key, fetcher = fetch) {
  if (!lineReady(env)) return { state: 'failed', error: 'LINE の鍵が未設定です（送っていません）' };
  const ids = item.to, messages = [{ type: 'text', text: String(item.text || '').slice(0, 5000) }];
  const one = ids.length === 1;
  try {
    const r = await fetcher('https://api.line.me/v2/bot/message/' + (one ? 'push' : 'multicast'), { method: 'POST',
      headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, 'Content-Type': 'application/json', 'X-Line-Retry-Key': retryKey(key) },
      body: JSON.stringify({ to: one ? ids[0] : ids, messages }) });
    if (r.ok || r.status === 409) return { state: 'sent', error: '' }; // 409 は同じ鍵で受け付け済み
    const p = await r.json().catch(() => null);
    const msg = r.status === 429 && /monthly limit/i.test(String(p && p.message)) ? QUOTA_OUT : 'LINE: ' + (p && p.message ? p.message : 'HTTP ' + r.status);
    return { state: r.status >= 500 ? 'unknown' : 'failed', error: msg };
  } catch (e) { return { state: 'unknown', error: 'LINE: ' + String(e && e.message || e) }; }
}
