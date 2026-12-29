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
test("a warning needs contiguous identical inputs and results, and never revokes tools",async()=>{
 const b={enhanced:true,auto:true,engaged:true,current:()=>true,call:async a=>({error:"unavailable",code:a.action})};
 const s=toolFlow(b), tools=[{name:"obsidian_browser"},{name:"ask_user_question"},{name:"read_file"}];
 for(let i=0;i<22;i++)assert.equal((await callActionTool(b,"obsidian_browser",{action:i%2?"wait":"status"})).progressHint,undefined);
 assert.equal(s.stalled,false);
 for(let i=0;i<10;i++) assert.equal(s.record("read",{extra:{id:i}},{error:"same"}).progressHint,undefined);
 for(let i=0;i<10;i++) assert.equal(s.record("read",{extra:{id:1}},{text:"a".repeat(100)+i+"b".repeat(100)}).progressHint,undefined);
 const call=()=>callActionTool(b,"obsidian_browser",{action:"wait"});
 for(let i=0;i<7;i++)assert.equal((await call()).progressHint,undefined);
 const warned=await call();assert.equal(warned.error,"unavailable");assert.match(warned.progressHint,/another tool/);
 assert.equal(s.stalled,true);assert.equal(s.blocked(),undefined);assert.equal(roundTools(tools,60,b,s),tools);
 const recovery=await callActionTool(b,"obsidian_browser",{action:"visit"});assert.ok(!recovery.progressHint);
 assert.equal(recovery.code,"visit");assert.equal(s.stalled,false);
 assert.deepEqual(roundTools(tools,128,b,s),[]);assert.equal(roundTools(tools,129,b,s),null);
 assert.equal((await call()).code,"segment_complete");
});
test("the default history keeps more than 400k text characters and eventually compacts older results",()=>{
 const one=()=>({role:"tool",content:JSON.stringify({text:"字".repeat(10000)})});
 const many=Array.from({length:41},one);
 assert.equal(reduceToolHistory(many),false);
 many.push(one(),one());assert.equal(reduceToolHistory(many),true);
 assert.ok(JSON.parse(many[0].content).omittedEarlierContent);assert.equal(JSON.parse(many.at(-1).content).text.length,10000);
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


const { returnedPassage, webTextOf } = require("../../src/core/study/coverage.js");

test("web text evidence never joins dropped deliveries or infers the rest of a site",()=>{
 const result=(start,more=true)=>({text:"甲乙",sourceRange:{start,end:start+2},more});
 const a=returnedPassage(null,result(0));
 const b=returnedPassage(a,result(2));
 assert.deepEqual(b,{start:0,end:4,more:true,limited:false});
 assert.equal(returnedPassage(b,result(6)).start,6);
 assert.equal(returnedPassage(b,result(2)).start,2);
 assert.equal(returnedPassage(b,{...result(4),text:""}),undefined);
 assert.equal(returnedPassage(b,{...result(4),error:"changed"}),undefined);
 const c=returnedPassage(b,{...result(4),inaccessibleFrame:true});
 const end=returnedPassage(c,result(6,false));
 assert.deepEqual(end,{start:0,end:8,more:false,limited:true});
 assert.equal(returnedPassage(end,result(8)).start,8);
 const row={type:"web",webText:{...end,body:"ignored"}};
 assert.deepEqual(webTextOf(row),end);
 assert.equal(webTextOf({...row,stale:true}),undefined);
 assert.equal(webTextOf({...row,type:"vault"}),undefined);
 assert.equal(webTextOf({...row,webText:{...end,end:"discard"}}),undefined);
});

test("tool history reduction keeps web boundaries and redaction notices but drops long bodies",()=>{
 const value=JSON.stringify({text:"中".repeat(6000),partialText:true,sourceRange:{start:6000,end:12000},
  scanLimit:"raw_text",inaccessibleFrame:true});
 const messages=Array.from({length:4},()=>({role:"tool",content:value}));
 assert.ok(reduceToolHistory(messages,12000));
 for(const message of messages.slice(0,2)){
  const r=JSON.parse(message.content);
  assert.ok(r.omittedEarlierContent && !r.text && r.inaccessibleFrame && r.partialText);
  assert.deepEqual(r.sourceRange,{start:6000,end:12000});
  assert.equal(r.scanLimit,"raw_text");
 }
 for(const message of messages.slice(-2))assert.equal(message.content,value);
});
