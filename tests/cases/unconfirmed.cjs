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

test("crash while awaiting CLI approval leaves only a local, unconfirmed prompt", async () => {
  const v = getView(), p = v.plugin;
  p.settings.activeVendor="kimi";
  p.settings.vendors.kimi.mode="cli";
  p.settings.permissionMode="workspace-ask";
  let snapshot;
  v.requestWriteConfirmation = async () => { snapshot = await p.loadData(); return false; };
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
