// 塾の公式 LINE（docs/LINE.md。0046_line.sql）。2026-11-29 本人「公式ラインの方の構築に取り掛かっていきたい」
// 段 1「つなぐ」: 友だち追加した保護者・公式アカウントを招いたグループと、Stepwise の家族を結びつける。送るのは段 2 から（ここでは結びつけの返事だけ）
//  line/webhook        … LINE からの知らせ（署名 X-Line-Signature を LINE_CHANNEL_SECRET で確かめる）。follow・unfollow・join・leave・message
//                         番号（6 けた）が届いたら家族と結びつけ、Reply API（通数に数えない）で返事をする。ほかの文には返事をしない（代表が LINE Official Account Manager のチャットで読む）
//  family/line         … 保護者ページ（アカウント）。結びついている LINE と、友だち追加のリンク
//  family/line/code    … 結びつけの番号を出す（30 分・1 回だけ）
//  family/line/unlink  … 保護者が外す
//  admin/line/list・admin/line/unlink … 代表（契約者の画面）。グループの確認と授業のお知らせの切り替えは line-group.mjs
//  family/line/claim  … 専用リンク（#line-link=…）を開いてログインした保護者の家族と、その LINE をつなぐ。リンクは友だち追加のときに Stepwise が返事で送る
//                         （LINE_FOLLOW_LINK = '1' のとき。公式アカウントのあいさつメッセージは止めて 1 通にする。2026-11-29 本人「作る」）。7 日・1 回だけ。「リンク」と送れば出し直す
//  admin/line/staff/invite … 代表だけ：登録済みの講師に、友だち追加のリンクと合言葉をメールで送る。講師が合言葉をトークに送るとつながる（line-staff-code.mjs。招待メールにも同じ案内が入る）
//  admin/line/staff・admin/line/staff/link・admin/line/staff/unlink … 代表だけ：講師と LINE をつなぐ・外す（給与の知らせが届く。docs/LINE.md 13 章）
//  admin/line/link    … 代表が、友だち追加した人（まだ家族とつながっていない LINE）を家族とつなぐ。保護者は友だち追加するだけでよい
//                         （2026-11-29 本人「保護者ページで番号を出すのは得策ではない…保護者の手間になりますし、それを説明するのも労力」）。番号での結びつけも残す
// 秘密: LINE_CHANNEL_SECRET・LINE_CHANNEL_ACCESS_TOKEN（wrangler secret。本人が入れる）。LINE_OA_ID（@ で始まる ID）。
// 保護者に見せるのは LINE_FAMILY_OPEN = '1' のときだけ（友だち追加のお願いは 12 月の規約の説明のあと。issues/stepwise-official-line）。テスト用の家族にはいつでも見せる
import { fail, audit, newId, iso, CONTRACTOR } from './util.mjs';
import { requireFamily } from './family.mjs';
import { requireStaff, requireOwner } from './staff.mjs';
import { storeMessage } from './line-inbox.mjs';
import { lineRecipients, lineLabel } from './line-send.mjs';
import { staffCodeOf, staffLineGuide, closeStaffCodes, liveStaffCode, liveStaffCodes } from './line-staff-code.mjs';
import { liveStudentCode, closeStudentCodes } from './line-student.mjs';
import { recordEffects, deliverEffects } from './effects.mjs';
import { isLive } from './accounts.mjs';
import { sha256Hex } from './util.mjs';
import { FAMILY_URL, staffNotice } from './schedule.mjs';

const CODE_MINUTES = 30;
const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));

export const lineReady = env => !!(env.LINE_CHANNEL_SECRET && env.LINE_CHANNEL_ACCESS_TOKEN);
const addUrl = env => env.LINE_OA_ID ? 'https://line.me/R/ti/p/' + encodeURIComponent(String(env.LINE_OA_ID)) : '';
// LINE_FAMILY_OPEN_IDS: 全体に開く前に、先に案内する家族（家族 ID をカンマ区切り。2026-11-29 本人「明日できれば…保護者に公式 LINE の連絡先を渡して」）
const openIds = env => String(env.LINE_FAMILY_OPEN_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
const openFor = (env, fam) => lineReady(env) && (String(env.LINE_FAMILY_OPEN || '') === '1' || Number(fam.testOnly) === 1 || (!!fam.id && openIds(env).includes(String(fam.id))));

export async function lineSignatureOk(secret, raw, signature) {
  if (!secret || !signature) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = b64(await crypto.subtle.sign('HMAC', key, raw));
  if (mac.length !== signature.length) return false;
  let d = 0; for (let i = 0; i < mac.length; i++) d |= mac.charCodeAt(i) ^ signature.charCodeAt(i);
  return d === 0;
}

// 全角の数字・空白・ハイフンを外して 6 けたなら番号
export const codeOf = text => { const s = String(text || '').replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)).replace(/[\s\-ー－]/g, ''); return /^\d{6}$/.test(s) ? s : ''; };

async function lineApi(env, path, body, fetcher = fetch) {
  try {
    const r = await fetcher('https://api.line.me/v2/bot/' + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return r.ok ? (body ? {} : await r.json()) : null;
  } catch { return null; }
}
const reply = (env, token, text) => token ? lineApi(env, 'message/reply', { replyToken: token, messages: [{ type: 'text', text }] }) : null;
async function profileName(env, kind, id) {
  const p = await lineApi(env, kind === 'group' ? `group/${encodeURIComponent(id)}/summary` : `profile/${encodeURIComponent(id)}`);
  return p ? String(p.groupName || p.displayName || '').slice(0, 80) : '';
}

async function contactFor(c, kind, lineId) {
  let row = await c.db.prepare('select * from lineContacts where lineId = ?').bind(lineId).first();
  if (!row) {
    const now = iso(c.now), id = newId('lc');
    await c.db.prepare("insert into lineContacts (id, kind, lineId, status, createdAt, updatedAt) values (?, ?, ?, 'pending', ?, ?)").bind(id, kind, lineId, now, now).run();
    row = await c.db.prepare('select * from lineContacts where id = ?').bind(id).first();
  }
  return row;
}

// 友だち追加のあいさつは公式アカウントのあいさつメッセージ（在籍の保護者と体験の相談の両方に向けた 1 通。2026-11-29 本人）。Stepwise は返さない（2 通にしない）
const GREET_GROUP = 'ステップワイズです。ご招待ありがとうございます。塾からの連絡を、このグループにお送りすることがあります。';
const LINKED_GROUP = 'このグループを、塾からの連絡の届け先として登録しました。金額のお知らせは、保護者の方 1 人ずつにお送りします。'; // 番号で結びつけたときの返事だけ（代表がつないだときは何も送らない）
const LINKED_USER = 'この LINE で、塾からのお知らせ（授業の日程・前日のお知らせ・請求など）を受け取れるようになりました。';
const LINKED_STAFF = 'この LINE で、塾からの給与のお知らせを受け取れるようになりました（メールにも同じお知らせが届きます）。';
const CLAIM_DAYS = 7;
const followLink = env => String(env.LINE_FOLLOW_LINK || '') === '1';
const AGAIN = new Set(['リンク', 'りんく', 'つなぐ', 'ログイン']); // 専用リンクを出し直す言葉
// その LINE だけの専用リンク（保護者ページにログインして開くと、この LINE とその家族がつながる）
async function claimUrl(c, row) {
  const token = newId('ll').slice(3) + newId('x').slice(2), now = iso(c.now);
  await c.db.prepare('insert into lineClaims (tokenHash, contactId, expiresAt, createdAt) values (?, ?, ?, ?)').bind(sha256Hex(token), row.id, iso(c.now + CLAIM_DAYS * 86400e3), now).run();
  return FAMILY_URL + '#line-link=' + token;
}
export const welcomeText = url => `ステップワイズ個別指導です。友だち追加ありがとうございます。\n\n在籍中の保護者の方は、下のリンクから保護者ページにログインしてください。この LINE に、授業の日程や前日のお知らせ、請求のお知らせが届くようになります（この LINE 専用のリンクです。${CLAIM_DAYS} 日間有効）。\n${url}\n\n体験・ご相談の方は、このトークでお気軽にご連絡ください。`;
const againText = url => `保護者ページにログインするリンクです（この LINE 専用。${CLAIM_DAYS} 日間有効）。\n${url}`;

// 代表への知らせ（2026-12-01 本人「友だち追加したタイミングとかでこちらに通知が届くとありがたい。公式ラインのアプリだと相手からメッセージが届くまでトーク画面って表示されないから気付きづらい」）。
// 友だち追加・グループへの招待・家族とつながった・ブロック（友だち解除）を、教室管理者にメールで 1 通ずつ知らせる
const nameOf = r => (r && r.displayName) || '名前なし';
async function familyLabel(c, familyId) { const f = await c.db.prepare(`select ${CONTRACTOR('f')} label from families f where f.id = ?`).bind(familyId).first(); return f ? String(f.label || '') : ''; }
// その LINE がつながっている相手（家族か講師）
async function partyLabel(c, r) {
  if (r.staffId) { const s = await c.db.prepare('select name from staff where id = ?').bind(r.staffId).first(); return s ? `講師の${s.name}さん` : '講師'; }
  if (r.studentId) { const s = await c.db.prepare('select familyName, givenName from students where id = ?').bind(r.studentId).first(); return s ? `生徒の${[s.familyName, s.givenName].filter(Boolean).join(' ')}さん` : '生徒'; }
  const fam = r.familyId ? await familyLabel(c, r.familyId) : ''; return fam ? fam + 'さんの家族' : '家族';
}
// つながった家族に「LINE がつながってから」の請求の依頼が待っていれば、その一言（cf/v2/clerk.mjs の waitLine）
async function waitingInvoices(c, familyId) {
  const rows = (await c.db.prepare("select title, action from clerkWork where status = 'open' and action <> ''").all()).results
    .filter(w => { try { const a = JSON.parse(w.action); return a && a.type === 'confirmInvoice' && a.waitLine && a.familyId === familyId; } catch { return false; } });
  return rows.length ? `\n事務員に頼んでいる「${rows.map(w => w.title).join('」「')}」は、次の朝 7:00 に事務員が確定し、LINE でお知らせします。` : '';
}
async function noticeLinked(c, row, familyId, how) {
  const fam = await familyLabel(c, familyId);
  await staffNotice(c, `【LINE】${nameOf(row)}さんがつながりました`, `${row.kind === 'group' ? 'グループ' : '公式 LINE の友だち'}「${nameOf(row)}」が、${fam ? fam + 'さんの家族' : '家族'}とつながりました（${how}）。${row.kind === 'group' ? '管理画面の「LINE の連絡」から、このグループに連絡を送れます（自動では何も届きません）。' : `これから塾のお知らせがこの LINE に届きます。${await waitingInvoices(c, familyId)}`}`);
}

// 登録済みの講師への案内のメール（会話の下見でも同じ文を見せる。mcp-invites.mjs）
export const STAFF_LINE_SUBJECT = '【ステップワイズ】公式 LINE の連携のご案内';
export const staffLineMailBody = text => text + '\n\n心当たりがない場合は、このメールを破棄してください。';
// 生徒が合言葉を送ってきたとき（line-student.mjs）。生徒の合言葉でなければ null（講師の合言葉として見る）
const LINKED_STUDENT = 'この LINE で、塾からの授業のお知らせ（決まった授業・変更・前の日のお知らせ）を受け取れるようになりました。\n\nお休みや日時の変更は、生徒のページか、保護者の方から連絡してください（この LINE に書くだけでは、授業は変わりません）。';
async function linkByStudentCode(c, ev, lineId, code) {
  const now = iso(c.now), say = text => reply(c.env, ev.replyToken, text), hit = await liveStudentCode(c.db, sha256Hex(code), now);
  if (!hit) return null;
  const row = await contactFor(c, 'user', lineId);
  if (row.status === 'linked') { await say('この LINE は、もうほかの方（ご家族・講師・生徒）としてつながっています。教室へご連絡ください。'); return 'badCode'; }
  const name = row.displayName || await profileName(c.env, 'user', lineId), who = [hit.familyName, hit.givenName].filter(Boolean).join(' ');
  const r = await c.db.prepare("update lineContacts set studentId = ?, familyId = '', staffId = '', status = 'linked', linkedAt = ?, displayName = ?, updatedAt = ? where id = ? and status <> 'linked' and exists (select 1 from lineStudentCodes k where k.codeHash = ? and k.usedAt = '') and not exists (select 1 from lineContacts x where x.studentId = ? and x.status = 'linked')").bind(hit.studentId, now, name, now, row.id, hit.codeHash, hit.studentId).run();
  if (!r.meta || !r.meta.changes) { await say('この合言葉は使えません。教室へご連絡ください。'); return 'badCode'; }
  await closeStudentCodes(c, hit.studentId);
  await c.db.prepare("update lineClaims set usedAt = ? where contactId = ? and usedAt = ''").bind(now, row.id).run(); // あいさつで届いた保護者用のリンクは使えなくする
  c.actor = { kind: 'line', id: row.id };
  await audit(c, 'lineLinked', hit.studentId, { kind: 'student', contact: row.id, by: 'code' });
  await say(LINKED_STUDENT);
  await staffNotice(c, `【LINE】生徒の${who}さんがつながりました`, `公式 LINE の友だち「${name || '名前なし'}」が、合言葉で生徒の${who}さんとつながりました。\nこれからの授業は、ホームの「生徒への知らせ」で文を見て送ってください（まだ何も送っていません）。\n心当たりのない LINE なら、生徒の「基本情報」で外してください。`);
  return 'linkedStudent';
}
// 講師が合言葉を送ってきたとき（1 対 1 のトークだけ）
async function linkByStaffCode(c, ev, lineId, code) {
  const now = iso(c.now), say = text => reply(c.env, ev.replyToken, text);
  const row = await contactFor(c, 'user', lineId), hit = await liveStaffCode(c.db, sha256Hex(code), now);
  if (row.staffId && row.status === 'linked') { await say('この LINE は、もう講師の方としてつながっています。'); return 'alreadyStaff'; }
  if (!hit) { await say('合言葉が見つからないか、期限が切れています。合言葉を確かめて、もう一度送ってください。うまくいかないときは、教室へご連絡ください。'); return 'badCode'; }
  if (row.status === 'linked') { await say('この LINE は、ご家族か生徒としてつながっています。講師としてつなぐときは、教室へご連絡ください。'); return 'badCode'; }
  const name = row.displayName || await profileName(c.env, 'user', lineId);
  const r = await c.db.prepare("update lineContacts set staffId = ?, familyId = '', status = 'linked', linkedAt = ?, displayName = ?, updatedAt = ? where id = ? and status <> 'linked' and exists (select 1 from lineStaffCodes k where k.codeHash = ? and k.usedAt = '') and not exists (select 1 from lineContacts x where x.staffId = ? and x.status = 'linked')").bind(hit.staffId, now, name, now, row.id, hit.codeHash, hit.staffId).run();
  if (!r.meta || !r.meta.changes) { await say('この合言葉は使えません。教室へご連絡ください。'); return 'badCode'; }
  await closeStaffCodes(c, hit.staffId);
  c.actor = { kind: 'line', id: row.id };
  await audit(c, 'lineLinked', hit.staffId, { kind: 'staff', contact: row.id, by: 'code' });
  await say(LINKED_STAFF);
  await staffNotice(c, `【LINE】講師の${hit.name}さんがつながりました`, `公式 LINE の友だち「${name || '名前なし'}」が、メールの合言葉で講師の${hit.name}さんとつながりました。これから給与のお知らせが、メールとこの LINE に届きます。\n心当たりのない LINE なら、管理画面の「設定」→「スタッフ」で${hit.name}さんを開いて外してください。`);
  return 'linkedStaff';
}

async function onEvent(c, ev) {
  const src = ev.source || {}, kind = src.type === 'group' ? 'group' : src.type === 'user' ? 'user' : '';
  const lineId = kind === 'group' ? src.groupId : src.userId;
  if (!kind || !lineId) return 'skip';
  const now = iso(c.now);
  if (ev.type === 'follow' || ev.type === 'join') {
    const row = await contactFor(c, kind, lineId);
    // グループは、招き直されたら代表がつなぎ直すまで送れない（間に顔ぶれや家族が変わっていることがある）
    if (row.status !== 'pending' && kind === 'group' && row.status !== 'linked') await c.db.prepare("update lineContacts set familyId = '', status = 'pending', linkedAt = '', lessonNotice = 0, updatedAt = ? where id = ?").bind(now, row.id).run();
    else if (row.status === 'left') await c.db.prepare("update lineContacts set status = case when familyId <> '' then 'unlinked' else 'pending' end, updatedAt = ? where id = ?").bind(now, row.id).run();
    if (!row.displayName) { const n = await profileName(c.env, kind, lineId); if (n) await c.db.prepare('update lineContacts set displayName = ?, updatedAt = ? where id = ?').bind(n, now, row.id).run(); } // 代表が名前を見て家族とつなぐ（admin/line/link）
    if (kind === 'group') await reply(c.env, ev.replyToken, GREET_GROUP); // グループに招かれたときだけ案内（あいさつメッセージはグループには出ない）
    else if (followLink(c.env)) { const cur = await c.db.prepare('select * from lineContacts where id = ?').bind(row.id).first(); if (cur.status !== 'linked') await reply(c.env, ev.replyToken, welcomeText(await claimUrl(c, cur))); } // 専用リンクつきのあいさつ（1 通。Reply は通数に数えない）
    const cur = await c.db.prepare('select * from lineContacts where id = ?').bind(row.id).first();
    const party = await partyLabel(c, cur);
    await staffNotice(c, kind === 'group' ? `【LINE】グループに招かれました：${nameOf(cur)}` : `【LINE】友だち追加：${nameOf(cur)}さん`,
      (kind === 'group' ? `公式 LINE が、グループ「${nameOf(cur)}」に招かれました。` : `「${nameOf(cur)}」さんが公式 LINE を友だち追加しました。`)
      + (cur.status === 'linked' ? `${party}とつながっています。`
        : cur.familyId ? `前に${party}とつながっていた LINE です。管理画面の契約者の「LINE」でつなぎ直せます。`
        : kind === 'user' && followLink(c.env) ? '保護者ページにログインするリンクを返事で送りました。保護者がログインすると家族とつながり、もう一度お知らせします。体験・相談の方なら、そのままトークでやり取りできます。講師なら、管理画面の「設定」→「スタッフ」でその講師を開いてつなげます。急ぐときは、管理画面の契約者の「LINE」から、つなぐ家族を選べます。'
        : 'まだ家族とつながっていません。管理画面の契約者の「LINE」から、つなぐ家族を選べます。'));
    return ev.type;
  }
  if (ev.type === 'unfollow' || ev.type === 'leave') {
    const before = await c.db.prepare('select * from lineContacts where lineId = ?').bind(lineId).first();
    await c.db.prepare("update lineContacts set status = 'left', staffId = '', studentId = '', lessonNotice = 0, updatedAt = ? where lineId = ?").bind(now, lineId).run();
    await audit(c, 'lineLeft', lineId.slice(0, 8), { kind });
    if (before && before.status !== 'left') { const party = await partyLabel(c, before); await staffNotice(c, kind === 'group' ? `【LINE】グループから外れました：${nameOf(before)}` : `【LINE】ブロック・友だち解除：${nameOf(before)}さん`, `${kind === 'group' ? `公式 LINE がグループ「${nameOf(before)}」から外れました。` : `「${nameOf(before)}」さんが公式 LINE をブロックしたか、友だちから外しました。`}${before.status === 'linked' ? before.staffId ? `${party}への給与のお知らせは、この LINE には届かなくなります（メールは届きます）。友だち追加し直したら、スタッフの画面でつなぎ直してください。` : kind === 'group' ? `${party}のグループには、管理画面から送れなくなります。送るときは、グループに招き直して、契約者の「LINE」でつなぎ直してください。` : `${party}へのお知らせは、この LINE には届かなくなります（ほかに LINE が無ければメールで届きます）。` : ''}`); }
    return ev.type;
  }
  if (ev.type !== 'message' || !ev.message) return 'skip';
  const code = ev.message.type === 'text' ? codeOf(ev.message.text) : '';
  // 番号でない文には返事をしない。個別のトークの文だけ残し（段 4。line-inbox.mjs）、代表が Stepwise か公式アカウントのチャットで読む。グループの会話は残さない
  if (!code) {
    if (kind !== 'user') return 'skip';
    const word = ev.message.type === 'text' ? staffCodeOf(ev.message.text) : '';
    if (word) return await linkByStudentCode(c, ev, lineId, word) || linkByStaffCode(c, ev, lineId, word); // 合言葉は届いた文に残さない
    const who = await contactFor(c, kind, lineId);
    if (followLink(c.env) && who.status !== 'linked' && ev.message.type === 'text' && AGAIN.has(String(ev.message.text || '').trim())) { await reply(c.env, ev.replyToken, againText(await claimUrl(c, who))); return 'claimLink'; }
    if (!who.displayName) { const n = await profileName(c.env, kind, lineId); if (n) { await c.db.prepare('update lineContacts set displayName = ?, updatedAt = ? where id = ?').bind(n, now, who.id).run(); who.displayName = n; } } // 体験の相談の方も、誰からか分かるように
    await storeMessage(c, who, ev);
    return 'stored';
  }
  // グループでは、1 人の userId ではなくグループを家族と結びつける
  const row = await contactFor(c, kind, lineId);
  if (row.staffId || row.studentId) { await reply(c.env, ev.replyToken, 'この LINE は講師か生徒の方としてつながっています。ご家族としてつなぐときは、教室へご連絡ください。'); return 'badCode'; }
  const hit = await c.db.prepare('select * from lineLinkCodes where code = ?').bind(code).first();
  if (!hit || hit.usedAt || hit.expiresAt < now) {
    await reply(c.env, ev.replyToken, '番号が見つからないか、期限（30 分）が切れています。保護者ページでもう一度番号を出して、送り直してください。');
    return 'badCode';
  }
  const fam = await c.db.prepare('select id from families where id = ?').bind(hit.familyId).first();
  if (!fam) return 'badCode';
  const name = row.displayName || await profileName(c.env, kind, lineId);
  await c.db.prepare("update lineContacts set familyId = ?, status = 'linked', linkedAt = ?, displayName = ?, updatedAt = ? where id = ?").bind(fam.id, now, name, now, row.id).run();
  await c.db.prepare('update lineLinkCodes set usedAt = ?, usedBy = ? where code = ?').bind(now, row.id, code).run();
  c.actor = { kind: 'line', id: row.id };
  await audit(c, 'lineLinked', fam.id, { kind, contact: row.id });
  await reply(c.env, ev.replyToken, kind === 'group' ? LINKED_GROUP : LINKED_USER);
  await noticeLinked(c, { ...row, displayName: name }, fam.id, '保護者ページの番号で');
  return 'linked';
}

// LINE からの知らせ（index.mjs が JSON の道より先に呼ぶ）
export async function handleLineWebhook(request, env, ctx) {
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (request.method !== 'POST') return json(405, { ok: false });
  if (!lineReady(env) || !env.DB2) return json(503, { ok: false, error: 'line not configured' });
  const raw = await request.arrayBuffer();
  if (raw.byteLength > 1_000_000) return json(413, { ok: false });
  if (!await lineSignatureOk(env.LINE_CHANNEL_SECRET, raw, request.headers.get('x-line-signature') || '')) return json(401, { ok: false });
  let body; try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json(400, { ok: false }); }
  const c = { env, db: env.DB2, now: Date.now(), effects: [], actor: { kind: 'line', id: 'webhook' }, userAgent: 'line' };
  const out = [];
  for (const ev of Array.isArray(body.events) ? body.events.slice(0, 50) : []) {
    try { out.push(await onEvent(c, ev)); } catch (e) { console.error('line event', e && e.stack || e); out.push('error'); }
  }
  // 代表への知らせ（staffNotice のメール）を送る。応答は待たせない
  if (c.effects.length) {
    try {
      const queued = await recordEffects(env.DB2, c.effects, c.now);
      const finish = deliverEffects(env, env.DB2, queued, fetch, c.now).catch(e => console.error('line notice', e && e.stack || e));
      if (ctx && ctx.waitUntil) ctx.waitUntil(finish); else await finish;
    } catch (e) { console.error('line notice', e && e.stack || e); }
  }
  return json(200, { ok: true, handled: out }); // LINE の「検証」ボタン（events が空）にも 200
}

const contactView = r => ({ id: r.id, kind: r.kind, displayName: r.displayName, status: r.status, linkedAt: r.linkedAt, ...(r.kind === 'group' ? { lessonNotice: Number(r.lessonNotice) === 1 } : {}) });

export const lineRoutes = {
  'family/line': async (c, b) => {
    const me = await requireFamily(c, b);
    const fam = await c.db.prepare('select id, testOnly from families where id = ?').bind(me.id).first();
    const open = openFor(c.env, fam || {});
    const rows = open ? (await c.db.prepare("select * from lineContacts where familyId = ? and status = 'linked' order by linkedAt").bind(me.id).all()).results : [];
    // 生徒本人の LINE（代表がつないだもの）。全体に開く前でも出し、保護者がいつでも止められるようにする
    const kids = (await c.db.prepare("select l.id, l.displayName, s.id studentId, s.familyName, s.givenName from lineContacts l join students s on s.id = l.studentId where s.familyId = ? and l.status = 'linked' order by s.createdAt").bind(me.id).all()).results;
    return { open, students: kids.map(k => ({ id: k.id, studentId: k.studentId, name: [k.familyName, k.givenName].filter(Boolean).join(' '), displayName: k.displayName })), addUrl: open ? addUrl(c.env) : '', oaId: open ? String(c.env.LINE_OA_ID || '') : '', contacts: rows.map(contactView) };
  },
  'family/line/code': async (c, b) => {
    const me = await requireFamily(c, b);
    const fam = await c.db.prepare('select id, testOnly from families where id = ?').bind(me.id).first();
    if (!openFor(c.env, fam || {})) fail('lineClosed', 'LINE でのお知らせは、まだ始まっていません');
    const now = iso(c.now), expiresAt = iso(c.now + CODE_MINUTES * 60e3);
    await c.db.prepare('delete from lineLinkCodes where familyId = ? and usedAt = ?').bind(me.id, '').run(); // 前に出した使っていない番号は消す
    let code = '';
    for (let i = 0; i < 20 && !code; i++) {
      const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000, v = String(n).padStart(6, '0');
      if (!await c.db.prepare('select 1 from lineLinkCodes where code = ?').bind(v).first()) code = v;
    }
    if (!code) fail('server', '番号を出せませんでした。もう一度お試しください', 500);
    await c.db.prepare('insert into lineLinkCodes (code, familyId, expiresAt, createdAt) values (?, ?, ?, ?)').bind(code, me.id, expiresAt, now).run();
    return { code, expiresAt, addUrl: addUrl(c.env), oaId: String(c.env.LINE_OA_ID || '') };
  },
  'family/line/claim': async (c, b) => {
    const me = await requireFamily(c, b);
    if (!lineReady(c.env)) fail('lineClosed', 'LINE でのお知らせは、まだ始まっていません');
    const now = iso(c.now), cl = await c.db.prepare('select * from lineClaims where tokenHash = ?').bind(sha256Hex(String(b.token || ''))).first();
    if (!cl || cl.usedAt || cl.expiresAt < now) fail('badLink', 'このリンクは使えません（期限が切れたか、使用済みです）。公式 LINE のトークで「リンク」と送ると、新しいリンクが届きます');
    const row = await c.db.prepare('select * from lineContacts where id = ?').bind(cl.contactId).first();
    if (!row || row.status === 'left') fail('badLink', 'この LINE は、公式アカウントの友だちから外れています。友だち追加し直してください');
    if (row.status === 'linked' && row.familyId !== me.id) fail('badLink', 'この LINE は、ほかのご家族か講師の方とつながっています。教室へご連絡ください');
    const fam = await c.db.prepare('select id, status from families where id = ?').bind(me.id).first();
    if (!fam || fam.status !== 'active') fail('badLink', 'このリンクは使えません。教室へご連絡ください');
    const name = row.displayName || await profileName(c.env, row.kind, row.lineId), fresh = row.status !== 'linked';
    await c.db.batch([
      c.db.prepare("update lineContacts set familyId = ?, status = 'linked', linkedAt = case when status = 'linked' then linkedAt else ? end, displayName = ?, updatedAt = ? where id = ?").bind(me.id, now, name, now, row.id),
      c.db.prepare("update lineClaims set usedAt = ?, familyId = ? where contactId = ? and usedAt = ''").bind(now, me.id, row.id),
    ]);
    await audit(c, 'lineLinked', me.id, { kind: row.kind, contact: row.id, by: 'claim' });
    if (fresh) await noticeLinked(c, { ...row, displayName: name }, me.id, '保護者ページのリンクから');
    if (fresh) { const queued = await recordEffects(c.db, [{ kind: 'line', to: [row.lineId], names: [name], familyId: me.id, text: LINKED_USER, notice: null, audience: 'family', held: !(await isLive(c)) }], c.now); c.queued = (c.queued || []).concat(queued); }
    return { displayName: name };
  },
  'family/line/unlink': async (c, b) => {
    const me = await requireFamily(c, b);
    const r = await c.db.prepare("update lineContacts set status = 'unlinked', updatedAt = ? where id = ? and familyId = ? and status = 'linked'").bind(iso(c.now), String(b.id || ''), me.id).run();
    if (!r.meta || !r.meta.changes) fail('notFound', 'つながっている LINE が見つかりません');
    await audit(c, 'lineUnlinked', me.id, { by: 'family', contact: b.id });
    return {};
  },
  'admin/line/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const rows = (await c.db.prepare(`select l.*, ${CONTRACTOR('f')} familyName from lineContacts l left join families f on f.id = l.familyId where l.status in ('linked', 'pending') and l.staffId = '' and l.studentId = '' order by l.status, familyName, l.linkedAt`).all()).results;
    return { ready: lineReady(c.env), open: String(c.env.LINE_FAMILY_OPEN || '') === '1', openIds: openIds(c.env), oaId: String(c.env.LINE_OA_ID || ''), contacts: rows.map(r => ({ ...contactView(r), familyId: r.familyId, familyName: r.familyName || '' })) };
  },
  // 代表の確認の一言に出す届け先（家族・生徒・計画の行・キャンセル料・請求・授業のどれかから家族を引く）。LINE でつながっていなければ notifyVia は空（メール）
  'admin/line/via': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const id = String(b.id || ''), q = {
      plan: 'select s.familyId f from planLines p join students s on s.id = p.studentId where p.id = ?',
      fee: 'select s.familyId f from cancellationFees x join students s on s.id = x.studentId where x.id = ?',
      invoice: 'select familyId f from invoices where id = ?',
      lesson: 'select s.familyId f from lessons l join students s on s.id = l.studentId where l.id = ?',
      student: 'select familyId f from students where id = ?' }[String(b.kind || '')];
    const familyId = b.familyId ? String(b.familyId) : q ? ((await c.db.prepare(q).bind(id).first()) || {}).f || '' : '';
    const l = await lineRecipients(c, familyId);
    return { notifyVia: l.length ? lineLabel(l) : '' };
  },
  'admin/line/link': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const row = await c.db.prepare('select * from lineContacts where id = ?').bind(String(b.contactId || '')).first();
    if (!row) fail('notFound', 'その LINE が見つかりません。画面を読み直してください', 404);
    if (row.status !== 'pending') fail('badStatus', row.status === 'linked' ? 'この LINE はもうほかの家族か講師とつながっています' : 'この LINE はブロックされたか、つなぎを外したものです', 409);
    const fam = await c.db.prepare('select id, status from families where id = ?').bind(String(b.familyId || '')).first();
    if (!fam || fam.status !== 'active') fail('notFound', '家族が見つかりません', 404);
    const now = iso(c.now), name = row.displayName || await profileName(c.env, row.kind, row.lineId);
    const r = await c.db.prepare("update lineContacts set familyId = ?, status = 'linked', linkedAt = ?, displayName = ?, updatedAt = ? where id = ? and status = 'pending'").bind(fam.id, now, name, now, row.id).run();
    if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
    await audit(c, 'lineLinked', fam.id, { kind: row.kind, contact: row.id, by: 'staff' });
    // つながったことを、その LINE に 1 通知らせる（切り替え前は送らない）。グループには送らない（代表が押して送る連絡だけ。line-group.mjs）
    const queued = row.kind === 'group' ? [] : await recordEffects(c.db, [{ kind: 'line', to: [row.lineId], names: [name], familyId: fam.id, text: LINKED_USER, notice: null, audience: 'family', held: !(await isLive(c)) }], c.now);
    c.queued = (c.queued || []).concat(queued);
    return { contact: { ...contactView({ ...row, status: 'linked', linkedAt: now, displayName: name }), familyId: fam.id }, notified: queued.length > 0 };
  },
  'admin/line/unlink': async (c, b) => {
    await requireStaff(c, b, 'manager');
    // グループは「まだつながっていない」に戻す（間違えてつないだときに、正しい家族へつなぎ直せるように）
    const r = await c.db.prepare("update lineContacts set status = case when kind = 'group' then 'pending' else 'unlinked' end, familyId = case when kind = 'group' then '' else familyId end, linkedAt = case when kind = 'group' then '' else linkedAt end, lessonNotice = 0, updatedAt = ? where id = ? and status = 'linked' and staffId = '' and studentId = ''").bind(iso(c.now), String(b.id || '')).run();
    if (!r.meta || !r.meta.changes) fail('notFound', 'つながっている LINE が見つかりません');
    await audit(c, 'lineUnlinked', String(b.id || ''), { by: 'staff' });
    return {};
  },
  // ---- 講師とのつなぎ（代表だけ。給与の額が届くので、教室管理者の役割だけでは変えられない） ----
  'admin/line/staff': async (c, b) => {
    await requireOwner(c, b);
    const rows = (await c.db.prepare("select * from lineContacts where kind = 'user' and (status = 'pending' or (status = 'linked' and staffId <> '')) order by createdAt desc").all()).results;
    return { ready: lineReady(c.env), codes: (await liveStaffCodes(c.db, iso(c.now))).map(k => ({ staffId: k.staffId, sentAt: k.createdAt, expiresAt: k.expiresAt })), contacts: rows.map(r => ({ ...contactView(r), staffId: r.staffId, addedAt: r.createdAt })) };
  },
  'admin/line/staff/link': async (c, b) => {
    await requireOwner(c, b);
    if (!lineReady(c.env)) fail('lineClosed', '公式 LINE がまだ使えません');
    const who = await c.db.prepare('select id, name, status, contractType from staff where id = ?').bind(String(b.staffId || '')).first();
    if (!who || who.status !== 'active' || who.contractType !== 'employee') fail('notFound', '利用中の講師だけ、LINE とつなげます', 404);
    if (await c.db.prepare("select 1 from lineContacts where staffId = ? and status = 'linked'").bind(who.id).first()) fail('already', 'この講師はもう LINE とつながっています。替えるときは、先に外してください', 409);
    const row = await c.db.prepare('select * from lineContacts where id = ?').bind(String(b.contactId || '')).first();
    if (!row || row.kind !== 'user') fail('notFound', 'その LINE が見つかりません。画面を読み直してください', 404);
    if (row.status !== 'pending') fail('badStatus', 'この LINE は、もうほかの方とつながっているか、つなぎを外したものです', 409);
    const now = iso(c.now), name = row.displayName || await profileName(c.env, row.kind, row.lineId);
    const r = await c.db.prepare("update lineContacts set staffId = ?, status = 'linked', linkedAt = ?, displayName = ?, updatedAt = ? where id = ? and status = 'pending' and not exists (select 1 from lineContacts x where x.staffId = ? and x.status = 'linked')").bind(who.id, now, name, now, row.id, who.id).run();
    if (!r.meta || !r.meta.changes) fail('conflict', 'ほかの操作で変わりました。画面を読み直してください', 409);
    await closeStaffCodes(c, who.id);
    await audit(c, 'lineLinked', who.id, { kind: 'staff', contact: row.id, by: 'staff' });
    const queued = await recordEffects(c.db, [{ kind: 'line', to: [row.lineId], names: [name], familyId: '', staffId: who.id, text: LINKED_STAFF, notice: null, audience: 'staff', held: !(await isLive(c)) }], c.now);
    c.queued = (c.queued || []).concat(queued);
    return { displayName: name, notified: queued.length > 0 };
  },
  // 登録済みの講師に、友だち追加のリンクと合言葉をメールで送る（招待中の講師には招待メールに入る）
  'admin/line/staff/invite': async (c, b) => {
    await requireOwner(c, b);
    const who = await c.db.prepare("select * from staff where id = ? and contractType = 'employee'").bind(String(b.staffId || '')).first();
    if (!who || who.status !== 'active') fail('notFound', '利用中の講師だけに送れます', 404);
    if (String(b.email || '') !== who.email) fail('conflict', '送り先が変わっています。画面を読み直してください（何も送っていません）', 409);
    const guide = await staffLineGuide(c, who);
    if (!guide) fail('already', 'この講師はもう LINE とつながっているか、公式 LINE がまだ使えません（何も送っていません）', 409);
    c.effects.push({ kind: 'mail', to: who.email, name: 'ステップワイズ個別指導', subject: STAFF_LINE_SUBJECT, body: staffLineMailBody(guide.text), testOnly: !!who.testOnly, audience: 'staff', replyTo: 'mugilives@gmail.com', notice: { type: 'lineStaffCode', id: guide.codeHash } });
    await audit(c, 'lineStaffInvite', who.id);
    return {};
  },
  // 外すと、まだだれともつながっていない LINE に戻る（つなぎ間違いを直せるように）
  'admin/line/staff/unlink': async (c, b) => {
    await requireOwner(c, b);
    const r = await c.db.prepare("update lineContacts set staffId = '', status = 'pending', linkedAt = '', updatedAt = ? where id = ? and status = 'linked' and staffId <> ''").bind(iso(c.now), String(b.id || '')).run();
    if (!r.meta || !r.meta.changes) fail('notFound', 'つながっている LINE が見つかりません');
    await audit(c, 'lineUnlinked', String(b.id || ''), { by: 'staff', kind: 'staff' });
    return {};
  },
};
