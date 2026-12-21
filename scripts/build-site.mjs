// 公開するサイト（Cloudflare Pages の stepwise-site）に出すファイルを cf/site/public/ に集める。
//   node scripts/build-site.mjs
// - 出すのは画面のファイルだけ（下の DIRS と FILES）。コード・資料・テスト・台帳の移行（cf・docs・scripts・test・*.md など）は出さない
//   （GitHub Pages はリポジトリを丸ごと出していた。2026-12-05 本人「Cloudflare への移行を進めて」）
// - 生成物なので Git には入れない（.gitignore）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'cf', 'site', 'public');
export const SITE_DIRS = ['assets', 'family', 'staff', 'student', 'terms', 'media', 'hogosha', 'kanri', 'yoyaku', 'wise'];
export const SITE_FILES = ['index.html', 'robots.txt', 'sitemap.xml', 'og.png', 'favicon.ico', 'favicon-192.png', 'favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'];

export function buildSite(out = OUT) {
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  for (const d of SITE_DIRS) fs.cpSync(path.join(ROOT, d), path.join(out, d), { recursive: true });
  for (const f of SITE_FILES) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  for (const f of ['404.html', '_headers', '_routes.json']) fs.copyFileSync(path.join(ROOT, 'cf', 'site', f), path.join(out, f));
  fs.copyFileSync(path.join(ROOT, 'cf', 'site', 'terms-gate.mjs'), path.join(out, '_worker.js')); // 規約のページの関門（/terms/* だけを通る）
  const files = fs.readdirSync(out, { recursive: true }).filter(f => fs.statSync(path.join(out, f)).isFile()).map(f => String(f).split(path.sep).join('/'));
  const bad = files.filter(f => /\.(md|mjs|cjs|sql|jsonc)$/.test(f) || /(^|\/)\./.test(f));
  if (bad.length) throw new Error('出してはいけないファイルが入っています: ' + bad.join(', '));
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify({ out: path.relative(ROOT, OUT), files: buildSite().length }));
