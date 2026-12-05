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
