// Notification validity is checked again immediately before delivery/retry.
import { iso } from './util.mjs';
import { liveStaffCode } from './line-staff-code.mjs';
import { stillLinked, staffStillLinked, studentStillLinked } from './line-send.mjs';
export async function currentNotice(db, item, now = Date.now()) {
  if (item.testOnly || item.held) return false;
  const n = item.notice;
  if (!n) return true;
  // 個別のトークへの返事（line-inbox.mjs）: ブロックされていなければ送る
  if (n.type === 'lineReply') { const r = await db.prepare("select status from lineContacts where lineId = ?").bind((item.to||[])[0]||'').first(); return !!r && r.status !== 'left'; } // Legacy records are retained; never bulk-replay old sent records.
  if (n.type === 'challenge') {
    const ch=await db.prepare("select * from authChallenges where id = ? and usedAt = '' and expiresAt > ?").bind(n.id,iso(now)).first();
    if(!ch || ch.email!==item.to)return false;
    const table=/^family(Invite|Reset)$/.test(ch.purpose)?'families':/^staff(Invite|Reset)$/.test(ch.purpose)?'staff':'';
    if(!table)return false;
    const who=await db.prepare('select email,status from '+table+' where id = ?').bind(ch.subjectId).first();
    return !!who && who.status!=='stopped' && who.email===ch.email;
  }
  // 代表がこちらから送る連絡（line-inbox.mjs の admin/line/outbox/send）: 届け先がまだ同じ家族とつながっているときだけ送る
  if (n.type === 'lineMessage') return stillLinked(db, item.familyId, item.to);
  // 生徒本人への知らせ（line-student.mjs）: まだその生徒とつながっていて、授業が書いたときのまま（確定・同じ版・始まる前）のときだけ
  if (['studentLesson', 'studentRemind', 'studentAck'].includes(n.type)) {
    if (!(await studentStillLinked(db, item.studentId, item.to))) return false;
    for (const t of n.targets || []) { const l = await db.prepare('select * from lessons where id = ?').bind(t.id).first(); if (!l || l.status !== 'decided' || Number(l.version) !== Number(t.version) || Date.parse(l.date + 'T' + l.start + ':00+09:00') <= now) return false; }
    return true;
  }
  // 公式 LINE の合言葉（line-staff-code.mjs）: まだ使える合言葉で、宛先が変わっていないときだけ
  if (n.type === 'lineStaffCode') { const k = await liveStaffCode(db, String(n.id || ''), iso(now)); return !!k && k.email === item.to; }
  // 講師への給与明細の知らせ（payroll.mjs）: 明細が取り消されておらず、まだその講師とつながっているときだけ
  if (n.type === 'payroll') {
    const p = await db.prepare("select staffId from payrollMonths where id = ? and status <> 'void'").bind(((n.targets || [])[0] || {}).id || '').first();
    return !!p && p.staffId === item.staffId && staffStillLinked(db, item.staffId, item.to);
  }
  const tables = {plan:'planLines',condition:'conditions',special:'specials',invoice:'invoices',fee:'cancellationFees',schedule:'lessons',lesson:'lessons',invoiceVoid:'invoices',remind:'lessons',receipt:'invoices',payRemind:'invoices',reportAck:'invoices',requestAck:'lessons',moveOffer:'lessonMoves'};
  const table = tables[n.type]; if (!table) return false;
  for (const t of n.targets || []) {
    const r = await db.prepare('select * from '+(n.type === 'remind' && t.meeting ? 'meetings' : table)+' where id = ?').bind(t.id).first(); // 前日の知らせには面談も入る
    if (!r) return false;
    if(item.audience==='family') {
      const family = r.familyId ? await db.prepare('select * from families where id = ?').bind(r.familyId).first() :
        await db.prepare('select f.* from families f join students s on s.familyId=f.id where s.id = ?').bind(r.studentId).first();
      if(!family || family.status!=='active')return false;
      if(item.kind==='line'){ if(family.id!==item.familyId || !(await stillLinked(db,family.id,item.to)))return false; }
      else if(family.email!==item.to)return false;
    }
    if (n.type === 'schedule') {
      if (r.status !== 'proposed' || r.askedAt !== t.askedAt || (t.noticeId && r.noticeId!==t.noticeId) || Date.parse(r.date+'T'+r.start+':00+09:00') <= now) return false;
    } else if (['plan','condition','special'].includes(n.type)) {
      if (r.status !== 'proposed' || Number(n.type==='plan'?r.version:r.no) !== Number(t.version)) return false;
    } else if (n.type === 'invoice' && !['confirmed','reported'].includes(r.status)) return false;
    else if (n.type === 'invoiceVoid' && r.status !== 'void') return false;
    else if (n.type === 'remind' && (r.status !== (t.meeting ? 'scheduled' : 'decided') || Date.parse(r.date+'T'+r.start+':00+09:00') <= now)) return false; // 前日の知らせ（line-remind.mjs）
    else if (n.type === 'receipt' && r.status !== 'paid') return false; // 入金確認（billing/paid）
    else if (n.type === 'payRemind') { // 支払いの知らせ（pay-remind.mjs）: まだ支払いの分からない請求だけ。期限前の知らせは期限の日まで
      if (r.status !== 'confirmed' || (t.until && new Date(now + 9 * 3600e3).toISOString().slice(0, 10) > t.until)) return false;
      if (await db.prepare("select 1 from bankCredits where invoiceId = ? and status = 'open'").bind(r.id).first()) return false;
    }
    else if (n.type === 'moveOffer') { // 日時の変更の案: 返事待ちのまま、授業が案を出したときのまま（cf/v2/schedule.mjs offerLive）
      const l = await db.prepare('select * from lessons where id = ?').bind(r.lessonId).first();
      if (r.status !== 'open' || !l || l.status !== 'decided' || Number(l.version) !== Number(r.lessonVersion) || Date.parse(r.date+'T'+r.start+':00+09:00') <= now) return false;
    }
    else if (n.type === 'reportAck' && r.status !== 'reported') return false; // 振込の連絡の受け付け（family/invoices/report）。もう入金を確認していたら送らない
    else if (t.version && Number(r.version) !== Number(t.version)) return false;
  }
  return true;
}
export async function scheduleDelivery(db,item,state,at) {
  if (item.notice?.type !== 'schedule') return;
  for (const t of item.notice.targets || []) {
    // A failure permanently holds this notice. Automatic retry cannot silently restore its old deadline.
    await db.prepare("update lessons set noticeState = case when noticeState = 'hold' then 'hold' else ? end, noticeAt = case when ? = 'sent' and noticeState <> 'hold' then ? else noticeAt end where id = ? and askedAt = ? and status = 'proposed' and noticeId = ?")
      .bind(state === 'sent' ? 'sent' : 'hold',state,at,t.id,t.askedAt,t.noticeId||'').run();
  }
}
