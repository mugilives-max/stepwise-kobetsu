// 公式 LINE の個別のトーク（docs/LINE.md 段 4。0048_line_messages.sql）。2026-11-29 本人「個別のトークだけ残す形で、段 4 に進めて」
// - 残すのは 1 対 1 のトークだけ。グループの会話・結びつけの番号は残さない（line.mjs の onEvent から呼ぶ）
// - 保護者・体験の相談の方からの文に、会話の AI（と事務員）が返事の下書きを書き、代表が Stepwise の画面で見て「送る」。送るのは代表だけ（AI は送らない）
// - 公式アカウントのチャットで返したものは、代表が「済み」にする
//  admin/line/messages        … 代表：相手ごとのトーク（threads）。まだ済んでいない文（open）・最近の済んだ文（recent）も返す
//  admin/line/messages/reply  … 代表：返事を送る（push。届け先と本文の confirm が今と合うときだけ）
//  admin/line/messages/done   … 代表：済みにする
//  mcp/line/messages/list     … 会話の AI・事務員：読む
//  mcp/line/messages/draft    … 会話の AI・事務員：返事の下書きを書く（送らない）
// こちらから送る（docs/LINE.md 12 章。0054_line_outbox.sql）。2026-12-04 本人「面談のお願いを公式ラインから送れるように準備しておきたい」
// - 届いた文が無い家族にも、LINE でつながった保護者（kind user・linked）へ代表が自由な文を 1 通送れる。つながっていない家族には送らない（メールは増やさない）
// - 家族とつないだグループ LINE にも送れる（2027-01-02。docs/LINE.md 16 章、line-group.mjs）。保護者 1 人ずつのトークとは別の相手として並び、下書きも別（lineOutbox.contactId）。取り違えないように 1 つのトークの届け先は 1 つだけ
// - 会話の AI・事務員は下書きを置く・直すだけ。送るのは代表が画面で届け先と本文を見て押したときだけ
// - 下書きは家族ごとに何通でも（用件ごとに 1 通。0068_line_outbox_many.sql）。1 通を送っても消しても、ほかの用件の下書きは残る。2027-01-02 本人「下書きを一つしか持っておけない状態を改めた方がいい」
//  admin/line/outbox/send     … 代表：1 通を送る（その下書きの confirm が今と合うときだけ）
//  admin/line/outbox/drop     … 代表：1 通の下書きを消す（何も送らない）
//  mcp/line/outbox/draft      … 会話の AI・事務員：家族あての下書きを足す・1 通を直す（送らない）
import { fail, audit, newId, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';
import { lineReady, lineLabel } from './line-send.mjs';
import { lineRecipients } from './line-send.mjs';
import { groupInfo, groupLabel, GONE } from './line-group.mjs';
import { quotaView } from './line-quota.mjs';
import { webThreads, openInquiries } from './site-inquiry.mjs';
import { withReferrers } from './referral.mjs';
import { bookingViews, bookingBrief, bookedOn, bookedMessage, syncBookings, NOT_BOOKED } from './line-booked.mjs';

const TYPE_LABEL = { image: '［画像］', sticker: '［スタンプ］', video: '［動画］', audio: '［音声］', file: '［ファイル］', location: '［位置情報］' };

// line.mjs から：個別のトークに届いた文を残す（番号はここに来ない）
export async function storeMessage(c, contact, ev) {
  const m = ev.message || {};
  const text = m.type === 'text' ? String(m.text || '').slice(0, 5000) : TYPE_LABEL[m.type] || '［' + String(m.type || '不明') + '］';
  await c.db.prepare('insert or ignore into lineMessages (id, contactId, lineId, familyId, messageId, type, text, receivedAt) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('lm'), contact.id, contact.lineId, contact.status === 'linked' ? contact.familyId : '', String(m.id || ''), String(m.type || 'text'), text, iso(ev.timestamp || c.now)).run();
}

const LIST_SQL = `select m.*, l.displayName, l.status contactStatus, l.familyId contactFamilyId, l.staffId, t.name staffName, l.studentId, trim(coalesce(k.familyName, '') || ' ' || coalesce(k.givenName, '')) studentName, ${CONTRACTOR('f')} familyName from lineMessages m join lineContacts l on l.id = m.contactId left join families f on f.id = m.familyId left join staff t on t.id = l.staffId and l.staffId <> '' left join students k on k.id = l.studentId and l.studentId <> ''`;
const view = r => ({ id: r.id, contactId: r.contactId, from: r.displayName || '名前なし', family: r.familyId ? r.familyName || '' : '', who: r.studentId ? 'student' : r.familyId ? 'family' : r.staffId ? 'staff' : 'inquiry', ...(r.studentId ? { student: r.studentName } : {}), type: r.type, text: r.text, receivedAt: r.receivedAt, status: r.status,
  draft: r.draft, draftBy: r.draftBy, draftAt: r.draftAt, replyText: r.replyText, repliedAt: r.repliedAt, canReply: r.contactStatus !== 'left', version: r.version,
  confirm: sha256Hex(JSON.stringify([r.id, r.version, r.lineId])).slice(0, 24) });
export const messageConfirm = r => view(r).confirm;
async function listMessages(c, b) {
  const open = (await c.db.prepare(LIST_SQL + " where m.status in ('new', 'drafted') order by m.receivedAt, m.rowid").all()).results;
  const recent = b.recent === false ? [] : (await c.db.prepare(LIST_SQL + " where m.status in ('replied', 'done') order by m.receivedAt desc, m.rowid desc limit 20").all()).results;
  // 予約（line-booking.mjs）。会話の AI・事務員には bookings と、その下書きの booking に、いつ送るか・止まる理由を出す
  const books = await bookingViews(c), on = id => { const k = books.find(x => x.draftId === id); return k ? { booking: bookingBrief(k) } : {}; };
  return { open: open.map(m => ({ ...view(m), ...on(m.id) })), recent: recent.map(view), web: await openInquiries(c), quota: await quotaView(c), ...(await outbox(c, b, books, on)),
    ...(c.serviceWrite ? { bookings: books.map(k => ({ draftId: k.draftId, family: k.family, to: k.to, text: k.text, ...bookingBrief(k) })) } : {}) }; // web：ホームページのフォームから届いて、まだ済んでいない相談（site-inquiry.mjs）
}

// ---- 相手ごとのトーク（代表の画面 #line。docs/LINE.md 8 章。2026-12-04 本人「もっと使いやすい表示にならないかな。一般的なメッセージアプリみたいに」） ----
// 相手は家族（LINE でつながった保護者）か、まだ結びついていない方（体験・相談）。届いた文（in）と、こちらが送った文（out：返事・こちらから送った連絡・日程などの知らせ）を時刻の順に 1 本に並べる
// 家族とつないだグループ LINE も、別の相手として並ぶ（id はグループの行の ID）。会話は残していないので、出るのはこちらが送った文だけ
// 下書き（drafts。新しい順）は 1 通ずつ自分の送る道（send）を持つ：届いた文への返事 reply か、こちらから送る out。write は下書きを使わずに書くときの道。confirm はそれぞれのもの（古い画面・二度押しでは送れない）
// draft・send は、いちばん新しい下書きとその道（前の画面を開いたままの人のため）
const OWN_TYPES = new Set(['lineReply', 'lineMessage']); // 返事・こちらから送った文は、それぞれの台帳から出す（送信の控えからは出さない）
async function threads(c, fams, books) {
  const msgs = (await c.db.prepare(LIST_SQL + ' order by m.receivedAt desc, m.rowid desc limit 500').all()).results.reverse();
  const outs = (await c.db.prepare(`select o.familyId, o.contactId, o.sentText, o.sentAt, ${CONTRACTOR('f')} familyName from lineOutbox o left join families f on f.id = o.familyId where o.status = 'sent' order by o.sentAt desc limit 300`).all()).results;
  const by = new Map();
  const get = (id, init) => { let t = by.get(id); if (!t) by.set(id, t = { id, who: 'inquiry', name: '', students: [], to: '', items: [], waiting: new Map(), unread: 0, replies: new Map(), fam: null, bookings: [], ...init }); return t; };
  for (const f of fams) get(f.contactId || f.familyId, { who: f.contactId ? 'group' : 'family', familyId: f.familyId, ...(f.contactId ? { group: f.names[0] || '名前なし' } : {}), name: f.family, students: f.students, to: f.to, fam: f });
  const waiting = books.filter(k => k.status !== 'stopped'), booked = new Set(waiting.map(k => k.draftId)), covered = new Set(waiting.filter(k => k.kind === 'reply').flatMap(k => k.seen)), rowAt = new Map();
  for (const m of msgs) {
    const fid = m.studentId ? '' : m.familyId || (m.contactStatus === 'linked' ? m.contactFamilyId : '');
    const t = fid ? get(fid, { who: 'family', name: m.familyName || m.displayName || '名前なし' }) : get(m.contactId, { who: m.staffId ? 'staff' : m.studentId ? 'student' : 'inquiry', name: m.staffName || (m.studentId && m.studentName) || m.displayName || '名前なし' });
    const open = ['new', 'drafted'].includes(m.status); rowAt.set(m.id, t);
    t.items.push({ dir: 'in', text: m.text, at: m.receivedAt, from: m.displayName || '名前なし', ...(open ? { open: true } : {}) });
    if (m.replyText) t.items.push({ dir: 'out', text: m.replyText, at: m.repliedAt });
    if (open) { if (!covered.has(m.id)) t.unread++; t.waiting.set(m.contactId, m); if (m.draft) t.replies.set(m.contactId, m); } // 返事を予約した文は、もう待たせていない（数に入れない）
  }
  for (const o of outs) {
    const g = o.contactId ? by.get(o.contactId) : null; if (o.contactId && (!g || g.familyId !== o.familyId)) continue; // 外したグループ・別の家族につなぎ直したグループの前の連絡は出さない（送信履歴には残る）
    (g || get(o.familyId, { who: 'family', name: o.familyName || '' })).items.push({ dir: 'out', text: o.sentText, at: o.sentAt });
  }
  // 予約：下書きとは別に、トークの終わりに出す（つながりが外れて相手が一覧から消えても、予約は見えるように）
  for (const k of books) (rowAt.get(k.draftId) || (k.kind === 'reply' ? by.get(k.familyId) || get(k.contactId, { name: k.to }) : get(k.contactId || k.familyId, { who: k.contactId ? 'group' : 'family', familyId: k.familyId, ...(k.contactId ? { group: k.to } : {}), name: k.family }))).bookings.push(k);
  // 日程・請求・前日の知らせなど、Stepwise が保護者 1 人ずつの LINE に送ったものも同じ流れに出す
  const people = (await c.db.prepare("select id, lineId from lineContacts where kind = 'user'").all()).results;
  const effects = (await c.db.prepare("select payload, sentAt from effects where kind = 'line' and status = 'sent' order by id desc limit 300").all()).results;
  for (const e of effects) {
    let p; try { p = JSON.parse(e.payload); } catch { continue; }
    if (p.staffId || (p.notice && OWN_TYPES.has(p.notice.type))) continue; // 講師への知らせ（給与の額が入る）はトークに出さない
    const g = fams.find(f => f.contactId && f.familyId === p.familyId && (p.to || []).includes(f.ids[0]));
    if (g) { by.get(g.contactId).items.push({ dir: 'out', text: String(p.text || ''), at: e.sentAt }); continue; }
    const who = people.filter(x => (p.to || []).includes(x.lineId)); if (!who.length) continue;
    const t = by.get(p.familyId) || by.get(who[0].id); if (!t) continue;
    t.items.push({ dir: 'out', text: String(p.text || ''), at: e.sentAt });
  }
  const list = [...by.values()].map(({ waiting, replies, fam, ...t }) => {
    t.items.sort((x, y) => x.at < y.at ? -1 : x.at > y.at ? 1 : 0);
    const wait = [...waiting.values()], target = wait.filter(m => m.contactStatus !== 'left').at(-1);
    // 返事の下書きは人ごとに 1 つ。送る道は、その人のいちばん新しい文への返事（前の文もまとめて済む）
    const toReply = m => ({ kind: 'reply', id: m.id, to: m.displayName || '名前なし', confirm: view(m).confirm });
    const drafts = [
      ...[...replies.values()].filter(m => m.contactStatus !== 'left' && !booked.has(m.id)).map(m => ({ id: m.id, kind: 'reply', subject: '', text: m.draft, by: m.draftBy, at: m.draftAt, send: toReply(waiting.get(m.contactId)) })),
      ...(fam ? fam.drafts : []).filter(d => !booked.has(d.id)).map(d => ({ id: d.id, kind: 'out', subject: d.subject, text: d.draft, by: d.draftBy, at: d.draftAt, send: { kind: 'out', id: d.id, to: fam.to, contactId: fam.contactId, confirm: d.confirm } })),
    ].sort((x, y) => x.at < y.at ? 1 : x.at > y.at ? -1 : 0);
    // 下書きを使わずに書く文：届いた文が済んでいなければ、その返事。返事の下書きがもう置いてあるなら、返事はそちらで、ここは別の連絡（結びついていない方には送れないので無し）
    const write = target && !covered.has(target.id) && !drafts.some(d => d.kind === 'reply' && d.send.id === target.id) ? toReply(target) : fam ? { kind: 'out', to: fam.to, contactId: fam.contactId, confirm: fam.fresh } : null;
    return { ...t, lastAt: t.items.length ? t.items.at(-1).at : '', done: wait.map(m => m.id), blocked: wait.length > 0 && !target,
      drafts, write, draft: drafts[0] || null, send: drafts[0] ? drafts[0].send : write };
  });
  list.push(...await webThreads(c)); // ホームページのフォームから届いた相談も同じ並びに（返す欄は無い。連絡先へ返して「済み」）
  // 並び：まだ済んでいない連絡のある相手、下書きのある相手、あとは新しいやり取りの順。やり取りの無い家族は名前の順で下に
  const rank = t => t.unread ? 0 : t.draft || (t.bookings || []).length ? 1 : t.lastAt ? 2 : 3;
  // 紹介のリンク・印から来た方には紹介元（ref）を付ける（referral.mjs）
  return (await withReferrers(c, list)).sort((x, y) => rank(x) - rank(y) || (x.lastAt < y.lastAt ? 1 : x.lastAt > y.lastAt ? -1 : 0) || x.name.localeCompare(y.name, 'ja'));
}

// ---- こちらから送る ----
// 送れる届け先。LINE でつながった保護者（kind user。家族ごとに 1 つ、contactId は ''）と、家族とつないだグループ（1 つずつ、contactId はその行）。置いてある下書き（drafts。新しい順）を付ける。
// confirm は下書き 1 通ずつ：届け先とその下書きの版から作る（ほかの下書きを直しても・送っても変わらない）。下書きを使わずに書く文の confirm（fresh）は、届け先と前に送った数から作る
async function outboxFamilies(c, familyId = '') {
  if (!lineReady(c.env || {})) return [];
  const rows = (await c.db.prepare(`select l.id, l.kind, l.familyId, l.lineId, l.displayName, ${CONTRACTOR('f')} familyName, f.testOnly from lineContacts l join families f on f.id = l.familyId where l.status = 'linked'${familyId ? ' and l.familyId = ?' : ''} order by familyName, l.kind desc, l.linkedAt`).bind(...(familyId ? [familyId] : [])).all()).results;
  if (!rows.length) return [];
  const drafts = (await c.db.prepare("select * from lineOutbox where status = 'draft' order by draftAt desc, rowid desc").all()).results;
  const sent = (await c.db.prepare("select familyId, contactId, count(*) n, max(sentAt) at from lineOutbox where status = 'sent' group by familyId, contactId").all()).results;
  const kids = (await c.db.prepare("select familyId, familyName, givenName from students where status <> 'left' order by createdAt").all()).results;
  const by = [];
  for (const r of rows) { const contactId = r.kind === 'group' ? r.id : ''; let f = by.find(x => x.familyId === r.familyId && x.contactId === contactId); if (!f) by.push(f = { familyId: r.familyId, contactId, family: r.familyName || '', testOnly: !!r.testOnly, list: [] }); f.list.push(r); }
  return by.map(f => { const ids = f.list.map(x => x.lineId), s = sent.find(x => x.familyId === f.familyId && x.contactId === f.contactId) || { n: 0, at: '' }, sign = (...v) => sha256Hex(JSON.stringify(['outbox', f.familyId, ids, ...v])).slice(0, 24);
    return { familyId: f.familyId, contactId: f.contactId, family: f.family, students: kids.filter(k => k.familyId === f.familyId).map(k => [k.familyName, k.givenName].filter(Boolean).join(' ')), testOnly: f.testOnly, to: f.contactId ? groupLabel(f.list[0].displayName) : lineLabel(f.list), lastSentAt: s.at || '',
      drafts: drafts.filter(x => x.familyId === f.familyId && x.contactId === f.contactId).map(d => ({ id: d.id, subject: d.subject, draft: d.draft, draftBy: d.draftBy, draftAt: d.draftAt, version: d.version, confirm: sign(d.id, d.version) })),
      fresh: sign('', Number(s.n), s.at || ''), ids, names: f.list.map(x => x.displayName || '') }; });
}
const outView = ({ ids, names, ...f }) => f;
async function outbox(c, b, books, on) {
  const all = await outboxFamilies(c);
  if (c.serviceWrite) return { outbox: all.flatMap(({ drafts, fresh, ids, names, ...f }) => drafts.map(({ confirm, version, ...d }) => ({ ...f, ...d, ...on(d.id) }))) }; // 会話の AI・事務員には、置いてある下書きだけ（1 通 1 件）
  const sent = b.recent === false ? [] : (await c.db.prepare(`select o.id, o.familyId, o.sentText, o.sentTo, o.sentAt, ${CONTRACTOR('f')} familyName from lineOutbox o left join families f on f.id = o.familyId where o.status = 'sent' order by o.sentAt desc limit 5`).all()).results;
  return { families: all.filter(f => !f.contactId).map(outView), sent: sent.map(r => ({ id: r.id, family: r.familyName || '', to: r.sentTo, text: r.sentText, sentAt: r.sentAt })), threads: await threads(c, all, books) };
}
const NO_LINE = 'この家族は公式 LINE（保護者 1 人ずつ）につながっていません（LINE なし。何も送っていません）';
const NO_GROUP = 'そのグループ LINE は、この家族とつながっていません（何も送っていません）';
export async function outboxFamily(c, familyId, contactId = '') {
  const fam = await c.db.prepare('select id from families where id = ?').bind(String(familyId || '')).first();
  if (!fam) fail('notFound', '家族が見つかりません', 404);
  const f = (await outboxFamilies(c, fam.id)).find(x => x.contactId === String(contactId || ''));
  if (!f) fail('noLine', contactId ? NO_GROUP : NO_LINE, 409);
  return f;
}
// ホームの「LINE の連絡」の数
// 送る予約の入った下書きと、その返事で済む文は数えない（代表がすることは無い）。予約のあとに届いた文は数える
// こちらから送る下書き（つながっている家族のもの）も数える。代表が見て送るか消すまで残る
export async function lineInboxWaiting(c) {
  const drafts = lineReady(c.env || {}) ? Number((await c.db.prepare(`select count(*) n from lineOutbox o where o.status = 'draft' and ${NOT_BOOKED('o')} and exists (select 1 from lineContacts l where l.familyId = o.familyId and l.status = 'linked' and ((o.contactId = '' and l.kind = 'user') or l.id = o.contactId))`).first()).n || 0) : 0;
  return await lineUnread(c) + drafts;
}
// 届いて、まだ済んでいない文の数（下書きは入れない）。メニューの「LINE」の赤い丸に出す。相手の一覧の赤い数と同じ数え方
export async function lineUnread(c) {
  return Number((await c.db.prepare("select count(*) n from lineMessages where status in ('new', 'drafted') and not exists (select 1 from lineBookings k, json_each(k.seen) j where k.status in ('waiting', 'sending') and k.kind = 'reply' and j.value = lineMessages.id)").first()).n || 0);
}
// 送った文と同じ文の下書きが別の置き場に残っていたら消す（2026-12-05 本人「送信したら下書きは自動で消されるようにするといいと思います」。下書きの文を返事として送ったあと、同じ文の下書きが残って欄にまた出た）
// 文の違う下書きは別の用件なので残す（2027-01-02 から。前は、その家族に残っている下書きを全部消していた）。texts は送った文と、そのもとの下書き
export const same = v => String(v || '').replace(/\s+/g, '');
// 消すのは同じ届け先の下書きだけ（グループに送っても、保護者 1 人ずつあての同じ文の下書きは残す。逆も同じ）。group はグループあての行
async function dropSame(c, { familyId = '', contactId = '', group = '', texts }) {
  const hit = new Set(texts.map(same).filter(Boolean)), is = r => hit.has(same(r.draft)); let n = 0;
  const run = async (sql, r) => { n += Number((await c.db.prepare(sql).bind(r.id, r.version).run()).meta?.changes || 0); };
  if (familyId) for (const r of (await c.db.prepare("select id, draft, version from lineOutbox where familyId = ? and contactId = ? and status = 'draft'").bind(familyId, group).all()).results.filter(is)) await run("update lineOutbox set status = 'dropped', version = version + 1 where id = ? and version = ? and status = 'draft'", r);
  if (group) return n;
  const mine = (await c.db.prepare(`select id, draft, version from lineMessages where status = 'drafted' and (contactId = ?${familyId ? " or contactId in (select id from lineContacts where familyId = ? and kind = 'user' and status = 'linked')" : ''})`).bind(contactId, ...(familyId ? [familyId] : [])).all()).results;
  for (const r of mine.filter(is)) await run("update lineMessages set status = 'new', draft = '', draftBy = '', draftAt = '', version = version + 1 where id = ? and version = ? and status = 'drafted'", r);
  return n;
}
export async function getMessage(c, id) { const r = await c.db.prepare(LIST_SQL + ' where m.id = ?').bind(String(id || '')).first(); if (!r) fail('notFound', '届いた文が見つかりません', 404); return r; }

const STALE = 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）';
// 返事を 1 通送る（代表が画面で押したとき・予約の時刻になったとき。line-booking.mjs）。also は、この返事で一緒に済みにする、あとから届いた文
export async function sendReply(c, r, text, by, also = []) {
  const now = iso(c.now);
  const u = await c.db.prepare("update lineMessages set status = 'replied', replyText = ?, repliedAt = ?, repliedBy = ?, version = version + 1 where id = ? and version = ? and status in ('new', 'drafted')").bind(text, now, by, r.id, r.version).run();
  if (!u.meta || !u.meta.changes) fail('stale', 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）', 409);
  const item = { kind: 'line', to: [r.lineId], names: [r.displayName || ''], familyId: r.familyId, text, notice: { type: 'lineReply', targets: [{ id: r.id }] }, audience: 'line', held: !(await isLive(c)) };
  const queued = await recordEffects(c.db, [item], c.now);
  if (!queued.length) { await c.db.prepare("update lineMessages set status = ?, replyText = '', repliedAt = '', repliedBy = '', version = version + 1 where id = ?").bind(r.status, r.id).run(); fail('notLive', '切り替え前のため送りません（何も送っていません）', 409); }
  c.queued = (c.queued || []).concat(queued);
  // 同じ人からのまだ済んでいない前の文も、この返事で済みにする（まとめて返すことが多い）
  await c.db.prepare("update lineMessages set status = 'replied', repliedAt = ?, repliedBy = ?, version = version + 1 where contactId = ? and status in ('new', 'drafted') and receivedAt <= ?").bind(now, by, r.contactId, r.receivedAt).run();
  for (const id of also) await c.db.prepare("update lineMessages set status = 'replied', repliedAt = ?, repliedBy = ?, version = version + 1 where id = ? and contactId = ? and status = 'new'").bind(now, by, id, r.contactId).run();
  await c.db.prepare('update lineMessages set effectId = ? where id = ?').bind(queued[0].id, r.id).run();
  const droppedDrafts = await dropSame(c, { familyId: r.familyId || (r.contactStatus === 'linked' ? r.contactFamilyId : ''), contactId: r.contactId, texts: [text, r.draft] });
  await audit(c, 'lineReply', r.contactId, { message: r.id, droppedDrafts });
  const unbooked = await syncBookings(c);
  return { sent: true, to: r.displayName || '', effectId: queued[0].id, droppedDrafts, unbooked };
}
// こちらから 1 通送る（同じく、画面と予約で共用）。d は下書き（無ければ、confirm から行を作って送る）
export async function sendOut(c, f, { d, confirm = '', text, members, by }) {
  // グループ：今の名前と人数を確かめてから。代表が確認で見た人数（members。admin/line/group の値）から変わっていれば送らない
  let to = f.to, names = f.names, group = {};
  if (f.contactId) {
    const g = await groupInfo(c.env, f.ids[0]), v = await quotaView(c);
    if (g.gone) fail('groupGone', GONE, 409);
    if (members === undefined || (members === null ? null : Number(members)) !== g.members) fail('stale', 'グループの人数が変わりました。画面を読み直してください（何も送っていません）', 409);
    if (v && v.known && v.limit && (g.members || 1) > v.left) fail('quota', `今月の LINE の残りは ${v.left} 通で、このグループに送る ${g.members || 1} 通に足りません（何も送っていません）`, 409);
    names = [g.name || names[0]]; to = groupLabel(names[0], g.members); group = { group: true, ...(g.members ? { members: g.members } : {}) };
  }
  // 下書きを使わない文は、行の ID を confirm から作る（同じ画面から同時に二度押しても、行は 1 つ＝ 1 通）
  const now = iso(c.now), row = { id: d ? d.id : 'lo_' + confirm };
  const u = d ? await c.db.prepare("update lineOutbox set status = 'sent', sentText = ?, sentTo = ?, sentAt = ?, sentBy = ?, version = version + 1 where id = ? and version = ? and status = 'draft'").bind(text, to, now, by, d.id, d.version).run()
    : await c.db.prepare("insert or ignore into lineOutbox (id, familyId, contactId, status, sentText, sentTo, sentAt, sentBy, version, createdAt) values (?, ?, ?, 'sent', ?, ?, ?, ?, 1, ?)").bind(row.id, f.familyId, f.contactId, text, to, now, by, now).run();
  if (!u.meta || !u.meta.changes) fail('stale', STALE, 409);
  const item = { kind: 'line', to: f.ids, names, ...group, familyId: f.familyId, text, notice: { type: 'lineMessage', targets: [{ id: row.id }] }, audience: 'line', held: !(await isLive(c)) };
  const queued = await recordEffects(c.db, [item], c.now);
  if (!queued.length) {
    if (!d) await c.db.prepare('delete from lineOutbox where id = ?').bind(row.id).run();
    else await c.db.prepare("update lineOutbox set status = 'draft', sentText = '', sentTo = '', sentAt = '', sentBy = '', version = version + 1 where id = ?").bind(row.id).run();
    fail('notLive', '切り替え前のため送りません（何も送っていません）', 409);
  }
  c.queued = (c.queued || []).concat(queued);
  await c.db.prepare('update lineOutbox set effectId = ? where id = ?').bind(queued[0].id, row.id).run();
  const droppedDrafts = await dropSame(c, { familyId: f.familyId, group: f.contactId, texts: [text, d ? d.draft : ''] });
  // 届け先の人からのまだ済んでいない文も、この連絡で済みにする（返事を送ったときと同じ）。別の返事の下書きが置いてある人の文は、その返事がまだなので残す
  await c.db.prepare(`update lineMessages set status = 'done', repliedAt = ?, repliedBy = ?, version = version + 1 where status = 'new' and lineId in (${f.ids.map(() => '?').join(',')}) and contactId not in (select contactId from lineMessages where status = 'drafted')`).bind(now, by, ...f.ids).run();
  await audit(c, 'lineMessage', f.familyId, { outbox: row.id, ...(f.contactId ? { group: f.contactId } : {}) });
  const unbooked = await syncBookings(c);
  return { sent: true, to, family: f.family, effectId: queued[0].id, droppedDrafts, unbooked };
}

export const lineInboxRoutes = {
  'admin/line/messages': async (c, b) => { await requireStaff(c, b, 'manager'); return listMessages(c, b); },
  'admin/line/messages/reply': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await getMessage(c, b.id), text = String(b.text || '').trim();
    if (!text) fail('needText', '返事の文を書いてください');
    if (text.length > 2000) fail('tooLong', '返事は 2000 字までにしてください');
    if (String(b.confirm || '') !== view(r).confirm) fail('stale', 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）', 409);
    if (r.contactStatus === 'left') fail('left', 'この方は公式アカウントをブロックしています（送れません）', 409);
    if (!['new', 'drafted'].includes(r.status)) fail('already', 'もう返事をしたか、済みにした文です', 409);
    return sendReply(c, r, text, 'staff:' + c.actor.id);
  },
  'admin/line/messages/done': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await getMessage(c, b.id);
    const u = await c.db.prepare("update lineMessages set status = 'done', repliedAt = ?, repliedBy = ?, version = version + 1 where contactId = ? and status in ('new', 'drafted') and receivedAt <= ?").bind(iso(c.now), 'staff:' + c.actor.id, r.contactId, r.receivedAt).run();
    if (!u.meta || !u.meta.changes) fail('already', 'もう済んでいます', 409);
    return { done: Number(u.meta.changes), unbooked: await syncBookings(c) };
  },
  'mcp/line/messages/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listMessages(c, b); },
  'mcp/line/messages/draft': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await getMessage(c, b.id), draft = String(b.draft || '').trim();
    if (!draft) fail('needDraft', '下書きの文を書いてください');
    if (draft.length > 2000) fail('tooLong', '下書きは 2000 字までにしてください');
    if (!['new', 'drafted'].includes(r.status)) fail('already', 'もう返事をしたか、済みにした文です（下書きは要りません）', 409);
    const u = await c.db.prepare(`update lineMessages set status = 'drafted', draft = ?, draftBy = ?, draftAt = ?, version = version + 1 where id = ? and status in ('new', 'drafted') and ${NOT_BOOKED('lineMessages')}`).bind(draft, c.clerk ? 'clerk' : 'ai', iso(c.now), r.id).run();
    if (!u.meta || !u.meta.changes) { const k = await bookedOn(c.db, r.id); fail(k ? 'booked' : 'stale', k ? bookedMessage(k) : 'ほかの操作で変わりました。読み直してください（何も変えていません）', 409); } // 予約した文は差し替えない
    return { id: r.id, status: 'drafted', note: '下書きを置きました。送るのは代表が Stepwise の画面（ホームの「LINE の連絡」）で決めます' };
  },
  // 代表：こちらから送る。届け先（LINE でつながった保護者 1 人ずつか、contactId のグループ）と本文を画面で見て押したときだけ
  'admin/line/outbox/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const f = await outboxFamily(c, b.familyId, b.contactId), text = String(b.text || '').trim();
    if (!text) fail('needText', '送る文を書いてください');
    if (text.length > 2000) fail('tooLong', '文は 2000 字までにしてください');
    // どの下書きを送るかは confirm で決まる（id が付いていれば、それとも合うこと）。下書きを使わない文は fresh
    const confirm = String(b.confirm || ''), d = f.drafts.find(x => x.confirm === confirm) || null, fresh = !d && confirm === f.fresh;
    if ((!d && !fresh) || (b.id && (!d || d.id !== String(b.id)))) fail('stale', STALE, 409);
    return sendOut(c, f, { d, confirm, text, members: b.members, by: 'staff:' + c.actor.id });
  },
  'admin/line/outbox/drop': async (c, b) => {
    await requireStaff(c, b, 'manager');
    // id が無いのは前の画面。下書きが 1 通のときだけ、その 1 通のこととする（どれか分からないまま消さない）
    const rows = (await c.db.prepare("select id, contactId, version from lineOutbox where familyId = ? and status = 'draft'").bind(String(b.familyId || '')).all()).results;
    if (!b.id && rows.length > 1) fail('stale', '下書きがいくつかあります。画面を読み直してください（何も消していません）', 409);
    const r = b.id ? rows.find(x => x.id === String(b.id)) : rows[0];
    if (!r) fail('already', '下書きはもうありません', 409);
    // 見ていた文と違う文になっていたら消さない（confirm は一覧のもの）
    if (b.confirm && !(await outboxFamily(c, b.familyId, r.contactId)).drafts.some(d => d.id === r.id && d.confirm === String(b.confirm))) fail('stale', 'ほかの操作で変わりました。画面を読み直してください（何も消していません）', 409);
    const u = await c.db.prepare("update lineOutbox set status = 'dropped', version = version + 1 where id = ? and version = ? and status = 'draft'").bind(r.id, r.version).run();
    if (!u.meta || !u.meta.changes) fail('stale', 'ほかの操作で変わりました。画面を読み直してください（何も消していません）', 409);
    await syncBookings(c);
    return { dropped: true };
  },
  // 会話の AI・事務員：家族（か生徒）を指定して下書きを置く。保護者には何も届かない。
  // 届け先は to（guardians：保護者 1 人ずつ。省いたときもこれ / group：家族とつないだグループ。いくつもあれば contactId で選ぶ）。グループは家族みんなが読むので、はっきり指定したときだけ
  // id が無ければ新しく足す（同じ家族のほかの下書きはそのまま。others で返す）。id があれば、その 1 通だけを直す。まったく同じ文がもうあれば足さない（同じ呼び出しの繰り返し）
  'mcp/line/outbox/draft': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const id = String(b.id || ''), old = id ? await c.db.prepare('select * from lineOutbox where id = ?').bind(id).first() : null;
    if (id && !old) fail('notFound', 'その下書きが見つかりません（何も変えていません）', 404);
    if (old && old.status !== 'draft') fail('already', `その下書きはもう${old.status === 'sent' ? '送られています' : '消されています'}（何も変えていません）`, 409);
    let familyId = String(b.familyId || '');
    if (!familyId && b.studentId) { const s = await c.db.prepare('select familyId from students where id = ?').bind(String(b.studentId)).first(); if (!s) fail('notFound', '生徒が見つかりません', 404); familyId = s.familyId; }
    if (old && familyId && familyId !== old.familyId) fail('otherFamily', 'その下書きは別の家族のものです（何も変えていません）', 409);
    if (old) familyId = old.familyId;
    const draft = String(b.draft || '').trim(), subject = b.subject === undefined ? (old ? old.subject : '') : String(b.subject || '').trim();
    if (!draft) fail('needDraft', '下書きの文を書いてください');
    if (subject.length > 40) fail('tooLong', '用件の名前は 40 字までにしてください');
    if (draft.length > 2000) fail('tooLong', '下書きは 2000 字までにしてください');
    const toGroup = old ? !!old.contactId : b.to === 'group';
    if (b.to !== undefined && !['guardians', 'group'].includes(b.to)) fail('badTo', '届け先は guardians（保護者 1 人ずつ）か group（グループ LINE）です');
    if (old && b.to !== undefined && (b.to === 'group') !== toGroup) fail('otherTo', 'その下書きの届け先は変えられません。新しく置いてください（何も変えていません）', 409);
    let contactId = old ? old.contactId : '';
    if (!old) {
      const groups = (await outboxFamilies(c, familyId)).filter(x => x.familyId === familyId && x.contactId);
      if (toGroup) {
        if (!groups.length) fail('noGroup', 'この家族とつながったグループ LINE がありません（下書きも置いていません）。代表が契約者の画面の「LINE」でつなぎます', 409);
        const pick = b.contactId ? groups.find(x => x.contactId === String(b.contactId)) : groups.length === 1 ? groups[0] : null;
        if (!pick) fail('whichGroup', 'どのグループか選んでください（contactId）：' + groups.map(x => `${x.to} ${x.contactId}`).join('、'), 409);
        contactId = pick.contactId;
      } else if (groups.length && !(await lineRecipients(c, familyId)).length) fail('noLine', `この家族でつながっているのは ${groups.map(x => x.to).join('、')} だけです。グループあてなら to を group にしてください（何も置いていません）`, 409);
    }
    const f = await outboxFamily(c, familyId, contactId);
    if (c.serviceWrite && String(c.env.V2_SERVICE_WRITE_SCOPE || '') !== 'all' && !f.testOnly && !/^【テスト】/.test(f.family)) fail('outOfScope', 'いまはテスト用の家族だけに下書きを置けます（V2_SERVICE_WRITE_SCOPE）', 403);
    const now = iso(c.now), by = c.clerk ? 'clerk' : 'ai';
    const twin = old ? null : f.drafts.find(d => same(d.draft) === same(draft)), rowId = old ? old.id : twin ? twin.id : newId('lo');
    if (old) {
      const u = await c.db.prepare(`update lineOutbox set draft = ?, subject = ?, draftBy = ?, draftAt = ?, version = version + 1 where id = ? and version = ? and status = 'draft' and ${NOT_BOOKED('lineOutbox')}`).bind(draft, subject, by, now, old.id, old.version).run(), k = await bookedOn(c.db, old.id);
      if (k) fail('booked', bookedMessage(k), 409);
      if (!u.meta || !u.meta.changes) fail('stale', 'ほかの操作で変わりました。読み直してください（何も変えていません）', 409);
    } else if (!twin) await c.db.prepare("insert into lineOutbox (id, familyId, contactId, status, draft, subject, draftBy, draftAt, version, createdAt) values (?, ?, ?, 'draft', ?, ?, ?, ?, 1, ?)").bind(rowId, f.familyId, f.contactId, draft, subject, by, now, now).run();
    // key は Kura の「連絡」とつなぐ鍵（open-items.mjs と同じ）。replaced は前の形の名残（足すときは何も置き換えない）
    return { id: rowId, key: 'draft:' + rowId, familyId: f.familyId, contactId: f.contactId, family: f.family, students: f.students, to: f.to, state: 'draft', subject: twin ? twin.subject : subject, added: !old && !twin, replaced: !!old, ...(old ? { before: old.draft } : {}),
      others: f.drafts.filter(d => d.id !== rowId).map(d => ({ id: d.id, subject: d.subject, draft: d.draft, draftAt: d.draftAt })),
      note: (old ? '下書きを直しました。' : twin ? '同じ文の下書きがもうあるので、足していません。' : '下書きを置きました。') + '保護者には何も届いていません。送るのは代表が Stepwise の画面（ホームの「LINE の連絡」→ その家族（グループあてはグループ）のトーク）で届け先と本文を見て「送る」を押したときだけです' };
  },
};
