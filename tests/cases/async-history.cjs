"use strict";

const { test, assert, ctx, getView, mockFs, noop, View } = require("../fixture.cjs");
const { readCodexSessionSnapshot: sync, readCodexSessionSnapshotAsync: read } =
  ctx.bundledModules["providers/codex/history.js"];
const { nativeQuestions, asyncReply } = ctx.bundledModules["providers/codex/answers.js"];
const row = (type, payload) => JSON.stringify({type, payload, timestamp:"2026-01-01T00:00:00Z"}) + "\n";
const event = (type, message) => row("event_msg", {type, message});
const user = text => event("user_message", text);
const reply = text => event("agent_message", text);
const file = "X:\\First\\rollout.jsonl";

function log(t, initial) {
  const saved = {...mockFs};
  const data = {
    bytes:Buffer.from(initial), ino:1, tick:1, opened:0, closed:0, reads:[],
    set(value) { this.bytes = Buffer.from(value); this.tick++; },
    append(value) { this.set(Buffer.concat([this.bytes, Buffer.from(value)])); }
  };
  const stat = () => ({ size:data.bytes.length, ino:data.ino, dev:1, birthtimeMs:12,
    mtimeMs:data.tick, ctimeMs:data.tick, isFile:()=>true });
  Object.assign(mockFs, {
    existsSync:()=>true, statSync:stat, openSync:()=>1, closeSync:noop,
    readSync:(_,buf,offset,length,pos)=>data.bytes.copy(buf,offset,pos,pos+length),
    promises:{
      stat:async()=>stat(),
      open:async path=>{
        data.opened++;
        return {
          stat:async()=>stat(),
          close:async()=>{data.closed++;},
          read:async(buf,offset,length,pos)=>{
            data.reads.push({path,length,pos});
            await data.beforeRead?.(path,length,pos);
            return {bytesRead:data.bytes.copy(buf,offset,pos,pos+length)};
          }
        };
      }
    }
  });
  t.after(()=>{
    for (const key of Object.keys(mockFs)) if (!Object.hasOwn(saved,key)) delete mockFs[key];
    Object.assign(mockFs,saved);
    assert.equal(data.opened,data.closed);
  });
  return data;
}

test("asynchronous history preserves split UTF-8, multi-chunk events, CRLF, duplicates, telemetry and a final line without LF", async t=>{
  const line=user("a".repeat(1024*1024-Buffer.byteLength(user(""))+2)+"🎓中文");
  const data=log(t, line + reply("界".repeat(810000)) + reply("Last") + reply("Last") +
    row("turn_context",{model:"test"}) + row("event_msg",{type:"token_count",info:{
      last_token_usage:{input_tokens:21,output_tokens:7,cached_input_tokens:3},model_context_window:1000
    }}).trimEnd() + "\r\n" + event("task_complete","").trimEnd());
  const cache={};
  const result=await read(file,Infinity,[],cache);
  assert.deepEqual(result,sync(file,Infinity));
  assert.equal(result.messages.length,3);
  assert.equal(result.telemetry.outputTokens,7);
  assert.ok(result.messages[0].content.endsWith("🎓中文"));
  const calls=data.reads.length;
  assert.deepEqual((await read(file,1,[],cache)).messages,result.messages.slice(-1));
  assert.equal(data.reads.length,calls,"unchanged snapshot must not re-read bytes");
  data.append("\n"+user("Next"));
  assert.deepEqual(await read(file,Infinity,[],cache),sync(file,Infinity));
  assert.ok(data.reads.slice(calls).reduce((n,x)=>n+x.length,0)<32768,"append must not replay the whole log");
});

test("an incomplete append does not lose the checkpoint or duplicate a late question receipt", async t=>{
  const items=[{title:"Select a file",options:["A","B"]},{title:"Why?"}];
  const data=log(t,user("Start")+row("response_item",{type:"function_call",name:"request_user_input_async",
    call_id:"id",arguments:{questions:items}})+reply("Summary"));
  const cache={};
  const initial=await read(file,50,[],cache);
  assert.equal(initial.messages[1].choices.length,1);
  assert.equal(initial.messages[1].questionSpec,undefined);
  const before=cache.size;
  const receipt=user(asyncReply(nativeQuestions(items,"id"),{groups:[["B"],[]]}));
  data.append(receipt.slice(0,22));
  await read(file,50,[],cache);
  assert.equal(cache.size,before);
  data.append(receipt.slice(22));
  const current=await read(file,50,[],cache);
  assert.equal(current.messages.length,2);
  assert.equal(current.messages[1].choices[0].summary,"Q1：B");
  assert.equal(initial.messages[1].choices[0].summary,undefined);
  assert.deepEqual(current,sync(file,50));
  assert.equal(cache.size,data.bytes.length);
});

test("file growth is consumed once, truncation, replacement and same-inode rewrites discard stale prefixes", async t=>{
  const data=log(t,user("first")+reply("initial"));
  const cache={};
  await read(file,100,[],cache);
  for (const body of [user("a new longer first message")+reply("ending after a rewrite"),user("x"),user("y")]) {
    data.set(body);
    assert.deepEqual(await read(file,100,[],cache),sync(file,100));
  }
  data.ino++;
  data.set(user("from another file")+reply("independent"));
  assert.deepEqual(await read(file,100,[],cache),sync(file,100));
  const oldSize=cache.size;
  data.append(user("before snapshot"));
  data.beforeRead=()=>{data.beforeRead=null;data.append(reply("after snapshot"));};
  const seen=await read(file,100,[],cache);
  assert.equal(seen.messages.at(-1).content,"before snapshot");
  assert.ok(cache.size>oldSize && cache.size<data.bytes.length);
  const next=await read(file,100,[],cache);
  assert.deepEqual(next,sync(file,100));
  assert.equal(next.messages.at(-1).content,"after snapshot");
});

test("rename, failed reads, shrink, same-size edits and cancellation cannot publish a partial snapshot", async t=>{
  const data=log(t,user("previous"));
  const cache={};
  await read(file,100,[],cache);
  const prior=cache.messages;
  for (const kind of ["rename","error","shrink","edit","stop"]) {
    data.set(user("new "+kind)+reply("x".repeat(2000)));
    let active=true;
    data.beforeRead=()=>{
      data.beforeRead=null;
      if (kind==="rename") data.ino++;
      if (kind==="error") throw Error("disk unavailable");
      if (kind==="shrink") data.set("");
      if (kind==="edit") data.set(data.bytes.toString().replace("new","old"));
      if (kind==="stop") active=false;
    };
    assert.equal(await read(file,100,[],cache,()=>active),null,kind);
    assert.equal(cache.messages,prior);
  }
  const count=data.opened;
  assert.equal(await read(file,1,[],cache,()=>false),null);
  assert.equal(data.opened,count);
});

function holdFirst(data) {
  let enter,release;
  const entered=new Promise(resolve=>{enter=resolve;});
  const block=new Promise(resolve=>{release=resolve;});
  data.beforeRead=async()=>{
    data.beforeRead=null;
    enter();
    await block;
  };
  return { entered, release };
}

test("a slow reader may return to its own caller but cannot overwrite a newer cache",async t=>{
  const data=log(t,user("first")+reply("answer")), cache={};
  const barrier=holdFirst(data);
  const first=read("older.jsonl",50,[],cache);
  await barrier.entered;
  const second=await read("newer.jsonl",50,[],cache);
  barrier.release();
  assert.deepEqual(await first,second);
  assert.equal(cache.filePath,"newer.jsonl");
});

function historyView() {
  const v=getView(), settings=v.plugin.settings;
  settings.activeVendor="codex";
  const local=v.getCurrentConversation();
  v.codexSessions=[{id:"foreign",filePath:file,title:"Synthetic",cwd:"X:\\First"}];
  v.renderExternalLiveRow=noop;
  v.stopLiveSessionSync=View.prototype.stopLiveSessionSync.bind(v);
  v.inputEl.value="";
  return {v,local,settings};
}

test("a local navigation cancels an outstanding native import without switching composer or saving stale data",async t=>{
  const data=log(t,user("remote"));
  const {v,local,settings}=historyView();
  const barrier=holdFirst(data);
  const first=v.selectConversation("codex_hist:foreign");
  await barrier.entered;
  assert.equal(v.getCurrentConversation(),local);
  await v.selectConversation("local:"+local.id);
  barrier.release();
  await first;
  assert.equal(v.getCurrentConversation(),local);
  assert.equal(settings.conversationsByVendor.codex.length,1);
  assert.equal(v._codexLog.filePath,undefined);
});

test("an old sync cannot clear the newer reader lock or update a stopped view", async t=>{
  const data=log(t,user("remote")+reply("response"));
  const {v,local}=historyView();
  Object.assign(local,{sessionId:"foreign",sourceFile:file});
  const one=holdFirst(data);
  const first=v.syncActiveConversationFromDisk({force:true});
  await one.entered;
  v.stopLiveSessionSync();
  const two=holdFirst(data);
  const second=v.syncActiveConversationFromDisk({force:true});
  await two.entered;
  const active=v._liveSyncInFlight;
  one.release();
  assert.equal(await first,false);
  assert.equal(v._liveSyncInFlight,active);
  assert.equal(local.messages.length,0);
  assert.equal(v._lastDiskSize,0);
  v._closed=true;
  two.release();
  assert.equal(await second,false);
  assert.equal(v._liveSyncInFlight,null);
  assert.equal(local.messages.length,0);
  assert.equal(v._codexLog.filePath,undefined);
});

test("a finished import is reconciled once on a real append and never duplicates a local message",async t=>{
  const data=log(t,user("Original")+reply("A"));
  const {v}=historyView();
  await v.selectConversation("codex_hist:foreign");
  const conv=v.getCurrentConversation();
  assert.equal(conv.sessionId,"foreign");
  assert.equal(conv.messages.length,2);
  assert.equal(data.opened,1);
  const first=conv.messages[0];
  data.append(user("Next")+reply("B"));
  assert.equal(await v.syncActiveConversationFromDisk({force:true}),true);
  assert.equal(await v.syncActiveConversationFromDisk({force:true}),false);
  assert.equal(conv.messages[0],first);
  assert.equal(conv.messages.length,4);
  assert.equal(conv.messages.at(-1).content,"B");
});
