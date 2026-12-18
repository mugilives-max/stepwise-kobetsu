'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

// 使っている行が無い古いひな形（legacy・r3・r5）は 2026-12-18 に消した。知らない版を、黙って今の書式や古い書式で描かない
test('a row with an unknown or removed template version is refused instead of being drawn with another form', async () => {
 for(const [kind,field] of [['condition','cond'],['special','sp']]) {
  const m=await import('../cf/v2/'+kind+'-doc.mjs');
  for(const templateVersion of ['legacy','20261012-r3','20261014-r5','','constructor']) {
   const row={templateVersion,status:'agreed',no:1,minutes:90,fee:4500};
   assert.throws(()=>m[kind+'DocHtml']({[field]:row,student:{},family:{},terms:{}}),{code:'unknownTemplate'});
   assert.throws(()=>m[kind+'DocName'](row),{code:'unknownTemplate'});
  }
 }
});

test('new condition and special proposals use the current forms, and the agreed copy keeps the same title', async () => {
 const h=await createV2(), auth=await h.owner();
 const f=(await h.ok('admin/families/create',{auth,name:'【テスト】家庭',email:'parent@example.invalid'})).family;
 const s=(await h.ok('admin/students/create',{auth,familyId:f.id,familyName:'【テスト】',givenName:'生徒',baseRate30:1500})).student;
 const parent=(await h.ok('family/invite/accept',{token:h.linkFrom((await h.ok('admin/families/invite',{auth,id:f.id}),h.mails().at(-1))),password:'family password 1'})).auth;
 const c=(await h.ok('admin/conditions/propose',{auth,studentId:s.id,minutes:90,fee:4500,deliveryMode:'in_person',fromMonth:'2026-11'})).condition;
 assert.equal(h.rows('select templateVersion from conditions where id=?',c.id)[0].templateVersion,'20261019-r6');
 const before=new Map([...h.env.FILES._m].map(([k,v])=>[k,Buffer.from(v.b)]));
 await h.ok('family/conditions/agree',{auth:parent,id:c.id,agree:true,consenterName:'【テスト】保護者'});
 const agreedFile=h.rows("select * from files where refId=? order by rowid desc",c.id)[0];
 assert.match(agreedFile.name,/^個別受講条件書_第1版_(?!案)/);
 const sp=(await h.ok('admin/specials/propose',{auth,studentId:s.id,title:'【テスト】個別解説',purpose:'試験対策',content:'解説',reason:'専用準備',prep:'問題確認',minutes:90,fee:6000,fromDate:'2026-11-01',toDate:'2026-11-30'})).special;
 assert.equal(h.rows('select templateVersion from specials where id=?',sp.id)[0].templateVersion,'20261020-r9');
 await h.ok('family/specials/agree',{auth:parent,id:sp.id,agree:true,consenterName:'【テスト】保護者'});
 assert.match(h.rows("select * from files where refId=? order by rowid desc",sp.id)[0].name,/^特別単価合意書_/);
 for(const [key,bytes] of before) assert.deepEqual(Buffer.from(h.env.FILES._m.get(key).b),bytes);
});
