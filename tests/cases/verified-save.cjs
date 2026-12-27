"use strict";
const { test, assert, state, getView, simple, wait } = require("../fixture.cjs");

function memoryStore(plugin) {
  const store = { writable: true, writes: 0, disk: JSON.stringify(plugin.settings) };
  plugin.saveData = async data => {
    store.writes++;
    if (store.writable) store.disk = JSON.stringify(data);
  };
  plugin.loadData = async () => JSON.parse(store.disk);
  return store;
}

test("a fulfilled write with stale data holds the entire draft until explicit resume", async () => {
  const v = getView(), p = v.plugin, id = v.getCurrentConversation().id;
  const store = memoryStore(p);
  const calls = [];
  state.request = async opts => { calls.push(opts.body); return simple(); };
  v.pendingAttachments = [{ kind: "quote", text: "preserve this quote" }];
  store.writable = false;
  await v.handleSend();
  assert.equal(calls.length, 0);
  assert.equal(v.queuePausedByConv.get(id), true);
  assert.ok(!p._saveUnverified);
  assert.equal(v.getQueueForConv(id)[0].attachments[0].text, "preserve this quote");
  assert.deepEqual(Array.from(v.getCurrentConversation().messages), []);
  store.writable = true;
  await p.saveSettings();
  assert.equal(calls.length, 0);
  assert.equal(v.getQueueForConv(id).length, 1);
  await v.resumeQueueForConv(id);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /preserve this quote/);
  assert.equal(v.getQueueForConv(id).length, 0);
});

test("unverified reply stays visible and can be saved without a second model request", async () => {
  const v = getView(), p = v.plugin, store = memoryStore(p);
  const events = [];
  p._saveStatusListeners = new Set([value => events.push(value)]);
  let calls = 0;
  state.request = async () => { calls++; store.writable = false; return simple(); };
  await v.handleSend();
  assert.equal(calls, 1);
  assert.equal(v.getCurrentConversation().messages.at(-1).content, "OK");
  assert.equal(p._saveUnverified, true);
  await assert.rejects(p.saveSettings());
  assert.equal(p._saveUnverified, true);
  store.writable = true;
  await p.saveSettings();
  await wait(65);
  assert.equal(p._saveUnverified, false);
  assert.deepEqual(events,[true,false]);
  assert.equal(calls, 1);
  const saved = (await p.loadData()).conversationsByVendor.ollama.find(c => c.id === v.getCurrentConversation().id);
  assert.deepEqual(saved.messages.map(m => m.content), ["dummy prompt", "OK"]);
});

test("a pending save checks its own immutable snapshot before allowing the next write", async () => {
  const p = getView().plugin, first = Promise.withResolvers(), release = Promise.withResolvers();
  const versions = [];
  let disk, checks = 0;
  p.settings.language = "en";
  p.saveData = async data => {
    if (!disk) { first.resolve(); await release.promise; }
    disk = JSON.stringify(data);
    versions.push(JSON.parse(disk).language);
  };
  p.loadData = async () => { checks++; await wait(4); return JSON.parse(disk); };
  const a = p.saveSettings();
  await first.promise;
  p.settings.language = "zh";
  const b = p.saveSettings();
  release.resolve();
  await Promise.all([a,b]);
  assert.deepEqual(versions, ["en","zh"]);
  assert.equal(checks, 2);
  assert.equal(JSON.parse(disk).language, "zh");
});

test("an unreadable or missing saved snapshot blocks dispatch without disclosing data", async () => {
  for (const badRead of [async () => null, async () => { throw Error("private-path"); }]) {
    const v = getView();
    let calls = 0;
    state.notices.length = 0;
    state.request = async () => { calls++; return simple(); };
    v.plugin.loadData = badRead;
    await v.handleSend();
    assert.equal(calls, 0);
    assert.equal(v.getQueueForConv(v.getCurrentConversation().id).length, 1);
    assert.ok(state.notices.some(n => n.includes("保存")));
    assert.ok(!state.notices.some(n => n.includes("private-path")));
  }
});

test("readback failure after a real write cannot leave an unsent question in saved history", async () => {
  const v = getView(), p = v.plugin, store = memoryStore(p);
  const load = p.loadData;
  let calls = 0;
  state.request = async () => { calls++; return simple(); };
  p.loadData = async () => { throw Error("read failed"); };
  await v.handleSend();
  await p._saveTail;
  assert.equal(calls, 0);
  assert.equal(store.writes, 2);
  assert.equal((await load()).conversationsByVendor.ollama[0].messages.length, 0);
  assert.equal(v.getQueueForConv(v.getCurrentConversation().id).length, 1);
});

test("creating a conversation during a disk lock keeps the selected chat and display together", async () => {
  const v = getView(), old = v.getCurrentConversation(), p = v.plugin, store = memoryStore(p);
  const rendered = [];
  v.renderMessages = async () => { rendered.push(v.getCurrentConversation().id); };
  store.writable = false;
  await v.createNewConversation();
  assert.notEqual(v.getCurrentConversation().id, old.id);
  assert.equal(rendered.at(-1), v.getCurrentConversation().id);
  assert.equal(p._saveUnverified, true);
  store.writable = true;
  await p.saveSettings();
  assert.equal((await p.loadData()).activeConversationByVendor.ollama, rendered.at(-1));
});

test("coalescing a draft with another change keeps the save warning on failure", async () => {
  const p = getView().plugin, store = memoryStore(p);
  store.writable = false;
  p.settings.language = "en";
  const draft = p.saveSettings({ draft: true });
  const other = p.saveSettings();
  await assert.rejects(draft);
  await assert.rejects(other);
  assert.equal(store.writes, 1);
  assert.equal(p._saveUnverified, true);
  await assert.rejects(p.saveSettings({ draft: true }));
  assert.equal(p._saveUnverified, true);
});
