// 送れなかったメール・カレンダーを見て、送り直す・取り下げる（教室管理者）。effects 表（effects.mjs）。
// 毎日の定期実行では、未送信と確認できたものだけ 3 回まで試す（retryFailedEffects）。
// カレンダーは送り直しても二重にならないので、送信中・結果不明のまま止まったものも片付けて送り直す（tidyCalendarEffects・resumeCalendarEffects）。メール・LINE は自動で送り直さない。
import { fail, audit } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { hideStaffCode } from './line-staff-code.mjs';
import { deliverEffects, recordEffects, isLockTimeout, isAlreadyGone, LOCK_BUSY } from './effects.mjs';

const LABEL = { mail: 'メール', line: 'LINE', calendarCreate: 'カレンダーに予定を作る', calendarUpdate: 'カレンダーの予定を直す', calendarDelete: 'カレンダーの予定を消す', calendarMeet: 'Meet のリンク' };
const parse = s => { try { return JSON.parse(s) || {}; } catch { return {}; } };
// 送ったメールの本文の控え（2026-10-28 本人「送信したメールの控えを見たい」）。ログイン・招待のリンクの鍵は伏せる
const mailCopy = (r, p) => r.kind === 'mail' && typeof p.body === 'string' ? hideStaffCode(p.body).replace(/(https?:\/\/\S*?[?#&][\w-]+=)[^&#\s]+/g, '$1…').replace(/([?&][\w-]+=)[^&#\s]+/g, '$1…') : '';
const view = r => { const p = parse(r.payload); const body = p.body && typeof p.body === 'object' ? p.body : {};
  return { id: r.id, createdAt: r.createdAt, kind: r.kind, label: LABEL[r.kind] || r.kind, status: r.status, deliveryState: r.error === '送っている途中' ? 'unknown' : r.deliveryState, canRetry: p.notice?.type !== 'schedule' && r.error !== '送っている途中' && !['unknown','sending'].includes(r.deliveryState), scheduleNotice: p.notice?.type === 'schedule', attempts: r.attempts, error: r.error, sentAt: r.sentAt,
    to: r.kind === 'line' ? (p.group ? 'グループ LINE（' : 'LINE（') + (p.names || []).join('・') + (p.group && p.members ? `・${p.members}人` : '') + '）' : p.to || '', subject: p.subject || body.summary || (r.kind === 'line' ? String(p.text || '').split(/\r?\n/)[0] : ''), body: r.kind === 'line' ? String(p.text || '') : mailCopy(r, p), audience: p.audience || '', held: !!p.held, testOnly: !!p.testOnly }; };
const STALE_MS = 10 * 60e3;

export const effectsAdminRoutes = {
  'admin/effects/resolve': async (c,b) => {
    await requireStaff(c,b,'manager');
    const note=String(b.note||'').trim();
    if(!['sent','notSent'].includes(b.result)||note.length<5) fail('needEvidence','送信先を確認した結果と、その根拠を書いてください');
    const row=await c.db.prepare("select * from effects where id = ? and (deliveryState in ('unknown','sending') or error = '送っている途中')").bind(Number(b.id)).first();
    if(!row) fail('notFound','確認が必要な送信記録がありません',404);
    if(row.deliveryState==='sending' && Date.parse(row.attemptAt||row.createdAt)>c.now-10*60e3) fail('busy','送信の応答を待っています。10分後に確認してください',409);
    await c.db.prepare("update effects set status = ?, deliveryState = ?, deliveryKey = case when ? = 'notSent' then '' else deliveryKey end, error = ?, sentAt = ? where id = ?")
      .bind(b.result==='sent'?'sent':'failed',b.result==='sent'?'sent':'failed',b.result,'管理者確認：'+note,b.result==='sent'?new Date(c.now).toISOString():'',row.id).run();
    await audit(c,'effectsResolve',String(row.id),{result:b.result,note});
    return {};
  },

  // 直近 30 日。送れなかったもの（failed と、10 分以上たっても pending のもの）、送ったもの（最近 50 件）、送らなかったもの（切り替え前・テスト用）の数
  'admin/effects/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    await tidyCalendarEffects(c.db, c.now); // 開いたときにも片付ける（過ぎた授業の予定・ロックの混み合い）
    const since = new Date(c.now - 30 * 86400e3).toISOString(), stale = new Date(c.now - STALE_MS).toISOString();
    const rows = (await c.db.prepare('select id, createdAt, kind, payload, status, attempts, error, sentAt, deliveryState from effects where createdAt >= ? order by id desc limit 400').bind(since).all()).results;
    return {
      failed: rows.filter(r => r.status === 'failed' || (r.status === 'pending' && r.createdAt < stale)).map(view),
      // メールとカレンダーを分けて見る（2026-10-29 本人「メールの送信と、カレンダーの送信が混ざっていて、重要な情報が分かりづらい」）。種類ごとに新しい50件
      recent: [...rows.filter(r => r.status === 'sent' && ['mail', 'line'].includes(r.kind)).slice(0, 50), ...rows.filter(r => r.status === 'sent' && !['mail', 'line'].includes(r.kind)).slice(0, 50)].map(view),
      dismissed: rows.filter(r => r.status === 'dismissed').length,
    };
  },
  // 送り直す（失敗したもの・止まっているものだけ）
  'admin/effects/retry': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 50);
    if (!ids.length) fail('needIds', '送り直すものを選んでください');
    const rows = (await c.db.prepare(`select * from effects where id in (${ids.map(() => '?').join(',')}) and status in ('failed', 'pending') and deliveryState not in ('unknown','sending') and error <> '送っている途中' order by id`).bind(...ids).all()).results;
    if (!rows.length) fail('nothing', '送り直せるものがありません（もう送ったか、取り下げたものです）');
    const r = await deliverEffects(c.env, c.db, rows.map(x => ({ id: x.id, item: parse(x.payload) })),fetch,c.now);
    await audit(c, 'effectsRetry', '', { ids: rows.map(x => x.id), sent: r.sent, error: r.error || r.skipped || '' });
    if (r.skipped) fail('unavailable', '送る先（Apps Script）の設定がありません', 503);
    return { sent: r.sent, failed: r.failed, unknown: r.unknown, dismissed: r.dismissed, blocked:r.blocked, error: r.error || '' };
  },
  // テスト送信: 代表あてに 1 通送る（送る先の Apps Script を差し替えたときの確かめ）
  'admin/effects/test': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const item = { kind: 'mail', to: 'TEACHER', subject: '[ステップワイズ] 送信の確認', body: `${me.name} さんがスタッフ画面から送った確認のメールです。届いていれば、メールとカレンダーの送る先は生きています。\n送った時刻: ${new Date(c.now + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')}`, audience: 'staff' };
    // ファイルが付いて届けば、送る先の Apps Script は添付に対応した版（2026-10-29）
    item.attachments = [{ name: '添付の確認.txt', mimeType: 'text/plain', base64: btoa(unescape(encodeURIComponent('このファイルが付いていれば、控えの書面もメールに付けて送れます。'))) }];
    const queued = await recordEffects(c.db, [item], c.now);
    const r = await deliverEffects(c.env, c.db, queued,fetch,c.now);
    await audit(c, 'effectsTest', '', { sent: r.sent, error: r.error || r.skipped || '' });
    if (r.skipped) fail('unavailable', '送る先（Apps Script）の設定がありません', 503);
    if (!r.sent) fail('failed', '送れませんでした: ' + r.error, 502);
    return { sent: 1 };
  },
  // 取り下げる（もう要らないもの。送らない）
  'admin/effects/dismiss': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 50);
    if (!ids.length) fail('needIds', '取り下げるものを選んでください');
    const r = await c.db.prepare(`update effects set status = 'dismissed', error = '教室管理者が取り下げ' where id in (${ids.map(() => '?').join(',')}) and status in ('failed', 'pending')`).bind(...ids).run();
    await audit(c, 'effectsDismiss', '', { ids });
    return { dismissed: Number(r.meta && r.meta.changes) || 0 };
  },
};

// 送れなかったカレンダーを片付ける（2026-10-29 本人「この送れなかったやつをそのまま放置されるシステムどうにかならないかな」）
// - 授業の時間が過ぎた予定は、カレンダーに入れても役に立たないので送らない（取り下げ）
// - ロックの混み合いで結果不明になったものは、予定を作る前に止まっているので未送信に直し、新しい送信 ID で自動の送り直しに乗せる
// - 送信中・結果不明のまま 10 分たったもの（2026-12-21 に 144 件が残った）は、次のように決める。どれも二重にはならない
//   ・作る：その予定 ID を台帳（授業・面談・調整中の写し）がもう指していなければ取り下げ、作れていたときのために消す頼みを 1 つ積む。
//     指していれば送り直す（予定 ID はこちらで決めているので、もう作れていれば Google が断り、済みになる。effects.mjs の isAlreadyMade）
//   ・直す：同じ予定へのあとの頼みがあれば取り下げ、なければ送り直す ・消す、Meet：送り直す（もう無ければ何も起きない）
const inLedger = async (db, marker) => !!(await db.prepare(`select 1 from lessons where calendarEventId in (?1, ?2) union all select 1 from meetings where calendarEventId in (?1, ?2) union all select 1 from tentativeEvents where eventId in (?1, ?2) limit 1`).bind(marker, marker + '@google.com').first());
const bare = id => String(id || '').split('@')[0];
export async function tidyCalendarEffects(db, now) {
  const rows = (await db.prepare("select id, createdAt, kind, payload, status, deliveryState, error, attemptAt from effects where kind like 'calendar%' and (status in ('pending', 'failed') or deliveryState in ('unknown', 'sending')) and status <> 'sent' and status <> 'dismissed'").all()).results;
  let dismissed = 0, reset = 0, deletes = null;
  const withdraw = async (r, why) => { await db.prepare("update effects set status = 'dismissed', error = ? where id = ? and status not in ('sent', 'dismissed') and deliveryState = ?").bind(why, r.id, r.deliveryState).run(); dismissed++; };
  for (const r of rows) {
    const p = parse(r.payload), end = Date.parse(p.body?.end?.dateTime || '');
    if (r.deliveryState === 'sending' && Date.parse(r.attemptAt || '') > now - STALE_MS) continue;
    if (isAlreadyGone(p, r.error)) { // もう消えているので、送り直さずに済みにする
      await db.prepare("update effects set status = 'sent', deliveryState = 'sent', error = '', sentAt = ? where id = ? and status not in ('sent', 'dismissed')").bind(new Date(now).toISOString(), r.id).run();
      reset++;
    } else if (end && end < now) {
      await db.prepare("update effects set status = 'dismissed', error = '授業の時間が過ぎたため、カレンダーには送らない' where id = ? and status <> 'sent'").bind(r.id).run();
      dismissed++;
    } else if (r.deliveryState === 'unknown' && isLockTimeout(p, r.error)) {
      await db.prepare("update effects set status = 'failed', deliveryState = 'failed', deliveryKey = '', error = ? where id = ? and deliveryState = 'unknown'").bind(LOCK_BUSY, r.id).run();
      reset++;
    } else if (Date.parse(r.attemptAt || r.createdAt) <= now - STALE_MS) {
      const stuck = ['sending', 'unknown'].includes(r.deliveryState);
      if (r.kind === 'calendarCreate') {
        if (!p.body?.id) continue; // 予定 ID を決めていない昔の形は、二重になりうるので触らない
        if (!(await inLedger(db, bare(p.marker)))) {
          deletes ??= new Set((await db.prepare("select json_extract(payload, '$.eventId') eventId from effects where kind = 'calendarDelete' and status <> 'dismissed'").all()).results.map(x => bare(x.eventId)));
          if (stuck && !deletes.has(p.body.id)) { deletes.add(p.body.id); await recordEffects(db, [{ kind: 'calendarDelete', eventId: p.body.id, audience: 'calendar', held: !!p.held }], now); }
          await withdraw(r, 'もう要らない予定のため取り下げ');
          continue;
        }
      } else if (r.kind === 'calendarPatch') {
        const later = await db.prepare("select 1 from effects where id > ? and kind like 'calendar%' and status <> 'dismissed' and (json_extract(payload, '$.marker') = ? or json_extract(payload, '$.eventId') = ?) limit 1").bind(r.id, p.marker, p.marker).first();
        if (later) { await withdraw(r, 'あとの変更があるため取り下げ'); continue; }
      }
      if (!stuck) continue;
      // 送信 ID を新しくする（Apps Script は同じ ID の頼みに、前の「結果不明」を返すため）。送信中で切れたものは未着手に戻し、10 分ごとの続きに乗せる
      await db.prepare("update effects set status = ?, deliveryState = ?, deliveryKey = '', error = ? where id = ? and deliveryState = ?")
        .bind(...(r.deliveryState === 'sending' ? ['pending', '', ''] : ['failed', 'failed', '結果が分からなかったため、自動で送り直します（' + String(r.error || '').slice(0, 200) + '）']), r.id, r.deliveryState).run();
      reset++;
    }
  }
  return { dismissed, reset };
}
// 途中で切れたカレンダーの続きを送る（10 分ごと）。未着手のものだけ。断られた・結果不明だったものは朝の retryFailedEffects で
export async function resumeCalendarEffects(env, db, now, fetcher = fetch) {
  await tidyCalendarEffects(db, now);
  const rows = (await db.prepare("select * from effects where kind like 'calendar%' and status = 'pending' and deliveryState not in ('unknown','sending') and attempts < 3 and createdAt < ? order by id limit 200").bind(new Date(now - SWEEP_AFTER_MS).toISOString()).all()).results;
  if (!rows.length) return { resumed: 0, sent: 0 };
  const r = await deliverEffects(env, db, rows.map(x => ({ id: x.id, item: parse(x.payload) })), fetcher, now);
  return { resumed: rows.length, sent: r.sent };
}
// 定期実行: 明確な未送信だけ、3 回まで試す。メール・LINE は 48 時間以内、カレンダーは画面に出る 30 日以内
export async function retryFailedEffects(env, db, now, fetcher = fetch) {
  await tidyCalendarEffects(db, now);
  const stale = new Date(now - STALE_MS).toISOString();
  // 未送信の失敗と、10分以上着手されなかったもの。送信中・結果不明は含めない。
  const pick = async (cal, hours, limit) => (await db.prepare("select * from effects where kind " + (cal ? '' : 'not ') + "like 'calendar%' and attempts < 3 and deliveryState not in ('unknown','sending') and error <> '送っている途中' and createdAt >= ? and (status = 'failed' or (status = 'pending' and createdAt < ?)) order by id limit ?").bind(new Date(now - hours * 3600e3).toISOString(), stale, limit).all()).results;
  const rows = [...await pick(false, 48, 50), ...await pick(true, 30 * 24, 200)];
  if (!rows.length) return { retried: 0, sent: 0 };
  const r = await deliverEffects(env, db, rows.map(x => ({ id: x.id, item: parse(x.payload) })),fetcher,now);
  return { retried: rows.length, sent: r.sent };
}
// 止まったままの送信を、次の誰かの操作のついでに送る（応答のあとの送信は、deploy や Apps Script の遅さで切れることがある。2026-10-11）
// 3分より前の未着手 pending だけを送る。deliverEffects の条件付き更新で重複を防ぐ。
// 新旧いずれの送信中・結果不明も、自動再試行しない。
export const SWEEP_AFTER_MS = 3 * 60e3, SWEEPING = '送っている途中';
export async function sweepStaleEffects(env, db, now) {
  if (!env.GAS_URL || !env.SYNC_KEY) return { swept: 0 };
  const before = new Date(now - SWEEP_AFTER_MS).toISOString();
  const rows = (await db.prepare("select * from effects where status = 'pending' and error = '' and deliveryState not in ('unknown','sending') and error <> '送っている途中' and attempts < 3 and createdAt < ? order by id limit 5").bind(before).all()).results;
  const mine=rows.map(x=>({id:x.id,item:parse(x.payload)}));
  if (!mine.length) return { swept: 0 };
  const r = await deliverEffects(env, db, mine,fetch,now);
  return { swept: mine.length, sent: r.sent, error: r.error || '' };
}
// 送れなかったものの数（「ホーム」の対応することに出す）
export async function failedEffectsCount(db, now) {
  const since = new Date(now - 30 * 86400e3).toISOString(), stale = new Date(now - STALE_MS).toISOString();
  const r = await db.prepare("select count(*) n from effects where createdAt >= ? and (status = 'failed' or (status = 'pending' and createdAt < ?))").bind(since, stale).first();
  return r ? Number(r.n) : 0;
}
