// 個別受講条件書の書面。条件をお知らせしたとき（案）と、保護者が同意したとき（確定）に、この HTML を R2 に置く（files 表 category=contract、refType=condition）。
// 保護者はいつでも保護者ページから開ける（写しの交付）。今の版は current-docs.mjs。
// 行の templateVersion ごとにひな形を選ぶ。新しい版を足しても、前の版の行があるあいだは前のひな形をここに残す（あとから開いても、出したときの形のまま）。
// r3・r5 などの古いひな形は、使っている行が無いことを本番の台帳で確かめて 2026-12-18 に消した（git の履歴には残る）
import { fail } from './util.mjs';
import { conditionDocR6 } from './condition-doc-r6.mjs';

const TEMPLATES = { '20261019-r6': { name: '個別受講条件書', render: conditionDocR6 } };
const templateOf = cond => Object.hasOwn(TEMPLATES, cond.templateVersion) ? TEMPLATES[cond.templateVersion] : fail('unknownTemplate', `この版（${cond.templateVersion}）の書面のひな形がありません`, 500);

export const conditionDocName = cond => templateOf(cond).name;
// cond: conditions の行。student: students の行。family: families の行。terms: その行の規約（version/title/url）
export const conditionDocHtml = ({ cond, student, family, terms }) => templateOf(cond).render({ cond, student, family, terms });
