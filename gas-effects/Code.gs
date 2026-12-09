// stepwise-effects: v2（Worker）に頼まれたメール・カレンダーの代行だけをする、独立した Apps Script。
//
// 2026-10-10 の決定（issues/stepwise-v2-google-relay.md）: 旧システムのシートに紐づいた Apps Script（gas/。30 ファイル）から、
// v2 が使う部分（gas/Sync.gs の effectsOp_ とその下）だけを取り出した。シートは使わない。設定は Script Properties だけ。
//   WORKER_SYNC_KEY : Worker の SYNC_KEY と同じ文字列（24 文字以上）。これが合うときだけ動く
//   CALENDAR_SYNC   : 'off' にするとカレンダーには触らない（メールだけ送る）。無ければ on
// 週 1 回の控え: 関数 setupBackup を 1 回実行すると、毎週日曜の朝に weeklyBackup が動く（ドライブ Kura/塾/バックアップ へ）
// 公開は「ウェブアプリ」（実行するユーザー: 自分、アクセス: 全員）。その URL を Worker の GAS_URL に入れる。
// 頼まれる形（cf/v2/effects.mjs の deliverEffects と同じ）:
//   { action: 'effects', key, items: [{ kind: 'mail'|'calendarCreate'|'calendarPatch'|'calendarMeet'|'calendarDelete', ... }] }
// 返す形: { ok: true, done, writebacks: [{ marker, eventId, meetUrl }], failed: [{ index, kind, status, error, id }], results }
// failed の index は items の何番目か（0 から）。status は failed（送っていない）か unknown（送れたか分からない）

var KIND_HANDLERS_ = {
  mail: function (item) { sendMail_(item); return null; },
  calendarCreate: createEvent_,
  calendarPatch: patchEvent_,
  calendarMeet: meetOnly_,
  calendarDelete: function (item) { deleteEvent_(item); return null; },
};

function doGet() { return json_({ ok: true, service: 'stepwise-effects', calendar: calendarOn_(), attachments: true }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ error: 'JSON ではありません' }); }
  if (!req || req.action !== 'effects') return json_({ error: '知らない操作です' });
  var key = String(PropertiesService.getScriptProperties().getProperty('WORKER_SYNC_KEY') || '').trim();
  if (key.length < 24 || String(req.key || '') !== key) { Utilities.sleep(300); return json_({ error: '鍵が正しくありません', badAuth: true }); }
  var items = Array.isArray(req.items) ? req.items : [];
  var writebacks = [], done = 0, failed = [], results = [];
  for (var i = 0; i < items.length && i < 50; i++) {
    var item = items[i] || {};
    try {
      var handler = KIND_HANDLERS_[String(item.kind || '')];
      if (!handler) throw new Error('知らない種類: ' + item.kind);
      var outcome = deliverOnce_(item, handler);
      results.push(outcome);
      if (outcome.status !== 'sent') { failed.push({index: i, kind: String(item.kind || ''), status: outcome.status, error: outcome.error, id: outcome.id}); continue; }
      var w = outcome.writeback;
      if (w) writebacks.push(w);
      done++;
    } catch (err) {
      results.push({ id: String(item.deliveryId || ''), status: 'unknown', error: String(err.message || err) });
      failed.push({ index: i, kind: String(item.kind || ''), status: 'unknown', error: String((err && err.message) || err).slice(0, 200) });
    }
  }
  return json_({ ok: true, done: done, writebacks: writebacks, failed: failed, results: results });
}

function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function calendarOn_() { return String(PropertiesService.getScriptProperties().getProperty('CALENDAR_SYNC') || 'on').trim() !== 'off'; }

// 宛先 'TEACHER' は代表自身のアドレス（Worker には実アドレスを置かない）
function sendMail_(item) {
  var to = String(item.to || '') === 'TEACHER' ? Session.getEffectiveUser().getEmail() : String(item.to || '');
  if (!to) throw new Error('宛先がありません');
  var options = { to: to, subject: String(item.subject || ''), body: String(item.body || '') };
  if (item.name) options.name = String(item.name);
  if (item.replyTo) options.replyTo = String(item.replyTo);
  // 合意した書面の控えを付ける（2026-10-29 本人）。Worker が置き場所から読んで base64 で渡す。3 件・合わせて 5MB まで
  var files = Array.isArray(item.attachments) ? item.attachments.slice(0, 3) : [], total = 0;
  if (files.length) options.attachments = files.map(function (a) {
    var bytes = Utilities.base64Decode(String(a.base64 || '')); total += bytes.length;
    if (total > 5 * 1024 * 1024) throw new Error('添付が大きすぎます');
    return Utilities.newBlob(bytes, String(a.mimeType || 'application/octet-stream'), String(a.name || 'file'));
  });
  MailApp.sendEmail(options);
}

function createEvent_(item) {
  if (!calendarOn_()) return null;
  var ev = Calendar.Events.insert(item.body, 'primary', { conferenceDataVersion: 1, sendUpdates: 'none' });
  var eventId = String(ev.iCalUID || ev.id + '@google.com');
  return { marker: String(item.marker || ''), eventId: eventId, meetUrl: item.wantMeet ? meetUrl_(eventId, 5) : '' };
}

// 既にある予定の書き換え（題名の変更、対面⇔オンラインの切り替え）
function patchEvent_(item) {
  if (!calendarOn_()) return null;
  var id = String(item.marker || '').split('@')[0];
  if (!id) return null;
  var event;
  try { event = Calendar.Events.patch(item.body || {}, 'primary', id, { conferenceDataVersion: 1, sendUpdates: 'none' }); }
  catch (err) { if (!missing_(err)) throw err; return null; }
  var eventId = String(event.iCalUID || event.id + '@google.com');
  return { marker: String(item.marker || ''), eventId: eventId, meetUrl: item.wantMeet ? meetUrl_(eventId, 5) : '' };
}

// 発行が間に合わなかった Meet の取り直し。取れたときだけ書き戻す
function meetOnly_(item) {
  if (!calendarOn_()) return null;
  var eventId = String(item.eventId || '');
  if (!eventId) return null;
  var meet = meetUrl_(eventId, 2);
  return meet ? { marker: eventId, eventId: eventId, meetUrl: meet } : null;
}

function deleteEvent_(item) {
  if (!calendarOn_()) return;
  try { Calendar.Events.remove('primary', String(item.eventId || '').split('@')[0], { sendUpdates: 'none' }); }
  catch (err) { if (!/\b404\b|\b410\b|not found|already deleted/i.test(String(err))) throw err; }
}

// Meet は発行までに少し間がある。利用者を待たせていない場所なので何度か取りに行き、取れなければ空（画面は「準備中」のまま）
function meetUrl_(eventId, tries) {
  var meet = '';
  for (var i = 0; i < tries && !meet; i++) {
    if (i) Utilities.sleep(1200);
    try { meet = addMeet_(eventId); } catch (err) { meet = ''; }
  }
  return meet;
}

function addMeet_(calEventId) {
  var id = String(calEventId).split('@')[0];
  var existing = Calendar.Events.get('primary', id);
  if (existing.hangoutLink) return existing.hangoutLink;
  var res = Calendar.Events.patch({ conferenceData: { createRequest: { requestId: Utilities.getUuid(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } },
    'primary', id, { conferenceDataVersion: 1, sendUpdates: 'none' });
  if (res.hangoutLink) return res.hangoutLink;
  var eps = (res.conferenceData && res.conferenceData.entryPoints) || [];
  for (var i = 0; i < eps.length; i++) if (eps[i].entryPointType === 'video') return eps[i].uri || '';
  return '';
}

function missing_(err) { return /\b404\b|not found/i.test(String(err)); }

/** エディタから一度実行して、メールとカレンダーの権限に同意する（公開の前に） */
function authorize() {
  MailApp.getRemainingDailyQuota();
  Calendar.CalendarList.list({ maxResults: 1 });
  return 'ok: ' + Session.getEffectiveUser().getEmail();
}


// ---- 週 1 回、v2 の控えをドライブへ置く（2026-11-05 本人）----
// 台帳/<日付>.json と、ファイル/<生徒名>/<id>_<名前>（まだ置いていないものだけ）。Worker が口座番号やログインの値を外して渡す（cf/v2/backup.mjs の forDrive）
// フォルダの名前は Worker が決める（driveFolders。2026-12-09 本人「生徒ごとに」）。置いたかどうかは、ファイル の直下と 1 段下のフォルダを id で探す
var WORKER_V2_ = 'https://stepwise-api.stepwise-edu.workers.dev/v2/';
var BACKUP_PATH_ = ['Kura', '塾', 'バックアップ'];
var BACKUP_BUDGET_MS_ = 300000; // Apps Script は 6 分で止まる。残りのファイルは次の回に回す

function setupBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'weeklyBackup') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('weeklyBackup').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(4).create();
  return weeklyBackup();
}

function weeklyBackup() {
  var started = Date.now();
  var key = String(PropertiesService.getScriptProperties().getProperty('WORKER_SYNC_KEY') || '').trim();
  var snap = worker_('backup/drive', { key: key });
  var root = BACKUP_PATH_.reduce(function (dir, name) { return child_(dir, name); }, DriveApp.getRootFolder());
  var ledger = child_(root, '台帳'), filesDir = child_(root, 'ファイル');
  var day = Utilities.formatDate(new Date(snap.takenAt), 'Asia/Tokyo', 'yyyy-MM-dd'), name = day + '.json';
  var same = ledger.getFilesByName(name);
  while (same.hasNext()) same.next().setTrashed(true);
  ledger.createFile(Utilities.newBlob(JSON.stringify({ takenAt: snap.takenAt, tables: snap.tables }), 'application/json', name));
  var have = {}, dirs = { '': filesDir };
  var note = function (dir) { var list = dir.getFiles(); while (list.hasNext()) have[list.next().getName().split('_').slice(0, 2).join('_')] = true; };
  note(filesDir);
  var subs = filesDir.getFolders();
  while (subs.hasNext()) { var d = subs.next(); dirs[d.getName()] = d; note(d); }
  var put = 0, left = 0;
  (snap.files || []).forEach(function (f) {
    if (have[f.id]) return;
    if (Date.now() - started > BACKUP_BUDGET_MS_) { left++; return; }
    var bytes = Utilities.base64Decode(worker_('backup/drive/file', { key: key, id: f.id }).base64);
    if (f.sha256 && hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)) !== f.sha256) throw new Error('ファイルが壊れています: ' + f.id);
    var folder = String(f.folder || '');
    if (!dirs[folder]) dirs[folder] = filesDir.createFolder(folder);
    dirs[folder].createFile(Utilities.newBlob(bytes, f.mime, f.id + '_' + f.name));
    put++;
  });
  worker_('backup/drive/done', { key: key, files: put, left: left });
  return 'ok: ' + name + ' ファイル ' + put + ' 件' + (left ? '（残り ' + left + ' 件は次の回）' : '');
}

function worker_(route, body) {
  var res = UrlFetchApp.fetch(WORKER_V2_ + route, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  var data = JSON.parse(res.getContentText());
  if (!data.ok) throw new Error(route + ': ' + ((data.error && data.error.message) || res.getResponseCode()));
  return data;
}
function child_(dir, name) { var it = dir.getFoldersByName(name); return it.hasNext() ? it.next() : dir.createFolder(name); }
function hex_(bytes) { return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }

// Record before dispatch. A crash after dispatch remains unknown, never silently sent twice.
// Entries contain opaque IDs/results only (no recipients/body/credentials).
function deliverOnce_(item, handler) {
  var id = String(item.deliveryId || '');
  if (!id) return { id: '', status: 'sent', writeback: handler(item) };
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return {id:id,status:'failed',error:'送信 ID が正しくありません'};
  var lock=LockService.getScriptLock();
  if (!lock.tryLock(10000)) return {id:id,status:'failed',error:'送信処理が混み合っています（未送信）'};
  try {
    var props=PropertiesService.getScriptProperties(), key='delivery:'+id, old=props.getProperty(key);
    if (old) {
      var prev=JSON.parse(old);
      if(prev.status==='sending') return {id:id,status:'unknown',error:'前の送信結果を確認してください'};
      return prev;
    }
    var all=props.getProperties(), keys=Object.keys(all).filter(function(k){return k.indexOf('delivery:')===0;});
    // Retain unknown/in-flight records. Safe successes expire after 30 days; Worker never retries sent IDs.
    keys.forEach(function(k){try{var r=JSON.parse(all[k]);if(r.status==='sent' && r.at < Date.now()-30*86400000)props.deleteProperty(k);}catch(e){}});
    if(keys.length>=1500) return {id:id,status:'failed',error:'送信控えの保管容量を確認してください（未送信）'};
    if(item.kind==='mail' && MailApp.getRemainingDailyQuota()<1) return {id:id,status:'failed',error:'メール送信上限です（未送信）'};
    props.setProperty(key,JSON.stringify({id:id,status:'sending',at:Date.now()}));
    var result;
    try { result={id:id,status:'sent',at:Date.now(),writeback:handler(item)}; }
    catch(e) { result={id:id,status:'unknown',at:Date.now(),error:String(e.message||e).slice(0,200)}; }
    props.setProperty(key,JSON.stringify(result));
    return result;
  } finally { lock.releaseLock(); }
}
