"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {emptyState,scopeOf}=require("../../src/core/study/state.js");
const {changeTaskPath,noteResult,startTask,taskSummary}=require("../../src/core/study/tasks.js");
function create() {
 const j={data:emptyState()},conv={id:"subject",messages:[]};
 const s={...scopeOf(j.data,"Z:/course","codex",conv),conv,j};
 const t=startTask(s,"复习提纲，按讲核对做过的实验。");
 return {s,t,summary:()=>taskSummary(s,"继续刚才的复习任务",{vault:true})};
}
const id=n=>"1798537012624-"+String(n).padStart(16,"0");
test("renames follow active references, keep an accurate local event log and cannot bind to a reused path",()=>{
 const {s,t,summary}=create();
 noteResult(t,{action:"read",status:"read",path:"A.md"});
 noteResult(t,{action:"batch",status:"written",path:"A.md",transaction:id(1)});
 assert.equal(changeTaskPath(t,"A.md","B.md"),true);
 assert.deepEqual(summary().outputs,["B.md"]);assert.deepEqual(summary().files,["B.md"]);
 assert.equal(t.events.at(-1).path,"A.md");assert.equal(t.pathVersion,1);
 assert.doesNotMatch(JSON.stringify(summary()),/A\.md|1798537012624/);
 assert.equal(changeTaskPath(t,"B.md",""),true);
 assert.ok(!summary().outputs && !summary().files);
 noteResult(t,{action:"read",status:"read",path:"fresh.md"});
 const live=taskSummary(s,"继续刚才的复习任务",{vault:true,exists:()=>false});
 assert.ok(!live.files && !live.lastTool.path);
});
test("a rollback drops a reverted edit, preserves an earlier output, and never counts a preview as a write",()=>{
 const {t,summary}=create();
 const edit=(path,n)=>noteResult(t,{action:"batch",path,status:"written",transaction:id(n)});
 const undo=(path,n)=>noteResult(t,{action:"rollback",path,status:"rolled_back",transaction:id(n+7),undoOf:id(n)});
 edit("A.md",1);edit("A.md",2);edit("B.md",2);
 undo("A.md",2);undo("B.md",2);
 assert.deepEqual(summary().outputs,["A.md"]);assert.equal(summary().lastTool.status,"rolled_back");
 assert.equal(summary().recentActions.filter(e=>e.reverted).length,2);
 assert.doesNotMatch(JSON.stringify(summary()),/1798537012624|transaction|replacedOutput/);
 undo("A.md",1);
 assert.equal(summary().outputs,undefined);
 edit("C.md",3);noteResult(t,{action:"trash",path:"C.md",status:"removed"});
 noteResult(t,{action:"preview",path:"preview.md",status:"preview"});
 assert.equal(summary().outputs,undefined);
});
