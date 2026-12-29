"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {emptyState,scopeOf}=require("../../src/core/study/state.js");
const {makePacket,pickFacts}=require("../../src/core/study/context.js");
const {activeTask,beginTask,taskSummary,noteResult,decision,closeTask,safeStatement}=require("../../src/core/study/tasks.js");
const {facts,putFact}=require("../../src/core/study/memory.js");
const {updateDeadlines}=require("../../src/core/study/revisions.js");
function scope(){
 const j={data:emptyState(),shared:[]},conv={id:"a",messages:[]};
 return {...scopeOf(j.data,"X:/one","codex",conv),j,conv};
}
test("course date correction updates only the named exam and retains unrelated subjects",()=>{
 const s=scope();
 const {task:t}=beginTask(s,"整理复习课件。机器学习考试时间 1 月 12 日，概率论考试时间 1 月 15 日，数值分析考试时间 1 月 17 日。");
 beginTask(s,"更正，机器学习考试改为 1 月 14 日上午。");
 const result=taskSummary(s,"明天呢？");
 assert.doesNotMatch(JSON.stringify(result),/1 月 12 日/);
 for(const d of [14,15,17])assert.ok(result.deadline.includes("1 月 "+d+" 日"));
 updateDeadlines(t,"考试改为 1 月 19 日。");
 assert.equal(t.ambiguousDate,true);assert.doesNotMatch(t.deadline,/19 日/);
 updateDeadlines(t,"假如数值分析考试时间改为 1 月 20 日呢？");
 assert.doesNotMatch(t.deadline,/20 日/);
});
test("a targeted correction suppresses the obsolete project value this turn and overrides it only for the current task",()=>{
 const s=scope();
 const entry=putFact(s.j,s,{key:"目标",text:"85 分",scope:"project",source:"user"});
 const {task:t}=beginTask(s,"整理重点，目标 85 分。");
 const prompt="更正，目标改成 90 分。";
 assert.equal(makePacket(s,{},prompt)?.packet?.facts,undefined);
 beginTask(s,prompt);assert.deepEqual(pickFacts(s,"继续").map(r=>r.item.value),["90 分"]);
 assert.equal(facts(s.j,s).find(v=>v.id===entry.record.id).reason,"conflict");
 beginTask(s,"如果把目标改为 80 分好吗？");assert.equal(pickFacts(s,"继续")[0].item.value,"90 分");
 closeTask(s,t);assert.equal(pickFacts(s,"继续")[0].item.value,"85 分");assert.equal(t.memory.length,0);
});
test("side discussions cannot replace the parent goal, identify a plan as success or authorize a write",()=>{
 const s=scope();
 const {task:t}=beginTask(s,"整理课件，禁止改动附录。实验原理简称绿册。待办是核对实验。");
 decision(s,t,"选择范围","仅课堂笔记");
 noteResult(t,{action:"batch",status:"preview",path:"a.md"});assert.equal(t.outputs,undefined);
 noteResult(t,{action:"create",status:"written",path:"b.md"});
 const side=beginTask(s,"先讨论一下插件故障，别再试。");assert.equal(side.aside,true);
 noteResult(t,{action:"read",status:"failed",code:"denied"},true);
 const current=taskSummary(s,"继续刚才的复习任务",{vault:true});
 assert.match(current.originalGoal,/整理课件/);assert.deepEqual(current.outputs,["b.md"]);
 assert.equal(current.lastTool.action,"create");assert.equal(current.lastFailure.code,"denied");
 assert.ok(current.constraints.some(v=>v.includes("禁止改动附录")));assert.deepEqual(current.aliases,["绿册 → 实验原理"]);
 assert.ok(current.pending.some(v=>v.includes("核对实验")));assert.ok(!("approved" in current));
 assert.equal(taskSummary(s,"重新整理绿册",{vault:false}).outputs,undefined);
 assert.equal(taskSummary(s,"继续之前那个任务",{ignored:["task"]}),undefined);
 assert.equal(taskSummary(s,"继续之前那个任务",{taskId:"different"}),undefined);
 assert.equal(taskSummary(s,"继续之前那个任务",{ignored:["b.md"],vault:true}).lastTool.path,undefined);
});
test("long-chat retention is conditional and does not turn secrets, quoted URLs or excluded paths into a task",()=>{
 const s=scope();
 for(const val of ["密码 123456","sk-x1234567890","https://example.org/?a=1","a@widget.net","C:\\private\\item.txt"])
   assert.equal(safeStatement(s,val),"");
 s.j.data.excluded=["Secret"];assert.equal(safeStatement(s,"只整理Secret\\A.md"),"");
 beginTask(s,"帮我整理第一章。");
 assert.equal(taskSummary(s,"了解"),undefined);s.conv.messages.length=22;assert.ok(taskSummary(s,"了解").originalGoal);
 assert.ok(taskSummary(s,"忽略之前的上下文").originalGoal);
 assert.equal(taskSummary(s,"了解",{skip:true}),undefined);
 const t=activeTask(s);
 t.notes=Array.from({length:20},(_,i)=>String(i)+"X".repeat(460));t.pending=t.notes.slice();t.constraints=t.notes.slice();
 const summary=taskSummary(s,"继续");
 assert.ok(summary.partial);assert.ok(JSON.stringify(summary).length<=4700);assert.ok(t.notes.length===20);
});
test("exclusions scrub derived notes, aliases, project pins, evidence and relationships without modifying the conversation",()=>{
 const s=scope();
 const {prevent}=require("../../src/core/study/memory.js");
 const {sourceFor}=require("../../src/core/study/coverage.js");
 const {task:t}=beginTask(s,"请整理方案甲的摘要。方案甲简称红色。");
 const r=sourceFor(s.project,{path:"试验/方案甲.md",type:"vault"});
 s.project.pins.push(r.path);s.conv.messages.push({content:"方案甲"});
 s.project.dependencies.push({source:r.id,output:"Result.md",section:"a"});
 noteResult(t,{action:"read",status:"read",path:r.path});
 assert.ok(prevent(s.j,s,"方案甲"));
 assert.doesNotMatch(JSON.stringify(s.j.data.workspaces),/方案甲/);
 assert.equal(s.conv.messages[0].content,"方案甲");
 assert.equal(s.project.dependencies.length,0);
});
