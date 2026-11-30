// 公式 LINE のリッチメニューの画像を作る: assets/line/richmenu.html → assets/line/richmenu.png（2500×1686）
// 使い方: node scripts/line-richmenu-image.mjs（Chrome の場所は CHROME で変えられる）。LINE の決まり: PNG・1MB まで
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const chrome = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const src = resolve('assets/line/richmenu.html'), out = resolve('assets/line/richmenu.png');
execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=2500,1686', '--screenshot=' + out, pathToFileURL(src).href], { stdio: 'ignore' });
const kb = Math.round(statSync(out).size / 1024);
console.log(out, kb + 'KB');
if (kb > 1024) { console.error('1MB を超えています（LINE の決まり）'); process.exit(1); }
