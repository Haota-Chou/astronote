"use strict";
const {test,assert,ctx} = require("../fixture.cjs");
const {client}=require("../native-client.cjs");
const image={kind:"image",mediaType:"image/png",base64:"aW1hZ2U="};
const audio={kind:"audio",mediaType:"audio/wav",base64:"YXVkaW8=",start:71,end:76.25};
for (const vendor of ["antigravity","kimi"]) {
 test(vendor+" ACP starts on plain text, reopens the same ID and keeps tool status out of raw output",async t=>{
   const f=client(t,vendor,{onMessage({frame,write,caps}) {
     caps.promptCapabilities.audio=true;
     if(frame.method==="session/prompt") {
       const post=(update,sid="session-one")=>write({method:"session/update",params:{sessionId:sid,update}});
       post({sessionUpdate:"tool_call",toolCallId:"id1",title:"Inspect A",status:"pending",rawInput:"NEVER STORE"});
       post({sessionUpdate:"tool_call_update",toolCallId:"id1",status:"completed",rawOutput:"PRIVATE"});
       post({sessionUpdate:"tool_call_update",toolCallId:"id2",title:"Switch B",status:"failed"});
       post({sessionUpdate:"tool_call",toolCallId:"id3",title:"authorization: hidden-credential",status:"failed"});
       post({sessionUpdate:"tool_call",toolCallId:"id4",title:"foreign",status:"completed"},"foreign");
     }
   }});
   f.run.browser=null;
   const first=await f.invoke([],"plain");
   assert.equal(f.conv.cliProtocol,"acp");
   assert.deepEqual(f.frames[1].params.mcpServers,[]);
   assert.equal(first.toolTrace.length,3);
   assert.deepEqual([...first.toolTrace].slice(0,2),["Inspect A · completed","Switch B · failed"]);
   assert.doesNotMatch(JSON.stringify(first),/NEVER STORE|PRIVATE|credential|foreign/);
   const prior=JSON.parse(JSON.stringify(f.conv));
   const {shouldUseAcp}=f.api["providers/acp/turn.js"];
   assert.ok(shouldUseAcp(prior,f.run));
   f.run.browser=f.browser;
   const second=await f.invoke([image,audio],"continue");
   assert.equal(second.content,"任务完成");
   assert.equal(f.legacy(),0);assert.equal(f.dispatched(),2);
   assert.equal(f.frames.filter(r=>r.method==="session/new").length,1);
   const resume=f.frames.find(r=>r.method==="session/resume");
   assert.equal(resume.params.sessionId,prior.sessionId);
   assert.equal(resume.params.mcpServers.length,1);
   assert.deepEqual(f.inputs[1].map(item=>item.type),["text","image","text","audio"]);
   assert.match(f.inputs[1][2].text,/71–76.25/);
   assert.deepEqual(f.inputs[1][3],{type:"audio",mimeType:audio.mediaType,data:audio.base64});
   assert.doesNotMatch(JSON.stringify([f.conv,f.launches]),/YXVkaW8=|aW1hZ2U=/);
 });
 test(vendor+" explicit history uses only the original CLI and a missing ACP handshake falls back once",async t=>{
   const f=client(t,vendor,{off:true,prior:"old-text"});
   delete f.conv.cliProtocol;
   assert.equal((await f.invoke()).content,"legacy");assert.equal(f.launches.length,0);
   const g=client(t,vendor,{off:true,onMessage({frame,fail}){
     if(frame.method==="initialize"){fail(-32601);return true;}
   }});
   assert.equal((await g.invoke()).content,"legacy");assert.equal(g.legacy(),1);
   assert.deepEqual(g.methods,["initialize"]);
 });
}

test("ACP model enum prefers exact then normalized IDs, accepts grouped names and leaves a stale alias alone",async()=>{
 const {configure}=ctx.bundledModules["providers/acp/options.js"];
 for(const [name,expected] of [["Future_Flash","future-flash"],["old/name","old/name"],["missing",null],["ab",null]]) {
   const model={id:"choice",category:"model",currentValue:"stable",options:[
    {options:[{value:"future-flash"},{value:"old/name"},{value:"a-b"},{value:"a_b"}]}]};
   const notices=[],calls=[];
   await configure(async (m,args)=>{calls.push([m,args.value]);return {configOptions:[{...model,currentValue:args.value}]};},
     "s",{configOptions:[model]},{model:name},s=>notices.push(s));
   assert.deepEqual(calls,expected?[["session/set_config_option",expected]]:[]);
   assert.equal(notices.length,expected?0:1);
   if(!expected)assert.match(notices[0],/stable/);
 }
 const legacy={models:{availableModels:[{modelId:"vendor/y_z"}],currentModelId:"older"}};
 const calls=[];
 await configure(async(m,a)=>calls.push([m,a.modelId]),"session",legacy,{model:"vendor/Y-Z"});
 assert.deepEqual(calls,[["session/set_model","vendor/y_z"]]);
});

test("ACP stale model selection is advisory but stale permissions are fatal",async t=>{
 for(const which of ["model","mode"]) {
   const f=client(t,"kimi",{onMessage({frame,settings,result}){
     if(frame.method==="session/set_config_option" && frame.params.configId===which){
       result({configOptions:settings});return true;
     }
   }});
   if(which==="model"){
     const reply=await f.invoke();assert.match(reply.toolTrace[0],/old/);assert.equal(f.dispatched(),1);
   } else {await assert.rejects(f.invoke(),/mode/);assert.equal(f.dispatched(),0);}
   assert.equal(f.legacy(),0);
 }
});

test("ACP unavailable audio, no resume or absent handshake after acceptance cannot downgrade a turn",async t=>{
 for(const which of ["audio","resume","handshake"]) {
  const f=client(t,"kimi",{prior:"session-one",onMessage({frame,caps,fail}) {
   if (which==="resume"){delete caps.loadSession;delete caps.sessionCapabilities;}
   if (which==="handshake" && frame.method==="initialize"){fail(-32601);return true;}
  }});
  await assert.rejects(f.invoke(which==="audio"?[audio]:[]));
  assert.equal(f.legacy(),0);assert.equal(f.dispatched(),0);
 }
});

test("ACP tool audio is delivered as a second prompt with no replay of the user command",async t=>{
 let sent=0;
 const f=client(t,"antigravity",{onMessage({frame,caps,run}){
   caps.promptCapabilities.audio=true;
   if(frame.method==="session/prompt" && !sent++){
     assert.ok(run.browser.acpAudio({mimeType:"audio/wav",data:audio.base64,start:22,end:26}));
   }
 }});
 await f.invoke([],"first-content");
 assert.equal(f.inputs.length,2);
 assert.equal(f.dispatched(),1);
 assert.deepEqual(f.inputs[1].map(p=>p.type),["text","text","audio"]);
 assert.doesNotMatch(JSON.stringify(f.inputs[1]),/first-content/);
 assert.equal(f.inputs[1][2].data,audio.base64);assert.ok(!f.run.browser.acpAudio);
});

test("ACP without HTTP puts the authorized clip in the one next result prompt",async t=>{
 let prompts=0;
 const f=client(t,"kimi",{onMessage({frame,caps,result,push}){
   caps.promptCapabilities.audio=true;
   caps.mcpCapabilities.http=false;
   if(frame.method==="session/prompt" && !prompts++){
     const tag=frame.params.prompt[0].text.match(/\[web-[0-9a-f]+\]/)[0];
     push(tag+' {"action":"video_audio_segment","start":12,"end":14}');
     result({stopReason:"end_turn"});return true;
   }
 }});
 f.view.getCurrentConversation=()=>f.conv;
 f.browser.call=async args=>{
   assert.equal(args.action,"video_audio_segment");
   assert.ok(f.browser.acpAudio({mimeType:"audio/wav",data:audio.base64,start:12,end:14}));
   return {evidence:"audio",delivery:"queued_for_same_session"};
 };
 const reply=await f.invoke([],"check-clip");
 assert.equal(reply.content,"任务完成");
 assert.equal(prompts,2);assert.equal(f.dispatched(),1);assert.equal(f.legacy(),0);
 assert.deepEqual(f.inputs[0].map(p=>p.type),["text","text","audio"]);
 assert.match(f.inputs[0][1].text,/12–14/);
 assert.doesNotMatch(f.inputs[0][0].text,/check-clip|YXVkaW8=/);
 assert.equal(f.inputs[0][2].data,audio.base64);
});

test("ACP never acknowledges a queued clip lost to a length stop or cancellation",async t=>{
 for (const reason of ["end_turn","max_tokens","cancelled"]){
  let prompts=0, receipts=0;
  const f=client(t,"antigravity",{onMessage({frame,caps,push,result,run}){
   caps.promptCapabilities.audio=true;
   if(frame.method==="session/prompt" && !prompts++){
    const clip={mimeType:"audio/wav",data:audio.base64,start:22,end:26};
    f.api["core/media-blocks.js"].onAudioAccepted(clip,()=>receipts++);
    assert.match(run.browser.audioTarget,/antigravity · ACP · new\/custom-2029/);
    assert.ok(run.browser.acpAudio(clip));
    assert.equal(receipts,0);
    push("interim");result({stopReason:reason});return true;
   }
  }});
  if (reason==="end_turn") {
    assert.equal((await f.invoke()).content,"任务完成");
    assert.equal(receipts,1);assert.equal(prompts,2);
  } else {
    await assert.rejects(f.invoke(),reason==="cancelled"?/Stopped|已停止/:/audio|音频/);
    assert.equal(receipts,0);assert.equal(prompts,1);
  }
  assert.equal(f.legacy(),0);
 }
});
