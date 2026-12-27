"use strict";
const { test, assert, state, getView, noop, simple, response, wait, idle } = require("../fixture.cjs");

for (const fails of [false, true]) {
  test("cancel during a " + (fails ? "failed" : "successful") + " save never sends the draft as history", {timeout: 5000}, async () => {
    const v = getView(), conv = v.getCurrentConversation();
    const started = Promise.withResolvers(), saved = Promise.withResolvers();
    let saves = 0, last = [], sent = [];
    state.notices.length = 0;
    v.syncBusyUiForCurrentConv = noop;
    v.plugin.beforeWrite = async data => {
      const copy = Array.from(conv.messages, m => m.content);
      if (++saves === 1) {
        started.resolve();
        await saved.promise;
        if (fails) throw Error("out of space");
      }
      last = copy;
    };
    state.request = async opts => { sent.push(opts.body); return simple(); };
    v.inputEl.value = "private old draft";
    v.pendingAttachments = [{ kind: "file", name: "example", text: "retained file body" }];
    const old = v.handleSend();
    await started.promise;
    await v.abortConvRun(conv.id);
    v.inputEl.value = "next prompt";
    const current = v.handleSend();
    saved.resolve();
    await Promise.all([old, current]);
    await wait(90);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].includes("next prompt"));
    assert.ok(!sent[0].includes("private old draft"));
    assert.deepEqual(last, ["next prompt", "OK"]);
    assert.equal(v.getQueueForConv(conv.id)[0]?.attachments[0].text, "retained file body");
    assert.equal(v.queuePausedByConv.get(conv.id), true);
    assert.equal(state.notices.length, 0);
  });
}

test("typing while a new turn runs cannot silently resume a failed draft", async () => {
  const v = getView(), id = v.getCurrentConversation().id, sent = [];
  state.request = async opts => { sent.push(JSON.parse(opts.body).messages.at(-1).content); return simple(); };
  v.plugin.beforeWrite = async () => { throw Error("out of space"); };
  await v.handleSend();
  v.plugin.beforeWrite = async () => {};
  assert.equal(v.queuePausedByConv.get(id), true);
  v.inputEl.value = "new";
  const next = v.handleSend();
  v.inputEl.value = "also new";
  await v.handleSend();
  await next;
  await wait(135);
  assert.deepEqual(sent, ["new"]);
  assert.equal(v.queuePausedByConv.get(id), true);
  assert.deepEqual(Array.from(v.getQueueForConv(id), m => m.rawPrompt), ["dummy prompt", "also new"]);
  await v.resumeQueueForConv(id);
  await idle(v);
  assert.deepEqual(sent, ["new", "dummy prompt", "also new"]);
});

for (const [vendor, event] of Object.entries({
  codex: { type: "thread.started", thread_id: "expired" },
  antigravity: { event: "init", conversation_id: "expired" },
  kimi: { role: "meta", session_id: "expired" }
})) {
  test(vendor + " ignores late session metadata after cancellation", {timeout: 5000}, async () => {
    const v = getView(), s = v.plugin.settings;
    s.activeVendor = vendor;
    s.vendors[vendor].mode = "cli";
    s.permissionMode = "read-only";
    const conv = v.getCurrentConversation(), began = Promise.withResolvers(), exited = Promise.withResolvers();
    let deliver;
    v.spawnCliCommand = async (bin, args, cwd, stdin, onLine) => {
      deliver = onLine;
      began.resolve();
      await exited.promise;
      return { code: 1, stdout: "", stderr: "stopped" };
    };
    const old = v.handleSend();
    await began.promise;
    await v.abortConvRun(conv.id, { fromClose: true });
    conv.sessionId = "current";
    conv.sourceCwd = "current workspace";
    deliver(JSON.stringify(event));
    exited.resolve();
    await old;
    assert.equal(conv.sessionId, "current");
    assert.equal(conv.sourceCwd, "current workspace");
  });
}

test("eight conversations drain 48 turns in per-conversation order without duplicate dispatch", { timeout: 10000 }, async () => {
  const v = getView(), all = [], pending = [], calls = [], running = new Set();
  let overlap = 0, peak = 0;
  state.request = async opts => {
    const prompt = JSON.parse(opts.body).messages.at(-1).content;
    const [id, order] = prompt.split("/");
    if (running.has(id)) overlap++;
    running.add(id);
    peak = Math.max(peak, running.size);
    calls.push(prompt);
    await wait((Number(order) * 11 + Number(id) * 7) % 17 + 4);
    running.delete(id);
    return response({ content: "ack " + prompt });
  };
  for (let i = 0; i < 8; i++) {
    if (i) await v.createNewConversation();
    const conv = v.getCurrentConversation();
    all.push(conv);
    for (let n = 0; n < 6; n++) {
      v.inputEl.value = i + "/" + n;
      pending.push(v.handleSend());
    }
  }
  await Promise.all(pending);
  for (let n = 0; n < 300 && all.some(c => v.isConvBusy(c.id)); n++) await wait(10);
  assert.equal(calls.length, 48);
  assert.equal(new Set(calls).size, 48);
  assert.equal(overlap, 0);
  assert.ok(peak > 1);
  assert.equal(v.activeRunsByConv.size, 0);
  assert.equal(v.queueDrainTimersByConv.size, 0);
  for (const [i, c] of all.entries()) {
    assert.equal(v.getQueueForConv(c.id).length, 0);
    assert.deepEqual(Array.from(c.messages, m => m.content),
      Array.from({ length: 6 }, (_, n) => [i + "/" + n, "ack " + i + "/" + n]).flat());
  }
});

test("a rejected save for an old reply cannot pause the replacement queue", {timeout:5000}, async () => {
  const v = getView(), c = v.getCurrentConversation(), sent = [];
  const oldSave = Promise.withResolvers(), started = Promise.withResolvers();
  let attempt = 0;
  v.syncBusyUiForCurrentConv = noop;
  v.plugin.beforeWrite = async () => {
    if (++attempt === 2) {
      started.resolve();
      await oldSave.promise;
    }
  };
  state.request = async opts => { sent.push(JSON.parse(opts.body).messages.at(-1).content); return simple(); };
  const old = v.handleSend();
  await started.promise;
  await v.abortConvRun(c.id);
  v.inputEl.value = "new";
  const next = v.handleSend();
  v.inputEl.value = "new follow-up";
  await v.handleSend();
  oldSave.reject(Error("late storage error"));
  await Promise.all([old, next]);
  await idle(v);
  assert.deepEqual(sent, ["dummy prompt", "new", "new follow-up"]);
  assert.ok(!v.queuePausedByConv.get(c.id));
  assert.equal(v.getQueueForConv(c.id).length, 0);
});

test("declining CLI approval preserves file contents and cannot leak the prompt into API history", async () => {
  const v = getView(), s = v.plugin.settings;
  s.activeVendor = "kimi";
  s.vendors.kimi.mode = "cli";
  s.permissionMode = "workspace-ask";
  v.inputEl.value = "DECLINED";
  v.pendingAttachments = [{ kind: "file", name: "sample", text: "do not share" }];
  v.requestWriteConfirmation = async () => false;
  let cli = 0, sent = [];
  v.spawnCliCommand = async () => { cli++; };
  await v.handleSend();
  s.vendors.kimi.mode = "api";
  s.vendors.kimi.apiKey = "fixture";
  state.request = async opts => { sent.push(opts.body); return simple(); };
  v.inputEl.value = "NEXT";
  await v.handleSend();
  await wait(90);
  const id = v.getCurrentConversation().id;
  assert.equal(cli, 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /NEXT/);
  assert.doesNotMatch(sent[0], /DECLINED|do not share|执行失败/);
  assert.equal(v.queuePausedByConv.get(id), true);
  assert.equal(v.getQueueForConv(id)[0].attachments[0].text, "do not share");
});
