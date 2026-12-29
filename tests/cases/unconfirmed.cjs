"use strict";
const { test, assert, state, getView, simple, wait, noop } = require("../fixture.cjs");

async function restart(disk, prompt) {
  const next = getView(), calls = [];
  next.plugin.loadData = async () => JSON.parse(disk);
  await next.plugin.loadSettings();
  const c = next.getCurrentConversation();
  assert.equal(c.messages.some(m => m.content.includes("HELD_PRIVATE")), false);
  assert.ok(!c.title.includes("HELD_PRIVATE"));
  let latest;
  next.plugin.saveData = async data => { latest = JSON.stringify(data); };
  next.plugin.loadData = async () => JSON.parse(latest);
  state.request = async opts => { calls.push(opts.body); return simple(); };
  next.inputEl.value = prompt;
  await next.handleSend();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes(prompt));
  assert.ok(!calls[0].includes("HELD_PRIVATE"));
  assert.ok(!latest.includes("HELD_PRIVATE"));
}

for (const mode of ["stale","throwAfterWrite","cancelAndLock","reordered"]) {
  test("a withheld draft cannot reach the next request after restart / " + mode, async () => {
    const v = getView(), p = v.plugin, c = v.getCurrentConversation();
    const prior = JSON.stringify(p.settings);
    let disk = prior, calls = 0, reads = 0, writes = 0;
    const first = Promise.withResolvers(), release = Promise.withResolvers();
    state.request = async () => { calls++; return simple(); };
    v.syncBusyUiForCurrentConv = noop;
    p.saveData = async data => {
      if (++writes > 1 && mode === "cancelAndLock") return;
      disk = JSON.stringify(data);
      if (writes === 1 && mode === "throwAfterWrite") throw Error("after publish");
    };
    p.loadData = async () => {
      if (++reads === 1) {
        if (mode === "stale") return JSON.parse(prior);
        if (mode === "reordered") return Object.fromEntries(Object.entries(JSON.parse(disk)).reverse());
        if (mode === "cancelAndLock") { first.resolve(); await release.promise; }
      }
      return JSON.parse(disk);
    };
    v.inputEl.value = "HELD_PRIVATE";
    v.pendingAttachments = [{kind:"quote",text:"HELD_PRIVATE_QUOTE"}];
    const task = v.handleSend();
    if (mode === "cancelAndLock") {
      await first.promise;
      await v.abortConvRun(c.id);
      release.resolve();
    }
    await task;
    await p._saveTail;
    assert.equal(calls,0);
    assert.equal(v.getQueueForConv(c.id)[0].attachments[0].text,"HELD_PRIVATE_QUOTE");
    assert.equal(c.messages.length,0);
    if (mode !== "cancelAndLock") assert.ok(!disk.includes("HELD_PRIVATE"));
    await restart(disk,"fresh");
  });
}

test("crash immediately before CLI dispatch leaves only a local, unconfirmed prompt", async () => {
  const v = getView(), p = v.plugin;
  p.settings.activeVendor="kimi";
  p.settings.vendors.kimi.mode="cli";
  p.settings.permissionMode="workspace-ask";
  let snapshot;
  v.spawnCliCommand = async () => { snapshot = await p.loadData(); throw Error("synthetic spawn failure"); };
  v.inputEl.value="HELD_PRIVATE_CLI";
  await v.handleSend();
  snapshot.vendors.kimi.mode="api";
  snapshot.vendors.kimi.apiKey="fixture";
  await restart(JSON.stringify(snapshot),"fresh");
});

for (const vendor of ["kimi","deepseek","claude"]) {
  test("a missing credential never puts an unsubmitted prompt into "+vendor+" history",async()=>{
    const v=getView(),p=v.plugin,requests=[];
    p.settings.activeVendor=vendor;
    Object.assign(p.settings.vendors[vendor],{mode:"api",apiKey:""});
    state.request=async opts=>{requests.push(opts.body);return simple();};
    v.inputEl.value="HELD_PRIVATE_NO_KEY";
    await v.handleSend();
    assert.equal(requests.length,0);
    assert.equal(v.getQueueForConv(v.getCurrentConversation().id)[0]?.rawPrompt,"HELD_PRIVATE_NO_KEY");
    p.settings.vendors[vendor].apiKey="fixture";
    v.inputEl.value="NEW_SAFE_MESSAGE";
    await v.handleSend();
    assert.equal(requests.length,1);
    assert.ok(!requests[0].includes("HELD_PRIVATE"));
    assert.ok(requests[0].includes("NEW_SAFE_MESSAGE"));
  });
}

test("a replacement draft must not hide an interrupted reply's save failure", async () => {
  const v = getView(), p = v.plugin, c = v.getCurrentConversation();
  let count = 0, disk;
  p.saveData = async data => { if (++count===1) disk = JSON.stringify(data); };
  p.loadData = async () => JSON.parse(disk);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  v.syncBusyUiForCurrentConv=noop;
  v.createLiveExecutionController=()=>new Proxy({getSnapshot:()=>({reasoning:"",toolTrace:[]})},{get:(o,k)=>o[k]||noop});
  state.request=async()=>{started.resolve();await finish.promise;return simple();};
  const old=v.handleSend();
  await started.promise;
  v.getRunForConv(c.id).getStreamText=()=>"PARTIAL";
  v.inputEl.value="REPLACEMENT";
  await v.steerCurrentDraft();
  finish.resolve();
  await old;
  await p._saveTail;
  assert.ok(c.messages.some(m=>m.content.includes("PARTIAL")));
  assert.equal(p._saveUnverified,true);
  assert.equal(v.getQueueForConv(c.id)[0].rawPrompt,"REPLACEMENT");
});

for (const mode of ["image", "batch", "throw", "error", "started", "request"]) {
  test("dispatch boundary preserves unsent content without replaying started work / " + mode, async t => {
    const { mockFs, vm, ctx, src, mocks } = require("../fixture.cjs");
    const { EventEmitter } = require("node:events");
    const v = getView(), p = v.plugin, requests = [];
    p.settings.activeVendor = "kimi";
    p.settings.permissionMode = "read-only";
    const cfg = p.settings.vendors.kimi;
    Object.assign(cfg, { mode: mode === "request" ? "api" : "cli", apiKey: "fixture", cliPath: mode === "batch" ? "kimi.cmd" : "kimi.exe" });
    let attempts = 0;
    const spawn = () => {
      attempts++;
      if (mode === "throw") throw Error("ENOENT");
      const child = new EventEmitter();
      child.stdout = child.stderr = Object.assign(new EventEmitter(), { setEncoding:noop });
      queueMicrotask(() => {
        if (mode === "started") child.emit("spawn");
        else child.emit("error", Error("ENOENT"));
        child.emit("close", 1);
      });
      return child;
    };
    const host = { ...ctx, module:{ exports:{} }, require:key=>key === "child_process" ? {spawn} : mocks[key] };
    vm.runInNewContext(src, host, { timeout: 2000 });
    v.spawnCliCommand = host.module.exports._internals.MultiAISidebarView.prototype.spawnCliCommand;
    if (mode === "image") {
      const write = mockFs.writeFileSync;
      t.after(() => { mockFs.writeFileSync = write; });
      mockFs.writeFileSync = () => { throw Error("ENOSPC"); };
      v.pendingAttachments = [{kind:"image",mediaType:"image/png",base64:"YWJj"}];
    }
    state.request = () => { throw Error("rejected synchronously"); };
    v.inputEl.value = "HELD_PRIVATE_CLI";
    await v.handleSend();
    assert.equal(attempts, ["image", "batch", "request"].includes(mode) ? 0 : 1);
    assert.equal(v.getQueueForConv(v.getCurrentConversation().id).length, mode === "started" ? 0 : 1);
    assert.equal(JSON.stringify(await p.loadData()).includes("HELD_PRIVATE_CLI"), mode === "started");
    state.request = async opts => { requests.push(opts.body); return simple(); };
    cfg.mode = "api";
    v.inputEl.value = "NEW_SAFE_MESSAGE";
    await v.handleSend();
    assert.equal(requests.length, 1);
    assert.ok(requests[0].includes("NEW_SAFE_MESSAGE"));
    assert.equal(requests[0].includes("HELD_PRIVATE_CLI"), mode === "started");
  });
}

for (const vendor of ["ollama","claude"]) {
  test("overlapping views keep references with their own request / " + vendor, async () => {
    const a = getView(), b = getView(), calls = [], gate = Promise.withResolvers();
    b.plugin = a.plugin;
    a.plugin.settings.activeVendor = vendor;
    Object.assign(a.plugin.settings.vendors[vendor], {mode:"api",apiKey:"fixture"});
    a.app.vault.cachedRead = () => gate.promise;
    state.request = async opts => {
      calls.push(opts.body);
      return vendor === "ollama" ? simple() : {status:200,json:{content:[{type:"text",text:"OK"}],stop_reason:"end_turn"}};
    };
    a.inputEl.value = "ORDER_A";
    b.inputEl.value = "ORDER_B";
    a.pendingAttachments = [{kind:"quote", text:"A_QUOTE"}];
    const pending = a.handleSend();
    try { await b.handleSend(); } finally { gate.resolve("A note"); }
    await pending;
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("ORDER_B") && !calls[0].includes("ORDER_A") && !calls[0].includes("A_QUOTE"));
    assert.ok(calls[1].includes("ORDER_A") && calls[1].includes("A_QUOTE") && !calls[1].includes("ORDER_B"));
  });
}

test("an explicit resume can use a missing key only at the unchanged endpoint", async () => {
  const v=getView(), s=v.plugin.settings, calls=[];
  s.activeVendor="kimi";
  const cfg=s.vendors.kimi;
  Object.assign(cfg,{mode:"api",apiKey:"",baseUrl:"https://one.invalid"});
  state.request = async opts => { calls.push(opts); return simple(); };
  await v.handleSend();
  const id=v.getCurrentConversation().id;
  Object.assign(cfg,{apiKey:"fixture",baseUrl:"https://two.invalid"});
  await v.resumeQueueForConv(id);
  assert.equal(calls.length,0);
  cfg.baseUrl="https://one.invalid";
  await v.resumeQueueForConv(id);
  assert.equal(calls.length,1);
  assert.equal(calls[0].headers.Authorization,"Bearer fixture");
  assert.equal(v.getQueueForConv(id).length,0);
});
