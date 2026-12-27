"use strict";
const { test, assert, getView, simple, wait, state } = require("../fixture.cjs");

for (const failure of ["before", "after", "persistent"]) {
  test("storage error " + failure + " never reports a failed model reply or replays the request", async () => {
    const v = getView(), messages = () => Array.from(v.getCurrentConversation().messages, m => m.content);
    state.notices.length = 0;
    let attempts = 0, calls = 0, lastSaved = [];
    state.request = async () => { calls++; return simple(); };
    v.plugin.beforeWrite = async () => {
      attempts++;
      if ((failure === "before" && attempts === 1) ||
          (failure === "after" && attempts === 2) ||
          (failure === "persistent" && attempts >= 2)) throw new Error("storage-private-detail");
      lastSaved = messages();
    };
    await v.handleSend();
    assert.equal(calls, failure === "before" ? 0 : 1);
    const conv = v.getCurrentConversation(), queue = v.getQueueForConv(conv.id);
    assert.deepEqual(messages(), failure === "before" ? [] : ["dummy prompt", "OK"]);
    assert.equal(queue.length, failure === "before" ? 1 : 0);
    if (failure === "before") {
      assert.equal(queue[0].rawPrompt, "dummy prompt");
      assert.equal(v.queuePausedByConv.get(conv.id), true);
    }
    assert.equal(v.getRunningConvCount(), 0);
    assert.ok(state.notices.some(s => /保存/.test(s)));
    assert.ok(!state.notices.some(s => s.includes("storage-private-detail")));
    assert.deepEqual(lastSaved, failure === "before" ? [] : ["dummy prompt"]);
    v.plugin.beforeWrite = async () => { lastSaved = messages(); };
    await v.plugin.saveSettings();
    assert.deepEqual(lastSaved, messages());
    assert.equal(calls, failure === "before" ? 0 : 1);
  });
}

test("unsaved reply pauses queued follow-ups without a hidden retry", async () => {
  const v = getView(), id = v.getCurrentConversation().id;
  let calls = 0, attempts = 0;
  state.request = async () => { calls++; return simple(); };
  v.plugin.beforeWrite = async () => { if (++attempts > 1) throw Error("storage-private-detail"); };
  const turn = v.handleSend();
  v.inputEl.value = "later";
  v.enqueueCurrentDraft();
  await turn;
  await wait(110);
  assert.equal(attempts, 2);
  assert.equal(calls, 1);
  assert.equal(v.queuePausedByConv.get(id), true);
  assert.equal(v.getQueueForConv(id)[0].rawPrompt, "later");
  assert.deepEqual(Array.from(v.getCurrentConversation().messages, m => m.content), ["dummy prompt", "OK"]);
});

test("unsent draft retains attachments until the user explicitly resumes it", async () => {
  const v = getView(), id = v.getCurrentConversation().id;
  let calls = 0;
  state.request = async () => { calls++; return simple(); };
  v.plugin.beforeWrite = async () => { throw Error("disk full"); };
  v.pendingAttachments = [{ kind: "quote", text: "keep me" }];
  await v.handleSend();
  await wait(110);
  assert.equal(calls, 0);
  assert.equal(v.getQueueForConv(id)[0].attachments[0].text, "keep me");
  v.plugin.beforeWrite = async () => {};
  await v.resumeQueueForConv(id);
  assert.equal(calls, 1);
  assert.equal(v.getQueueForConv(id).length, 0);
  assert.deepEqual(Array.from(v.getCurrentConversation().messages, m => m.content), ["dummy prompt", "OK"]);
});
