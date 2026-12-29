"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const core=require("../../src/core/study/diagnostics.js");
const { feedbackIntent, feedbackMarkdown }=require("../../src/core/study/feedback.js");
const row=()=>core.newRecord("codex",true,{autoBrowseWeb:true},{profile:{modelId:"requested",effectiveEffort:"high"},permissionMode:"read-only"});

test("diagnostics keep registration, actual calls and provider feedback distinct",()=>{
  const r=row();
  assert.deepEqual(r.offered,[]);assert.ok(!r.reported);
  core.observeRequest(r,{model:"requested",messages:[{role:"system",content:"hello"},{role:"user",content:"old goal"},{role:"user",content:"new"}],
    tools:[{function:{name:"obsidian_vault"}}]},2,false);
  assert.deepEqual(r.offered,["obsidian_vault"]);
  assert.deepEqual(r.succeeded,[]);assert.ok(!r.reported);
  core.observeResponse(r,{usage:{prompt_tokens:82,completion_tokens:31,prompt_tokens_details:{cached_tokens:40}}},false);
  assert.equal(r.reported,"");assert.equal(r.effort,"");assert.equal(r.totalIn,82);
  core.observeResponse(r,{model:"returned",reasoning_effort:"low",usage:{input_tokens:22,output_tokens:10,cache_read_input_tokens:18,cache_creation_input_tokens:3}},true);
  assert.equal(r.reported,"returned");assert.equal(r.effort,"low");assert.equal(r.totalIn,125);assert.equal(r.lastInput,43);
  core.observeResponse(r,{},false);
  assert.equal(r.lastInput,undefined);assert.equal(r.responded,3);assert.equal(r.metered,2);
  assert.ok(r.cost.system>0 && r.cost.history>0);
});
test("diagnostics bound the event history, preserve counts and never export model content",()=>{
  const r=row();const marker="PRIVATE-458";
  for(let i=0;i<44;i++)core.recordEvent(r,core.eventOf("obsidian_browser",{action:"read",path:marker,visual:true,offset:i},{image:{data:marker},text:marker}));
  core.recordEvent(r,core.eventOf("obsidian_browser",{action:"read",page:2},{error:"No visible web page."}));
  core.recordEvent(r,core.eventOf(marker,{action:marker,index:"wrong",token:marker},{code:marker,error:marker}));
  assert.equal(r.calls,46);assert.equal(r.failures,2);assert.equal(r.events.length,40);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
  Object.assign(r,{vendor:marker,cliInfo:{version:marker},mode:marker});
  r.events.push({tool:marker,action:marker,code:marker,error:marker,parameters:{token:marker,page:marker}});
  const m=feedbackMarkdown(r,{plugin:marker,os:marker});
  assert.match(m,/No visible web page\./);assert.match(m,/obsidian_browser\.read/);assert.match(m,/"page":2/);
  assert.doesNotMatch(m,/PRIVATE|token|wrong/);
  assert.match(m,/未证实/);
});
test("diagnostics distinguish handler events, reported usage and returned pixels",()=>{
  const r=row();
  core.observeCli(r,{type:"item.completed",item:{type:"mcp_tool_call",server:"astronote_web",tool:"obsidian_browser",arguments:{url:"PRIVATE"}}});
  assert.deepEqual(r.servers,["astronote_web"]);assert.equal(r.calls,0);
  core.observeCli(r,{type:"item.completed",item:{type:"mcp_tool_call",server:"cua_repl",tool:"js",status:"failed",error:"PRIVATE"}});
  assert.equal(r.calls,1);assert.equal(r.failures,1);assert.equal(r.events[0].code,"withheld");
  assert.deepEqual(r.external,["cua_repl · js"]);assert.deepEqual(r.succeeded,[]);
  core.observeCli(r,{type:"turn.completed",usage:{input_tokens:90,output_tokens:14}});
  assert.equal(r.totalIn,90);assert.ok(!r.reported);assert.ok(!r.effort);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
});
test("only an explicit slash command opens the feedback form",()=>{
  assert.ok(feedbackIntent(" /feedback  "));
  for(const t of ["把刚才遇到的问题整理成反馈报告。","把刚才的问题整理成反馈给开发者","给维护者生成一份可以直接使用的开发提示词。","总结一下本次任务中插件有哪些需要优化的地方。"])assert.ok(!feedbackIntent(t));
  for(const t of ["反馈报告的问题是什么？","帮我总结这份论文。","引用：把刚才的问题整理成反馈给开发者","/feedback please post",""])assert.ok(!feedbackIntent(t));
});

test("meter counts only carried messages, not a prepared but withheld history",()=>{
  const r=row();
  const msgs=[{role:"system",content:"policy"},...Array.from({length:14},()=>({role:"user",content:"x"}))];
  core.observeRequest(r,{messages:msgs},14);
  assert.equal(r.historyCount,13);
  assert.equal(r.compactedAt,undefined);
  core.observeRequest(r,{messages:[{role:"user",content:"Canceled."}]},14,true);
  assert.equal(r.historyCount,0);
  assert.equal(r.cost.history,0);
  assert.equal(r.compactedAt,undefined);
  core.observeRequest(r,{messages:[...msgs,{role:"tool",content:"reduced"}]},14,true);
  assert.equal(r.historyCount,13);
  assert.ok(r.compactedAt>0);
});
