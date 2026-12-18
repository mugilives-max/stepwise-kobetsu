'use strict';
// 今の版を指す場所（cf/v2/current-docs.mjs）と、実際の書面・公開している規約・資料の「今は rN」がずれていないこと（2026-12-18）。
// 古い版が並んでいて、今のものと取り違えることが続いたため。落ちたら、current-docs.mjs の先頭の「版を変えるとき」を見て揃える。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = p => fs.existsSync(path.join(ROOT, p));
const TERMS_DIR = 'docs/terms-restructure-2026-11/';
const docs = async () => (await import('../cf/v2/current-docs.mjs')).CURRENT_DOCS;
const shortOf = v => /-(r\d+)$/.exec(v)[1];

test('every current document points to files that exist', async () => {
  for (const d of Object.values(await docs())) {
    assert.ok(exists(d.source), d.name + ': ' + d.source);
    if (d.published) assert.ok(exists(d.published + 'index.html'), d.name + ': ' + d.published);
  }
});

test('the published terms, the site list and the publishing script are the same version; older versions stay only when a family agreed to them', async () => {
  const { terms, waiver } = await docs();
  const site = JSON.parse(read('terms/versions.json')).versions.map(v => v.version);
  assert.equal(site[0], terms.version, 'terms/versions.json の先頭');
  assert.deepEqual([...site.slice(1)].sort(), [...terms.agreedOlder].sort(), '同意のない旧版が terms/versions.json に残っている');
  const dirs = fs.readdirSync(path.join(ROOT, 'terms'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
  assert.deepEqual(dirs.sort(), [...site].sort(), 'terms/ のフォルダと versions.json');
  const linked = new Set([...read('terms/index.html').matchAll(/href="(2026[^/"]*)\//g)].map(m => m[1]));
  assert.deepEqual([...linked], [terms.version], 'terms/index.html のリンク');
  assert.equal(/^EDITION = "([^"]+)"/m.exec(read('scripts/publish-terms.py'))[1], terms.version, 'publish-terms.py の EDITION');
  assert.equal(waiver.version, terms.version);
  const inGuide = new Set([...read(waiver.source).matchAll(/\/terms\/([^/)]+)\//g)].map(m => m[1]));
  assert.deepEqual([...inGuide], [terms.version], '免除の案内が指す規約');
});

test('newly issued documents use the current versions and names', async () => {
  const { agreementFixture } = require('./helpers/agreement-fixture.cjs');
  const { h, auth, kid, plan, refs } = await agreementFixture({ at: '2026-10-29T03:00:00.000Z' });
  const cur = await docs();
  await h.ok('admin/terms/set', { auth, version: cur.terms.version, title: cur.terms.name, url: 'https://www.stepwise-education.jp/' + cur.terms.published });
  const c = (await h.ok('admin/conditions/propose', { auth, studentId: kid.id, minutes: 90, fee: 4500, deliveryMode: 'in_person', fromMonth: '2026-11' })).condition;
  assert.equal(h.rows('select templateVersion from conditions where id=?', c.id)[0].templateVersion, cur.condition.version);
  const sp = (await h.ok('admin/specials/propose', { auth, studentId: kid.id, title: '【テスト】個別解説', purpose: '試験対策', content: '解説', reason: '専用準備', prep: '問題確認', minutes: 90, fee: 6000, fromDate: '2026-11-01', toDate: '2026-11-30' })).special;
  assert.equal(h.rows('select templateVersion from specials where id=?', sp.id)[0].templateVersion, cur.special.version);
  for (const [id, d] of [[c.id, cur.condition], [sp.id, cur.special]]) assert.ok(h.rows('select name from files where refId=? order by rowid desc', id)[0].name.startsWith(d.name + '_'), d.name);
  // 版の名前とひな形のファイルが合っている（current-docs.mjs の source が、実際に描くファイル）
  for (const [kind, d] of [['condition', cur.condition], ['special', cur.special]]) {
    const file = './' + path.basename(d.source), src = read('cf/v2/' + kind + '-doc.mjs');
    const fn = new RegExp(`import \\{ (\\w+) \\} from '${file.replace(/\./g, '\\.')}'`).exec(src);
    assert.ok(fn, kind + '-doc.mjs が ' + file + ' を使っていない');
    assert.match(src, new RegExp(`'${d.version}': \\{ name: '${d.name}', render: ${fn[1]} \\}`));
  }
  h.clock += 60e3;
  const p = await plan();
  const doc = await h.ok('billing/plans/document', { auth, refs: refs(p) });
  assert.equal(doc.layoutVersion, cur.plan.version);
  assert.match(doc.html, new RegExp('<h1>' + cur.plan.name));
});

test('old forms say so on the first line, and unused ones are gone', async () => {
  const cur = new Set(Object.values(await docs()).map(d => d.source));
  const used = fs.readdirSync(path.join(ROOT, 'cf/v2')).filter(f => f.endsWith('.mjs')).map(f => read('cf/v2/' + f)).join('\n');
  for (const f of fs.readdirSync(path.join(ROOT, 'cf/v2')).filter(f => /^(condition|special|agreement)-doc-.+\.mjs$/.test(f))) {
    const p = 'cf/v2/' + f;
    if (!cur.has(p)) assert.match(read(p), /^\/\/ 旧版。/, p + ' は今の版ではないので、先頭の行を「// 旧版。」で始める');
    assert.ok(used.includes(`from './${f}'`), p + ' はどこからも使われていない（消す）');
  }
});

test('the terms folder holds only the current version, and blank forms point to the real forms', async () => {
  const { terms, condition, special, plan } = await docs(), r = shortOf(terms.version);
  for (const f of fs.readdirSync(path.join(ROOT, TERMS_DIR))) {
    const m = /^PUBLICATION_CHECKS.*?(?:_(R\d+))?\.json$/.exec(f) || /^publication-preview-.*-(r\d+)$/.exec(f);
    if (m) assert.equal(String(m[1]).toLowerCase(), r, TERMS_DIR + f + ' は今の版のものではない（記録は docs/archive へ、画像は消す）');
  }
  for (const [f, d] of [['TEACHING_CONDITIONS_REGULAR.md', condition], ['TEACHING_CONDITIONS_SPECIAL.md', special], ['TUITION_AGREEMENT.md', plan]]) {
    const note = read(TERMS_DIR + f).split('\n')[0];
    assert.match(note, /^<!-- サイトに載せる空欄様式。.* -->$/, f);
    assert.ok(note.includes(d.source), f + ' の注記が今の書式 ' + d.source + ' を指していない');
  }
});

test('the guides name the current version and point to current-docs.mjs', async () => {
  const { terms } = await docs(), r = shortOf(terms.version);
  const md = dir => fs.readdirSync(path.join(ROOT, dir)).filter(f => f.endsWith('.md')).map(f => dir + f);
  // 「今は r18」「今は `2026-…-r18`」「TERMS.md）（r18」「公開している版は r18」と書いたところは、すべて今の版
  const said = /(?:今は|公開している版は)\s*[`*]*(?:2026[\d-]*-)?(r\d+)|TERMS\.md\)\s*（(r\d+)/g;
  for (const f of [...md('./').map(f => f.slice(2)), ...md('docs/'), TERMS_DIR + 'README.md'])
    for (const m of read(f).matchAll(said)) assert.equal(m[1] || m[2], r, f + '：「' + m[0] + '」');
  for (const f of ['AGENTS.md', TERMS_DIR + 'README.md', 'docs/REQUIREMENTS.md']) assert.ok([...read(f).matchAll(said)].length, f + ' に今の版の記述がない');
  for (const f of ['AGENTS.md', TERMS_DIR + 'README.md']) assert.ok(read(f).includes('cf/v2/current-docs.mjs)'), f + ' が current-docs.mjs を指していない');
  for (const f of md('docs/archive/terms-restructure-2026-11/')) assert.match(read(f), /^> 旧版・過去の記録。/, f);
});
