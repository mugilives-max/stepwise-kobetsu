// 公式 LINE と生徒本人のつなぎ（docs/LINE.md 15 章。0065_line_students.sql）。2026-12-25 本人「やっぱり各生徒と公式ラインを繋いだほうがいいね」
// - つなぎ方は講師と同じ合言葉。保護者の了解を書き留めてから、代表の画面に QR と合言葉を出し、授業のときに生徒がその場で送る（つなぐのは line.mjs の onEvent から）
// - 生徒に届くもの: ①授業の決定・変更・取りやめ（代表が文を見て押す） ②前の日の夜 22 時の知らせ（自動。通数が 9 割を超えた月は止める） ③生徒のページから出した連絡の受け付け
// - 料金・請求・契約・受講計画は生徒に送らない。生徒の行は familyId が空なので、家族あての知らせ（line-send.mjs の lineRecipients）には入らない
// - 保護者は保護者ページの「アカウント」でいつでも止められる
//  admin/line/student/code   … 代表：合言葉を作る（consent＝保護者の了解の記録が要る）
//  admin/line/student        … 代表：その生徒のつながりと、選べる友だち（まだだれともつながっていない人）
//  admin/line/student/link   … 代表：友だちを選んでつなぐ（だれの LINE か分かっているとき。合言葉は要らない。2026-12-30 本人「手動で判断する場合は合言葉なんてやる必要がない」）
//  admin/line/student/unlink … 代表：外す　　family/line/student/unlink … 保護者：止める
//  line/students/list・send  … 代表：まだ伝えていない授業を生徒ごとに見て送る
//  mcp/line/students         … 代表との会話：同じことを dryRun の confirm つきで
import { fail, audit, iso, sha256Hex } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { requireFamily } from './family.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';
import { todayJst, addDays, lessonLine } from './schedule.mjs';
import { lineReady, studentLine } from './line-send.mjs';
import { newCode, addFriendUrl } from './line-staff-code.mjs';
import { quotaView } from './line-quota.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope } from './mcp-writes.mjs';

const CODE_HOURS = 24;
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const startMs = l => Date.parse(l.date + 'T' + l.start + ':00+09:00');
const pick = l => ({ id: l.id || l.lessonId, date: l.date, start: l.start, minutes: Number(l.minutes), subject: l.subject, deliveryMode: l.deliveryMode });
const line = l => lessonLine(l) + (l.deliveryMode === 'online' ? '（オンライン）' : '');
export const closeStudentCodes = (c, studentId) => c.db.prepare("update lineStudentCodes set usedAt = ? where studentId = ? and usedAt = ''").bind(iso(c.now), studentId).run();
// 今も使える合言葉（トークに届いたとき）
export const liveStudentCode = (db, codeHash, nowIso) => db.prepare("select k.*, s.familyName, s.givenName from lineStudentCodes k join students s on s.id = k.studentId join families f on f.id = s.familyId where k.codeHash = ? and k.usedAt = '' and k.expiresAt > ? and s.status = 'enrolled' and f.status = 'active'").bind(codeHash, nowIso).first();
const contactOf = (db, studentId) => db.prepare("select * from lineContacts where studentId = ? and status = 'linked'").bind(studentId).first();

async function unlink(c, contactId, studentId, by) {
  // まだだれともつながっていない LINE に戻す（つなぎ間違いを直せるように）。伝えた授業の記録も消す（つなぎ直したら最初から伝える）
  const r = await c.db.prepare("update lineContacts set studentId = '', status = 'pending', linkedAt = '', updatedAt = ? where id = ? and studentId = ? and status = 'linked'").bind(iso(c.now), contactId, studentId).run();
  if (!r.meta || !r.meta.changes) fail('notFound', 'つながっている LINE が見つかりません', 404);
  await c.db.prepare('delete from lineStudentLessons where studentId = ?').bind(studentId).run();
  await audit(c, 'lineUnlinked', studentId, { kind: 'student', contact: contactId, by });
  return {};
}

// ---- まだ伝えていない授業 ----
export async function studentNews(c, onlyId = '') {
  if (!lineReady(c.env || {})) return [];
  const who = (await c.db.prepare(`select l.lineId, l.displayName, s.id, s.familyName, s.givenName from lineContacts l join students s on s.id = l.studentId join families f on f.id = s.familyId
    where l.status = 'linked' and l.studentId <> '' and s.status = 'enrolled' and f.status = 'active'${onlyId ? ' and s.id = ?' : ''} order by s.familyName, s.givenName`).bind(...(onlyId ? [onlyId] : [])).all()).results;
  const out = [], today = todayJst(c.now);
  for (const s of who) {
    const lessons = (await c.db.prepare('select * from lessons where studentId = ? and (date >= ? or id in (select lessonId from lineStudentLessons where studentId = ?))').bind(s.id, today, s.id).all()).results;
    const now = new Map(lessons.map(l => [l.id, l]));
    const told = (await c.db.prepare('select * from lineStudentLessons where studentId = ? and date >= ? order by date, start').bind(s.id, today).all()).results, was = new Map(told.map(t => [t.lessonId, t]));
    const added = [], moved = [], gone = [];
    for (const l of lessons.filter(l => l.status === 'decided' && startMs(l) > c.now).sort((a, b) => startMs(a) - startMs(b))) {
      const t = was.get(l.id);
      if (!t) added.push(l);
      else if (['date', 'start', 'subject', 'deliveryMode'].some(k => t[k] !== l[k]) || Number(t.minutes) !== Number(l.minutes)) moved.push({ from: t, to: l });
    }
    for (const t of told) { const l = now.get(t.lessonId); if (startMs(t) > c.now && !(l && ['decided', 'done'].includes(l.status))) gone.push({ ...t, adjusting: !!l && l.status === 'proposed' }); }
    if (!added.length && !moved.length && !gone.length) continue;
    const parts = [];
    if (gone.some(g => !g.adjusting)) parts.push('なくなった授業\n' + gone.filter(g => !g.adjusting).map(line).join('\n'));
    if (gone.some(g => g.adjusting)) parts.push('日時を調整している授業（決まったらお知らせします）\n' + gone.filter(g => g.adjusting).map(line).join('\n'));
    if (moved.length) parts.push('変わった授業\n' + moved.map(m => `${line(m.from)}\n　→ ${line(m.to).slice(1)}`).join('\n'));
    if (added.length) parts.push('決まった授業\n' + added.slice(0, 40).map(line).join('\n') + (added.length > 40 ? `\nほか ${added.length - 40} 件（生徒のページで見られます）` : ''));
    const text = `【ステップワイズ】${s.givenName || s.familyName}さんの授業のお知らせです。\n\n${parts.join('\n\n')}\n\n都合が悪いときは、早めに生徒のページか、保護者の方から連絡してください（この LINE に書くだけでは、授業は変わりません）。`;
    const busy = await c.db.prepare("select 1 from effects where kind = 'line' and json_extract(payload, '$.notice.type') = 'studentLesson' and json_extract(payload, '$.studentId') = ? and (deliveryState = 'sending' or (status = 'pending' and deliveryState <> 'unknown')) and createdAt > ?").bind(s.id, iso(c.now - 10 * 60e3)).first();
    out.push({ studentId: s.id, name: fullName(s), to: `LINE（${s.displayName || '名前なし'}）`, text, count: added.length + moved.length + gone.length, sending: !!busy,
      confirm: sha256Hex(JSON.stringify(['studentLesson', s.id, s.lineId, text])).slice(0, 32),
      item: { kind: 'line', to: [s.lineId], names: [s.displayName || ''], familyId: '', studentId: s.id, text, notice: { type: 'studentLesson', targets: [...added, ...moved.map(m => m.to)].map(l => ({ id: l.id, version: l.version })) }, told: { set: [...added, ...moved.map(m => m.to)].map(pick), del: gone.map(g => g.lessonId) }, audience: 'student' } });
  }
  return out;
}
const newsView = ({ item, ...v }) => v;
export const studentNewsWaiting = async c => (await studentNews(c)).filter(x => !x.sending).length;
async function sendNews(c, x) {
  if (x.sending) fail('already', 'いま送っています。少し待ってから画面を読み直してください', 409);
  if (!await isLive(c)) fail('notLive', '切り替え前のため送りません（何も送っていません）', 409);
  // 前に送れなかった同じ生徒あての文は、あとから届かないように止める（この文に全部入っている）
  await c.db.prepare("update effects set status = 'dismissed', error = '新しいお知らせに置き換えた' where kind = 'line' and status = 'failed' and json_extract(payload, '$.notice.type') = 'studentLesson' and json_extract(payload, '$.studentId') = ?").bind(x.studentId).run();
  const queued = await recordEffects(c.db, [x.item], c.now);
  c.queued = (c.queued || []).concat(queued);
  await audit(c, 'lineStudentNews', x.studentId, { count: x.count });
  return { to: x.to, count: x.count };
}

// ---- 前の日の夜の知らせ（22 時の定時。index.mjs の runV2Nightly） ----
export async function remindStudentsTomorrow(c) {
  if (!lineReady(c.env || {}) || !await isLive(c)) return null;
  const q = await quotaView(c); if (q && q.level >= 2) return { skipped: 'quota' }; // 残りは請求・日程のお知らせに取っておく
  const date = addDays(todayJst(c.now), 1), by = new Map();
  const rows = (await c.db.prepare(`select l.*, c.lineId, c.displayName from lessons l join lineContacts c on c.studentId = l.studentId and c.status = 'linked' join students s on s.id = l.studentId join families f on f.id = s.familyId
    where l.date = ? and l.status = 'decided' and s.status = 'enrolled' and f.status = 'active' and not exists (select 1 from lineStudentReminds r where r.lessonId = l.id and r.at = l.date || ' ' || l.start) order by l.start`).bind(date).all()).results;
  for (const l of rows) by.set(l.studentId, [...(by.get(l.studentId) || []), l]);
  for (const [studentId, ls] of by) {
    await c.db.batch(ls.map(l => c.db.prepare('insert or ignore into lineStudentReminds (lessonId, at, studentId, createdAt) values (?, ?, ?, ?)').bind(l.id, l.date + ' ' + l.start, studentId, iso(c.now))));
    c.effects.push({ kind: 'line', to: [ls[0].lineId], names: [ls[0].displayName || ''], familyId: '', studentId, audience: 'student', notice: { type: 'studentRemind', targets: ls.map(l => ({ id: l.id, version: l.version })) },
      text: `【ステップワイズ】明日の授業のお知らせです。\n\n${ls.map(l => line(l) + (l.deliveryMode === 'online' && l.meetUrl ? '\n' + l.meetUrl : '')).join('\n')}\n\nお休み・遅れるときは、生徒のページか、保護者の方から連絡してください（この LINE に書くだけでは、授業は変わりません）。`,
      told: { set: ls.map(pick), del: [] } });
  }
  return { students: by.size };
}

// ---- 生徒のページからの連絡の受け付け（schedule.mjs の lessonRequest から）。料金は書かない ----
export async function studentAck(c, l, kind, title, tail) {
  const to = await studentLine(c, l.studentId); if (!to) return;
  c.effects.push({ kind: 'line', to: [to.lineId], names: [to.displayName || ''], familyId: '', studentId: l.studentId, audience: 'student', held: !(await isLive(c)), notice: { type: 'studentAck', targets: [] },
    text: `【ステップワイズ】${title}\n\n${line(l)}\n\n${tail}`, ...(['rest', 'cancel'].includes(kind) ? { told: { set: [], del: [l.id] } } : {}) });
}

// つなぐ前の確かめ（合言葉を出すとき・友だちを選んでつなぐときの両方）
async function linkable(c, b) {
  if (!lineReady(c.env || {}) || !addFriendUrl(c.env || {})) fail('lineClosed', '公式 LINE がまだ使えません');
  const s = await c.db.prepare('select s.*, f.status familyStatus from students s join families f on f.id = s.familyId where s.id = ?').bind(String(b.studentId || '')).first();
  if (!s) fail('notFound', '生徒が見つかりません', 404);
  if (s.status !== 'enrolled' || s.familyStatus !== 'active') fail('badStatus', '在籍中で、保護者ページに登録済みの家族の生徒だけ、LINE とつなげます', 409);
  const consent = String(b.consent || '').trim();
  if (consent.length < 4 || consent.length > 200) fail('needConsent', '保護者の了解を、いつ・どうやってもらったか書いてください（例：12/26 LINE で了解）');
  if (await contactOf(c.db, s.id)) fail('already', 'この生徒はもう LINE とつながっています。替えるときは、先に外してください', 409);
  return { s, consent };
}
const saveConsent = (c, s, consent, codeHash, expiresAt, usedAt) => c.db.prepare('insert into lineStudentCodes (codeHash, studentId, consent, expiresAt, usedAt, createdBy, createdAt) values (?, ?, ?, ?, ?, ?, ?)').bind(codeHash, s.id, consent, expiresAt, usedAt, 'staff:' + c.actor.id, iso(c.now));

export const lineStudentRoutes = {
  'admin/line/student': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const id = String(b.studentId || ''), r = await contactOf(c.db, id), last = r ? await c.db.prepare("select consent from lineStudentCodes where studentId = ? order by createdAt desc, rowid desc limit 1").bind(id).first() : null;
    const friends = r ? [] : (await c.db.prepare("select id, displayName, createdAt from lineContacts where kind = 'user' and status = 'pending' order by createdAt desc").all()).results;
    return { ready: lineReady(c.env || {}) && !!addFriendUrl(c.env || {}), contact: r ? { id: r.id, displayName: r.displayName, linkedAt: r.linkedAt, consent: last ? last.consent : '' } : null, friends: friends.map(x => ({ id: x.id, displayName: x.displayName, addedAt: x.createdAt })) };
  },
  'admin/line/student/code': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const { s, consent } = await linkable(c, b);
    const code = newCode(), expiresAt = iso(c.now + CODE_HOURS * 3600e3);
    await closeStudentCodes(c, s.id);
    await saveConsent(c, s, consent, sha256Hex(code), expiresAt, '').run();
    await audit(c, 'lineStudentCode', s.id, { consent });
    return { code: code.slice(0, 4) + '-' + code.slice(4), expiresAt, addUrl: addFriendUrl(c.env) };
  },
  // 本人には何も届かない（授業の知らせは、ホームの「生徒への知らせ」で文を見て送る）
  'admin/line/student/link': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const { s, consent } = await linkable(c, b), now = iso(c.now);
    const row = await c.db.prepare("select * from lineContacts where id = ? and kind = 'user'").bind(String(b.contactId || '')).first();
    if (!row) fail('notFound', 'その LINE が見つかりません。画面を読み直してください', 404);
    if (row.status !== 'pending') fail('badStatus', 'この LINE は、もうほかの方とつながっているか、ブロックされたか、つなぎを外したものです', 409);
    const r = await c.db.prepare("update lineContacts set studentId = ?, familyId = '', staffId = '', status = 'linked', linkedAt = ?, updatedAt = ? where id = ? and status = 'pending' and not exists (select 1 from lineContacts x where x.studentId = ? and x.status = 'linked')").bind(s.id, now, now, row.id, s.id).run();
    if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
    await closeStudentCodes(c, s.id);
    await saveConsent(c, s, consent, sha256Hex('link:' + newCode() + newCode()), now, now).run(); // 了解の記録だけ（合言葉としては使えない）
    await c.db.prepare("update lineClaims set usedAt = ? where contactId = ? and usedAt = ''").bind(now, row.id).run(); // あいさつで届いた保護者用のリンクは使えなくする
    await audit(c, 'lineLinked', s.id, { kind: 'student', contact: row.id, by: 'staff', consent });
    return { displayName: row.displayName };
  },
  'admin/line/student/unlink': async (c, b) => { await requireStaff(c, b, 'manager'); return unlink(c, String(b.id || ''), String(b.studentId || ''), 'staff'); },
  'family/line/student/unlink': async (c, b) => {
    const me = await requireFamily(c, b), id = String(b.studentId || '');
    if (!await c.db.prepare('select 1 from students where id = ? and familyId = ?').bind(id, me.id).first()) fail('notFound', 'つながっている LINE が見つかりません', 404);
    return unlink(c, String(b.id || ''), id, 'family');
  },
  'line/students/list': async (c, b) => { await requireStaff(c, b, 'manager'); return { students: (await studentNews(c)).map(newsView) }; },
  'line/students/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const x = (await studentNews(c, String(b.studentId || '-')))[0];
    if (!x || b.confirm !== x.confirm) fail('stale', '授業かつながりが変わりました。画面を読み直してください（何も送っていません）', 409);
    return sendNews(c, x);
  },
  'mcp/line/students': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('clerk', 'この操作は代表との会話からだけできます', 403);
    if (!b.studentId && b.dryRun === true) return { dryRun: true, students: (await studentNews(c)).map(({ studentId, name, count }) => ({ studentId, name, count })), note: 'まだ伝えていない授業のある生徒の一覧です。送るには生徒を 1 人ずつ指定して下見してください' };
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'studentLine'); if (again) return again;
    if (!await studentLine(c, s.id)) fail('noLine', 'この生徒は公式 LINE とつながっていません（何も送っていません）', 409);
    const x = (await studentNews(c, s.id))[0];
    if (!x) fail('nothing', '生徒に伝えていない授業の変更はありません（何も送っていません）', 409);
    if (b.dryRun === true) return { dryRun: true, ...newsView(x), note: '生徒本人の LINE に、この文が 1 通届きます（取り消せません）。保護者には届きません' };
    if (b.confirm !== x.confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください（何も送っていません）', 409);
    await beginRequest(c, b.requestId, 'studentLine', { studentId: s.id, confirm: x.confirm });
    const result = { requestId: b.requestId, student: x.name, ...(await sendNews(c, x)), text: x.text };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
