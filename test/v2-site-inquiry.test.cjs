'use strict';
// ホームページの問い合わせフォーム（cf/v2/site-inquiry.mjs、0056_web_inquiries.sql、docs/LINE.md 13 章）。名前・連絡先はすべて架空。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createV2 } = require('./helpers/v2-harness.cjs');

const GOOD = { name: '【テスト】山田 花子', grade: '中学2年', contact: 'yamada@example.invalid', message: '数学の相談です。\n体験はできますか。', website: '', elapsed: 9000 };

test('inquiry: stored, shown to the manager with the LINE threads, and nothing goes to the sender', async () => {
  const h = await createV2(); const auth = await h.owner();
  const before = h.mails().length;
  assert.deepEqual(await h.ok('site/inquiry', GOOD), { status: 200, ok: true, received: true });
  const rows = h.rows('select * from webInquiries');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'new');
  // 届くメールは代表あての 1 通だけ（送った方には何も出さない）
  const mails = h.mails().slice(before);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].audience, 'staff');
  assert.match(mails[0].subject, /【ホームページの問い合わせ】【テスト】山田 花子さん（中学2年）/);
  assert.ok(!mails.some(m => m.to === GOOD.contact));
  assert.equal(h.rows("select count(*) n from effects where kind = 'line'")[0].n, 0);
  // ホームの数と、LINE の連絡の並び
  const home = await h.ok('home/today', { auth });
  assert.equal(home.todo.find(x => x.key === 'webInquiry').count, 1);
  assert.equal(home.line, 1, 'LINE の画面に並ぶので、メニューの丸にも数える');
  const list = await h.ok('admin/line/messages', { auth });
  const t = list.threads.find(x => x.who === 'web');
  assert.equal(t.name, GOOD.name); assert.equal(t.to, GOOD.contact); assert.equal(t.unread, 1); assert.equal(t.send, null);
  assert.match(t.items[0].text, /学年：中学2年\n連絡先：yamada@example\.invalid\n\n数学の相談です。/);
  assert.equal(list.web.length, 1);
  // 済みにする
  await h.ok('admin/site/inquiries/done', { auth, id: t.done[0] });
  assert.equal((await h.call('admin/site/inquiries/done', { auth, id: t.done[0] })).status, 409);
  const after = await h.ok('admin/line/messages', { auth });
  assert.equal(after.threads.find(x => x.who === 'web').unread, 0);
  assert.equal(after.web.length, 0);
  assert.equal((await h.ok('home/today', { auth })).todo.find(x => x.key === 'webInquiry'), undefined);
});

test('inquiry: only the manager can close; validation', async () => {
  const h = await createV2(); await h.owner();
  assert.equal((await h.call('admin/site/inquiries/done', { id: 'x' })).ok, false);
  for (const [patch, code] of [[{ name: ' ' }, 'needName'], [{ grade: '大学' }, 'needGrade'], [{ contact: 'abc' }, 'needContact'], [{ contact: 'れんらくさき' }, 'needContact'], [{ message: '' }, 'needMessage'], [{ message: 'あ'.repeat(1001) }, 'tooLong']]) {
    const r = await h.call('site/inquiry', { ...GOOD, ...patch });
    assert.equal(r.error && r.error.code, code, JSON.stringify(patch));
  }
  assert.equal(h.rows('select count(*) n from webInquiries')[0].n, 0);
  await h.ok('site/inquiry', { ...GOOD, contact: '090-0000-0000' }); // 電話番号でもよい
});

test('inquiry: bots and floods leave nothing behind', async () => {
  const h = await createV2(); await h.owner();
  const before = h.mails().length;
  await h.ok('site/inquiry', { ...GOOD, website: 'http://spam.example.invalid' }); // 見えない欄
  await h.ok('site/inquiry', { ...GOOD, elapsed: 300 });                          // 開いてすぐ
  assert.equal(h.rows('select count(*) n from webInquiries')[0].n, 0);
  assert.equal(h.mails().length, before);
  // 同じ内容の二度押しは 1 件
  await h.ok('site/inquiry', GOOD); await h.ok('site/inquiry', GOOD);
  assert.equal(h.rows('select count(*) n from webInquiries')[0].n, 1);
  // 同じ送り主は 1 時間に 3 件まで
  const { handleV2 } = await import('../cf/v2/index.mjs');
  const from = async (ip, n) => { const realNow = Date.now; Date.now = () => h.clock; try {
    const res = await handleV2(new Request('https://api.example.invalid/v2/site/inquiry', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: JSON.stringify({ ...GOOD, message: 'そうだん ' + ip + n }) }), h.env, null);
    return res.status; } finally { Date.now = realNow; } };
  assert.deepEqual([await from('203.0.113.5', 1), await from('203.0.113.5', 2), await from('203.0.113.5', 3), await from('203.0.113.5', 4)], [200, 200, 200, 429]);
  assert.equal(await from('203.0.113.6', 1), 200);
  assert.ok(!h.rows('select ipHash from webInquiries').some(r => r.ipHash.includes('203.0.113'))); // IP そのものは残さない
  // 1 日の総数
  for (let i = 0; i < 40; i++) await h.call('site/inquiry', { ...GOOD, message: '多い ' + i });
  assert.equal(h.rows('select count(*) n from webInquiries')[0].n, 30);
  assert.equal((await h.call('site/inquiry', { ...GOOD, message: 'さらに' })).error.code, 'busy');
});

// トップページ：準備中の言葉と Google フォームが残っていない・問い合わせの 2 つの道がある・学年の選択肢がサーバーと同じ
test('home page: no "coming soon", no Google Form; LINE and the form are both there', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const bad of ['準備中', 'COMING SOON', 'NOW PREPARING', '作り直して', 'forms.gle', 'docs.google.com/forms']) assert.ok(!html.includes(bad), bad);
  assert.ok(html.includes('https://line.me/R/ti/p/@500fulcf'));
  assert.ok(html.includes("'site/inquiry'"));
  assert.ok(html.includes('name="website"'));
  const { INQUIRY_GRADES } = await import('../cf/v2/site-inquiry.mjs');
  const opts = [...html.matchAll(/<option value="([^"]+)">/g)].map(m => m[1]);
  assert.deepEqual(opts, INQUIRY_GRADES);
  for (const id of ['concept', 'lesson', 'price', 'classroom', 'profile', 'contact']) assert.ok(html.includes(`id="${id}"`), id);
});

// 代表の氏名はトップに出さない（2026-12-05 本人「名前は就活に影響がありそうなので出さないでほしい」）
test('home page: the representative\'s name is not shown', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const bad of ['麦倉', '優輔', 'mugilives']) assert.ok(!html.includes(bad), bad);
});

// 検索に出すのはトップだけ（robots.txt・sitemap.xml・各ページの noindex）。構造化データは町名まで（番地・電話・氏名を入れない）
test('search: robots, sitemap, noindex on inner pages, structured data without street number or phone', () => {
  const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const robots = read('robots.txt');
  assert.match(robots, /Sitemap: https:\/\/www\.stepwise-education\.jp\/sitemap\.xml/);
  for (const d of ['staff', 'family', 'student', 'hogosha', 'kanri', 'yoyaku', 'wise']) {
    assert.ok(!robots.includes('Disallow: /' + d + '/'), d + ' は noindex で外す（robots で止めると noindex が読まれない）');
    assert.match(read(d + '/index.html'), /<meta name="robots" content="noindex/, d);
  }
  const locs = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.deepEqual(locs, ['https://www.stepwise-education.jp/']);
  const html = read('index.html');
  assert.ok(!/<meta name="robots"/.test(html));
  const lds = [...html.matchAll(/<script type="application\/ld\+json">\r?\n([\s\S]*?)\r?\n<\/script>/g)].map(m => JSON.parse(m[1]));
  const ld = lds.find(x => x['@type'].includes('LocalBusiness')), site = lds.find(x => x['@type'] === 'WebSite');
  // 検索結果に出るサイト名（無いと「www.stepwise-e…」と URL で出る。2026-12-22）。og:site_name と同じ名前にする
  assert.equal(site.name, 'ステップワイズ個別指導'); assert.equal(site.url, 'https://www.stepwise-education.jp/');
  assert.ok(html.includes(`<meta property="og:site_name" content="${site.name}">`));
  assert.ok(ld['@type'].includes('LocalBusiness'));
  assert.equal(ld.address.streetAddress, '袋山');
  assert.equal(ld.telephone, undefined); assert.equal(ld.geo, undefined); assert.equal(ld.founder, undefined);
  assert.ok(!/1319|080-/.test(JSON.stringify(ld)));
  assert.ok(!ld.openingHoursSpecification.some(o => o.dayOfWeek.includes('Tuesday')));
  assert.ok(ld.sameAs.includes('https://line.me/R/ti/p/@500fulcf'));
});

// 検索結果のアイコン：48px 以上の PNG と /favicon.ico。前の favicon-32.png はほぼ透明の 179 バイトで、検索に白い丸で出ていた（2026-12-22）
test('search icon: the files exist, are published, and are not blank', async () => {
  const root = path.join(__dirname, '..'), html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const { SITE_FILES } = await import('../scripts/build-site.mjs');
  for (const [f, size] of [['favicon-192.png', 192], ['favicon-32.png', 32]]) {
    const png = fs.readFileSync(path.join(root, f));
    assert.equal(png.readUInt32BE(16), size, f); assert.equal(png.readUInt32BE(20), size, f);
    assert.ok(png.length > 800, f + ' が空に近い'); assert.ok(html.includes(f), f); assert.ok(SITE_FILES.includes(f), f);
  }
  assert.ok(fs.statSync(path.join(root, 'favicon.ico')).size > 1000); assert.ok(html.includes('href="/favicon.ico"')); assert.ok(SITE_FILES.includes('favicon.ico'));
});

// 計測（cf/v2/site-stats.mjs）：回数だけ。だれが見たかは残さない。機械の名乗りは数えない。代表のホームに 7 日の数
test('site counts: only numbers are kept; bots are skipped; the manager sees the week', async () => {
  const h = await createV2(); const auth = await h.owner();
  const { handleV2 } = await import('../cf/v2/index.mjs');
  const hit = async (body, ua = 'Mozilla/5.0 (iPhone)') => { const realNow = Date.now; Date.now = () => h.clock; try {
    const res = await handleV2(new Request('https://api.example.invalid/v2/site/event', { method: 'POST', headers: { 'user-agent': ua, 'cf-connecting-ip': '203.0.113.9' }, body: JSON.stringify(body) }), h.env, null);
    return res.status; } finally { Date.now = realNow; } };
  assert.equal((await h.ok('home/today', { auth })).site.week.view, 0);
  for (const b of [{ kind: 'view', src: 'search' }, { kind: 'view', src: 'search' }, { kind: 'view', src: 'direct' }, { kind: 'view', src: 'なにか' }, { kind: 'line', src: 'search' }, { kind: 'map', src: 'direct' }]) assert.equal(await hit(b), 200);
  assert.equal(await hit({ kind: 'view', src: 'search' }, 'Googlebot/2.1'), 200); // 数えない
  assert.equal(await hit({ kind: 'view', src: 'search' }, ''), 200);              // 名乗りなしも数えない
  assert.equal(await hit({ kind: 'ほか', src: 'search' }), 200);                  // 知らない種類は捨てる
  const rows = h.rows('select * from siteCounts');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['day', 'kind', 'n', 'src']);     // 持つのは日・種類・来た元・回数だけ
  assert.ok(!JSON.stringify(rows).includes('203.0.113') && !JSON.stringify(rows).includes('iPhone'));
  await h.ok('site/inquiry', GOOD);
  const s = (await h.ok('home/today', { auth })).site;
  assert.deepEqual(s.week, { view: 4, line: 1, map: 1, form: 1 });
  assert.deepEqual(s.src, { search: 2, sns: 0, direct: 1, other: 1 });
  assert.deepEqual(s.prev, { view: 0, line: 0, map: 0, form: 0 });
});

// トップ：町名と最寄り駅、計測の一文、ボタンの印。番地・電話は出さない
test('home page: town and station, counting note, no street number or phone', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const good of ['埼玉県越谷市袋山', '大袋駅', '徒歩約5分', 'Cookie を使わずに', 'data-count="line"', 'data-count="map"', "'site/event'"]) assert.ok(html.includes(good), good);
  for (const bad of ['1319', '343-0032', 'tel:', 'document.cookie', 'localStorage']) assert.ok(!html.includes(bad), bad);
  assert.match(html, /var CF_WEB_ANALYTICS = '';/); // 印は代表が作ってから入れる
});

// トップの文章（第 2 稿、2026-12-05）：合言葉と約束がある。言わないと決めたことが入っていない
test('home page: the agreed copy is there; the things not to say are not', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, '');
  for (const good of ['どこまでも。', '得意科目に。', '覚える量が、減る。', '一段ずつ', '定期テストの対策も行います', 'かかるのは、授業料だけです。', '100人を超える生徒']) assert.ok(text.includes(good), good);
  // 保護者の声（blockquote）は保護者の言葉のまま載せるので、塾の言い方の見張りから外す（2026-12-12）
  const own = html.replace(/<blockquote[\s\S]*?<\/blockquote>/g, '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, '');
  for (const bad of ['先生', '安い', '格安', '成績が上が', '点数が上が', '必ず', '保証', '代表が直接', '解き直']) assert.ok(!own.includes(bad), bad);
  for (const id of ['worry', 'reason', 'effect']) assert.ok(html.includes(`id="${id}"`), id);
  // 節を足す・変えるときは設計図（docs/HOMEPAGE.md）も直す。設計図に無い節は落とす（2026-12-12）
  const blueprint = fs.readFileSync(path.join(__dirname, '..', 'docs', 'HOMEPAGE.md'), 'utf8');
  const sections = [...html.matchAll(/<section[^>]*\sid="([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(sections.length >= 8, 'sections');
  for (const id of sections) assert.ok(blueprint.includes('`' + id + '`'), `docs/HOMEPAGE.md に節 ${id} が無い`);
});
