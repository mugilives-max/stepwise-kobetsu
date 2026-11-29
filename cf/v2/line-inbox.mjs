// 公式 LINE の個別のトーク（docs/LINE.md 段 4。0048_line_messages.sql）。2026-11-29 本人「個別のトークだけ残す形で、段 4 に進めて」
// - 残すのは 1 対 1 のトークだけ。グループの会話・結びつけの番号は残さない（line.mjs の onEvent から呼ぶ）
// - 保護者・体験の相談の方からの文に、会話の AI（と事務員）が返事の下書きを書き、代表が Stepwise の画面で見て「送る」。送るのは代表だけ（AI は送らない）
// - 公式アカウントのチャットで返したものは、代表が「済み」にする
//  admin/line/messages        … 代表：まだ済んでいない文（と最近の済んだ文）
//  admin/line/messages/reply  … 代表：返事を送る（push。届け先と本文の confirm が今と合うときだけ）
//  admin/line/messages/done   … 代表：済みにする
//  mcp/line/messages/list     … 会話の AI・事務員：読む
//  mcp/line/messages/draft    … 会話の AI・事務員：返事の下書きを書く（送らない）
import { fail, audit, newId, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';

const TYPE_LABEL = { image: '［画像］', sticker: '［スタンプ］', video: '［動画］', audio: '［音声］', file: '［ファイル］', location: '［位置情報］' };

// line.mjs から：個別のトークに届いた文を残す（番号はここに来ない）
export async function storeMessage(c, contact, ev) {
  const m = ev.message || {};
  const text = m.type === 'text' ? String(m.text || '').slice(0, 5000) : TYPE_LABEL[m.type] || '［' + String(m.type || '不明') + '］';
  await c.db.prepare('insert or ignore into lineMessages (id, contactId, lineId, familyId, messageId, type, text, receivedAt) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId('lm'), contact.id, contact.lineId, contact.status === 'linked' ? contact.familyId : '', String(m.id || ''), String(m.type || 'text'), text, iso(ev.timestamp || c.now)).run();
}

const LIST_SQL = `select m.*, l.displayName, l.status contactStatus, ${CONTRACTOR('f')} familyName from lineMessages m join lineContacts l on l.id = m.contactId left join families f on f.id = m.familyId`;
const view = r => ({ id: r.id, contactId: r.contactId, from: r.displayName || '名前なし', family: r.familyId ? r.familyName || '' : '', who: r.familyId ? 'family' : 'inquiry', type: r.type, text: r.text, receivedAt: r.receivedAt, status: r.status,
  draft: r.draft, draftBy: r.draftBy, draftAt: r.draftAt, replyText: r.replyText, repliedAt: r.repliedAt, canReply: r.contactStatus !== 'left', version: r.version,
  confirm: sha256Hex(JSON.stringify([r.id, r.version, r.lineId])).slice(0, 24) });
async function listMessages(c, b) {
  const open = (await c.db.prepare(LIST_SQL + " where m.status in ('new', 'drafted') order by m.receivedAt, m.rowid").all()).results;
  const recent = b.recent === false ? [] : (await c.db.prepare(LIST_SQL + " where m.status in ('replied', 'done') order by m.receivedAt desc, m.rowid desc limit 20").all()).results;
  return { open: open.map(view), recent: recent.map(view) };
}
// ホームの「LINE の連絡」の数
export async function lineInboxWaiting(c) { return Number((await c.db.prepare("select count(*) n from lineMessages where status in ('new', 'drafted')").first()).n || 0); }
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
    await audit(c, 'lineReply', r.contactId, { message: r.id });
    return { sent: true, to: r.displayName || '', effectId: queued[0].id };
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
};
