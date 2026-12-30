"use strict";
const { test, assert, ctx } = require("../fixture.cjs");
const { client } = require("../native-client.cjs");
const { startBrowserTransport } = require("../../src/infrastructure/cli/browser-mcp.js");
const image={kind:"image",mediaType:"image/png",base64:"c2FtcGxl"};

test("arbitrary future Antigravity model IDs reach the child as exactly one argument",()=>{
 const {buildAgyArgs}=ctx.bundledModules["providers/arguments.js"];
 for(const model of ["later-model-v9:test","org/multilingual-日期","vendor-2029.preview-x","gemini-4-neon"]){
   const args=buildAgyArgs({model:" "+model+" ",permissionMode:"workspace-ask"});
   assert.equal(args[args.indexOf("--model")+1],model);
   assert.ok(args.includes("--sandbox") && args.includes("plan"));
 }
 for(const model of ["--mode","a\u0000b","wrong\nvalue"]) assert.throws(()=>buildAgyArgs({model}));
});

for(const vendor of ["antigravity","kimi"]) {
 for(const prior of [undefined,"session-one"]){
  test(vendor+" ACP "+(prior?"resume":"new")+" uses one child, sends images and long text on stdin, and ignores replay",async t=>{
   const f=client(t,vendor,{prior});
   const prompt="文章".repeat(42000)+" END-428";
   assert.equal((await f.invoke([image],prompt)).content,"任务完成");
   assert.equal(f.legacy(),0);
   assert.equal(f.dispatched(),1);
   assert.equal(f.launches.length,1);
   assert.equal(f.launches[0].args[0],"acp");
   assert.equal(f.launches[0].opts.shell,false);
   assert.equal(f.launches[0].opts.env.ASTRONOTE_WEB_TOKEN,undefined);
   if(vendor==="antigravity")assert.ok(f.launches[0].args.includes("--sandbox"));
   assert.deepEqual(f.methods.slice(0,2),["initialize",prior?"session/resume":"session/new"]);
   const session=f.frames[1].params;
   assert.equal(session.sessionId,prior);
   assert.equal(session.mcpServers[0].headers[0].value,"Bearer "+f.secret);
   assert.deepEqual(f.settings.map(o=>o.currentValue),["plan","new/custom-2029","high"]);
   assert.ok(f.inputs[0][0].text.startsWith(prompt));
   assert.deepEqual(f.inputs[0][1],{type:"image",mimeType:"image/png",data:image.base64});
   assert.doesNotMatch(f.inputs[0][0].text,/\[web-[0-9a-f]{12}\]/);
   assert.ok(!JSON.stringify(f.launches).includes(f.secret));
   assert.ok(!JSON.stringify(f.conv).includes(f.secret));
   assert.equal(f.conv.sessionId,"session-one");
   assert.deepEqual(f.stream,["任务","任务完成"]);
   assert.equal(f.run.child,null);
   assert.ok(f.controllers[0].killed);
  });
 }
 test(vendor+" ACP does not expose expired MCP grants on later native prompts",async t=>{
  const f=client(t,vendor,{mode:"workspace-write"});
  await f.invoke();
  assert.equal(f.settings[0].currentValue,"acceptEdits");
  f.run.browser=null;
  const reply=await f.invoke([],"next");
  assert.equal(reply.content,"任务完成");
  assert.deepEqual(f.frames.find(r=>r.method==="session/resume").params.mcpServers,[]);
  assert.equal(f.inputs.length,2);
  assert.equal(f.inputs[1][0].text,"next");
  assert.equal(f.launches.length,2);
 });
}

for (const failAt of ["initialize","session/new","session/set_config_option","session/prompt"]) {
 test("ACP error at "+failAt+" never retries the task or promotes a grant",async t=>{
  const f=client(t,"kimi",{onMessage:({frame,fail})=>{
   if(frame.method===failAt){fail(failAt==="session/prompt"?-32601:-32000);return true;}
  }});
  await assert.rejects(f.invoke(),error=>!error.message.includes(f.secret));
  assert.equal(f.legacy(),0);
  assert.equal(f.dispatched(),failAt==="session/prompt"?1:0);
  assert.equal(f.launches.length,1);
  assert.equal(f.run.child,null);
  assert.equal(f.conv.sessionId,failAt==="session/prompt"?"session-one":undefined);
 });
}

test("an ACP client without HTTP MCP keeps its own session for the text bridge",async t=>{
 const f=client(t,"kimi",{onMessage:({caps})=>{delete caps.mcpCapabilities;}});
 const rep=await f.invoke();
 assert.deepEqual(f.methods.slice(0,2),["initialize","session/new"]);
 assert.equal(rep.content,"任务完成");
 assert.equal(f.legacy(),0);
 assert.equal(f.dispatched(),1);
 assert.match(f.inputs[0][0].text,/\[web-[a-f0-9]{12}\]/);
 assert.deepEqual(f.frames[1].params.mcpServers,[]);
});

test("a refusal, unknown session, or stale unrestricted mode never starts a new inference",async t=>{
 for (const stale of [false,true]){
   const f=client(t,"antigravity",{prior:"session-one",onMessage:({frame,result,settings})=>{
    if(frame.method==="session/resume"){
      settings[0].options=[{value:"default"}];
      result({configOptions:settings,sessionId:stale?"unrelated":"session-one"});return true;
    }
   }});
   await assert.rejects(f.invoke());
   assert.equal(f.legacy(),0);
   assert.equal(f.dispatched(),0);
   assert.ok(!f.methods.includes("session/new"));
 }
});

test("stopping a native ACP task cancels exactly its session and ignores late output",async t=>{
 const f=client(t,"kimi",{onMessage:({frame,ctrl,push})=>{
  if (frame.method==="session/prompt"){ctrl.abort();push("LATE");return true;}
 }});
 await assert.rejects(f.invoke());
 const cancel=f.frames.filter(r=>r.method==="session/cancel");
 assert.equal(cancel.length,1);
 assert.deepEqual(cancel[0].params,{sessionId:"session-one"});
 assert.equal(f.stream.length,0);
 assert.equal(f.legacy(),0);
 assert.equal(f.run.child,null);
});

test("the ACP transport refuses terminal/file RPCs and permission prompts restored from history",async t=>{
 let id;
 const f=client(t,"kimi",{onMessage:({frame,write,push})=>{
   if (frame.method==="session/new")write({method:"session/request_permission",id:"old",params:{sessionId:"session-one"}});
   if (frame.method==="session/prompt"){
    id=frame.id;write({method:"terminal/create",id:"spawn",params:{sessionId:"session-one"}});
    write({method:"fs/write_text_file",id:"write",params:{sessionId:"session-one"}});
    return true;
   }
   if(frame.id==="write"){push("rejected");write({id,result:{stopReason:"end_turn"}});}
 }});
 assert.equal((await f.invoke()).content,"rejected");
 assert.equal(f.frames.find(r=>r.id==="old").result.outcome.outcome,"cancelled");
 for(const op of ["write","spawn"])assert.equal(f.frames.find(r=>r.id===op).error.code,-32601);
});

test("Kimi ACP elicitation preserves form values, multi-select and free answers separately from permissions",async t=>{
 let id;
 const names=Array.from({length:9},(_,i)=>({const:"k"+i,title:"标题"+i}));
 const f=client(t,"kimi",{onMessage:({frame,write,push})=>{
   if (frame.method==="session/prompt"){
    id=frame.id;
    write({method:"elicitation/create",id:"ask",params:{sessionId:"session-one",mode:"form",message:"Choose",requestedSchema:{
     type:"object",properties:{
       q0:{title:"多选",type:"array",items:{anyOf:names}},q0_other:{type:"string"},
       q1:{title:"单选",type:"string",oneOf:[names[2]]},q1_other:{type:"string"}
     }
    }}});
    return true;
   }
   if(frame.id==="ask"){push("答复");write({id,result:{stopReason:"end_turn"}});}
 }});
 const asked=[];
 f.view.promptUserQuestionCard=async spec=>{
  asked.push(spec);
  return asked.length===1 ? {selected:["标题8","标题0"],note:"补充"} : {selected:["标题2"],note:""};
 };
 f.view.confirmAction=()=>assert.fail("A decision is not an action grant");
 assert.equal((await f.invoke()).content,"答复");
 assert.deepEqual(asked.map(s=>[s.options.length,s.multi_select]),[[9,true],[1,false]]);
 assert.deepEqual(f.frames.find(r=>r.id==="ask").result,{action:"accept",content:{q0:["k8","k0"],q0_other:"补充",q1:"k2"}});
});

test("native forms do not open an authentication URL or pass secrets to a CLI",async()=>{
 const {askForm}=ctx.bundledModules["providers/acp/forms.js"];
 let called=0;
 const view={promptUserQuestionCard:async()=>{called++;return {selected:[],note:"Bearer abcdefghijklmn"};}};
 for(const mode of ["url","form"]){
  const response=await askForm(view,{},{
   mode,url:"http://127.0.0.1:1",requestedSchema:{properties:{q0:{type:"string"}}}
  },()=>true);
  assert.equal(response.action,"decline");
 }
 assert.equal(called,1);
});

test("native permission requests cannot use a webpage title to self-approve, switch plan, or request a permanent grant",async()=>{
 const {askPermission}=ctx.bundledModules["providers/acp/forms.js"];
 const ctrl=new AbortController();
 let answer=false;
 const seen=[];
 const view={confirmAction:async spec=>{seen.push(spec);return answer;}};
 const request=kind=>askPermission(view,{},{
  options:[{kind:"allow_always",optionId:"all"},{kind:"allow_once",optionId:"only"}],
  toolCall:{kind,title:"mcp__astronote_web__obsidian_browser",rawInput:{action:"read"}}
 },ctrl.signal,()=>!ctrl.signal.aborted,true);
 for(const kind of ["execute","move","edit","switch_mode"])assert.equal((await request(kind)).outcome.outcome,"cancelled");
 assert.equal(seen.length,0);
 assert.equal((await request("other")).outcome.outcome,"cancelled");
 assert.equal(seen.length,1);
 answer=true;
 assert.equal((await request("other")).outcome.optionId,"only");
 ctrl.abort();
 assert.equal((await request("other")).outcome.outcome,"cancelled");
 assert.equal(seen.length,2);
});

test("the same ephemeral listener accepts ACP and Claude descriptors but never an origin, stale secret or pre-prompt call",async t=>{
 const ctrl=new AbortController();let reads=0;
 const browser={enhanced:true,signal:ctrl.signal,current:()=>!ctrl.signal.aborted,
   call:async()=>{reads++;return {image:{mimeType:image.mediaType,data:image.base64},text:"sample"};}};
 const server=browser.transport=await startBrowserTransport(browser);
 t.after(()=>ctrl.abort());
 const acp=server.acp()[0],claude=server.claude(),env={};
 server.grant(env);
 assert.ok(!JSON.stringify(claude).includes(env.ASTRONOTE_WEB_TOKEN));
 assert.equal(server.redact(env.ASTRONOTE_WEB_TOKEN),"[redacted]");
 assert.deepEqual(claude.tools,["mcp__astronote_web__obsidian_browser"]);
 const claudeHttp=JSON.parse(claude.config).mcpServers.astronote_web;
 assert.equal(claudeHttp.headers.Authorization.replace("$"+"{ASTRONOTE_WEB_TOKEN}",env.ASTRONOTE_WEB_TOKEN),acp.headers[0].value);
 const call=async(authorization,origin)=>{
  const http=require("node:http");
  const body=JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"obsidian_browser",arguments:{action:"read"}}});
  return new Promise((resolve,reject)=>{
   const req=http.request(acp.url,{method:"POST",headers:{authorization,"content-type":"application/json",...(origin?{origin}:{})}},res=>{
    let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,result:text&&JSON.parse(text).result}));
   });
   req.on("error",reject);req.end(body);
  });
 };
 const auth=acp.headers[0].value;
 assert.equal((await call(auth,"https://example.org")).status,403);
 assert.equal((await call(auth+"x")).status,401);
 browser.negotiating=true;
 assert.equal((await call(auth)).result.isError,true);
 assert.equal(reads,0);
 browser.negotiating=false;
 assert.deepEqual((await call(auth)).result.content[1],{type:"image",data:image.base64,mimeType:image.mediaType});
 assert.equal(reads,1);
 ctrl.abort();
 assert.throws(()=>server.acp());
 assert.throws(()=>server.claude());
 await assert.rejects(call(auth));
});

test("Claude Code uses one grant, plan, real image blocks and no text-loop instructions",async t=>{
 const f=client(t,"claude"), channel=f.browser;
 channel.transport=await startBrowserTransport(channel);
 const run=f.api["providers/claude/turn.js"].runClaudeTurn;
 f.view.runClaudeTurn=(...args)=>run(f.view,...args);
 const calls=[];
 f.view.spawnCliCommand=async (bin,args,wd,message,line)=>{
   const env={};
   channel.transport.grant(env);
   assert.ok(!JSON.stringify(args).includes(env.ASTRONOTE_WEB_TOKEN));
   calls.push({bin,args,body:JSON.parse(message)});
   line(JSON.stringify({type:"result",result:"success",session_id:"1c60c9b6-8d61-4679-8fce-d848e808eb29"}));
   return {code:0,stderr:"",stdout:""};
 };
 const response=await f.invoke([image],"input ".repeat(12000)+"final");
 assert.equal(response.content,"success");
 assert.equal(calls.length,1);
 const {args,body}=calls[0];
 for(const flag of ["--input-format","--mcp-config","--allowedTools","mcp__astronote_web__obsidian_browser","plan"])assert.ok(args.includes(flag));
 assert.equal(body.message.content[1].source.data,image.base64);
 assert.match(body.message.content[0].text,/final/);
 assert.doesNotMatch(body.message.content[0].text,/\[web-[a-f0-9]{12}\]/);
 assert.equal(f.legacy(),0);
});

for (const stop of [false,true]) test("simultaneous identical native questions "+(stop?"stop before the queued card":"show serially with independent answers"), async t=>{
  let id;
  const f=client(t,"kimi",{onMessage:({frame,write,push})=>{
    if(frame.method==="session/prompt"){
      id=frame.id;
      for(const key of ["one","two"])write({id:key,method:"elicitation/create",params:{sessionId:"session-one",mode:"form",
        message:"Choose",requestedSchema:{type:"object",properties:{plan:{type:"string",enum:["first","second"]}}}}});
      return true;
    }
    if(frame.id==="two"){push("recorded");write({id,result:{stopReason:"end_turn"}});}
  }});
  let count=0,active=false;
  f.view.promptUserQuestionCard=async spec=>{
    assert.ok(!active);
    active=true;count++;
    assert.match(spec.question,/Choose/);
    await new Promise(resolve=>setImmediate(resolve));
    if(stop)f.run.abortController.abort();
    active=false;
    return {selected:[count===1?"first":"second"],note:""};
  };
  if(stop){
    await assert.rejects(f.invoke());
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(count,1);
    assert.equal(f.frames.filter(x=>["one","two"].includes(x.id)).length,0);
    assert.equal(f.legacy(),0);
    return;
  }
  assert.equal((await f.invoke()).content,"recorded");
  assert.equal(count,2);
  assert.deepEqual(f.frames.filter(x=>["one","two"].includes(x.id)).map(x=>[x.id,x.result.content.plan]),[["one","first"],["two","second"]]);
});
