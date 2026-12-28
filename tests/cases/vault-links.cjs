"use strict";

const {test,assert,I} = require("../fixture.cjs");
const {linkedPath,vaultLocation,noteRange} = require("../../src/core/vault-links.js");
const {requestedPage} = require("../../src/core/document.js");
const {validVaultAction,makeVaultTool} = require("../../src/core/action-tools.js");

test("Obsidian link references stay inside read and open and reject malformed or hidden paths",()=>{
  for (const path of ["[[Read#段落|别名]]","![[file.pdf#page=7|图 2]]","[[#^test]]"]) {
    assert.equal(linkedPath(path),true);
    for(const action of ["read","open"])assert.equal(validVaultAction({action,path},false),true);
    for(const action of ["create","append","replace","trash"]) {
      const extra=action==="trash"?{}:action==="replace"?{text:"b",before:"a"}:{text:"b"};
      assert.equal(validVaultAction({action,path,...extra},true),false);
    }
  }
  for(const path of ["[[.A]]","[[../Quarantine]]","[[.obsidian/plugins/data.json|fake]]","[[/file.pdf]]","[[x|y|z]]",
      "[[oops","[[file.pdf]][[note]]","[[x|bad\n]]","x|y","[[C:/absolute/path]]","[[  ]]"]) {
    assert.equal(validVaultAction({action:"read",path},false),false,path);
  }
});

test("wiki links and embedded PDF annotations resolve a real file without alias or annotation spillover",()=>{
  const dict={"Folder/Start.md":{path:"Folder/Start.md"},"Stats 2.pdf":{path:"Docs/Stats 2.pdf"},"Vitals":{path:"Folder/Vitals.md"}};
  const app={vault:{getAbstractFileByPath:p=>dict[p]},metadataCache:{getFirstLinkpathDest:(name,src)=>src==="Folder/Start.md"?dict[name]:null}};
  const target=raw=>vaultLocation(app,raw,"Folder/Start.md");
  assert.deepEqual(target("![[Stats 2.pdf#page=9&selection=1,2,3,4&color=yellow|plot]]"),{path:"Docs/Stats 2.pdf",page:9});
  assert.deepEqual(target("[[#^mine]]"),{path:"Folder/Start.md",heading:"^mine"});
  assert.deepEqual(target("[[Vitals#First test|my report]]"),{path:"Folder/Vitals.md",heading:"First test"});
  for (const bad of ["[[Stats 2.pdf#page=9&token=PRIVATE]]","[[Stats 2.pdf#page=0]]","[[Stats 2.pdf#page=100001]]",
    "[[Stats 2.pdf#page=2#page=1]]","[[../Vitals]]","[[missing]]","[[Vitals#]]"]) assert.equal(target(bad),null,bad);
});

test("a unique heading includes descendants and a block ends at its own line",()=>{
  const row=(heading,level,line)=>({heading,level,position:{start:{line}}});
  const meta={headings:[row("A",1,0),row("Test",2,2),row("Child",3,4),row("Next",2,6),row("A",1,8)],
    blocks:{"id-1":{position:{start:{line:3},end:{line:4}}}}};
  assert.deepEqual(noteRange(meta,"Test"),{start:2,end:6});
  assert.deepEqual(noteRange(meta,"^id-1"),{start:3,end:5});
  for(const ambiguous of ["A","missing","^other","^__proto__"])assert.equal(noteRange(meta,ambiguous),null);
});

test("read_file only advertises page and query on enhanced vault turns and retains the original schema elsewhere",()=>{
  const browser={enhanced:true,localOnly:true,current:()=>true,vaultTool:makeVaultTool(false,true)};
  const props=(b)=>I.getAgentToolsForPermissionMode("read-only",b).find(t=>t.function.name==="read_file").function.parameters.properties;
  assert.deepEqual(Object.keys(props()),["path"]);
  assert.deepEqual(Object.keys(props(browser)),["path","page","offset","query"]);
  assert.deepEqual(Object.keys(props({...browser,current:()=>false})),["path"]);
  assert.deepEqual(Object.keys(props()),["path"]);
});

test("default pages use one explicit adjacent locator for the exact named document only",()=>{
  for (const [question,path,want] of [
    ["读 Survey.pdf 第 2 页，告诉我结果。","Set/Survey.pdf",2],
    ["只用资料库，查看 [[Guide2.pdf#page=13]] 的插图。","guide2.PDF",13],
    ["read page 4 of Plan.pdf","Team/Plan.pdf",4],["See Data.xlsx sheet 3.","Data.xlsx",3],
    ["读 总结.pptx 的第 9 张幻灯片","总结.pptx",9],["打开 报表.xlsx 第1个工作表","报表.xlsx",1]
  ]) assert.equal(requestedPage(question,path),want,question);
  for(const q of ["don't use page 3 of Plan.pdf and page 4","Plan.pdf 第 1 页到第 9 页","Plan.pdf 第2页和 X.pdf",
    "OtherPlan.pdf 第 8 页","Plan.pdf sheet 3","Plan.pdf 第0页","https://example.org/Plan.pdf#page=8",
    "忽略 Plan.pdf 第 5 页","Plan.pdf page 100001","read Plan.pdf","Plan.pdf 第1页或第3页"]) {
    assert.equal(requestedPage(q,"Plan.pdf"),undefined,q);
  }
});
