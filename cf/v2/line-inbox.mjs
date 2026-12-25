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
// - 届いた文が無い家族にも、LINE でつながった保護者（kind user・linked）へ代表が自由な文を 1 通送れる。グループには送らない。つながっていない家族には送らない（メールは増やさない）
// - 会話の AI・事務員は家族ごとに下書きを 1 つ置くだけ。送るのは代表が画面で届け先と本文を見て押したときだけ
//  admin/line/outbox/send     … 代表：送る（届け先と下書きの confirm が今と合うときだけ）
//  admin/line/outbox/drop     … 代表：下書きを消す（何も送らない）
//  mcp/line/outbox/draft      … 会話の AI・事務員：家族あての下書きを置く（送らない）
import { fail, audit, newId, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';
import { lineReady, lineLabel } from './line-send.mjs';
import { quotaView } from './line-quota.mjs';
import { webThreads, openInquiries } from './site-inquiry.mjs';
import { withReferrers } from './referral.mjs';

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
async function listMessages(c, b) {
  const open = (await c.db.prepare(LIST_SQL + " where m.status in ('new', 'drafted') order by m.receivedAt, m.rowid").all()).results;
  const recent = b.recent === false ? [] : (await c.db.prepare(LIST_SQL + " where m.status in ('replied', 'done') order by m.receivedAt desc, m.rowid desc limit 20").all()).results;
  return { open: open.map(view), recent: recent.map(view), web: await openInquiries(c), quota: await quotaView(c), ...(await outbox(c, b)) }; // web：ホームページのフォームから届いて、まだ済んでいない相談（site-inquiry.mjs）
}

// ---- 相手ごとのトーク（代表の画面 #line。docs/LINE.md 8 章。2026-12-04 本人「もっと使いやすい表示にならないかな。一般的なメッセージアプリみたいに」） ----
// 相手は家族（LINE でつながった保護者）か、まだ結びついていない方（体験・相談）。届いた文（in）と、こちらが送った文（out：返事・こちらから送った連絡・日程などの知らせ）を時刻の順に 1 本に並べる
// グループ LINE に送ったものは出さない（グループの会話は残していないので、流れにならない）
// send は、この相手に今送れる道（届いた文への返事 reply か、こちらから送る out）。confirm はそれぞれの道のもの（古い画面・二度押しでは送れない）
const OWN_TYPES = new Set(['lineReply', 'lineMessage']); // 返事・こちらから送った文は、それぞれの台帳から出す（送信の控えからは出さない）
async function threads(c, fams) {
  const msgs = (await c.db.prepare(LIST_SQL + ' order by m.receivedAt desc, m.rowid desc limit 500').all()).results.reverse();
  const outs = (await c.db.prepare(`select o.familyId, o.sentText, o.sentAt, ${CONTRACTOR('f')} familyName from lineOutbox o left join families f on f.id = o.familyId where o.status = 'sent' order by o.sentAt desc limit 300`).all()).results;
  const by = new Map();
  const get = (id, init) => { let t = by.get(id); if (!t) by.set(id, t = { id, who: 'inquiry', name: '', students: [], to: '', items: [], waiting: new Map(), unread: 0, replyDraft: null, fam: null, ...init }); return t; };
  for (const f of fams) get(f.familyId, { who: 'family', name: f.family, students: f.students, to: f.to, fam: f });
  for (const m of msgs) {
    const fid = m.studentId ? '' : m.familyId || (m.contactStatus === 'linked' ? m.contactFamilyId : '');
    const t = fid ? get(fid, { who: 'family', name: m.familyName || m.displayName || '名前なし' }) : get(m.contactId, { who: m.staffId ? 'staff' : m.studentId ? 'student' : 'inquiry', name: m.staffName || (m.studentId && m.studentName) || m.displayName || '名前なし' });
    const open = ['new', 'drafted'].includes(m.status);
    t.items.push({ dir: 'in', text: m.text, at: m.receivedAt, from: m.displayName || '名前なし', ...(open ? { open: true } : {}) });
    if (m.replyText) t.items.push({ dir: 'out', text: m.replyText, at: m.repliedAt });
    if (open) { t.unread++; t.waiting.set(m.contactId, m); if (m.draft) t.replyDraft = m; }
  }
  for (const o of outs) get(o.familyId, { who: 'family', name: o.familyName || '' }).items.push({ dir: 'out', text: o.sentText, at: o.sentAt });
  // 日程・請求・前日の知らせなど、Stepwise が保護者 1 人ずつの LINE に送ったものも同じ流れに出す
  const people = (await c.db.prepare("select id, lineId from lineContacts where kind = 'user'").all()).results;
  const effects = (await c.db.prepare("select payload, sentAt from effects where kind = 'line' and status = 'sent' order by id desc limit 300").all()).results;
  for (const e of effects) {
    let p; try { p = JSON.parse(e.payload); } catch { continue; }
    if (p.staffId || (p.notice && OWN_TYPES.has(p.notice.type))) continue; // 講師への知らせ（給与の額が入る）はトークに出さない
    const who = people.filter(x => (p.to || []).includes(x.lineId)); if (!who.length) continue;
    const t = by.get(p.familyId) || by.get(who[0].id); if (!t) continue;
    t.items.push({ dir: 'out', text: String(p.text || ''), at: e.sentAt });
  }
  const list = [...by.values()].map(({ waiting, replyDraft, fam, ...t }) => {
    t.items.sort((x, y) => x.at < y.at ? -1 : x.at > y.at ? 1 : 0);
    const wait = [...waiting.values()], target = wait.filter(m => m.contactStatus !== 'left').at(-1);
    // 下書きは 1 つだけ欄に出す。返事の下書きと、こちらから送る下書きの両方があれば新しい方（古い方は、新しい方を送るか消したあとに出る）。
    // 送る道は欄に出した下書きに合わせる（こちらから送る下書きなら out。届いた連絡が済んでいなくても同じ）。前は、届いた連絡が済んでいない間こちらから送る下書きを隠していて、置いた下書きが欄に出なかった（2026-12-05）
    const rd = target && replyDraft ? { kind: 'reply', text: replyDraft.draft, by: replyDraft.draftBy, at: replyDraft.draftAt } : null;
    const od = fam && fam.draft ? { kind: 'out', text: fam.draft, by: fam.draftBy, at: fam.draftAt } : null;
    const draft = rd && od ? (od.at > rd.at ? od : rd) : rd || od;
    return { ...t, lastAt: t.items.length ? t.items.at(-1).at : '', done: wait.map(m => m.id), blocked: wait.length > 0 && !target,
      send: target && !(draft && draft.kind === 'out') ? { kind: 'reply', id: target.id, to: target.displayName || '名前なし', confirm: view(target).confirm } : fam ? { kind: 'out', to: fam.to, confirm: fam.confirm } : null,
      draft };
  });
  list.push(...await webThreads(c)); // ホームページのフォームから届いた相談も同じ並びに（返す欄は無い。連絡先へ返して「済み」）
  // 並び：まだ済んでいない連絡のある相手、下書きのある相手、あとは新しいやり取りの順。やり取りの無い家族は名前の順で下に
  const rank = t => t.unread ? 0 : t.draft ? 1 : t.lastAt ? 2 : 3;
  // 紹介のリンク・印から来た方には紹介元（ref）を付ける（referral.mjs）
  return (await withReferrers(c, list)).sort((x, y) => rank(x) - rank(y) || (x.lastAt < y.lastAt ? 1 : x.lastAt > y.lastAt ? -1 : 0) || x.name.localeCompare(y.name, 'ja'));
}

// ---- こちらから送る ----
// LINE でつながった保護者（kind user）がいる家族。下書きがあれば付ける。confirm は届け先・下書きの版・前に送った数から作る（どれかが変われば古い画面からは送れない）
async function outboxFamilies(c, familyId = '') {
  if (!lineReady(c.env || {})) return [];
  const rows = (await c.db.prepare(`select l.familyId, l.lineId, l.displayName, ${CONTRACTOR('f')} familyName, f.testOnly from lineContacts l join families f on f.id = l.familyId where l.kind = 'user' and l.status = 'linked'${familyId ? ' and l.familyId = ?' : ''} order by familyName, l.linkedAt`).bind(...(familyId ? [familyId] : [])).all()).results;
  if (!rows.length) return [];
  const drafts = (await c.db.prepare("select * from lineOutbox where status = 'draft'").all()).results;
  const sent = (await c.db.prepare("select familyId, count(*) n, max(sentAt) at from lineOutbox where status = 'sent' group by familyId").all()).results;
  const kids = (await c.db.prepare("select familyId, familyName, givenName from students where status <> 'left' order by createdAt").all()).results;
  const by = [];
  for (const r of rows) { let f = by.find(x => x.familyId === r.familyId); if (!f) by.push(f = { familyId: r.familyId, family: r.familyName || '', testOnly: !!r.testOnly, list: [] }); f.list.push(r); }
  return by.map(f => { const d = drafts.find(x => x.familyId === f.familyId) || null, s = sent.find(x => x.familyId === f.familyId) || { n: 0, at: '' };
    return { familyId: f.familyId, family: f.family, students: kids.filter(k => k.familyId === f.familyId).map(k => [k.familyName, k.givenName].filter(Boolean).join(' ')), testOnly: f.testOnly, to: lineLabel(f.list),
      draft: d ? d.draft : '', draftBy: d ? d.draftBy : '', draftAt: d ? d.draftAt : '', lastSentAt: s.at || '',
      ids: f.list.map(x => x.lineId), names: f.list.map(x => x.displayName || ''), row: d,
      confirm: sha256Hex(JSON.stringify(['outbox', f.familyId, f.list.map(x => x.lineId), d ? d.id : '', d ? d.version : 0, Number(s.n), s.at || ''])).slice(0, 24) }; });
}
const outView = ({ ids, names, row, ...f }) => f;
async function outbox(c, b) {
  const all = await outboxFamilies(c);
  if (c.serviceWrite) return { outbox: all.filter(f => f.draft).map(({ confirm, ...f }) => outView(f)) }; // 会話の AI・事務員には、置いてある下書きだけ
  const sent = b.recent === false ? [] : (await c.db.prepare(`select o.id, o.familyId, o.sentText, o.sentTo, o.sentAt, ${CONTRACTOR('f')} familyName from lineOutbox o left join families f on f.id = o.familyId where o.status = 'sent' order by o.sentAt desc limit 5`).all()).results;
  return { families: all.map(outView), sent: sent.map(r => ({ id: r.id, family: r.familyName || '', to: r.sentTo, text: r.sentText, sentAt: r.sentAt })), threads: await threads(c, all) };
}
const NO_LINE = 'この家族は公式 LINE（保護者 1 人ずつ）につながっていません（LINE なし。何も送っていません）';
async function outboxFamily(c, familyId) {
  const fam = await c.db.prepare('select id from families where id = ?').bind(String(familyId || '')).first();
  if (!fam) fail('notFound', '家族が見つかりません', 404);
  const f = (await outboxFamilies(c, fam.id))[0];
  if (!f) fail('noLine', NO_LINE, 409);
  return f;
}
// ホームの「LINE の連絡」の数
// こちらから送る下書き（つながっている家族のもの）も数える。代表が見て送るか消すまで残る
export async function lineInboxWaiting(c) {
  const drafts = lineReady(c.env || {}) ? Number((await c.db.prepare("select count(*) n from lineOutbox o where o.status = 'draft' and exists (select 1 from lineContacts l where l.familyId = o.familyId and l.kind = 'user' and l.status = 'linked')").first()).n || 0) : 0;
  return Number((await c.db.prepare("select count(*) n from lineMessages where status in ('new', 'drafted')").first()).n || 0) + drafts;
}
// 送ったら、その相手に残っている下書きを消す（2026-12-05 本人「送信したら下書きは自動で消されるようにするといいと思います」。同じ文を返事として送ったあと、こちらから送る下書きが残って欄にまた出た）
// 消すのは、その家族あての こちらから送る下書き と、その家族の保護者（結びついていない方はその人）からのまだ済んでいない文に付いた返事の下書き。届いた文そのものは消さない（済んでいない印は残る）。送った文と違う下書きも消す（数を返し、画面に出す）
async function clearDrafts(c, { familyId = '', contactId = '' }) {
  let n = 0;
  if (familyId) n += Number((await c.db.prepare("update lineOutbox set status = 'dropped', version = version + 1 where familyId = ? and status = 'draft'").bind(familyId).run()).meta?.changes || 0);
  n += Number((await c.db.prepare(`update lineMessages set status = 'new', draft = '', draftBy = '', draftAt = '', version = version + 1 where status = 'drafted' and (contactId = ?${familyId ? " or contactId in (select id from lineContacts where familyId = ? and kind = 'user' and status = 'linked')" : ''})`).bind(contactId, ...(familyId ? [familyId] : [])).run()).meta?.changes || 0);
  return n;
}
async function getMessage(c, id) { const r = await c.db.prepare(LIST_SQL + ' where m.id = ?').bind(String(id || '')).first(); if (!r) fail('notFound', '届いた文が見つかりません', 404); return r; }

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
    const now = iso(c.now);
    const u = await c.db.prepare("update lineMessages set status = 'replied', replyText = ?, repliedAt = ?, repliedBy = ?, version = version + 1 where id = ? and version = ? and status in ('new', 'drafted')").bind(text, now, 'staff:' + c.actor.id, r.id, r.version).run();
    if (!u.meta || !u.meta.changes) fail('stale', 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）', 409);
    const item = { kind: 'line', to: [r.lineId], names: [r.displayName || ''], familyId: r.familyId, text, notice: { type: 'lineReply', targets: [{ id: r.id }] }, audience: 'line', held: !(await isLive(c)) };
    const queued = await recordEffects(c.db, [item], c.now);
    if (!queued.length) { await c.db.prepare("update lineMessages set status = ?, replyText = '', repliedAt = '', repliedBy = '', version = version + 1 where id = ?").bind(r.status, r.id).run(); fail('notLive', '切り替え前のため送りません（何も送っていません）', 409); }
    c.queued = (c.queued || []).concat(queued);
    // 同じ人からのまだ済んでいない前の文も、この返事で済みにする（まとめて返すことが多い）
    await c.db.prepare("update lineMessages set status = 'replied', repliedAt = ?, repliedBy = ?, version = version + 1 where contactId = ? and status in ('new', 'drafted') and receivedAt <= ?").bind(now, 'staff:' + c.actor.id, r.contactId, r.receivedAt).run();
    await c.db.prepare('update lineMessages set effectId = ? where id = ?').bind(queued[0].id, r.id).run();
    const droppedDrafts = await clearDrafts(c, { familyId: r.familyId || (r.contactStatus === 'linked' ? r.contactFamilyId : ''), contactId: r.contactId });
    await audit(c, 'lineReply', r.contactId, { message: r.id, droppedDrafts });
    return { sent: true, to: r.displayName || '', effectId: queued[0].id, droppedDrafts };
  },
  'admin/line/messages/done': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await getMessage(c, b.id);
    const u = await c.db.prepare("update lineMessages set status = 'done', repliedAt = ?, repliedBy = ?, version = version + 1 where contactId = ? and status in ('new', 'drafted') and receivedAt <= ?").bind(iso(c.now), 'staff:' + c.actor.id, r.contactId, r.receivedAt).run();
    if (!u.meta || !u.meta.changes) fail('already', 'もう済んでいます', 409);
    return { done: Number(u.meta.changes) };
  },
  'mcp/line/messages/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listMessages(c, b); },
  'mcp/line/messages/draft': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const r = await getMessage(c, b.id), draft = String(b.draft || '').trim();
    if (!draft) fail('needDraft', '下書きの文を書いてください');
    if (draft.length > 2000) fail('tooLong', '下書きは 2000 字までにしてください');
    if (!['new', 'drafted'].includes(r.status)) fail('already', 'もう返事をしたか、済みにした文です（下書きは要りません）', 409);
    await c.db.prepare("update lineMessages set status = 'drafted', draft = ?, draftBy = ?, draftAt = ?, version = version + 1 where id = ? and status in ('new', 'drafted')").bind(draft, c.clerk ? 'clerk' : 'ai', iso(c.now), r.id).run();
    return { id: r.id, status: 'drafted', note: '下書きを置きました。送るのは代表が Stepwise の画面（ホームの「LINE の連絡」）で決めます' };
  },
  // 代表：こちらから送る。届け先（LINE でつながった保護者 1 人ずつ）と本文を画面で見て押したときだけ
  'admin/line/outbox/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const f = await outboxFamily(c, b.familyId), text = String(b.text || '').trim();
    if (!text) fail('needText', '送る文を書いてください');
    if (text.length > 2000) fail('tooLong', '文は 2000 字までにしてください');
    const STALE = 'ほかの操作で変わりました。画面を読み直してください（何も送っていません）';
    if (String(b.confirm || '') !== f.confirm) fail('stale', STALE, 409);
    const now = iso(c.now), fresh = !f.row;
    // 下書きが無いときは、その場で行を作ってから送る（家族ごとに開いた行は 1 つ。同じ画面から二度押しても 1 通）
    if (fresh) await c.db.prepare("insert or ignore into lineOutbox (id, familyId, status, version, createdAt) values (?, ?, 'draft', 0, ?)").bind(newId('lo'), f.familyId, now).run();
    const row = await c.db.prepare("select id from lineOutbox where familyId = ? and status = 'draft'").bind(f.familyId).first();
    const u = row ? await c.db.prepare("update lineOutbox set status = 'sent', sentText = ?, sentTo = ?, sentAt = ?, sentBy = ?, version = version + 1 where id = ? and version = ? and status = 'draft'").bind(text, f.to, now, 'staff:' + c.actor.id, row.id, fresh ? 0 : f.row.version).run() : null;
    if (!u || !u.meta || !u.meta.changes) fail('stale', STALE, 409);
    const item = { kind: 'line', to: f.ids, names: f.names, familyId: f.familyId, text, notice: { type: 'lineMessage', targets: [{ id: row.id }] }, audience: 'line', held: !(await isLive(c)) };
    const queued = await recordEffects(c.db, [item], c.now);
    if (!queued.length) {
      if (fresh) await c.db.prepare('delete from lineOutbox where id = ?').bind(row.id).run();
      else await c.db.prepare("update lineOutbox set status = 'draft', sentText = '', sentTo = '', sentAt = '', sentBy = '', version = version + 1 where id = ?").bind(row.id).run();
      fail('notLive', '切り替え前のため送りません（何も送っていません）', 409);
    }
    c.queued = (c.queued || []).concat(queued);
    await c.db.prepare('update lineOutbox set effectId = ? where id = ?').bind(queued[0].id, row.id).run();
    const droppedDrafts = await clearDrafts(c, { familyId: f.familyId }); // 残っている返事の下書きも消す（送った行はもう sent なので数えない）
    // 届け先の人からのまだ済んでいない文も、この連絡で済みにする（返事を送ったときと同じ。同じ文を返事としてもう一度送らせない）
    await c.db.prepare(`update lineMessages set status = 'done', repliedAt = ?, repliedBy = ?, version = version + 1 where status in ('new', 'drafted') and lineId in (${f.ids.map(() => '?').join(',')})`).bind(now, 'staff:' + c.actor.id, ...f.ids).run();
    await audit(c, 'lineMessage', f.familyId, { outbox: row.id });
    return { sent: true, to: f.to, family: f.family, effectId: queued[0].id, droppedDrafts };
  },
  'admin/line/outbox/drop': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const u = await c.db.prepare("update lineOutbox set status = 'dropped', version = version + 1 where familyId = ? and status = 'draft'").bind(String(b.familyId || '')).run();
    if (!u.meta || !u.meta.changes) fail('already', '下書きはもうありません', 409);
    return { dropped: true };
  },
  // 会話の AI・事務員：家族（か生徒）を指定して下書きを置く。保護者には何も届かない。同じ家族の前の下書きは置き換える
  'mcp/line/outbox/draft': async (c, b) => {
    await requireStaff(c, b, 'manager');
    let familyId = String(b.familyId || '');
    if (!familyId && b.studentId) { const s = await c.db.prepare('select familyId from students where id = ?').bind(String(b.studentId)).first(); if (!s) fail('notFound', '生徒が見つかりません', 404); familyId = s.familyId; }
    const draft = String(b.draft || '').trim();
    if (!draft) fail('needDraft', '下書きの文を書いてください');
    if (draft.length > 2000) fail('tooLong', '下書きは 2000 字までにしてください');
    const f = await outboxFamily(c, familyId);
    if (c.serviceWrite && String(c.env.V2_SERVICE_WRITE_SCOPE || '') !== 'all' && !f.testOnly && !/^【テスト】/.test(f.family)) fail('outOfScope', 'いまはテスト用の家族だけに下書きを置けます（V2_SERVICE_WRITE_SCOPE）', 403);
    const now = iso(c.now), by = c.clerk ? 'clerk' : 'ai';
    if (f.row) await c.db.prepare("update lineOutbox set draft = ?, draftBy = ?, draftAt = ?, version = version + 1 where id = ? and status = 'draft'").bind(draft, by, now, f.row.id).run();
    else await c.db.prepare("insert into lineOutbox (id, familyId, status, draft, draftBy, draftAt, version, createdAt) values (?, ?, 'draft', ?, ?, ?, 1, ?)").bind(newId('lo'), f.familyId, draft, by, now, now).run();
    return { familyId: f.familyId, family: f.family, students: f.students, to: f.to, state: 'draft', replaced: !!(f.row && f.row.draft),
      note: '下書きを置きました。保護者には何も届いていません。送るのは代表が Stepwise の画面（ホームの「LINE の連絡」→ その家族のトーク）で届け先と本文を見て「送る」を押したときだけです' };
  },
};
