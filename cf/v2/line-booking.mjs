// 公式 LINE の予約送信（0071_line_bookings.sql。docs/LINE.md 17 章）。2027-01-02 本人「作って本番まで出してください」「MCP でも操作できるようにしておいてください」
// - 予約は 1 通の下書きを指す。画面で直した文・自分で書いた文は、先にその文を下書きの行に入れる（取り消すと下書きに戻る）。10 分きざみ・14 日先まで（招待の予約 invite-booking.mjs と同じ）
// - 10 分ごとの定時（index.mjs の runV2Bookings）が、時刻になったものを手で送ったときと同じ処理（line-inbox.mjs の sendReply・sendOut）に 1 回だけ通す
// - 予約したときと違うこと（届け先・文・グループの人数・あとから届いた連絡など）が 1 つでもあれば送らず、代表にメールで知らせる。二重に送らないことが最優先なので、途中で止まったものは送り直さない
//  admin/line/book・admin/line/unbook … 代表：予約する・日時を変える（bookingId）・取り消す
//  mcp/line/book・mcp/line/unbook     … 代表との会話だけ（事務員の鍵では通らない）。dryRun の confirm が合うときだけ予約する
import { fail, audit, newId, iso, sha256Hex, ApiError } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { isLive } from './accounts.mjs';
import { staffNotice } from './schedule.mjs';
import { lineReady } from './line-send.mjs';
import { groupInfo, groupLabel, GONE } from './line-group.mjs';
import { quotaView, refreshQuota } from './line-quota.mjs';
import { bookingTime } from './invite-booking.mjs';
import { beginRequest, finishRequest, repeatedRequest } from './mcp-writes.mjs';
import { bookedOn, openFrom, syncBookings, haltOf, linkOf, whenText } from './line-booked.mjs';
import { getMessage, messageConfirm, outboxFamily, sendReply, sendOut, same } from './line-inbox.mjs';

export const LINE_BOOKING_WRITES = ['mcp/line/book', 'mcp/line/unbook'];
const LATE_MS = 60 * 60e3, STUCK_MS = 30 * 60e3;
const STALE = 'ほかの操作で変わりました。画面を読み直してください（予約していません）';
const hash = v => sha256Hex(JSON.stringify(v)).slice(0, 32);
const notClerk = c => { if (c.clerk) fail('clerk', 'この操作は代表との会話からだけできます', 403); };
const OPEN = ['new', 'drafted'];

// 届け先（予約に写すもの）
async function replyTarget(c, row) {
  const p = await c.db.prepare('select * from lineContacts where id = ?').bind(row.contactId).first();
  if (!p || p.status === 'left') fail('left', 'この方は公式アカウントをブロックしています（送れません）', 409);
  return { kind: 'reply', slot: 'reply:' + p.id, familyId: p.status === 'linked' ? p.familyId : '', contactId: p.id, ids: [p.lineId], label: p.displayName || '名前なし', link: linkOf(p), members: null };
}
const outTarget = f => ({ kind: 'out', familyId: f.familyId, contactId: f.contactId, ids: f.ids, label: f.to, link: '', members: null });
// グループの今の人数。expect（確認で見せた人数）と違えば止める
async function withMembers(c, t, expect) {
  if (t.kind !== 'out' || !t.contactId) return t;
  const g = await groupInfo(c.env, t.ids[0]);
  if (g.gone) fail('groupGone', GONE, 409);
  if (expect !== undefined && (expect === null ? null : Number(expect)) !== g.members) fail('stale', 'グループの人数が変わりました。画面を読み直してください（予約していません）', 409);
  return { ...t, members: g.members, label: g.name ? groupLabel(g.name, g.members) : t.label };
}
const waitingFrom = (c, t) => t.kind === 'out' && t.contactId ? [] : openFrom(c.db, t.ids);
// 下書きの行に文を入れて、予約の行を足す（1 回のまとまりで。行が変わっていたら、どちらもしない）。save は下書きの行を書く文、want はそのあとの版
async function place(c, t, { draftId, save, want, text, sendAt, seen, old }) {
  const now = iso(c.now), id = newId('lb'), table = t.kind === 'reply' ? 'lineMessages' : 'lineOutbox';
  const ok = `exists (select 1 from ${table} d where d.id = ? and d.version = ? and d.draft = ? and d.status = '${t.kind === 'reply' ? 'drafted' : 'draft'}')`, is = [draftId, want, text];
  let r;
  try {
    r = await c.db.batch([...(save ? [save] : []),
      ...(old ? [c.db.prepare(`update lineBookings set status = 'cancelled', reason = '日時を変えました', updatedAt = ? where id = ? and status = 'waiting' and ${ok}`).bind(now, old.id, ...is)] : []),
      c.db.prepare(`insert into lineBookings (id, kind, draftId, slot, draftVersion, text, familyId, contactId, toIds, toLabel, link, members, seen, sendAt, createdBy, createdAt, updatedAt) select ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? where ${ok}`)
        .bind(id, t.kind, draftId, t.slot || 'out:' + draftId, want, text, t.familyId, t.contactId, JSON.stringify(t.ids), t.label, t.link, t.members, JSON.stringify(seen.map(m => m.id)), sendAt, 'staff:' + c.actor.id, now, now, ...is)]);
  } catch (e) { if (/UNIQUE/i.test(String(e && e.message))) fail('booked', 'もう予約が入っているか、いま送っているところです。画面を読み直してください（予約していません）', 409); throw e; }
  if (!r.at(-1).meta || !r.at(-1).meta.changes) fail('stale', STALE, 409);
  await audit(c, 'lineBooked', draftId, { booking: id, sendAt, ...(old ? { changed: old.id } : {}) });
  return { id, draftId, sendAt, when: whenText(sendAt), to: t.label };
}
const ready = async c => { if (!lineReady(c.env || {})) fail('notReady', '公式 LINE の設定がまだです', 409); if (!await isLive(c)) fail('notLive', '切り替え前のため予約できません', 409); };
async function unbook(c, b) {
  const u = await c.db.prepare("update lineBookings set status = 'cancelled', reason = '予約を取り消しました', updatedAt = ? where id = ? and status = 'waiting'").bind(iso(c.now), b.id).run();
  if (!u.meta || !u.meta.changes) fail('noBooking', '取り消せる予約がありません（もう送ったか、取り消し済みです）', 409);
  await audit(c, 'lineUnbooked', b.draftId, { booking: b.id });
}
// 予約の日時だけを変える（下書き・届け先は、いまのものを写し直す）
async function current(c, draftId) {
  const row = await c.db.prepare('select * from lineOutbox where id = ?').bind(draftId).first(), m = row ? null : await c.db.prepare('select * from lineMessages where id = ?').bind(draftId).first();
  if (row ? row.status !== 'draft' : !m || !OPEN.includes(m.status)) fail(row || m ? 'already' : 'notFound', row || m ? 'この下書きは、もう送ったか、済みにしたか、消したものです（予約していません）' : '下書きが見つかりません（予約していません）', row || m ? 409 : 404);
  const d = row || m; if (!d.draft) fail('needDraft', '下書きがありません。先に下書きを置いてください（予約していません）', 409);
  return { d, t: row ? outTarget(await outboxFamily(c, d.familyId, d.contactId)) : await replyTarget(c, d) };
}

export const lineBookingRoutes = {
  'admin/line/book': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const sendAt = bookingTime(b.sendAt, c.now); await ready(c);
    // 画面を開いたあとに届いた連絡を、見ないまま予約しない。known は画面に出ている、人ごとのいちばん新しい文
    const unseen = open => { const known = new Set(Array.isArray(b.seen) ? b.seen.map(String) : []), last = new Map(open.map(m => [m.contactId, m.id])); if ([...last.values()].some(id => !known.has(id))) fail('stale', '新しい連絡が届いています。画面を読み直してください（予約していません）', 409); return open; };
    if (b.bookingId) {
      const old = await c.db.prepare('select * from lineBookings where id = ?').bind(String(b.bookingId)).first();
      if (!old || old.status !== 'waiting') fail('noBooking', 'この予約は、もう送ったか、取り消されています。画面を読み直してください', 409);
      const { d, t } = await current(c, old.draftId);
      if (d.draft !== old.text) fail('stale', '下書きの文が変わっています。予約を取り消してから、予約し直してください', 409);
      const to = await withMembers(c, t, b.members);
      return { booking: await place(c, to, { draftId: d.id, want: d.version, text: d.draft, sendAt, seen: unseen(await waitingFrom(c, to)), old }) };
    }
    const text = String(b.text || '').trim(), confirm = String(b.confirm || ''), now = iso(c.now);
    if (!text) fail('needText', '送る文を書いてください');
    if (text.length > 2000) fail('tooLong', '文は 2000 字までにしてください');
    if (b.kind === 'reply') {
      const r = await getMessage(c, b.id);
      if (confirm !== messageConfirm(r)) fail('stale', STALE, 409);
      if (!OPEN.includes(r.status)) fail('already', 'もう返事をしたか、済みにした文です', 409);
      const d = b.draftId && b.draftId !== r.id ? await getMessage(c, b.draftId) : r;
      if (d.contactId !== r.contactId || !OPEN.includes(d.status) || (b.draftId && d.draftAt !== String(b.draftAt || ''))) fail('stale', STALE, 409);
      if (await bookedOn(c.db, d.id)) fail('booked', 'もう予約が入っています。画面を読み直してください（予約していません）', 409);
      const t = await replyTarget(c, d), seen = unseen(await waitingFrom(c, t)), keep = d.status === 'drafted' && d.draft === text;
      const save = keep ? null : c.db.prepare("update lineMessages set status = 'drafted', draft = ?, draftBy = 'staff', draftAt = ?, version = version + 1 where id = ? and version = ? and status in ('new', 'drafted')").bind(text, now, d.id, d.version);
      return { booking: await place(c, t, { draftId: d.id, save, want: d.version + (keep ? 0 : 1), text, sendAt, seen }) };
    }
    const f = await outboxFamily(c, b.familyId, b.contactId); let d = f.drafts.find(x => x.confirm === confirm) || null;
    if ((!d && confirm !== f.fresh) || (b.draftId && (!d || d.id !== String(b.draftId)))) fail('stale', STALE, 409);
    if (!d) d = f.drafts.find(x => same(x.draft) === same(text)) || null; // 同じ文の下書きがもうあれば、それを使う（二度押しで 2 通にしない）
    if (d && await bookedOn(c.db, d.id)) fail('booked', 'この文は、もう予約が入っています。画面を読み直してください（予約していません）', 409);
    const t = await withMembers(c, outTarget(f), f.contactId ? b.members === undefined ? -1 : b.members : undefined), seen = unseen(await waitingFrom(c, t)), keep = d && d.draft === text;
    // 新しく書いた文の行の ID は、確認の値と文から作る（同時に二度押しても、行は 1 つ＝ 1 通）
    const n = d ? 0 : Number((await c.db.prepare('select count(*) n from lineOutbox where familyId = ?').bind(f.familyId).first()).n);
    const draftId = d ? d.id : 'lo_' + hash(['book', confirm, text, n]).slice(0, 24);
    const save = keep ? null : d ? c.db.prepare("update lineOutbox set draft = ?, draftBy = 'staff', draftAt = ?, version = version + 1 where id = ? and version = ? and status = 'draft'").bind(text, now, d.id, d.version)
      : c.db.prepare("insert or ignore into lineOutbox (id, familyId, contactId, status, draft, draftBy, draftAt, version, createdAt) values (?, ?, ?, 'draft', ?, 'staff', ?, 1, ?)").bind(draftId, f.familyId, f.contactId, text, now, now);
    return { booking: await place(c, t, { draftId, save, want: d ? d.version + (keep ? 0 : 1) : 1, text, sendAt, seen }) };
  },
  'admin/line/unbook': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const old = await c.db.prepare('select * from lineBookings where id = ?').bind(String(b.bookingId || '')).first();
    if (!old) fail('noBooking', '予約が見つかりません。画面を読み直してください', 404);
    await unbook(c, old);
    return { cancelled: whenText(old.sendAt) };
  },

  'mcp/line/book': async (c, b) => {
    notClerk(c); await requireStaff(c, b, 'manager');
    const again = await repeatedRequest(c, b, 'lineBook'); if (again) return again;
    const sendAt = bookingTime(b.sendAt, c.now); await ready(c);
    const got = await current(c, String(b.draftId || '')), d = got.d; await inScope(c, got.t);
    const t = await withMembers(c, got.t), open = await waitingFrom(c, t), old = await bookedOn(c.db, d.id);
    if (old && old.status !== 'waiting') fail('sending', 'いま送っているところです', 409);
    if (!old && t.slot && await c.db.prepare("select 1 from lineBookings where slot = ? and status in ('waiting', 'sending')").bind(t.slot).first()) fail('booked', 'この人への返事は、別の下書きで予約が入っています。先にその予約を取り消してください（予約していません）', 409);
    const input = { draftId: d.id, sendAt, text: d.draft }, confirm = hash(['lineBook', input, d.version, t.ids, t.members, open.map(m => m.id), old ? old.id : '']);
    const q = await quotaView(c);
    const shown = { draftId: d.id, kind: t.kind === 'reply' ? 'reply' : t.contactId ? 'group' : 'guardians', to: t.label, sendAt: whenText(sendAt), text: d.draft, ...(old ? { changesFrom: whenText(old.sendAt) } : {}),
      ...(t.members ? { members: t.members, ...(q && q.known && q.limit ? { quotaLeft: q.left } : {}) } : {}), ...(open.length ? { unanswered: open.map(m => ({ text: m.text, receivedAt: m.receivedAt })) } : {}) };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: `${old ? '予約の日時を変えます。' : ''}この時刻に LINE が届きます（届いたあとは取り消せません。送る前なら取り消せます）。代表に相手・日時・全文を見せ、はっきりした了解があったときだけ confirm を付けてください。それまでに相手から新しい連絡が届く・文や届け先が変わると、送らずに代表へメールで知らせます` };
    if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください（予約していません）', 409);
    await beginRequest(c, b.requestId, 'lineBook', input);
    await place(c, t, { draftId: d.id, want: d.version, text: d.draft, sendAt, seen: open, old });
    const result = { requestId: b.requestId, ...shown, booked: true, sent: false };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
  'mcp/line/unbook': async (c, b) => {
    notClerk(c); await requireStaff(c, b, 'manager');
    const old = await c.db.prepare("select * from lineBookings where draftId = ? and status = 'waiting'").bind(String(b.draftId || '')).first();
    if (!old) fail('noBooking', '取り消せる予約がありません（もう送ったか、取り消し済みです）', 409);
    await inScope(c, old);
    const shown = { draftId: old.draftId, to: old.toLabel, sendAt: whenText(old.sendAt), text: old.text };
    if (b.dryRun === true) return { dryRun: true, ...shown, note: 'この予約を取り消します。何も届きません。文は下書きとして残ります' };
    await unbook(c, old);
    return { ...shown, cancelled: true };
  },
};
async function inScope(c, t) {
  if (!c.serviceWrite || String(c.env.V2_SERVICE_WRITE_SCOPE || '') === 'all') return;
  const f = t.familyId ? await c.db.prepare('select testOnly, guardianName from families where id = ?').bind(t.familyId).first() : null;
  if (!f || (!f.testOnly && !/^【テスト】/.test(f.guardianName || ''))) fail('outOfScope', 'いまはテスト用の家族だけ予約できます（V2_SERVICE_WRITE_SCOPE）', 403);
}

// 時刻になった予約を送る。deliver(items) は控えに入れた LINE を送る
export async function runLineBookings(c, deliver) {
  await syncBookings(c);
  const set = (id, status, reason = '') => c.db.prepare("update lineBookings set status = ?, reason = ?, updatedAt = ? where id = ? and status = 'sending'").bind(status, reason, iso(c.now), id).run();
  const stop = async (b, reason, body = '') => {
    const u = await set(b.id, 'stopped', reason); if (!u.meta || !u.meta.changes) return; // 同時に走った定時が、もう知らせている
    await staffNotice(c, `予約した LINE を送れませんでした：${b.toLabel}`, `${whenText(b.sendAt)} に予約した、${b.toLabel} への LINE です。\n${body || reason + '。何も送っていません。文は下書きに残っています。'}\n\nホームの「LINE の連絡」で確かめてください。`);
  };
  const out = { sent: 0, stopped: 0 };
  // 送っている途中で止まったもの：届いたか分からないので送り直さない
  for (const b of (await c.db.prepare("select * from lineBookings where status = 'sending' and updatedAt < ?").bind(iso(c.now - STUCK_MS)).all()).results) {
    await stop(b, '送っている途中で止まりました', '送っている途中で止まりました。届いているかもしれないので、送り直す前に、設定の「送信履歴と控え」で確かめてください。'); out.stopped++;
  }
  const due = (await c.db.prepare("select * from lineBookings where status = 'waiting' and sendAt <= ? order by sendAt, rowid limit 20").bind(iso(c.now)).all()).results;
  if (due.length && lineReady(c.env || {})) await refreshQuota(c);
  for (const b of due) {
    const got = await c.db.prepare("update lineBookings set status = 'sending', updatedAt = ? where id = ? and status = 'waiting'").bind(iso(c.now), b.id).run();
    if (!got.meta || !got.meta.changes) continue; // 同時に走った・直前に取り消した
    try {
      const h = await haltOf(c, b), q = await quotaView(c), need = b.members || JSON.parse(b.toIds).length;
      if (h.gone) { await set(b.id, 'cancelled', '先に送ったか、済みにしたか、下書きを消しました'); continue; }
      const bad = c.now - Date.parse(b.sendAt) > LATE_MS ? '予約の時刻から 1 時間以上過ぎていました' : !lineReady(c.env || {}) ? '公式 LINE の設定がありません' : h.reason
        || (q && q.known && q.limit && need > q.left ? `今月の LINE の残りは ${q.left} 通で、${need} 通を送るのに足りません` : '');
      if (bad) { await stop(b, bad); out.stopped++; continue; }
      let effectId;
      try {
        if (b.kind === 'reply') effectId = (await sendReply(c, await getMessage(c, b.draftId), b.text, b.createdBy, (await openFrom(c.db, JSON.parse(b.toIds))).filter(m => m.status === 'new').map(m => m.id))).effectId;
        else { const f = await outboxFamily(c, b.familyId, b.contactId); effectId = (await sendOut(c, f, { d: f.drafts.find(x => x.id === b.draftId), text: b.text, members: b.members, by: b.createdBy })).effectId; }
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if ((await haltOf(c, b)).gone) { await set(b.id, 'cancelled', '先に送ったか、済みにしたか、下書きを消しました'); continue; }
        await stop(b, e.message.replace(/（何も送っていません）|画面を読み直してください/g, '').replace(/。+$/, '')); out.stopped++; continue;
      }
      await deliver((c.queued || []).splice(0));
      const e = await c.db.prepare('select status, error from effects where id = ?').bind(effectId).first();
      if (e && e.status === 'sent') { await set(b.id, 'sent'); out.sent++; }
      else { await stop(b, 'LINE を送れませんでした', `LINE の送信がうまくいきませんでした${e && e.error ? `（${e.error}）` : ''}。あとから届くこともあるので、送り直す前に、ホームの「送信失敗」を確かめてください。`); out.stopped++; }
    } catch (e) { console.error('line booking', b.id, String((e && e.message) || e).slice(0, 200)); } // 「送っている途中」のまま残り、30 分あとに上の道で知らせる
  }
  return out;
}
