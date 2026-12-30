"use strict";

const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { test, assert, ctx, noop, path } = require("../fixture.cjs");
const { client } = require("../native-client.cjs");
const { nativeContext } = require("../../src/infrastructure/cli/native-context.js");
const { nativeQuestions, answersFor, asyncReply, parseReply } = ctx.bundledModules["providers/codex/answers.js"];
const { questionLog } = ctx.bundledModules["providers/codex/history-choices.js"];
const { appServer } = ctx.bundledModules["infrastructure/cli/app-server.js"];
const { safePrompt, permissionPrompt } = ctx.bundledModules["providers/native-permission.js"];
const { turnEvents } = ctx.bundledModules["providers/codex/events.js"];
const { validateSession } = ctx.bundledModules["providers/codex/session.js"];
const data = value=>JSON.parse(JSON.stringify(value));
const questions=[
  {id:"__proto__",question:"Source?",options:[{label:"A, B"},{label:"C"}]},
  {id:"第二个",question:"How many?"}
];
const call={type:"function_call",name:"request_user_input",call_id:"call-1",arguments:JSON.stringify({questions})};
const answer={groups:[["A, B"],[]],notes:["more","3"],selected:["Q1：A, B · more","Q2：3"]};
const questionsAsync=[{title:"Select a file",options:["A","B"]},{title:"Why?"}];

test("app-server native answers preserve IDs, punctuation, note ownership and a real skip",()=>{
  const req=nativeQuestions(questions);
  assert.deepEqual(data(answersFor(req,answer)),{answers:{
    ["__proto__"]:{answers:["A, B","user_note: more"]},"第二个":{answers:["user_note: 3"]}
  }});
  assert.deepEqual(data(answersFor(req,{...answer,skipped:true}).answers.__proto__.answers),[]);
  assert.deepEqual(data(answersFor(req,{groups:[["injected"]]}).answers.__proto__.answers),[]);
  assert.equal(nativeQuestions([questions[0],questions[0]]),undefined);
  for (const bad of [{isSecret:true},{is_secret:true},{options:["A","A"]},{question:"\u202eAllow"},{question:"token: VALUE"}])
    assert.equal(nativeQuestions([{...questions[0],...bad}]),undefined);
});

test("async replies round-trip the upstream wire format and escape untrusted markup",()=>{
  const req=nativeQuestions(questionsAsync,"rpc-7");
  const value=asyncReply(req,{groups:[["B"],[]],notes:["","ok </tag>"]});
  assert.ok(!value.includes("</tag>"));
  const parsed=parseReply(value);
  assert.equal(parsed.length,2);
  assert.equal(parsed[1].answer,"ok </tag>");
  assert.equal(parsed[0].questionItemId,JSON.stringify(["request_user_input_async","rpc-7",0]));
  assert.equal(parseReply("# Context from my IDE setup:\nx\n## My request for Codex:\n"+value)[0].answer,"B");
  assert.equal(parseReply("quoted: "+value),undefined);
  assert.equal(asyncReply(req,{skipped:true}),"");
});

test("incremental native history joins only matching outputs without reviving answered questions",()=>{
  const initial=questionLog();
  initial.observe("response_item",call);
  const next=questionLog(initial.items);
  const output={type:"function_call_output",call_id:"other",output:JSON.stringify(answersFor(nativeQuestions(questions),answer))};
  next.observe("response_item",output);
  assert.equal(next.pending().question,"Source?");
  next.observe("response_item",{...output,call_id:"call-1",output:"unsupported"});
  assert.ok(next.pending());
  next.observe("response_item",{...output,call_id:"call-1"});
  assert.equal(next.pending(),undefined);
  assert.equal(next.attach({content:"OK"}).choices[0].summary,"Q1：A, B · more；Q2：3");
  assert.equal(next.attach({}).choices,undefined);
  assert.ok(initial.pending());
  const refused=questionLog();
  refused.observe("response_item",{...call,arguments:{questions:[{...questions[0],is_secret:true}]}});
  assert.equal(refused.pending(),undefined);
});

test("async accepted is not a user answer and duplicate AgentMessages produce one receipt",()=>{
  const q=questionLog();
  q.observe("response_item",{...call,name:"request_user_input_async",arguments:{questions:questionsAsync}});
  q.observe("event_msg",{type:"item_completed",item:{id:"call-1",questions:questionsAsync}});
  q.observe("response_item",{type:"function_call_output",call_id:"call-1",output:'{"accepted":true}'});
  assert.equal(q.pending().question,"Select a file");
  assert.equal(q.items.length,1);
  assert.equal(q.isEcho("Select a file\n- A\n- B\n\nWhy?"),true);
  const ans={groups:[["B"],[]],notes:["","important"]};
  assert.equal(q.reply(asyncReply(nativeQuestions(questionsAsync,"other"),ans)),false);
  assert.ok(q.pending());
  const value=asyncReply(nativeQuestions(questionsAsync,"call-1"),ans);
  assert.equal(q.reply(value),true);
  assert.equal(q.reply(value),true); // mirrored event_msg and response_item
  assert.equal(q.reply(value.replace("important","changed")),false);
  assert.equal(q.pending(),undefined);
  assert.equal(q.attach({}).choices[0].summary,"Q1：B；Q2：important");
});

test("only the identical acknowledged suffix can be omitted in a warm uncompacted session",()=>{
  const c={}, run={autoNote:"\nNote",browser:{auto:true,packet:"\nTools",rules:"default"}};
  const txt="User\nTools\nNote",request=()=>nativeContext(c,txt,run,true);
  assert.equal(request().text,txt);
  c.reused=true;
  assert.equal(request().text,txt);
  request().delivered();
  assert.equal(request().text,"User");
  run.browser.firstRules="Intro";
  assert.equal(request().text,"User\nTools");
  run.browser.firstRules="";
  run.browser.rules="changed";
  assert.equal(request().text,"User\nTools");
  assert.equal(nativeContext(c,txt+"?",run,true).text,txt+"?");
  assert.equal(nativeContext(c,"User\nTools\nAnother",{...run,autoNote:"\nAnother"},true).text,"User\nTools\nAnother");
  c.compacted=true;
  assert.equal(request().text,txt);
  request().delivered();c.compacted=false;
  assert.equal(request().text,txt);
  assert.ok(!JSON.stringify(c).includes("Tools"));
});

test("app-server refuses a substituted thread, busy thread, workspace or wider sandbox",()=>{
  const cwd=path.resolve("X:\\First"),p={cwd,threadId:"a",sandbox:"read-only"};
  const result={thread:{id:"a"},cwd,approvalPolicy:"on-request",sandbox:{type:"readOnly",networkAccess:false}};
  assert.equal(validateSession(result,p),"a");
  for (const change of [{thread:{id:"b"}},{thread:{id:"a",status:{type:"active"}}},{cwd:path.join(cwd,"sub")},
    {sandbox:{type:"dangerFullAccess"}},{sandbox:{type:"readOnly",networkAccess:true}},{approvalsReviewer:"guardian_subagent"}])
    assert.throws(()=>validateSession({...result,...change},p),/mismatch/);
});

test("native confirmation rejects spoofed text, requests outside the grant, and expired approval",async()=>{
  for (const s of ["\x1b[31mecho","foo\u202e","test\u0000","Password: sample"]) assert.ok(!safePrompt(s));
  const ctrl=new AbortController();
  const run={context:{permissionMode:"read-only",workspacePath:"cwd"}};
  let count=0;
  const view={confirmAction:async()=>{count++;return true;}};
  const ask=(p={command:"echo ok"})=>permissionPrompt(view,run,"item/commandExecution/requestApproval",p,ctrl.signal,()=>true);
  assert.equal((await ask()).decision,"decline");
  run.context.permissionMode="full-access";
  assert.equal((await ask({command:"echo ok",networkApprovalContext:{}})).decision,"decline");
  assert.equal(count,0);
  assert.equal((await ask()).decision,"accept");
  view.confirmAction=async()=>{ctrl.abort();return true;};
  assert.equal((await ask()).decision,"decline");
});


function makeTurn(t) {
  const sent=[],events=[],actions=[],plans=[];
  const c={id:"thread",rpc:{send:async(method,params)=>{sent.push({method,params});return {turnId:"current"};}}};
  const run={abortController:new AbortController(),inspectCli:e=>events.push(e)};
  const view={promptUserQuestionCard:async()=>answer,showAsyncChoice:(r,item,fn)=>actions.push({item,fn})};
  const f=turnEvents(c,view,{runCtx:run,setPlan:p=>plans.push(p)},noop,noop,Date.now(),()=>!run.abortController.signal.aborted);
  const common={threadId:c.id,turnId:"current"};
  const notify=(method,params)=>f.notify(method,{...common,...params});
  t.after(()=>run.abortController.abort());
  return {sent,events,actions,plans,c,f,run,view,notify,common};
}

test("native protocol interleaves ID spaces, matches turn, deduplicates questions and meters tools",async t=>{
  const {f,run,notify,common,events}=makeTurn(t);
  notify("item/agentMessage/delta",{itemId:"message",delta:"A"});
  f.bind("current");
  notify("item/agentMessage/delta",{itemId:"message",turnId:"wrong",delta:"wrong"});
  notify("item/agentMessage/delta",{itemId:"message",threadId:"other",delta:"other"});
  const ask=o=>f.request("item/tool/requestUserInput",{...common,questions,...o},5);
  assert.equal(ask({turnId:"foreign"}),undefined);
  const pending=ask();
  assert.equal(ask(),undefined);
  const result=await pending;
  assert.equal(result.answers.__proto__.answers[0],"A, B");
  assert.equal(run.choices.length,1);
  assert.equal(ask(),undefined);
  notify("item/completed",{item:{id:"t",type:"commandExecution",command:"not for storage",exitCode:0}});
  notify("thread/tokenUsage/updated",{tokenUsage:{last:{inputTokens:125,outputTokens:7,cachedInputTokens:50},modelContextWindow:32000}});
  notify("turn/completed",{turn:{id:"current",status:"completed"}});
  await f.waiting;
  notify("item/agentMessage/delta",{itemId:"message",delta:"late"});
  const reply=f.result();
  assert.equal(reply.content,"A");
  assert.equal(reply.telemetry.ctxUsed,125);
  assert.equal(reply.telemetry.cacheReadTokens,50);
  assert.equal(events.at(-1).usage.output_tokens,7);
  assert.equal(events[0].item.type,"command_execution");
  assert.ok(!JSON.stringify([reply,events]).includes("not for storage"));
});

test("app-server resolves a pending user input in another view without granting or replaying it",async t=>{
  const {f,run,view,notify,common}=makeTurn(t);
  f.bind("current");
  view.promptUserQuestionCard=(_,s,r,{signal})=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("cancel"))));
  const request=f.request("item/tool/requestUserInput",{...common,questions},"input");
  await Promise.resolve();await Promise.resolve();
  assert.equal(run.nativeChoice,true);
  notify("serverRequest/resolved",{requestId:"input"});
  assert.equal(await request,undefined);
  assert.ok(!run.nativeChoice && !run.choices);
});

test("async user choices steer the same running turn and never send to its successor",async t=>{
  const {f,actions,sent,notify,run,c}=makeTurn(t);
  f.bind("current");
  const item={id:"native-1",type:"agentMessage",questions:questionsAsync,text:"Pick one"};
  notify("item/completed",{item});notify("item/completed",{item});
  assert.equal(actions.length,1);
  assert.equal(await actions[0].fn({selected:["B"],groups:[["B"],[]],notes:[]}),true);
  assert.equal(sent[0].method,"turn/steer");
  const {threadId,expectedTurnId,input}=sent[0].params;
  assert.equal(threadId,c.id);assert.equal(expectedTurnId,"current");
  assert.equal(parseReply(input[0].text)[0].answer,"B");
  assert.equal(run.choices[0].summary,"B");
  assert.equal(await actions[0].fn({selected:["A"]}),false);
  assert.equal(f.result().content,"");
  notify("item/completed",{item:{type:"contextCompaction"}});
  assert.equal(c.compacted,true);
  notify("turn/completed",{turn:{id:"current",status:"completed"}});
  assert.equal(await actions[0].fn({selected:["A"]}),false);
  assert.equal(sent.length,1);
});

test("a server request may reuse a client ID, and interruption always targets the current turn",async t=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    killed:false,exitCode:null,kill(){this.killed=true;}});
  const frames=[];
  child.stdin.on("data",chunk=>frames.push(JSON.parse(String(chunk))));
  const c={id:"thread",close:noop,turn:{id:"t1",current:()=>true,failed:noop,
    request:async()=>({answers:{a:{answers:["一"]}}})}};
  const rpc=appServer(c,child);
  t.after(()=>rpc.close());
  const outbound=rpc.send("turn/start",{});
  const chunk=Buffer.from('{"id":1,"method":"item/tool/requestUserInput","params":{"x":"一"}}\n{"id":1,"result":{"ok":true}}\n');
  for (const byte of chunk)child.stdout.write(Buffer.from([byte]));
  assert.equal((await outbound).ok,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(frames[1].result.answers.a.answers[0],"一");
  rpc.close();
  assert.ok(child.killed);
  assert.equal(frames.at(-1).method,"turn/interrupt");
  assert.deepEqual(frames.at(-1).params,{threadId:"thread",turnId:"t1"});
});

for (const vendor of ["antigravity","kimi"]) test(vendor+" reuses one negotiated ACP process until the grant changes",async t=>{
  const f=client(t,vendor,{off:true});
  f.view.nativeSessions=true;
  const mod=f.api["infrastructure/cli/session.js"];
  t.after(()=>mod.retireClient(f.view));
  await f.invoke();
  await f.invoke([],"New prompt");
  assert.equal(f.run.sessionAction,"reuse");
  assert.equal(f.launches.length,1);
  assert.equal(f.methods.filter(x=>x==="initialize").length,1);
  assert.equal(f.methods.filter(x=>x==="session/prompt").length,2);
  assert.equal(f.inputs[1][0].text,"New prompt");
  f.view.plugin.settings.includeActiveNote=!f.view.plugin.settings.includeActiveNote;
  mod.retireIfChanged(f.view,f.conv);
  assert.ok(f.controllers[0].killed);
  await f.invoke([],"Restore");
  assert.equal(f.launches.length,2);
  assert.equal(f.run.sessionAction,"resume");
});


test("warm listener rejects idle and pre-prompt tool calls and never transfers authority between turns",async t=>{
  const http=require("node:http");
  const {takeClient,retireClient}=require("../../src/infrastructure/cli/session.js");
  const view={nativeSessions:true,plugin:{settings:{}}},conv={sessionId:"s"};
  const calls=[];
  function run(name) {
    return {browser:{enhanced:true,current:()=>true,call:async()=>{calls.push(name);return {text:"ok"};}}};
  }
  const one=run("first"),two=run("second");
  const c=takeClient(view,conv,one,"scope");
  Object.assign(c,{id:conv.sessionId,child:{exitCode:null}});
  t.after(()=>{retireClient(view);c.close();});
  const channel=await c.attach(one.browser);
  const {url,headers}=channel.acp()[0];
  const body=JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"obsidian_browser",arguments:{action:"read"}}});
  let slow;
  const post=delayed=>new Promise((resolve,reject)=>{
    const req=http.request(url,{method:"POST",agent:false,headers:{authorization:headers[0].value,"content-type":"application/json"}},res=>{
      res.resume();res.on("end",()=>resolve(res.statusCode));
    });
    req.on("error",error=>delayed?resolve("disconnected"):reject(error));
    if (delayed) {slow=req;req.write(body.slice(0,10));} else req.end(body);
  });
  assert.equal(await post(),403);
  c.prompting=true;
  assert.equal(await post(),200);
  const incomplete=post(true);
  await new Promise(resolve=>slow.once("socket",s=>s.once("connect",resolve)));
  await new Promise(resolve=>setTimeout(resolve,20));
  c.release(true);
  assert.equal(await post(),403);
  assert.equal(takeClient(view,conv,two,"scope"),c);
  await c.attach(two.browser);
  one.browser.transport.close();
  assert.equal(await post(),403);
  c.prompting=true;
  slow.end(body.slice(10));
  assert.equal(await incomplete,"disconnected");
  assert.equal(await post(),200);
  assert.deepEqual(calls,["first","second"]);
  c.release(true);
  const fresh=takeClient(view,conv,{contextFree:true},"scope");
  assert.ok(c.closed && !fresh.reused && !fresh.reusable);
  fresh.close();
});


test("steering never silently replaces attachments, focus, sandbox or model",()=>{
  const {compatible}=ctx.bundledModules["application/execution/steer.js"];
  const context={workspacePath:"X",permissionMode:"read-only",cfg:{cliPath:"a"},profile:{modelId:"m"}};
  const item={convId:"1",vendorId:"codex",context,rawPrompt:"Next",effectivePrompt:"Next"};
  const run={...item,steer:noop};
  assert.ok(compatible(run,item));
  for (const change of [{attachments:[{}]},{answerTo:{}},{checkpoint:{}},{vendorId:"kimi"},{convId:"other"},
    {webTicket:{auto:true}},{rawPrompt:"!"}]) assert.equal(compatible(run,{...item,...change}),false);
  for (const change of [{permissionMode:"full-access"},{contextFree:true},{profile:{modelId:"n"}},
    {workspacePath:"Y"},{notePath:"reference.md"}]) assert.equal(compatible(run,{...item,context:{...context,...change}}),false);
});

test("an unconfirmed steer stays paused for review and never replays as a new prompt",async()=>{
  const {tryNativeSteer}=ctx.bundledModules["application/execution/steer.js"];
  const context={workspacePath:"X",permissionMode:"read-only",cfg:{cliPath:"a"},profile:{modelId:"m"}};
  const item={convId:"1",vendorId:"codex",context,rawPrompt:"Next",effectivePrompt:"Next"};
  let sent=0;
  const run={...item,conv:{messages:[]},steer:async()=>{sent++;throw Error("lost pipe");}};
  const queue=[];
  const view={getRunForConv:()=>run,getCurrentConversation:()=>run.conv,renderQueueTray:noop,
    syncHeaderSyncIndicators:noop,getQueueForConv:()=>queue,queuePausedByConv:new Map()};
  assert.equal(await tryNativeSteer(view,run,item),true);
  assert.equal(sent,1);
  assert.equal(queue.length,1);
  assert.equal(queue[0].rawPrompt,item.rawPrompt);
  assert.equal(view.queuePausedByConv.get("1"),true);
  assert.equal(run.conv.messages.length,0);
  assert.equal(run.steering,undefined);
  assert.equal(await tryNativeSteer(view,run,{...item,context:{...context,note:Promise.resolve("changed")}}),false);
  assert.equal(sent,1);
});

test("disk-only async requests stay draft-only after refresh and pick up a late matching receipt", t => {
  const { mockFs, getView } = require("../fixture.cjs");
  const { readCodexSessionSnapshot } = ctx.bundledModules["providers/codex/history.js"];
  const saved = {...mockFs}, cache = {};
  const row = (type,payload)=>JSON.stringify({type,payload})+"\n";
  let bytes = Buffer.from(
    row("event_msg",{type:"user_message",message:"Start"}) +
    row("response_item",{...call,name:"request_user_input_async",arguments:{questions:questionsAsync}}) +
    row("event_msg",{type:"agent_message",message:"Summary"}));
  Object.assign(mockFs,{
    existsSync:()=>true,statSync:()=>({size:bytes.length,ino:1,mtimeMs:1}),
    openSync:()=>1,closeSync:noop,
    readSync:(_,buf,offset,length,pos)=>bytes.copy(buf,offset,pos,pos+length)
  });
  t.after(()=>{
    for (const key in mockFs) if (!Object.hasOwn(saved,key)) delete mockFs[key];
    Object.assign(mockFs,saved);
  });
  const read=()=>readCodexSessionSnapshot("history.jsonl",50,[],cache).messages;
  const view=getView(), conv={messages:read()}, original=conv.messages.at(-1);
  assert.equal(original.content,"Summary");
  assert.equal(original.choices.length,1);
  assert.ok(!original.questionSpec && !original.choices[0].summary);
  view.reconcileMessagesFromSnapshot(conv,read());
  assert.equal(conv.messages.at(-1),original,"no change must preserve the mounted button owner");
  const text=asyncReply(nativeQuestions(questionsAsync,"call-1"),{groups:[["B"],[]]});
  bytes=Buffer.concat([bytes,Buffer.from(row("event_msg",{type:"user_message",message:text}))]);
  view.reconcileMessagesFromSnapshot(conv,read());
  const answered=conv.messages.at(-1);
  assert.equal(conv.messages.length,2);
  assert.equal(answered.choices[0].summary,"Q1：B");
  assert.equal(original.choices[0].summary,undefined);
  view.reconcileMessagesFromSnapshot(conv,[{role:"user",content:"Start"},original]);
  assert.equal(conv.messages.at(-1),answered,"polling a lagging log cannot resurrect a receipt");
});

test("current native plan is replaced, not accumulated as tool progress or injected into the reply",async t=>{
  const {f,notify,plans,common,c}=makeTurn(t);
  const plan=[{step:"  read   notes ",status:"completed"},{step:"compare",status:"pending"},{step:"sort",status:"inProgress"}];
  f.bind("current");
  f.notify("turn/plan/updated",{...common,turnId:"old",plan});
  assert.equal(plans.length,0);
  notify("turn/plan/updated",{plan});
  assert.equal(plans[0].current,"sort");
  assert.equal(plans[0].done,1);
  assert.deepEqual(data(plans[0].rows.map(x=>x.text)),["read notes","compare","sort"]);
  notify("turn/plan/updated",{plan:plan.slice(0,2)});
  assert.equal(plans[1].current,"compare");
  notify("turn/plan/updated",{plan:[{step:"Bearer sample-credential",status:"pending"}]});
  notify("turn/plan/updated",{plan:[]});
  assert.deepEqual(plans.slice(2),[null,null]);
  notify("thread/compacted",{});
  assert.equal(c.compacted,true);
  notify("turn/completed",{turn:{id:"current",status:"completed"}});
  await f.waiting;
  notify("turn/plan/updated",{plan});
  assert.equal(plans.length,4);
  assert.equal(f.result().toolTrace.length,0);
  assert.equal(f.result().content,"");
});

test("ACP accepts only its current session's replacement checklist and supports clearing it",async t=>{
  const plans=[];
  const f=client(t,"antigravity",{onMessage({frame,write}) {
    if (frame.method!=="session/prompt") return;
    const update=(entries,sessionId="session-one")=>write({method:"session/update",params:{sessionId,
      update:{sessionUpdate:"plan",entries}}});
    const a={content:"Gather sources",status:"completed",priority:"medium"};
    update([a],"another");
    update([a,{content:"Review",status:"in_progress",priority:"high"}]);
    update([]);
  }});
  f.hooks.setPlan=p=>plans.push(p);
  await f.invoke();
  assert.equal(plans.length,2);
  assert.equal(plans[0].done,1);
  assert.equal(plans[0].current,"Review");
  assert.equal(plans[1],null);
});

test("idle compaction invalidates omission and client errors never copy credentials",async t=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    killed:false,exitCode:null,kill(){this.killed=true;}});
  let closes=0;
  const c={id:"thread",close:()=>closes++};
  const rpc=appServer(c,child);
  t.after(()=>rpc.close());
  const send=frame=>child.stdout.write(JSON.stringify(frame)+"\n");
  const waiting=rpc.send("thread/resume",{});
  send({id:1,error:{message:"Authorization: Bearer TEST-EXAMPLE"}});
  await assert.rejects(waiting,e=>e.message==="Codex thread/resume failed.");
  send({method:"thread/compacted",params:{threadId:"thread"}});
  assert.equal(c.compacted,true);
  send({method:"thread/settings/updated",params:{threadId:"other"}});
  assert.equal(closes,0);
  send({method:"thread/settings/updated",params:{threadId:"thread"}});
  assert.equal(closes,1);
});
