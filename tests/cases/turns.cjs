"use strict";
const { assert, path, noop, state, mockReads, mockWrites, I, getView, response, simple, toolsCall, test, wait, idle } = require("../fixture.cjs");

test("new installs, legacy settings, invalid permissions", () => {
  assert.equal(I.mergeSettings({}).includeActiveNote, false);
  assert.equal(I.mergeSettings(null).permissionMode, "read-only");
  assert.equal(I.mergeSettings({ permissionMode: "invalid" }).permissionMode, "read-only");
  assert.equal(I.mergeSettings({ permissionMode: "full-access" }).permissionMode, "full-access");
  assert.equal(I.mergeSettings({ includeActiveNote: true }).includeActiveNote, true);
});
test("Codex TOML comments and leading spaces", () => {
  state.config =
    '# dummy header\n\nmodel = "demo"\nmodel_reasoning_effort = "medium"\n[user]\nmodel = "unrelated"';
  let cfg = I.readCodexConfigDefaults();
  assert.equal(cfg.model, "demo");
  assert.equal(cfg.reasoningEffort, "medium");
});
test("queued message binds original path, note, model, endpoint, workspace", async () => {
  const v = getView(),
    id = v.getCurrentConversation().id,
    s = v.plugin.settings;
  state.note = "A";
  let outgoing, url;
  state.request = async (opts) => {
    url = opts.url;
    outgoing = JSON.parse(opts.body);
    return simple();
  };
  const initialUrl = s.vendors.ollama.baseUrl;
  v.enqueueCurrentDraft();
  state.note = "B";
  s.activeWorkspace = "X:\\Second";
  s.vendors.ollama.baseUrl = "http://mock-changed";
  v.getActiveModelProfile = () => ({ modelId: "wrong" });
  await v.resumeQueueForConv(id);
  const prompt = outgoing.messages.at(-1).content;
  assert(prompt.includes("FAKE NOTE A.md"));
  assert(!prompt.includes("B.md"));
  assert(!outgoing.messages[0].content.includes("FAKE NOTE"));
  assert(outgoing.messages[0].content.includes("X:\\First"));
  assert.equal(outgoing.model, "mock");
  assert(url.startsWith(initialUrl));
  assert(!JSON.stringify(s).includes("FAKE NOTE"));
});
test("queued note does not get sent if inclusion subsequently disabled", async () => {
  const v = getView();
  let body;
  state.request = async (opts) => {
    body = opts.body;
    return simple();
  };
  v.enqueueCurrentDraft();
  v.plugin.settings.includeActiveNote = false;
  await v.resumeQueueForConv(v.getCurrentConversation().id);
  assert(!body.includes("FAKE NOTE"));
});
for (const op of ["read_file", "write_file"])
  test(op + " never follows a changed workspace", async () => {
    const v = getView();
    let i = 0;
    state.request = async (opts) => {
      if (i++ === 0) {
        v.plugin.settings.activeWorkspace = "X:\\Second";
        return toolsCall(op);
      }
      return simple();
    };
    await v.handleSend();
    assert.equal(i, 2);
    assert.equal((op === "read_file" ? mockReads : mockWrites).at(-1), "X:\\First\\Sample.md");
    assert.equal(v.getCurrentConversation().messages.at(-1).content, "OK");
  });
for (const mode of ["read-only", "chat-only"])
  test("tightening to " + mode + " prevents pending writes", async () => {
    const v = getView(),
      before = mockWrites.length;
    let i = 0;
    state.request = async (opts) => {
      if (i++ === 0) {
        v.plugin.settings.permissionMode = mode;
        return toolsCall("write_file");
      }
      return simple();
    };
    await v.handleSend();
    assert.equal(i, 2);
    assert.equal(mockWrites.length, before);
  });
test("queued read only cannot silently gain write permission", async () => {
  const v = getView(),
    before = mockWrites.length;
  let i = 0;
  v.plugin.settings.permissionMode = "read-only";
  v.enqueueCurrentDraft();
  v.plugin.settings.permissionMode = "workspace-write";
  state.request = async (opts) => (i++ === 0 ? toolsCall("write_file") : simple());
  await v.resumeQueueForConv(v.getCurrentConversation().id);
  assert.equal(i, 2);
  assert.equal(mockWrites.length, before);
});
test("chat-only with note enabled does not attach note or workspace", async () => {
  const v = getView();
  v.plugin.settings.permissionMode = "chat-only";
  let body;
  state.request = async (opts) => {
    body = opts.body;
    return simple();
  };
  await v.handleSend();
  assert(!body.includes("First"));
  assert(!body.includes("FAKE NOTE"));
  assert(!body.includes("write_file"));
});
for (const lag of [0, 80])
  test("ordered delivery with " + lag + "ms save time", async () => {
    const v = getView();
    let count = 0,
      active = 0,
      peak = 0;
    v.plugin.beforeWrite = async () => {
      if (lag) await wait(lag);
    };
    state.request = async () => {
      const n = ++count;
      active++;
      peak = Math.max(peak, active);
      await wait(105);
      active--;
      return response({ content: "reply " + n });
    };
    const a = v.handleSend();
    await wait(25);
    v.inputEl.value = "second draft";
    const b = v.handleSend();
    await Promise.all([a, b]);
    await idle(v);
    assert.equal(count, 2);
    assert.equal(peak, 1);
    assert.deepEqual(
      Array.from(v.getCurrentConversation().messages, (m) => m.content),
      ["dummy prompt", "reply 1", "second draft", "reply 2"],
    );
  });
test("third send in drain delay does not overtake second", async () => {
  const v = getView();
  let count = 0;
  state.request = async () => response({ content: "r" + ++count });
  const p = v.handleSend();
  v.inputEl.value = "two";
  await v.handleSend();
  await p;
  v.inputEl.value = "three";
  await v.handleSend();
  await idle(v);
  assert.deepEqual(
    Array.from(v.getCurrentConversation().messages, (m) => m.content),
    ["dummy prompt", "r1", "two", "r2", "three", "r3"],
  );
});
test("stop while saving prevents dispatch", async () => {
  const v = getView();
  v.plugin.beforeWrite = async () => wait(35);
  v.syncBusyUiForCurrentConv = noop;
  let count = 0;
  state.request = async () => {
    count++;
    return simple();
  };
  const run = v.handleSend();
  await v.abortConvRun(v.getCurrentConversation().id, { fromClose: true });
  await run;
  assert.equal(count, 0);
});
test("separate conversations can run concurrently", async () => {
  const v = getView();
  let count = 0;
  state.request = async () => {
    count++;
    await wait(20);
    return simple();
  };
  const oldNow = Date.now;
  Date.now = () => 123456;
  let prev, pending;
  try {
    prev = v.getCurrentConversation();
    pending = v.handleSend();
    await v.createNewConversation();
    assert.notEqual(v.getCurrentConversation().id, prev.id);
  } finally {
    Date.now = oldNow;
  }
  v.inputEl.value = "more";
  await Promise.all([pending, v.handleSend()]);
  assert.equal(prev.messages.length, 2);
  assert.equal(v.getCurrentConversation().messages.length, 2);
  assert.equal(count, 2);
});
test("stale/deleted conversation never falls back to current", async () => {
  const v = getView();
  let count = 0;
  state.request = async () => {
    count++;
    return simple();
  };
  await v.executeTurnPayload({ convId: "forgotten", vendorId: "ollama", rawPrompt: "hello" });
  assert.equal(count, 0);
});
test("config writes serialize, coalesce and recover from failure", async () => {
  const v = getView(),
    p = v.plugin;
  let writes = 0,
    live = 0,
    peak = 0;
  p.beforeWrite = async () => {
    writes++;
    live++;
    peak = Math.max(live, peak);
    await wait(10);
    live--;
  };
  const a = p.saveSettings(),
    b = p.saveSettings();
  await wait(3);
  const c = p.saveSettings();
  await Promise.all([a, b, c]);
  assert.equal(writes, 2);
  assert.equal(peak, 1);
  p.beforeWrite = async () => {
    throw Error("simulated");
  };
  await assert.rejects(p.saveSettings());
  p.beforeWrite = async () => {};
  await p.saveSettings();
});
test("secret name is resolved on demand with no secret in settings", async () => {
  const v = getView();
  v.plugin.settings.activeVendor = "deepseek";
  v.plugin.settings.vendors.deepseek.apiKeySecret = "sample";
  v.app.secretStorage = { getSecret: (name) => (name === "sample" ? "SYNTHETIC" : null) };
  let sent;
  state.request = async (opts) => {
    sent = opts.headers.Authorization;
    return simple();
  };
  await v.handleSend();
  assert.equal(sent, "Bearer SYNTHETIC");
  assert(!JSON.stringify(v.plugin.settings).includes("SYNTHETIC"));
});
test("write confirmation rejects and abort cancels pending file operations", async () => {
  for (const stopped of [true, false]) {
    const v = getView();
    v.plugin.settings.permissionMode = "workspace-ask";
    let asked = 0;
    const before = mockWrites.length;
    v.requestWriteConfirmation = async (ws, file, content, run) => {
      asked++;
      if (stopped) run.userAborted = true;
      return stopped;
    };
    let i = 0;
    state.request = async () => (i++ === 0 ? toolsCall("write_file") : simple());
    await v.handleSend();
    assert.equal(asked, 1);
    assert.equal(mockWrites.length, before);
  }
});
test("Claude compatible API binds original workspace", async () => {
  const v = getView(),
    s = v.plugin.settings;
  s.activeVendor = "claude";
  s.vendors.claude.apiKey = "synthetic";
  let calls = 0;
  state.request = async () => {
    s.activeWorkspace = "X:\\Second";
    return {
      status: 200,
      json: {
        content: calls++
          ? [{ type: "text", text: "OK" }]
          : [{ type: "tool_use", id: "abc", name: "read_file", input: { path: "Claude.md" } }],
      },
    };
  };
  await v.handleSend();
  assert.equal(calls, 2);
  assert.equal(mockReads.at(-1), "X:\\First\\Claude.md");
});
