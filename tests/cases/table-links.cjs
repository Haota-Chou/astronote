"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {scanMarkdown}=require("../../src/core/study/quality.js");
const {noteReferences}=require("../../src/core/study/citations.js");
const {vaultLocation}=require("../../src/core/vault-links.js");

const table=String.raw`## 汇总
| 原文参照 | 说明 |
| --- | --- |
| [[课件/第一讲.pptx\|01]] | ![[讲义.pdf#page=8\|第 8 页]] |
| [[复习#进度\|笔记]] | [[实验#^part\|步骤]] |`;
const refs=text=>noteReferences(text,"当前.md",x=>x).map(r=>[r.path,r.locator]);
test("native table aliases keep the original target, page and block in both review and dependencies",()=>{
 const r=scanMarkdown(table);
 assert.deepEqual(r.issues,[]);
 assert.equal(r.counts.tables,1);
 const targets=[["课件/第一讲.pptx",""],["讲义.pdf","#page=8"],["复习","#进度"],["实验","#^part"]];
 assert.deepEqual(r.links.map(x=>[x.name,x.fragment?"#"+x.fragment:""]),targets);
 assert.deepEqual(refs(table),targets);
});
test("an unescaped alias is only a table error inside a Markdown table and cannot confirm a dependency",()=>{
 const invalid=table.replace("讲义.pdf#page=8\\|","讲义.pdf#page=8|");
 const r=scanMarkdown(invalid);
 assert.ok(r.issues.some(i=>i.code==="table_alias" && i.line===4));
 assert.equal(r.links.length,3);
 assert.equal(refs(invalid).some(([name])=>name==="讲义.pdf"),false);
 const ordinary="这是 [[课件|第 1 讲]] 的内容。\n\n[说明](A%20B.md#章)";
 assert.deepEqual(refs(ordinary),[["课件",""],["A B.md","#章"]]);
 assert.equal(scanMarkdown(ordinary).issues.length,0);
});
test("a copied table target remains constrained when opened or read by the vault tool",()=>{
 const path="讲义.pdf",f={path};
 const app={vault:{getAbstractFileByPath:key=>key===path?f:null},metadataCache:{getFirstLinkpathDest:key=>key===path?f:null}};
 assert.deepEqual(vaultLocation(app,"![[讲义.pdf#page=8\\|页码]]","复习.md"),{path,page:8});
 assert.equal(vaultLocation(app,"[[../讲义.pdf\\|别名]]","复习.md"),null);
 assert.equal(vaultLocation(app,"[[讲义.pdf#page=8\\\\|页码]]","复习.md"),null);
 assert.equal(vaultLocation(app,"[[讲义.pdf#page=0\\|页码]]","复习.md"),null);
});

test("the request validator agrees with the resolver and never enables an alias as a write path",()=>{
 const {validVaultAction}=require("../../src/core/action-tools.js");
 for(const path of ["[[第一讲.pptx\\|01]]","![[讲义.pdf#page=8\\|资料]]","[[课表#^wk1\\|第一周]]"]){
   for(const action of ["read","open"])assert.ok(validVaultAction({action,path},false),path);
   for(const action of ["append","trash","create","replace"])assert.equal(validVaultAction({action,path,text:"x"},true),false);
 }
 for(const path of ["[[../bad.md\\|ok]]","[[hidden\\\\|short]]","[[.obsidian/a.md\\|ok]]","[[a\\|b|c]]","[[\\|bad]]"])
   assert.equal(validVaultAction({action:"open",path},true),false,path);
});
