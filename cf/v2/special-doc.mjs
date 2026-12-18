// 特別単価合意書の書面。提案したとき（案）と承認されたとき（確定）に R2 に置く。今の版は current-docs.mjs。
// 行の templateVersion ごとにひな形を選ぶ。新しい版を足しても、前の版の行があるあいだは前のひな形をここに残す。
// r3・r5 などの古いひな形は、使っている行が無いことを本番の台帳で確かめて 2026-12-18 に消した（git の履歴には残る）
import { fail } from './util.mjs';
import { specialDocR9 } from './special-doc-r9.mjs';

const TEMPLATES = { '20261020-r9': { name: '特別単価合意書', render: specialDocR9 } };
const templateOf = sp => Object.hasOwn(TEMPLATES, sp.templateVersion) ? TEMPLATES[sp.templateVersion] : fail('unknownTemplate', `この版（${sp.templateVersion}）の書面のひな形がありません`, 500);

export const specialDocName = sp => templateOf(sp).name;
export const specialDocHtml = ({ sp, student, family, terms }) => templateOf(sp).render({ sp, student, family, terms });
