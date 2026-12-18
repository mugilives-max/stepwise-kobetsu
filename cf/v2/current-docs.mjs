// 家庭に出す書面の「今の版」。書面の版・書式を調べるとき、新しい書面を作るときは、まずここを見る（2026-12-18）。
// 経緯: 規約と書式の版がいくつも並んでいて、古い方を今のものと取り違えることが続いた。今の版を指す場所をここ 1 つにした。
// - templateVersion は、新しい書面を作るコード（conditions.mjs・specials.mjs・docs-sample.mjs）がここから使う
// - ここ・terms/versions.json の先頭・実際に作られる書面・AGENTS.md などの「今は rN」がずれると test/v2-current-docs.test.cjs が落ちる
// - 本番で「使う規約」は settings（設定 → 共通規約 → この規約に決める）。ここの terms は、公開している最新の版
// 版を変えるとき: 新しいひな形のファイルを足す → ここを変える → 台帳に残る前の版は先頭の行に「// 旧版。」と書いて残し、どの行も使わない版は消す
import { AGREEMENT_LAYOUT_R15 } from './agreement-doc-20261026.mjs';

export const CURRENT_DOCS = {
  // source = 本文の正本、published = サイトに出している HTML と PDF。agreedOlder = ご家庭が同意した旧版（この版だけをサイトに残す）
  terms: { name: '共通規約', version: '2026-11-20261028-r18', source: 'docs/terms-restructure-2026-11/TERMS.md', published: 'terms/2026-11-20261028-r18/', agreedOlder: [] },
  waiver: { name: 'キャンセル料金の免除申請のご案内', version: '2026-11-20261028-r18', source: 'docs/terms-restructure-2026-11/WAIVER_GUIDE.md', published: 'terms/2026-11-20261028-r18/waiver/' },
  condition: { name: '個別受講条件書', version: '20261019-r6', source: 'cf/v2/condition-doc-r6.mjs' },
  special: { name: '特別単価合意書', version: '20261020-r9', source: 'cf/v2/special-doc-r9.mjs' },
  plan: { name: '受講計画書', version: AGREEMENT_LAYOUT_R15, source: 'cf/v2/agreement-doc-20261026.mjs' },
};
