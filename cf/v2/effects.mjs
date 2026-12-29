// Durable per-item delivery. Unknown results never enter automatic retry.
import { newId } from './util.mjs';
import { currentNotice, scheduleDelivery } from './notice-policy.mjs';
import { mailAttachment } from './files.mjs';
import { pushLine, markStudentTold, QUOTA_OUT } from './line-send.mjs';
const skipReason = e => e.testOnly ? 'テスト用のため送らない' : e.held ? 'まだ切り替え前のため送らない' : '';
// カレンダーの送信で Apps Script が「ロックのタイムアウト」を返したとき（2026-10-27・10-29 の 2 件）。設定を読むところで止まり、予定は作っていない。
// 結果不明のまま放っておかず、未送信として自動で送り直す（2026-10-29 本人「この送れなかったやつをそのまま放置されるシステムどうにかならないかな」）
export const LOCK_BUSY = 'Google の処理が混み合って送れませんでした（未送信。自動で送り直します）';
export const isLockTimeout = (item,err) => String(item?.kind||'').startsWith('calendar') && /ロックのタイムアウト|lock timeout|timed out waiting for lock/i.test(String(err||''));
// カレンダーは少しずつ送る。操作のあとの送信（waitUntil）は 30 秒ほどで切られるので、途中で切れても「送信中」に残るのは最後の 1 束だけにする
// （2026-12-21: 48 件と 96 件を先に全部「送信中」にしてから送り、切れて 144 件が残った）。残りは未着手のままなので resumeCalendarEffects が続きを送る
export const CALENDAR_CHUNK = 10;
// 予定 ID はこちらで決めて送る（body.id）。同じ ID がもうあると断られたら、前の送信で作れている
export const isAlreadyMade = (item,err) => item?.kind==='calendarCreate' && !!item.body?.id && /identifier already exists/i.test(String(err||''));
// 消す頼みに Google が「もう削除済み」と返したら、済み（2026-12-29: 25 件が失敗と数えられた。文の前半は言語が変わるので、英語で返る理由だけを見る）
export const isAlreadyGone = (item,err) => item?.kind==='calendarDelete' && /resource has been deleted|already deleted/i.test(String(err||''));
export async function recordEffects(db,items,now) {
  if (!items.length) return [];
  const at=new Date(now).toISOString();
  const rows=await db.batch(items.map(e=>db.prepare('insert into effects (createdAt,kind,payload,status,error,deliveryKey) values (?,?,?,?,?,?)')
    .bind(at,e.kind,JSON.stringify(e),skipReason(e)?'dismissed':'pending',skipReason(e),newId('delivery'))));
  return rows.map((r,i)=>({id:Number(r.meta?.last_row_id)||0,item:items[i]})).filter(x=>!skipReason(x.item));
}
// 公式 LINE で送る控え（kind line。docs/LINE.md 段 2）は Apps Script を通さず、ここで LINE に送る
export async function deliverEffects(env,db,queued,fetcher=fetch,now=Date.now()) {
  const lines=queued.filter(q=>q.item.kind==='line'), rest=queued.filter(q=>q.item.kind!=='line');
  const a=await deliverRelay(env,db,rest,fetcher,now);
  if(!lines.length) return a;
  const b=await deliverLine(env,db,lines,fetcher,now);
  return {...a,sent:(a.sent||0)+b.sent,failed:(a.failed||0)+b.failed,unknown:(a.unknown||0)+b.unknown,dismissed:(a.dismissed||0)+b.dismissed,blocked:(a.blocked||0)+b.blocked,error:a.error||b.error};
}
// 日程の確認のお願いで、同じお願いが止められている（hold）か
async function scheduleHeld(db,item){
  if(item.notice?.type!=='schedule') return false;
  for(const t of item.notice.targets||[]) if(await db.prepare("select 1 from lessons where id = ? and askedAt = ? and noticeState = 'hold'").bind(t.id,t.askedAt).first()) return true;
  return false;
}
async function claim(db,q,now){
  const key=newId('delivery');
  const r=await db.prepare("update effects set deliveryState = 'sending', deliveryKey = case when deliveryKey = '' then ? else deliveryKey end, attempts = attempts + 1, attemptAt = ? where id = ? and status in ('pending','failed') and deliveryState not in ('unknown','sending') and error <> '送っている途中'")
    .bind(key,new Date(now).toISOString(),q.id).run();
  if(!r.meta?.changes) return null;
  return (await db.prepare('select deliveryKey from effects where id = ?').bind(q.id).first()).deliveryKey;
}
// 1 回の頼みにまとめる束。Apps Script の上限は 50 件、そのうちカレンダーは CALENDAR_CHUNK 件まで
function chunks(queued){
  const out=[]; let cur=[],cal=0;
  for(const q of queued){
    const isCal=String(q.item.kind).startsWith('calendar');
    if(cur.length>=50||(isCal&&cal>=CALENDAR_CHUNK)){out.push(cur);cur=[];cal=0;}
    cur.push(q);if(isCal)cal++;
  }
  if(cur.length)out.push(cur);
  return out;
}
async function deliverLine(env,db,queued,fetcher,now){
  let sent=0,failed=0,unknown=0,dismissed=0,blocked=0,error=''; const mails=[];
  for(const q of queued){
    if(await scheduleHeld(db,q.item)){blocked++;continue;}
    if(!(await currentNotice(db,q.item,now))){
      await db.prepare("update effects set status = 'dismissed', error = '対象が変更・完了・取消し済み、または LINE のつながりが外れた' where id = ? and status in ('pending','failed') and deliveryState not in ('unknown','sending')").bind(q.id).run();
      dismissed++;continue;
    }
    const key=await claim(db,q,now); if(!key) continue;
    const {state,error:err}=await pushLine(env,q.item,key,fetcher), at=new Date(now).toISOString();
    // 通数を使い切って断られた知らせは、同じ知らせをメールで送る（fallback は familyNotice が付ける。docs/LINE.md 14 章）。LINE の控えは止めて、あとから二重に届かないようにする
    if(err===QUOTA_OUT&&(q.item.fallback||q.item.mailToo)){
      await db.prepare("update effects set status = 'dismissed', deliveryState = 'failed', error = ? where id = ? and deliveryState = 'sending'").bind('LINE の通数を使い切ったため、メールで送ります',q.id).run();
      if(q.item.fallback) mails.push(q.item.fallback);
      dismissed++;continue;
    }
    await db.prepare("update effects set status = ?, deliveryState = ?, error = ?, sentAt = ? where id = ? and deliveryState = 'sending'")
      .bind(state==='sent'?'sent':'failed',state,String(err||'').slice(0,300),state==='sent'?at:'',q.id).run();
    await scheduleDelivery(db,q.item,state,at);
    if(state==='sent')await markStudentTold(db,q.item,at);
    if(state==='sent')sent++;else if(state==='unknown')unknown++;else failed++;
    if(err)error=err;
  }
  if(mails.length){const m=await deliverRelay(env,db,await recordEffects(db,mails,now),fetcher,now);sent+=m.sent||0;failed+=m.failed||0;unknown+=m.unknown||0;error=error||m.error||'';}
  return {sent,failed,unknown,dismissed,blocked,error};
}
async function deliverRelay(env,db,queued,fetcher,now) {
  if (!queued.length) return {sent:0,failed:0,unknown:0};
  if (!env.GAS_URL || !env.SYNC_KEY) {
    for (const q of queued) await scheduleDelivery(db,q.item,'hold',new Date(now).toISOString());
    return {sent:0,failed:0,skipped:'GAS_URL / SYNC_KEY が未設定'};
  }
  let sent=0,failed=0,unknown=0,dismissed=0,blocked=0,error=''; const meets=[],began=Date.now();
  // 「送信中」にするのは、その束を送る直前。Every item keeps the same durable key across safe retries.
  for (const chunk of chunks(queued)) {
   const batch=[];
   for (const q of chunk) {
    if(q.item.notice?.type==='schedule') {
      let hold=false;
      for(const t of q.item.notice.targets||[]) if(await db.prepare("select 1 from lessons where id = ? and askedAt = ? and noticeState = 'hold'").bind(t.id,t.askedAt).first())hold=true;
      if(hold){blocked++;continue;}
    }
    if (!(await currentNotice(db,q.item,now))) {
      await db.prepare("update effects set status = 'dismissed', error = '対象が変更・完了・取消し済み、または送信対象外' where id = ? and status in ('pending','failed') and deliveryState not in ('unknown','sending')").bind(q.id).run();
      dismissed++; continue;
    }
    const key=await claim(db,q,now+Date.now()-began); if(key) batch.push({...q,key}); // 送り始めた時刻は束ごと（長い送信の途中を「止まった」と見ないため）
   }
    if(!batch.length) continue;
    let payload=null,transport='';
    const attached=await Promise.all(batch.map(async q=>q.item.kind==='mail'&&Array.isArray(q.item.attachFiles)?(await Promise.all(q.item.attachFiles.slice(0,3).map(id=>mailAttachment(env,db,id).catch(()=>null)))).filter(Boolean):null));
    try {
      const res=await fetcher(env.GAS_URL,{method:'POST',headers:{'Content-Type':'application/json'},redirect:'follow',
        body:JSON.stringify({action:'effects',key:env.SYNC_KEY,items:batch.map((q,i)=>{const {testOnly,audience,held,notice,attachFiles,...item}=q.item;return {...item,...(attached[i]&&attached[i].length?{attachments:[...(item.attachments||[]),...attached[i]]}:{}),deliveryId:q.key};})})});
      payload=await res.json().catch(()=>null);
      if (!res.ok || !payload || payload.error) transport=payload?.error||'HTTP '+res.status;
    } catch(err) { transport=String(err?.message||err); }
    const backs=payload?.writebacks||[], fs=payload?.failed||[], numbered=fs.length>0&&fs.every(f=>Number.isInteger(f.index));
    for (const table of ['lessons','meetings']) for (const w of backs) if (w.marker && w.eventId) await db.prepare('update '+table+" set calendarEventId = ?, meetUrl = case when ? <> '' then ? else meetUrl end where calendarEventId = ? or calendarEventId = ? || '@google.com'")
      .bind(String(w.eventId),String(w.meetUrl||''),String(w.meetUrl||''),String(w.marker),String(w.marker)).run();
    for (const [pos,q] of batch.entries()) {
      const matches=(payload?.results||[]).filter(r=>r.id===q.key);
      let state='unknown',err=transport||'通知単位の送信結果を確認できません。再送前に送信先を確認してください';
      if (!transport && matches.length===1 && ['sent','failed','unknown'].includes(matches[0].status)) {state=matches[0].status;err=matches[0].error||'';}
      // 項目ごとの結果が読めないときは、failed の番号（gas-effects。2026-10-14 本人）で、失敗した項目だけを失敗にする
      else if (!transport && numbered) {
        const f=fs.find(x=>x.index===pos);
        if (f) {state=f.status==='unknown'?'unknown':'failed';err=f.error||'送信に失敗しました';}
        else if (payload?.done===batch.length-fs.length) {state='sent';err='';}
      }
      // Legacy relay: only an unambiguous complete success or a single identified failure is usable.
      else if (!transport && !Array.isArray(payload?.results)) {
        if (!fs.length && payload?.done===batch.length) {state='sent';err='';}
        else if (batch.length===1 && fs.length===1 && fs[0].kind===q.item.kind) {state=q.item.kind==='mail'?'unknown':'failed';err=fs[0].error||'送信に失敗しました';}
      }
      if (q.item.kind==='calendarCreate' && state==='sent' && !backs.some(w=>w.marker===q.item.marker)) {state='failed';err='カレンダーの予定 ID が返りませんでした';}
      if (state!=='sent' && isAlreadyMade(q.item,err)) {
        state='sent';err='';
        const eventId=q.item.body.id+'@google.com';
        for (const table of ['lessons','meetings']) await db.prepare('update '+table+' set calendarEventId = ? where calendarEventId = ?').bind(eventId,String(q.item.marker)).run();
        if (q.item.wantMeet) meets.push({kind:'calendarMeet',eventId,audience:'calendar'}); // Meet のリンクは書き戻せていないので取りに行く
      }
      if (state!=='sent' && isAlreadyGone(q.item,err)) {state='sent';err='';}
      if (state==='unknown' && isLockTimeout(q.item,err)) {state='failed';err=LOCK_BUSY;await db.prepare("update effects set deliveryKey = '' where id = ?").bind(q.id).run();}
      const at=new Date(now).toISOString();
      await db.prepare("update effects set status = ?, deliveryState = ?, error = ?, sentAt = ? where id = ? and deliveryState = 'sending'")
        .bind(state==='sent'?'sent':'failed',state,err.slice(0,300),state==='sent'?at:'',q.id).run();
      await scheduleDelivery(db,q.item,state,at);
      // 雇用契約書のメール（本人がメールでの受け取りを希望）が送れたら、その時刻で交付を記録する。発行した同じ版だけ
      const cd=q.item.contractDelivery;
      if(state==='sent'&&cd?.id){
       const u=await db.prepare("update employmentContracts set deliveredAt=?,deliveryNote=?,updatedAt=?,version=version+1 where id=? and status='issued' and deliveredAt='' and contentHash=? and method='electronic'")
        .bind(at,'システムのメールで契約書の全文を '+String(cd.recipient||'')+' へ送付',at,String(cd.id),String(cd.hash||'')).run();
       if(u.meta?.changes)await db.prepare("insert or ignore into employmentEvents(contractId,action,actualAt,recordedAt,actorId,actorName,detail,contractVersion) select id,'交付を記録',?,?,'system','システム',?,version from employmentContracts where id=?")
        .bind(at,at,JSON.stringify({method:'electronic',recipient:String(cd.recipient||''),note:'システムのメールで送付'}),String(cd.id)).run();
      }
      if(state==='sent')sent++;else if(state==='unknown')unknown++;else failed++;
      if(err)error=err;
    }
  }
  if(meets.length){const m=await deliverRelay(env,db,await recordEffects(db,meets,now),fetcher,now);sent+=m.sent||0;failed+=m.failed||0;unknown+=m.unknown||0;error=error||m.error||'';}
  return {sent,failed,unknown,dismissed,blocked,error};
}
