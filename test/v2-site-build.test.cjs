'use strict';
// 公開するサイトに出すファイル（scripts/build-site.mjs → Cloudflare Pages の stepwise-site）。画面のファイルだけを出し、コード・資料は出さない。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('site build: pages are collected; code and documents are left out', async () => {
  const { buildSite, SITE_DIRS } = await import('../scripts/build-site.mjs');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-site-'));
  try {
    const files = buildSite(out);
    for (const f of ['index.html', 'robots.txt', 'sitemap.xml', '404.html', '_headers', 'staff/index.html', 'family/index.html', 'student/index.html', 'terms/index.html', 'terms/versions.json', 'assets/v2/base.css', 'media/stepwise-concept.mp4']) assert.ok(files.includes(f), f);
    for (const f of files) {
      assert.ok(!/\.(md|mjs|cjs|sql|jsonc)$/.test(f), f);
      assert.ok(!/^(cf|docs|scripts|test|gas-effects|prototypes|node_modules)\//.test(f), f);
    }
    assert.ok(!files.some(f => ['package.json', 'package-lock.json', 'CNAME'].includes(f)));
    // トップから参照する自分のサイトのファイルは、すべて出すものの中にある
    const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    for (const m of html.matchAll(/(?:href|src|poster)="\/([^"#?]+)/g)) {
      const p = m[1].endsWith('/') ? m[1] + 'index.html' : m[1];
      assert.ok(files.includes(p), '/' + m[1]);
    }
    // 画面が読み込むフォルダは、出すフォルダの一覧に入っている
    for (const d of ['assets', 'staff', 'family', 'student', 'terms']) assert.ok(SITE_DIRS.includes(d), d);
    // 自動で出す条件（workflow）のフォルダと、集めるフォルダがずれていない
    const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'site-deploy.yml'), 'utf8');
    for (const d of SITE_DIRS) assert.ok(wf.includes(`'${d}/**'`), d);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// 規約のページ（/terms/…）は、保護者ページかスタッフの画面にログインしている人だけが開ける（cf/site/terms-gate.mjs、cf/v2/terms-pass.mjs）
test('terms gate: only a signed-in family or staff gets the terms; others get the sign-in page', async () => {
  const { createV2 } = require('./helpers/v2-harness.cjs');
  const { termsGate } = await import('../cf/site/terms-gate.mjs');
  const h = await createV2(); const auth = await h.owner();
  const check = async pass => { const r = await h.ok('site/terms/check', { pass }); return r.valid; };
  const assets = async () => new Response('規約の本文', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const open = cookie => termsGate(new Request('https://www.example.invalid/terms/2026-11-20261028-r18/', { headers: cookie ? { cookie } : {} }), { check, assets });
  // 通行証なし・でたらめな通行証：本文は出ない
  for (const c of ['', 'sw_terms=tp.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'other=1']) {
    const res = await open(c), body = await res.text();
    assert.equal(res.status, 401);
    assert.ok(!body.includes('規約の本文') && body.includes('保護者ページからお読みいただけます'));
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  }
  // ログインなしでは通行証を出さない
  assert.equal((await h.call('terms/pass', { as: 'family' })).error.code, 'needLogin');
  assert.equal((await h.call('terms/pass', { as: 'staff', auth: 'x' })).error.code, 'needLogin');
  // スタッフの通行証で開ける。台帳に通行証そのものは残さない
  const { pass, maxAge } = await h.ok('terms/pass', { as: 'staff', auth });
  assert.equal(maxAge, 7 * 86400);
  const ok = await open('a=1; sw_terms=' + pass);
  assert.equal(ok.status, 200); assert.equal(await ok.text(), '規約の本文');
  assert.equal(ok.headers.get('x-robots-tag'), 'noindex');
  assert.ok(!JSON.stringify(h.rows('select * from termsPasses')).includes(pass));
  // 期限が過ぎたら開けない
  h.clock += 8 * 86400e3;
  assert.equal((await open('sw_terms=' + pass)).status, 401);
});

test('terms gate: the site build routes only /terms through the gate', async () => {
  const { buildSite } = await import('../scripts/build-site.mjs');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-site-'));
  try {
    const files = buildSite(out);
    assert.ok(files.includes('_worker.js') && files.includes('_routes.json'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, '_routes.json'), 'utf8')).include, ['/terms', '/terms/*']);
    assert.equal(fs.readFileSync(path.join(out, '_worker.js'), 'utf8'), fs.readFileSync(path.join(__dirname, '..', 'cf', 'site', 'terms-gate.mjs'), 'utf8'));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
