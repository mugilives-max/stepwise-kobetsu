import { esc } from '/assets/v2/api.js';
// Groups match the server boundary; siblings, periods and approval states never merge.
// bare: 説明の文字（生徒・期間・状態）を付けず、ボタンだけ。生徒が複数のときは名前をボタンに（保護者の承認の画面）
// icon: ボタンの頭に付けるアイコン（保護者の画面では請求書・領収書と同じ書類のアイコン。2026-11-30 本人「請求書とか領収書みたいにアイコンがあるといい」）
export function agreementDocumentButtons(lines,{label='印刷・PDF保存',bare=false,icon=''}={}) {
  const groups=new Map();
  for(const l of lines) {
    const k=JSON.stringify([l.studentId,l.startDate,l.endDate,l.status]);
    if(!groups.has(k))groups.set(k,[]);groups.get(k).push(l);
  }
  return [...groups.values()].map(ls=>{
    const l=ls[0], refs=ls.map(x=>({id:x.id,version:x.version}));
    const detail=(l.studentName?l.studentName+'・':'')+l.startDate+'〜'+l.endDate+'・'+({draft:'下書き',proposed:'案',approved:'控え',declined:'見送り'}[l.status]||'記録');
    if(bare)return '<button type="button" class="'+(icon?'btn':'small-btn')+'" data-action="agreement-doc" data-refs="'+esc(JSON.stringify(refs))+'">'+(icon?icon+' ':'')+esc(groups.size>1&&l.studentName?l.studentName.split(' ').pop()+'の'+label:label)+'</button>';
    return '<p class="small"><button type="button" data-action="agreement-doc" data-refs="'+esc(JSON.stringify(refs))+'">'+esc(label)+'</button> '+esc(detail)+'</p>';
  }).join('');
}
// Reserve a tab synchronously from the click; keep unsaved inputs in the source page.
// LINE などのアプリの中のブラウザは新しいタブを黙って開かず、blob: の URL へ移ると「外部アプリケーションを開こうとしています」になって開けない
// （2026-11-30 本人「『書面を見る』から『許可する』で表示できない」）。そこで、その画面の上に書面を重ねて見せ、「閉じる」で元の画面に戻る（入力も残る）
// A4 の書面を画面の幅に縮めて見せる。CSS の zoom は iPhone（WebKit）で行の高さが崩れて文字が重なるので使わず、
// 書面を元の幅のまま描いて iframe ごと transform で縮め、外側の箱でスクロールする（2026-11-30 本人「表示できたが、書式が乱れている」）
export function fitDocFrame(f, wrap){
  f.setAttribute('scrolling','no');
  const fit=()=>{const d=f.contentDocument;if(!d||!d.documentElement)return;const el=d.documentElement,avail=wrap.clientWidth;el.style.setProperty('-webkit-text-size-adjust','100%');el.style.setProperty('text-size-adjust','100%'); /* iPhone が文字だけ大きくして行が重なるのを止める */
    f.style.transform='';f.style.margin='0';f.style.width=avail+'px';
    const W=Math.max(el.scrollWidth,d.body?d.body.scrollWidth:0);
    if(W>avail){f.style.width=W+'px';const H=el.scrollHeight,s=avail/W;f.style.height=H+'px';f.style.transformOrigin='0 0';f.style.transform='scale('+s+')';f.style.marginBottom=(H*s-H)+'px';f.style.marginRight=(W*s-W)+'px';}
    else{f.style.height=el.scrollHeight+'px';}};
  f.addEventListener('load',()=>{fit();setTimeout(fit,300);});
}
function showInPage(html){
  const box=document.createElement('div');box.className='doc-overlay';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','書面');
  box.innerHTML='<div class="doc-ov-bar"><button type="button" class="doc-ov-close">閉じる</button></div>';
  const wrap=document.createElement('div');wrap.className='doc-fit';box.appendChild(wrap);
  const f=document.createElement('iframe');f.className='doc-ov-frame';f.title='書面';fitDocFrame(f,wrap);f.srcdoc=html;wrap.appendChild(f);
  const close=()=>{box.remove();document.documentElement.classList.remove('doc-ov-open');};
  box.querySelector('.doc-ov-close').addEventListener('click',close);
  document.documentElement.classList.add('doc-ov-open');document.body.appendChild(box);box.querySelector('.doc-ov-close').focus();
}
const inApp=()=>/\bLine\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(navigator.userAgent||'');
export function openAgreementDocument(request,onError) {
  if(inApp()){Promise.resolve().then(request).then(r=>{if(!r.ok)throw new Error(r.error?.message||'書面を開けませんでした');showInPage(r.html);}).catch(e=>onError(e.message||'通信できませんでした。もう一度お試しください。'));return;}
  const win=window.open('','_blank');
  if(!win){onError('書面のタブを開けませんでした。ポップアップを許可して、もう一度お試しください。');return;}
  win.opener=null;
  win.document.title='受講計画書を読み込み中';
  win.document.body.textContent='書面を読み込んでいます…';
  Promise.resolve().then(request).then(r=>{
    if(!r.ok)throw new Error(r.error?.message||'書面を開けませんでした');
    if(win.closed)return;
    const url=URL.createObjectURL(new Blob([r.html],{type:'text/html'}));
    win.location.replace(url);
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }).catch(e=>{if(!win.closed)win.close();onError(e.message||'通信できませんでした。もう一度お試しください。');});
}
