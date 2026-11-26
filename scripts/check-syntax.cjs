// 画面のスクリプトの構文だけを確かめる（前の Apps Script の gas/ は 2026-11-27 に外した。独立した gas-effects/ はここで見る）
const fs = require('node:fs');
const vm = require('node:vm');
for (const file of ['assets/schedule-board.js', ...fs.readdirSync('gas-effects').filter(f => f.endsWith('.gs')).map(f => 'gas-effects/' + f)]) {
  new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file });
}
console.log('syntax OK');
