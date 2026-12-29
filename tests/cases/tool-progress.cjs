"use strict";
const {test,assert}=require("../fixture.cjs");
const {toolFlow,reduceToolHistory}=require("../../src/core/tool-progress.js");
const {roundTools}=require("../../src/core/tool-progress.js");
const {callActionTool}=require("../../src/core/action-channel.js");
test("distinct document and workspace pages advance beyond the historical six and 32 rounds",async()=>{
 const b={enhanced:true,engaged:true,auto:true,current:()=>true,tool:{name:"obsidian_browser"},call:async a=>({text:"p"+a.page,page:a.page,next:{page:a.page+1}})};
 const tools=[{name:"obsidian_browser"},{name:"read_range"}],state=toolFlow(b);
 for(let i=1;i<=72;i++){
  assert.equal((await callActionTool(b,"obsidian_browser",{action:"document",page:i})).page,i);
  assert.equal(roundTools(tools,i,b,state).length,2);
 }
 assert.equal(state.stalled,false);
 const local=toolFlow({});
 for(let i=0;i<28;i++)local.record("read_range",{path:"example",offset:i*12000},{content:"same",offset:i*12000});
 assert.equal(roundTools(tools,28,null,local).length,2);
 assert.equal(toolFlow(b),state);
});
test("unchanged results or alternating errors end in a summary turn, not more dispatch",async()=>{
 let calls=0;
 const b={enhanced:true,auto:true,engaged:true,current:()=>true,call:async a=>{calls++;return {error:"unavailable",code:a.action}}};
 for(let i=0;i<20;i++)await callActionTool(b,"obsidian_browser",{action:i%2?"wait":"status"});
 const s=toolFlow(b);assert.ok(calls<14);assert.equal(s.stalled,true);assert.deepEqual(roundTools([{name:"x"}],8,b,s),[]);
 assert.equal(roundTools([{name:"x"}],9,b,s),null);
 assert.equal((await callActionTool(b,"obsidian_browser",{action:"visit"})).code,"no_progress");
});
test("long tool results lose only old retransmissions and preserve recent evidence, user data and tool pairing",()=>{
 const messages=[{role:"system",content:"SAFE"},{role:"user",content:"NOTE"+"u".repeat(11000)}];
 for(let i=0;i<18;i++){
  messages.push({role:"assistant",tool_calls:[{id:"a"+i}]});
  messages.push({role:"tool",tool_call_id:"a"+i,content:JSON.stringify({page:i,path:"资料.md",text:"marker"+i+"-"+("w".repeat(9000))})});
 }
 reduceToolHistory(messages,44000);
 assert.equal(messages[1].content.length,11004);assert.equal(messages[3].tool_call_id,"a0");
 const meta=JSON.parse(messages[3].content);assert.ok(meta.omittedEarlierContent);assert.equal(meta.page,0);
 assert.equal(JSON.parse(messages.at(-1).content).text.length,9009);assert.ok(JSON.stringify(messages).length<77000);
 const claude=Array.from({length:9},(_,i)=>({role:"user",content:[{type:"tool_result",tool_use_id:"r"+i,content:JSON.stringify({text:"示例".repeat(4200)})}]}));
 reduceToolHistory(claude,24000);assert.ok(JSON.parse(claude[0].content[0].content).omittedEarlierContent);
 assert.equal(claude[0].content[0].tool_use_id,"r0");assert.equal(claude.at(-1).content[0].content.length,8411);
});
