// 公式 LINE の予約の、読む側（0071_line_bookings.sql。docs/LINE.md 17 章）。予約する・送るのは line-booking.mjs
import { iso, CONTRACTOR } from './util.mjs';
import { bookingText } from './invite-booking.mjs';

const list = s => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
export const whenText = t => bookingText(t).replace(' ', `（${'日月火水木金土'[new Date(Date.parse(t) + 9 * 3600e3).getUTCDay()]}）`);
// その下書きの、待っている（送っている途中の）予約
export const bookedOn = (db, draftId) => db.prepare("select * from lineBookings where draftId = ? and status in ('waiting', 'sending')").bind(draftId).first();
// 下書きを書き換える SQL に付ける柵（読んでから書くまでの間に予約が入っても、予約の文を差し替えない）
export const NOT_BOOKED = table => `not exists (select 1 from lineBookings k where k.draftId = ${table}.id and k.status in ('waiting', 'sending'))`;
export const bookedMessage = b => `この下書きは、${whenText(b.sendAt)} に送る予約が入っています。直すときは、先に予約を取り消してください（何も変えていません）`;
// その LINE の人から届いて、まだ済んでいない文（古い順）
export async function openFrom(db, lineIds) {
  if (!lineIds.length) return [];
  return (await db.prepare(`select id, contactId, type, text, receivedAt, status from lineMessages where lineId in (${lineIds.map(() => '?').join(', ')}) and status in ('new', 'drafted') order by receivedAt, rowid`).bind(...lineIds).all()).results;
}
// 代表が先に手で送った・済みにした・下書きを消したときは、予約も静かに取り消す
export async function syncBookings(c) {
  const r = await c.db.prepare(`update lineBookings set status = 'cancelled', reason = '先に送ったか、済みにしたか、下書きを消しました', updatedAt = ? where status = 'waiting'
    and not exists (select 1 from lineOutbox o where o.id = lineBookings.draftId and o.status = 'draft') and not exists (select 1 from lineMessages m where m.id = lineBookings.draftId and m.status = 'drafted')`).bind(iso(c.now)).run();
  return Number((r.meta && r.meta.changes) || 0);
}
export const linkOf = r => JSON.stringify([r.status, r.status === 'linked' ? r.familyId : '', r.staffId || '', r.studentId || '']);
// このまま送ってよいか。{ gone } はもう送る下書きが無い（静かに取り消す）、{ reason } は送らずに止める理由。グループの人数・通数は送るときに LINE に聞く（line-booking.mjs）
export async function haltOf(c, b) {
  const row = await c.db.prepare(`select * from ${b.kind === 'reply' ? 'lineMessages' : 'lineOutbox'} where id = ?`).bind(b.draftId).first();
  if (!row || row.status !== (b.kind === 'reply' ? 'drafted' : 'draft')) return { gone: true };
  if (row.draft !== b.text || Number(row.version) !== Number(b.draftVersion)) return { reason: '予約した文が変わりました' };
  const ids = list(b.toIds);
  const people = (await c.db.prepare(`select * from lineContacts where lineId in (${ids.map(() => '?').join(', ')})`).bind(...ids).all()).results;
  if (people.some(p => p.status === 'left')) return { reason: b.kind === 'out' && b.contactId ? '公式アカウントがグループに入っていません' : '相手が公式アカウントをブロックしています' };
  const CHANGED = { reason: '届け先の LINE のつながりが変わりました' };
  if (people.length !== ids.length) return CHANGED;
  if (b.kind === 'reply') { if (linkOf(people[0]) !== b.link) return CHANGED; }
  else {
    const now = (await c.db.prepare(`select lineId from lineContacts where familyId = ? and status = 'linked' and ${b.contactId ? 'id = ?' : "kind = 'user'"}`).bind(b.familyId, ...(b.contactId ? [b.contactId] : [])).all()).results.map(r => r.lineId);
    if (now.length !== ids.length || !ids.every(id => now.includes(id))) return CHANGED;
  }
  if (b.kind === 'out' && b.contactId) return {}; // グループの会話は残していない
  const seen = new Set(list(b.seen));
  return (await openFrom(c.db, ids)).some(m => !seen.has(m.id) && m.type !== 'sticker') ? { reason: '予約のあとに新しい連絡が届きました' } : {};
}
// 画面と会話に出す予約。下書きごとにいちばん新しい 1 つで、待っているものと、止まったもの（下書きが残っているか、送信が通っていないもの。7 日まで）
export async function bookingViews(c) {
  const rows = (await c.db.prepare(`select b.*, ${CONTRACTOR('f')} familyName from lineBookings b left join families f on f.id = b.familyId left join lineOutbox o on o.id = b.draftId left join lineMessages m on m.id = b.draftId left join effects e on e.id = coalesce(o.effectId, m.effectId)
    where b.rowid = (select max(x.rowid) from lineBookings x where x.draftId = b.draftId) and (b.status in ('waiting', 'sending') or (b.status = 'stopped' and b.updatedAt >= ?
      and (o.status = 'draft' or m.status = 'drafted' or ((o.status = 'sent' or (m.status = 'replied' and m.replyText <> '')) and coalesce(e.status, '') <> 'sent')))) order by b.sendAt, b.rowid`).bind(iso(c.now - 7 * 86400e3)).all()).results;
  const out = [];
  for (const b of rows) {
    const h = b.status === 'waiting' ? await haltOf(c, b) : {}; if (h.gone) continue;
    out.push({ id: b.id, kind: b.kind, draftId: b.draftId, familyId: b.familyId, contactId: b.contactId, family: b.familyName || '', to: b.toLabel, text: b.text, sendAt: b.sendAt, when: whenText(b.sendAt), status: b.status, reason: b.reason, halt: h.reason || '', members: b.members, seen: list(b.seen) });
  }
  return out;
}
// 会話に返す形
export const bookingBrief = b => ({ sendAt: b.when, status: b.status, ...(b.halt ? { willNotSend: b.halt } : {}), ...(b.reason ? { reason: b.reason } : {}) });
