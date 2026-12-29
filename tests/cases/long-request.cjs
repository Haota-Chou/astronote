"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { emptyState, scopeOf } = require("../../src/core/study/state.js");
const { beginTask, taskSummary } = require("../../src/core/study/tasks.js");
const { putFact } = require("../../src/core/study/memory.js");
const { pickFacts } = require("../../src/core/study/context.js");

function setup(){
 const j={data:emptyState(),shared:[]},conv={id:"chat",messages:[]};
 return {...scopeOf(j.data,"X:/school","codex",conv),j,conv};
}
const options={today:"2027-01-01"};
const notes="第二讲讨论了高斯假设下的损失函数，先验概率为0.2。\n".repeat(170);
test("a long course request keeps the first goal and late constraints, decisions, aliases and due dates",()=>{
 const s=setup();
 const prompt="请整理模式识别讲义。\n"+notes+"- 保留手写批注。\n2. 我确认按成本决策。\n* 后验概率讲解简称蓝册。\n待办是检查第二题。\n- GIS考试时间明天 09:00，开卷。";
 const turn=beginTask(s,prompt,options);
 assert.ok(turn?.task);
 const p=taskSummary(s,"继续刚才的任务");
 assert.match(p.originalGoal,/模式识别讲义/);assert.match(p.deadline,/GIS.*2027-01-02 09:00.*开卷/);
 assert.match(p.constraints.join(" "),/保留手写批注/);
 assert.match(p.decisions.join(" "),/我确认按成本决策/);
 assert.deepEqual(p.aliases,["蓝册 → 后验概率讲解"]);assert.match(p.pending.join(" "),/检查第二题/);
 assert.ok(p.partial);assert.ok(JSON.stringify(p).length<=4700);
 assert.doesNotMatch(JSON.stringify(turn.task),/高斯假设下的损失函数.{60}高斯假设下的损失函数/);
});
test("a correction after the old clip updates the right date before and after dispatch without saving the pasted lesson",()=>{
 const s=setup();
 const {task}=beginTask(s,"请整理复习计划。GIS考试 1月13号 08:00，开卷。数学考试 1月15号。");
 putFact(s.j,s,{key:"目标",text:"85",scope:"project",source:"user"});
 const request=notes+"更新计划。GIS考试改为1月14号 13:20。\n更正，目标改为90。";
 const p=taskSummary(s,request,options);assert.match(p.deadline,/14号 13:20.*开卷/);
 assert.match(task.deadline,/13号 08:00/);assert.doesNotMatch(JSON.stringify(p),/13号/);
 assert.deepEqual(pickFacts(s,request),[]);
 beginTask(s,request,options);
 const updated=taskSummary(s,"好了。");
 assert.match(updated.deadline,/14号 13:20.*开卷/);assert.match(updated.deadline,/数学.*15号/);
 assert.doesNotMatch(JSON.stringify(updated),/13号|高斯假设/);
 assert.ok(updated.userCorrectionsNewestFirst.some(v=>v.includes("目标改为90")));
 assert.deepEqual(pickFacts(s,"继续").map(r=>r.item.value),["90"]);
});
test("do not interpret sample code, Markdown quotes or hypothetical examples as persistent corrections",()=>{
 const s=setup();
 const {task}=beginTask(s,"请整理考试资料。GIS考试 1月13日。");
 putFact(s.j,s,{key:"目标",text:"85",scope:"project",source:"user"});
 const request="核对以下例子\n> GIS考试改到 1月15日。\n> 目标改为70。\n~~~md\nGIS考试改到2月26日。\n我确认删除手写内容。\n~~~\n假设目标改为20会怎样？\n请保留我的注释。";
 const old=task.deadline;
 assert.equal(taskSummary(s,request,options).deadline,old);assert.equal(pickFacts(s,request)[0].item.value,"85");
 beginTask(s,request,options);
 const p=taskSummary(s,"继续");
 assert.equal(p.deadline,old);assert.match(p.constraints.join(" "),/保留我的注释/);
 assert.doesNotMatch(JSON.stringify(p),/删除手写内容|目标改为|2月26日/);
});
test("late excluded, sensitive or do-not-remember material blocks all derived task text",()=>{
 for(const secret of ["病历/私有.md","验证码 777777","不留痕","https://domain.invalid/doc?q=pii"]){
  const s=setup();s.j.data.excluded=["病历"];s.j.data.never=["不留痕"];
  const prompt="请整理讲义。目标改为90。\n"+notes+"保留所有内容。"+secret;
  assert.equal(beginTask(s,prompt),null);
  const {task}=beginTask(s,"请整理对照组。",options);
  putFact(s.j,s,{key:"目标",text:"85",scope:"project",source:"user"});
  beginTask(s,prompt,options);
  assert.equal(task.memory.length,0);
  assert.doesNotMatch(JSON.stringify(task),/讲义|目标改为|先验概率|保留所有内容/);
 }
});
test("nonsensical times and competing dates do not replace a valid examination",()=>{
 const s=setup();const {task}=beginTask(s,"请整理复习安排。GIS考试时间 1月10号。",options);
 const old=task.deadline;
 for(const item of ["1月19号 29:00","明天 22:75","1月150日","1月18号或1月19号","1月21日 12:10—26:00"]){
  beginTask(s,"GIS考试改到"+item+"。",options);
  assert.equal(task.deadline,old,item);assert.equal(task.ambiguousDate,true,item);
 }
 beginTask(s,"GIS考试改到 1月16日08:30–11:00。",options);
 assert.equal(task.ambiguousDate,false);assert.match(task.deadline,/1月16日08:30–11:00/);
});
