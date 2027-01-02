// 作り直し（v2）の画面を、本番に触れずに手元で見るための小さなサーバー。
// 新しい台帳（DB2）と今の台帳（DB）をメモリの SQLite で用意し（test/helpers と同じ）、架空の家族・生徒・授業・記録・計画・請求を入れて、
// 画面（/family/・/student/・/staff/）と API（POST /v2/…）を同じ場所から出す。
//   node scripts/dev-v2-preview.mjs            → http://localhost:8790/family/ （ログイン: parent@example.invalid / family password 1）
//   node scripts/dev-v2-preview.mjs --live     → 切り替えたあとの状態（「準備中」の案内を出さない）
// 生徒のマイページは起動時に出るリンク（/student/?k=…）。スタッフは owner@example.invalid / correct horse battery。初回登録を試す講師は teacher-new@example.invalid / teacher password 1。
// 本番のデータ・メール・カレンダーには一切つながらない。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed } from './demo-seed.mjs';
import { termsGate } from '../cf/site/terms-gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8790), LIVE = process.argv.includes('--live');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

const { h, k, kh } = await seed({ live: LIVE });
h.env.REFERRAL_OPEN = process.env.REFERRAL_OPEN === undefined ? '1' : process.env.REFERRAL_OPEN; // 紹介制度（cf/v2/referral.mjs）。手元では見せる。見せない状態を試すときは REFERRAL_OPEN= を空で渡す
// 紹介制度の 2 段目を画面で見るための見本（REFERRAL_DEMO=1 のときだけ）：紹介で入会した架空の家族（10 月分を支払い済み）と、体験中の架空の家族。
// 架空家の 11 月分の請求の内訳に「ご紹介のお礼」の行が出る
if (process.env.REFERRAL_DEMO) {
  h.clock = Date.parse('2026-11-05T09:00:00+09:00');
  const auth = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  const fam = h.rows("select id from families where email = 'parent@example.invalid'")[0];
  const joined = await h.ok('admin/trials/create', { auth, familyName: '【テスト】見本', givenName: '入会', grade: '中1' });
  const trying = await h.ok('admin/trials/create', { auth, familyName: '【テスト】見本', givenName: '体験', grade: '中2' });
  for (const t of [joined, trying]) await h.ok('admin/referrals/set', { auth, familyId: t.familyId, referrerFamilyId: fam.id });
  await h.ok('admin/trials/enroll', { auth, studentId: joined.studentId, enrolledOn: '2026-10-01' });
  const t = new Date(h.clock).toISOString();
  h.db2._sqlite.prepare("insert into invoices (id, familyId, month, status, total, confirmedAt, confirmedBy, createdAt, updatedAt) values ('iv_referral_demo', ?, '2026-10', 'paid', 18000, ?, 'staff:demo', ?, ?)").run(joined.familyId, t, t, t);
}
if (process.env.V2_SERVICE_KEY) h.env.V2_SERVICE_KEY = process.env.V2_SERVICE_KEY; // MCP の読み取りの鍵を試すとき
if (process.env.V2_SERVICE_WRITE_KEY) h.env.V2_SERVICE_WRITE_KEY = process.env.V2_SERVICE_WRITE_KEY; // MCP の書き込みの鍵を試すとき（mcp/ の道だけ）
if (process.env.V2_CLERK_KEY) h.env.V2_CLERK_KEY = process.env.V2_CLERK_KEY; // 事務員の鍵を試すとき（docs/CLERK.md 6 章）
if (process.env.V2_SERVICE_WRITE_SCOPE) h.env.V2_SERVICE_WRITE_SCOPE = process.env.V2_SERVICE_WRITE_SCOPE;
for (const k of ['LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_OA_ID', 'LINE_FAMILY_OPEN', 'LINE_FOLLOW_LINK']) if (process.env[k]) h.env[k] = process.env[k]; // 公式 LINE を試すとき（docs/LINE.md。LINE の API には届かない値で）
// 公式 LINE を試すときは LINE の API に出さず、送るはずの文をこの画面に出す（返事・送信の文と、名前の問い合わせには架空の名前を返す）
if (process.env.LINE_CHANNEL_ACCESS_TOKEN) { const real = globalThis.fetch; globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith('https://api.line.me/')) return real(url, init);
  if (init.body) console.log('[LINE]', String(url).replace('https://api.line.me/v2/bot/', ''), JSON.stringify(JSON.parse(init.body).messages || '').slice(0, 2000));
  return new Response(JSON.stringify(String(url).includes('/profile/') ? { displayName: '架空 花子（LINE）' } : String(url).includes('/summary') ? { groupName: '架空家と塾' } : String(url).endsWith('/members/count') ? { count: 4 } : /\/member\/[^/]+$/.test(String(url)) ? { userId: decodeURIComponent(String(url).split('/').pop()), displayName: '架空 花子（LINE）' } : /\/message\/quota$/.test(String(url)) ? { type: 'limited', value: 200 } : String(url).endsWith('/consumption') ? { totalUsage: 5 } : {}), { headers: { 'content-type': 'application/json' } });
}; }
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  h.clock = Date.now();
  if (url.pathname.startsWith('/v2/')) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    let out;
    if (url.pathname === '/v2/line/webhook') { out = await h.raw('POST', 'line/webhook', body, { 'x-line-signature': req.headers['x-line-signature'] || '' }); res.writeHead(out.status, { 'content-type': 'application/json' }); return res.end(Buffer.from(await out.arrayBuffer())); } // 公式 LINE の受け口は署名を生の中身で確かめる
    if (url.pathname === '/v2/site/event') { out = await h.raw('POST', 'site/event', body, { 'user-agent': req.headers['user-agent'] || '' }); res.writeHead(out.status, { 'content-type': 'application/json' }); return res.end(Buffer.from(await out.arrayBuffer())); } // ホームページの計測は端末の名乗りで機械を外すので、名乗りを渡す
    if (req.method === 'POST' && (req.headers['content-type'] || '').includes('json') || (req.method === 'POST' && body.length && body[0] === 0x7b)) {
      let b = {}; try { b = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const r = await h.call(url.pathname.slice(4), b);
      const { status, ...rest } = r;
      if (typeof status !== 'number') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(r)); } // 答えの中身に status がある道（LINE の下書きなど）
      res.writeHead(status || 200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(rest));
    }
    out = await h.raw(req.method, url.pathname.slice(4) + url.search, body.length ? body : undefined);
    res.writeHead(out.status, Object.fromEntries(out.headers)); return res.end(Buffer.from(await out.arrayBuffer()));
  }
  if (url.pathname === '/' && !(req.headers.accept || '').includes('text/html')) {
    const live = h.rows("select value from settings where key = 'live'")[0];
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, service: 'stepwise-api', release: 'preview', cutover: { live: !!live && live.value === '1', oldReadOnlySince: '' } }));
  }
  // 規約のページは本番と同じ関門を通す（cf/site/terms-gate.mjs。通行証が無ければ「保護者ページから」の画面）
  if (url.pathname.startsWith('/terms')) {
    const out = await termsGate(new Request('http://x' + req.url, { headers: { cookie: req.headers.cookie || '' } }), {
      check: async pass => { const r = await h.call('site/terms/check', { pass }); return !!(r.ok && r.valid); },
      assets: async () => { let f = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname))); if (!f.startsWith(ROOT)) return new Response('', { status: 403 }); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); return fs.existsSync(f) ? new Response(fs.readFileSync(f), { headers: { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' } }) : new Response('not found', { status: 404 }); },
    });
    res.writeHead(out.status, Object.fromEntries(out.headers)); return res.end(Buffer.from(await out.arrayBuffer()));
  }
  let p = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(p).pipe(res);
});
server.listen(PORT, () => {
  console.log(`v2 preview: http://localhost:${PORT}/family/  (parent@example.invalid / family password 1)${LIVE ? '  [live]' : ''}`);
  console.log(`student (太郎): http://localhost:${PORT}/student/?k=${encodeURIComponent(k)}`);
  console.log(`student (花):   http://localhost:${PORT}/student/?k=${encodeURIComponent(kh)}`);
  console.log(`staff: http://localhost:${PORT}/staff/  (owner@example.invalid / correct horse battery)`);
  console.log(`staff (新しい講師・初回登録): http://localhost:${PORT}/staff/  (teacher-new@example.invalid / teacher password 1)`);
});
