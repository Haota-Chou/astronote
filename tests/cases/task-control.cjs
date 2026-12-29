"use strict";

const { test, assert, getView, state, noop, response, simple, I, wait, idle } = require("../fixture.cjs");
const { EventEmitter } = require("node:events");

function sandbox(vendor = "ollama") {
  const view = getView(), settings = view.plugin.settings;
  settings.activeVendor = vendor;
  settings.vendors[vendor].apiKey = "FAKE-CREDENTIAL";
  settings.includeActiveNote = false;
  view.syncBusyUiForCurrentConv = noop;
  view.setBusy = noop;
  return view;
}

function trial(t, vendor = "ollama") {
  const view = sandbox(vendor);
  const conv = view.getCurrentConversation();
  const started = Promise.withResolvers(), reply = Promise.withResolvers(), packets = [];
  const claude = vendor === "claude";
  const finished = claude ? { status: 200, json: { content: [{ type:"text",text:"OK" }] } } : simple();
  const toolset = names => {
    const calls = names.map((name,i) => ({ name, id: "op" + i, input: { path: "sample.md", content: "PRIVATE-TOOL-DATA" } }));
    return claude
      ? { status: 200, json: { content: calls.map(call=>({ type:"tool_use", ...call })) } }
      : response({ tool_calls: calls.map(({ name, id, input }) => ({
        id, type: "function", function: { name, arguments: JSON.stringify(input) }
      })) });
  };
  state.request = async opts => {
    packets.push(JSON.parse(opts.body));
    started.resolve();
    return packets.length === 1 ? reply.promise : finished;
  };
  const task = view.handleSend();
  const run = view.getRunForConv(conv.id);
  t.after(async () => {
    if (view.getRunForConv(conv.id)) await view.abortConvRun(conv.id, { fromClose: true });
    reply.resolve(finished);
    await task;
  });
  return { view, conv, run, task, packets, started: started.promise, reply, finished, toolset };
}

for (const vendor of ["ollama", "claude"]) {
  test(vendor + " pauses before processing an in-flight result, resumes once and drains pending drafts in order", { timeout: 4000 }, async t => {
    const { view, conv, run, started, reply, toolset, packets, task } = trial(t,vendor);
    const writes = [];
    view.executeWorkspaceTool = async name => { writes.push(name); return { ok:true }; };
    await started;
    assert.equal(await view.pauseTask(run), true);
    const mark = conv.messages[0]._taskCheckpoint;
    assert.ok(mark && mark.version === 1);
    assert.doesNotMatch(JSON.stringify(mark), /FAKE|sample|First|mock|PRIVATE|prompt|https?:|apiKey|approval/i);
    assert.equal(await view.continueCheckpoint(conv,mark), false);
    assert.equal(await view.pauseTask(run), false);
    view.inputEl.value = "queued";
    await view.handleSend();
    reply.resolve(toolset(["write_file"]));
    await wait(20);
    assert.equal(run.task.paused,true);
    assert.equal(view.getQueueForConv(conv.id).length,1);
    assert.equal(packets.length,1);
    assert.deepEqual(writes,[]);
    assert.equal(view.resumeTask(run),true);
    assert.equal(view.resumeTask(run),false);
    await task;
    await idle(view);
    assert.deepEqual(writes,["write_file"]);
    assert.equal(packets.length,3);
    assert.equal(packets[2].messages.at(-1).content,"queued");
    assert.doesNotMatch(JSON.stringify(packets),/_taskCheckpoint/);
    assert.doesNotMatch(JSON.stringify(await view.plugin.loadData()),/_taskCheckpoint/);
  });

  test(vendor + " pauses between tool calls and stop releases the gate without continuing any writes", { timeout: 4000 }, async t => {
    const { view, conv, run, started, reply, toolset, packets, task } = trial(t,vendor);
    await started;
    const seen = [], first = Promise.withResolvers(), release = Promise.withResolvers();
    view.executeWorkspaceTool = async name => { seen.push(name); first.resolve(); await release.promise; return { ok:true }; };
    reply.resolve(toolset(["read_file","write_file"]));
    await first.promise;
    await view.pauseTask(run);
    release.resolve();
    await wait(20);
    assert.deepEqual(seen,["read_file"]);
    assert.equal(run.task.paused,true);
    view.inputEl.value = "held";
    view.enqueueCurrentDraft();
    await view.abortConvRun(conv.id);
    await task;
    await view.plugin._saveTail;
    assert.equal(view.resumeTask(run),false);
    assert.equal(view.queuePausedByConv.get(conv.id),true);
    assert.deepEqual(seen,["read_file"]);
    assert.equal(packets.length,1);
    assert.doesNotMatch(JSON.stringify(await view.plugin.loadData()),/_taskCheckpoint/);
  });
}

test("no pause while staging or awaiting host approval and no same-process resume across a changed target", async t => {
  const {view,run,started,reply,task,packets,finished} = trial(t);
  assert.equal(await view.pauseTask(run),false);
  await started;
  for (const key of ["approvalModal","pendingQuestionReject","questionCardEl"]) {
    run[key] = {};
    assert.equal(await view.pauseTask(run),false);
    run[key] = null;
  }
  run.browser = { current:()=>false, auto:true, engaged:true };
  assert.equal(await view.backgroundTask(run),false);
  assert.equal(await view.pauseTask(run),true);
  assert.equal(view.resumeTask(run),false);
  run.browser = null;
  const s = view.plugin.settings;
  for(const [item,key,next] of [[s,"permissionMode","read-only"],[s,"activeWorkspace","X:\\Second"],
    [s.vendors.ollama,"baseUrl","http://other"],[s.vendors.ollama,"model","another"]]) {
    const original = item[key];
    item[key] = next;
    assert.equal(view.resumeTask(run),false);
    item[key] = original;
  }
  assert.equal(view.resumeTask(run),true);
  reply.resolve(finished);
  await task;
  assert.equal(packets.length,1);
});

test("background opens a clean composer without submitting a draft, effects stay in the owner conversation", async t => {
  const {view,run,started,reply,task,packets,finished,conv} = trial(t);
  await started;
  view.inputEl.value = "unfinished draft";
  assert.equal(await view.backgroundTask(run),true);
  const foreground = view.getCurrentConversation();
  assert.notEqual(foreground,conv);
  assert.equal(view.inputEl.value,"");
  assert.equal(await view.pauseTask(run),false);
  assert.equal(await view.backgroundTask(run),false);
  reply.resolve(finished);
  await task;
  assert.equal(packets.length,1);
  assert.equal(conv.messages.at(-1).content,"OK");
  assert.equal(foreground.messages.length,0);
  await view.selectConversation("local:"+conv.id);
  assert.equal(view.inputEl.value,"unfinished draft");
});

test("reload reads a bounded checkpoint, never restores grants and requires explicit read-only continuation", { timeout: 5000 }, async t => {
  const {view,run,started,reply,task,toolset,packets,conv} = trial(t);
  await started;
  run.task.tick(Date.now()+31000);
  await run.task.saving;
  assert.equal(conv.messages[0]._taskCheckpoint.access,"read-only");
  assert.equal(await view.pauseTask(run),true);
  view._closed = true;
  view.abortCurrentRun({fromClose:true});
  await view.plugin._saveTail;
  reply.resolve(toolset(["write_file"]));
  await task;
  const wire = await view.plugin.loadData();
  const next = sandbox();
  next.plugin.settings = I.mergeSettings(wire);
  const owner = next.getCurrentConversation(), mark = owner.messages[0]._taskCheckpoint;
  assert.ok(mark);
  assert.equal(next.getRunningConvCount(),0);
  assert.equal(next.getQueueForConv(owner.id).length,0);
  assert.equal(packets.length,1);
  next.inputEl.value = "UNSENT";
  next.pendingAttachments = [{ kind:"quote",text:"UNSENT-REFERENCE" }];
  next.plugin.settings.includeActiveNote = true;
  next.plugin.settings.autoBrowseWeb = true;
  next.plugin.settings.enhancedActions = true;
  const original = next.plugin.settings.vendors.ollama.baseUrl;
  next.plugin.settings.vendors.ollama.baseUrl = "http://other";
  assert.equal(await next.continueCheckpoint(owner,mark),false);
  next.plugin.settings.vendors.ollama.baseUrl = original;
  next.plugin.beforeWrite = async () => { throw Error("failed"); };
  await next.continueCheckpoint(owner,mark);
  assert.equal(packets.length,1);
  assert.equal(owner.messages.length,1);
  assert.equal(owner.messages[0]._taskCheckpoint,mark);
  assert.equal(next.getQueueForConv(owner.id).length,0);
  next.plugin.beforeWrite = noop;
  next.inputEl.value = "UNSENT";
  next.enqueueCurrentDraft();
  const request = next.continueCheckpoint(owner,mark);
  assert.equal(await next.continueCheckpoint(owner,mark),false);
  await request;
  await wait(80);
  assert.equal(next.queuePausedByConv.get(owner.id),true);
  assert.equal(next.getQueueForConv(owner.id).length,1);
  assert.equal(packets.length,2);
  assert.match(packets[1].messages.at(-1).content,/只读续作/);
  assert.match(packets[1].messages[0].content,/read-only/);
  assert.doesNotMatch(JSON.stringify(packets[1]),/PRIVATE-TOOL-DATA|UNSENT|FAKE NOTE|write_file|obsidian_browser|obsidian_vault|_taskCheckpoint/);
  assert.equal(await next.continueCheckpoint(owner,mark),false);
  assert.doesNotMatch(JSON.stringify(await next.plugin.loadData()),/_taskCheckpoint/);
});

test("steering a paused task invalidates its response and submits only the replacement once", async t => {
  const {view,run,started,reply,task,toolset,packets,conv} = trial(t);
  await started;
  run.liveController = new Proxy({ getSnapshot: () => ({ reasoning:"", toolTrace:[] }) },
    { get:(obj,key) => obj[key] || noop });
  const writes = [];
  view.executeWorkspaceTool = async name => { writes.push(name); return { ok:true }; };
  await view.pauseTask(run);
  reply.resolve(toolset(["write_file"]));
  await wait(20);
  assert.equal(run.task.paused,true);
  view.inputEl.value = "replacement";
  await view.steerCurrentDraft();
  await task;
  assert.equal(view.resumeTask(run),false);
  assert.deepEqual(writes,[]);
  assert.equal(packets.length,2);
  assert.equal(packets[1].messages.at(-1).content,"replacement");
  assert.equal(conv.messages.at(-1).content,"OK");
  assert.doesNotMatch(JSON.stringify(await view.plugin.loadData()),/_taskCheckpoint/);
});

test("a failed checkpoint save holds the queue after resume", async t => {
  const {view,run,started,reply,task,finished,packets,conv} = trial(t);
  await started;
  view.plugin.beforeWrite = async () => { throw Error("out of space"); };
  await view.pauseTask(run);
  assert.equal(run.task.saveFailed,true);
  view.plugin.beforeWrite = noop;
  view.inputEl.value = "held";
  view.enqueueCurrentDraft();
  assert.equal(view.resumeTask(run),true);
  reply.resolve(finished);
  await task;
  await wait(80);
  assert.equal(packets.length,1);
  assert.equal(view.queuePausedByConv.get(conv.id), true);
  assert.equal(view.getQueueForConv(conv.id).length,1);
});

test("CLI pause ends the child, waits for exit, then rechecks approval and resumes the same session read-only", {timeout:5000}, async t => {
  const view = sandbox("codex"), settings = view.plugin.settings, conv = view.getCurrentConversation();
  settings.permissionMode = "workspace-ask";
  const sid = "85fcb94e-9994-4eb3-a694-05613539f5bd";
  const started = Promise.withResolvers(), ended = Promise.withResolvers();
  const commands = [];
  let approved = true, approvals = 0, killed = 0;
  view.requestWriteConfirmation = async () => {
    approvals++;
    if (approvals === 3) settings.activeWorkspace = "X:\\Second";
    return approved;
  };
  const child = new EventEmitter();
  child.kill = () => { killed++; };
  view.spawnCliCommand = async (bin,args,cwd,stdin,line,stderr,run) => {
    commands.push({args,stdin});
    run.child = child;
    run.markDispatched();
    if (commands.length === 1) assert.equal(await view.pauseTask(run),false);
    line(JSON.stringify({type:"thread.started",thread_id:sid}));
    if (commands.length === 1) {
      started.resolve();
      await ended.promise;
      line(JSON.stringify({type:"thread.started",thread_id:"stale"}));
    } else line(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"done"}}));
    return {code:0,stdout:"",stderr:""};
  };
  const turn = view.handleSend();
  t.after(async()=>{ended.resolve();await turn;});
  await started.promise;
  const run = view.getRunForConv(conv.id);
  assert.equal(await view.pauseTask(run),true);
  assert.equal(killed,1);
  const mark = conv.messages[0]._taskCheckpoint;
  assert.equal(await view.continueCheckpoint(conv,mark),false);
  child.emit("close");
  ended.resolve();
  await turn;
  assert.equal(conv.sessionId,sid);
  approved = false;
  await view.continueCheckpoint(conv,mark);
  assert.equal(approvals,2);
  assert.equal(commands.length,1);
  assert.equal(conv.messages.length,1);
  approved = true;
  const initialWorkspace = settings.activeWorkspace;
  await view.continueCheckpoint(conv,mark);
  assert.equal(approvals,3);
  assert.equal(commands.length,1);
  assert.equal(conv.messages[0]._taskCheckpoint,mark);
  settings.activeWorkspace = initialWorkspace;
  await view.continueCheckpoint(conv,mark);
  assert.equal(approvals,4);
  assert.equal(commands.length,2);
  assert.equal(commands[1].args[1],"resume");
  assert.ok(commands[1].args.includes('sandbox_mode="read-only"'));
  assert.ok(commands[1].args.includes(sid));
  assert.doesNotMatch(commands[1].stdin,/dummy prompt/);
  assert.match(commands[1].stdin,/只读续作/);
  assert.equal(conv.messages.at(-1).content,"done");
});
