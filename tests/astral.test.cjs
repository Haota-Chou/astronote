// Run with node --test tests/astral.test.cjs. All vault, CLI and API calls use test doubles.
const vm = require("node:vm"),
  assert = require("node:assert/strict"),
  path = require("node:path").win32;
const src = require("node:fs").readFileSync(
  require("node:path").join(__dirname, "..", "main.js"),
  "utf8",
);
const noop = () => {},
  fakeElement = () => ({ createDiv: fakeElement });
let note = "A",
  config = "",
  request,
  mockReads = [],
  mockWrites = [];
const mockFs = {
  existsSync: (p) => /^X:\\(First|Second)(\\|$)/.test(p) || p.endsWith("config.toml"),
  statSync: () => ({ isFile: () => true }),
  readFileSync: (p) => {
    if (p.endsWith("config.toml")) return config;
    mockReads.push(p);
    return "EXAMPLE";
  },
  mkdirSync: noop,
  writeFileSync: (p, content) => mockWrites.push(p),
};
const testIcons = new Map();
const mockObs = {
  addIcon: (key, markup) => testIcons.set(key, markup),
  removeIcon: key => testIcons.delete(key),
  getLanguage: () => "zh-CN",
  Plugin: class {},
  ItemView: class {},
  Modal: class { constructor(app) { this.app = app; } },
  PluginSettingTab: class {},
  Setting: class {},
  Notice: class {},
  normalizePath: (s) => s,
  requestUrl: (opts) => request(opts),
};
const mocks = {
  obsidian: mockObs,
  fs: mockFs,
  path,
  os: { tmpdir: () => "X:\\Temp", homedir: () => "X:\\FakeHome" },
  child_process: {},
  string_decoder: require("node:string_decoder"),
};
const ctx = {
  module: { exports: {} },
  require: (n) => {
    assert(n in mocks);
    return mocks[n];
  },
  activeDocument: { createElement: fakeElement },
  window: { setTimeout, clearTimeout, setInterval, clearInterval },
  process: { env: {}, platform: "win32" },
  Buffer,
  Date,
  AbortController,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  TextEncoder,
  TextDecoder,
  URL,
};
vm.createContext(ctx);
vm.runInContext(src, ctx, { timeout: 1500, filename: "main.js" });
const View = ctx.module.exports._internals.MultiAISidebarView,
  Plugin = ctx.module.exports,
  I = Plugin._internals;
function getView() {
  const plugin = new Plugin();
  plugin.settings = I.mergeSettings({
    activeVendor: "ollama",
    includeActiveNote: true,
    permissionMode: "workspace-write",
    activeWorkspace: "X:\\First",
  });
  plugin.saveData = async () => {};
  const v = new View({}, plugin);
  v.app = {
    workspace: { getActiveFile: () => ({ path: note + ".md" }) },
    vault: { adapter: { basePath: "X:\\Vault" }, cachedRead: async (f) => "FAKE NOTE " + f.path },
  };
  v.createLiveExecutionController = () => new Proxy({}, { get: () => noop });
  for (let k of [
    "renderContextRow",
    "autoResizeTextarea",
    "renderQueueTray",
    "syncHeaderSyncIndicators",
    "stopLiveSessionSync",
    "startLiveSessionSync",
    "renderMessages",
    "updateControlsDisplay",
    "updateTelemetryDisplay",
  ])
    v[k] = noop;
  v.inputEl = { value: "dummy prompt" };
  v.getActiveModelProfile = () => ({ modelId: "mock", modelLabel: "mock" });
  return v;
}
const response = (message) => ({ status: 200, json: { choices: [{ message }] } });
const simple = () => response({ content: "OK" });
const toolsCall = (op) =>
  response({
    content: "",
    tool_calls: [
      {
        id: "r1",
        type: "function",
        function: { name: op, arguments: JSON.stringify({ path: "Sample.md", content: "MOCK" }) },
      },
    ],
  });

mockFs.promises = {
  realpath: async (p) => path.resolve(p),
  mkdir: async () => {},
  readFile: async (p) => mockFs.readFileSync(p),
  writeFile: async (p) => mockFs.writeFileSync(p),
};
const { test } = require("node:test");
const wait = (t) => new Promise((r) => setTimeout(r, t));
const idle = async (v) => {
  for (let i = 0; i < 100 && v.isConvBusy(v.getCurrentConversation().id); i++) await wait(15);
  assert.equal(v.getRunningConvCount(), 0);
};
test("new installs, legacy settings, invalid permissions", () => {
  assert.equal(I.mergeSettings({}).includeActiveNote, false);
  assert.equal(I.mergeSettings(null).permissionMode, "read-only");
  assert.equal(I.mergeSettings({ permissionMode: "invalid" }).permissionMode, "read-only");
  assert.equal(I.mergeSettings({ permissionMode: "full-access" }).permissionMode, "full-access");
  assert.equal(I.mergeSettings({ includeActiveNote: true }).includeActiveNote, true);
});
test("Codex TOML comments and leading spaces", () => {
  config =
    '# dummy header\n\nmodel = "demo"\nmodel_reasoning_effort = "medium"\n[user]\nmodel = "unrelated"';
  let cfg = I.readCodexConfigDefaults();
  assert.equal(cfg.model, "demo");
  assert.equal(cfg.reasoningEffort, "medium");
});
test("queued message binds original path, note, model, endpoint, workspace", async () => {
  const v = getView(),
    id = v.getCurrentConversation().id,
    s = v.plugin.settings;
  note = "A";
  let outgoing, url;
  request = async (opts) => {
    url = opts.url;
    outgoing = JSON.parse(opts.body);
    return simple();
  };
  const initialUrl = s.vendors.ollama.baseUrl;
  v.enqueueCurrentDraft();
  note = "B";
  s.activeWorkspace = "X:\\Second";
  s.vendors.ollama.baseUrl = "http://mock-changed";
  v.getActiveModelProfile = () => ({ modelId: "wrong" });
  await v.resumeQueueForConv(id);
  const prompt = outgoing.messages[0].content;
  assert(prompt.includes("FAKE NOTE A.md"));
  assert(!prompt.includes("B.md"));
  assert(prompt.includes("X:\\First"));
  assert.equal(outgoing.model, "mock");
  assert(url.startsWith(initialUrl));
  assert(!JSON.stringify(s).includes("FAKE NOTE"));
});
test("queued note does not get sent if inclusion subsequently disabled", async () => {
  const v = getView();
  let body;
  request = async (opts) => {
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
    request = async (opts) => {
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
    request = async (opts) => {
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
  request = async (opts) => (i++ === 0 ? toolsCall("write_file") : simple());
  await v.resumeQueueForConv(v.getCurrentConversation().id);
  assert.equal(i, 2);
  assert.equal(mockWrites.length, before);
});
test("chat-only with note enabled does not attach note or workspace", async () => {
  const v = getView();
  v.plugin.settings.permissionMode = "chat-only";
  let body;
  request = async (opts) => {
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
    v.plugin.saveData = async () => {
      if (lag) await wait(lag);
    };
    request = async () => {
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
  request = async () => response({ content: "r" + ++count });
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
  v.plugin.saveData = async () => wait(35);
  v.syncBusyUiForCurrentConv = noop;
  let count = 0;
  request = async () => {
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
  request = async () => {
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
  request = async () => {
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
  p.saveData = async () => {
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
  p.saveData = async () => {
    throw Error("simulated");
  };
  await assert.rejects(p.saveSettings());
  p.saveData = async () => {};
  await p.saveSettings();
});
test("secret name is resolved on demand with no secret in settings", async () => {
  const v = getView();
  v.plugin.settings.activeVendor = "deepseek";
  v.plugin.settings.vendors.deepseek.apiKeySecret = "sample";
  v.app.secretStorage = { getSecret: (name) => (name === "sample" ? "SYNTHETIC" : null) };
  let sent;
  request = async (opts) => {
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
    request = async () => (i++ === 0 ? toolsCall("write_file") : simple());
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
  request = async () => {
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

for (const vendor of ["codex", "antigravity", "kimi", "claude"]) {
  test(vendor + " CLI: denial, scoped approval, native restricted mode", async () => {
    for (const mode of ["deny", "allow", "read-only", "chat-only"]) {
      const v = getView(),
        s = v.plugin.settings;
      s.activeVendor = vendor;
      s.vendors[vendor].mode = "cli";
      s.permissionMode = mode.endsWith("-only") ? mode : "workspace-ask";
      let asked = 0,
        calls = 0,
        argv = [];
      v.requestWriteConfirmation = async (ws, label, content, run, cli) => {
        assert(cli);
        asked++;
        return mode === "allow";
      };
      v.spawnCliCommand = async (bin, args, wd) => {
        calls++;
        argv = args;
        return { code: 0, stdout: "demo", stderr: "" };
      };
      await v.handleSend();
      assert.equal(asked, mode.endsWith("-only") ? 0 : 1);
      const reply = v.getCurrentConversation().messages.at(-1).content;
      assert.equal(calls, mode === "allow" || mode === "read-only" ? 1 : 0, mode + " " + reply);
      if (mode === "read-only") {
        assert(
          argv.includes(vendor === "codex" ? "read-only" : vendor === "kimi" ? "--plan" : "plan"),
          argv.join(","),
        );
      }
      if (mode === "allow") assert(!argv.includes("--dangerously-skip-permissions"));
    }
  });
}
const claudeSid = "a760ce56-918d-43c1-b6ae-afa2bc8b9900";
const otherSid = "f5108283-3bc2-4699-8621-01417e53b186";

function claudeView() {
  const v = getView();
  v.plugin.settings.activeVendor = "claude";
  v.plugin.settings.vendors.claude.mode = "cli";
  v.plugin.settings.permissionMode = "read-only";
  v.plugin.settings.includeActiveNote = false;
  return v;
}

function claudeFixture(t) {
  const original = { ...mockFs };
  const dir = "X:\\Isolated\\projects\\X--First";
  const file = path.join(dir, claudeSid + ".jsonl");
  ctx.process.env.CLAUDE_CONFIG_DIR = "X:\\Isolated";
  t.after(() => {
    delete ctx.process.env.CLAUDE_CONFIG_DIR;
    delete mockFs.promises;
    delete mockFs.lstatSync;
    Object.assign(mockFs, original);
  });
  const lines = [];
  const add = (role, content, extra = {}) => lines.push(JSON.stringify({
    sessionId: claudeSid, type: role, cwd: "X:\\First", message: { role, content }, ...extra
  }));
  add("user", "hidden", { isMeta: true });
  add("user", "<command-name>/clear</command-name>");
  add("user", I.maybeAppendCliQuestionProtocol("实验记录\n\n[Attached note]\nprivate"));
  add("assistant", [{ type: "thinking", thinking: "secret" }, { type: "tool_use", input: "secret" }]);
  add("user", [{ type: "tool_result", content: "secret" }, { type: "text", text: "secret" }]);
  add("user", "other project", { sessionId: otherSid });
  add("assistant", "subagent", { isSidechain: true });
  add("assistant", [{ type: "text", text: "0.5 m" }, { type: "thinking", thinking: "secret" }]);
  lines.push('{"partial":');
  const text = () => lines.join("\r\n");
  const entry = (name, folder) => ({ name, isDirectory: () => folder, isFile: () => !folder });
  mockFs.promises = {
    readdir: async p => {
      if (p === path.dirname(dir)) return [entry(path.basename(dir), true)];
      assert.equal(p, dir);
      return [entry(path.basename(file), false), entry("agent-01.jsonl", false), entry("subagents", true)];
    },
    stat: async p => { assert.equal(p, file); return { mtimeMs: 42, size: Buffer.byteLength(text()) }; },
    open: async p => {
      assert.equal(p, file);
      return { read: async (b, start, length, offset) => ({ bytesRead: Buffer.from(text()).copy(b, start, offset, offset + length) }), close: async () => {} };
    },
  };
  mockFs.statSync = mockFs.lstatSync = p => ({
    isFile: () => p === file, isDirectory: () => p === dir || p === "X:\\First",
    mtimeMs: 42, size: Buffer.byteLength(text())
  });
  mockFs.existsSync = p => p === file || original.existsSync(p);
  mockFs.readFileSync = p => { assert.equal(p, file); return text(); };
  return { add, file };
}

function claudeResponse(onLine, session_id = claudeSid) {
  const events = [
    { type: "system", subtype: "init", session_id },
    { type: "assistant", session_id, message: { role: "assistant", content: [{ type: "thinking", thinking: "secret" }] } },
    { type: "assistant", session_id, message: { role: "assistant", content: [{ type: "text", text: "Answer" }] } },
    { type: "result", session_id, result: "Answer", is_error: false }
  ].map(e => JSON.stringify(e));
  events.forEach(onLine);
  return { stdout: events.join("\n"), stderr: "", code: 0 };
}

test("Claude Code: absent projects directory is optional", async t => {
  const original = mockFs.promises;
  t.after(() => { mockFs.promises = original; });
  mockFs.promises = { readdir: async p => {
    assert.equal(p, "X:\\FakeHome\\.claude\\projects");
    throw Object.assign(new Error("No CLI"), { code: "ENOENT" });
  } };
  assert.equal((await I.scanClaudeSessions()).length, 0);
});

test("Claude Code: index, import, sync, and resume without replaying transcript text", async t => {
  const v = claudeView();
  const { file, add } = claudeFixture(t);
  const calls = [];
  v.spawnCliCommand = async (bin, args, cwd, input, onLine) => {
    calls.push({ bin, args, cwd, input });
    return claudeResponse(onLine);
  };
  await v.loadSessionList("claude");
  assert.equal(v.claudeSessions.length, 1);
  const [row] = I.searchSessions(I.sessionLibrary(v), "claude 实验", false);
  assert.equal(row.meta.filePath, file);
  assert.equal(row.title, "实验记录");
  assert.equal(I.searchSessions(I.sessionLibrary(v), "0.5", false).length, 0);
  await I.SessionLibraryModal.resumeSession(v, row);
  const c = v.getCurrentConversation();
  assert.equal(c.sourceFile, file);
  assert.equal(c.sessionId, claudeSid);
  assert.deepEqual(Array.from(c.messages, m => m.content), ["实验记录", "0.5 m"]);
  assert.equal(I.searchSessions(I.sessionLibrary(v), "0.5", false).length, 1);
  add("user", "follow-up");
  add("assistant", "second");
  await v.syncActiveConversationFromDisk();
  assert.equal(c.messages.at(-1).content, "second");
  await v.openThread("local:" + c.id);
  assert.equal(calls.length, 0);
  assert.equal(I.sessionLibrary(v).filter(x => x.sid === claudeSid).length, 1);
  v.inputEl.value = "check";
  await v.handleSend();
  assert.equal(c.messages.at(-1).content, "Answer");
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.bin, "claude");
  assert.equal(call.cwd, "X:\\First");
  assert.deepEqual(Array.from(call.args.slice(-2)), ["--resume", claudeSid]);
  assert(call.args.includes("plan"));
  assert(call.args.includes("stream-json"));
  assert.equal(I.stripCliInjectedFooter(call.input), "check");
});

test("Claude Code: late renames, bounded previews, and missing sources", async t => {
  const v = claudeView();
  const { add, file } = claudeFixture(t);
  add("assistant", [{ type: "thinking", thinking: "x".repeat(150000) }]);
  for (let n = 0; n < 35; n++) add("user", "question " + n);
  add("custom-title", "", { customTitle: "Renamed project" });
  await v.loadSessionList("claude");
  assert.equal(v.claudeSessions[0].title, "Renamed project");
  const messages = I.readClaudeSessionSnapshot(file, claudeSid).messages;
  assert.equal(messages.length, 28);
  assert.equal(messages.at(-1).content, "question 34");
  mockFs.lstatSync = () => { throw new Error("rotated"); };
  await assert.rejects(I.SessionLibraryModal.resumeSession(v, I.sessionLibrary(v)[0]));
  assert.equal(v.plugin.settings.conversationsByVendor.claude.length, 0);
});

test("Claude Code: menu confirmation can cancel or switch both project and provider mode", async t => {
  const v = claudeView(), s = v.plugin.settings;
  claudeFixture(t);
  s.vendors.claude.mode = "api";
  s.activeWorkspace = "X:\\Second";
  await v.loadSessionList("claude");
  const buttons = [];
  const el = { addClass: noop, createDiv: () => el, createEl: () => el, createSpan: noop,
    addEventListener: (_, handler) => buttons.push(handler) };
  Object.assign(mockObs.Modal.prototype, { contentEl: el, modalEl: el, open() { assert.equal(this.app, v.app); }, close() { this.onClose(); } });
  t.after(() => { for (const name of ["contentEl", "modalEl", "open", "close"]) delete mockObs.Modal.prototype[name]; });
  let pending = v.openThread("claude_hist:" + claudeSid);
  await buttons[0]();
  await pending;
  assert.equal(s.activeWorkspace, "X:\\Second");
  assert.equal(s.vendors.claude.mode, "api");
  assert.equal(s.conversationsByVendor.claude.length, 0);
  pending = v.openThread("claude_hist:" + claudeSid);
  await buttons.at(-1)();
  await pending;
  assert.equal(s.activeWorkspace, "X:\\First");
  assert.equal(s.vendors.claude.mode, "cli");
  assert.equal(v.getCurrentConversation().sessionId, claudeSid);
});

test("Claude Code: new sessions retain their ID, reject switched projects and never fall back to API", async () => {
  const v = claudeView(), s = v.plugin.settings, calls = [];
  let apiCalls = 0;
  v.runAnthropicTurn = async () => { apiCalls++; };
  v.spawnCliCommand = async (_, args, cwd, input, onLine) => {
    calls.push(args);
    return claudeResponse(onLine);
  };
  await v.handleSend();
  const c = v.getCurrentConversation();
  assert.equal(c.sessionId, claudeSid);
  assert(!calls[0].includes("--resume"));
  v.inputEl.value = "second";
  await v.handleSend();
  assert.equal(calls[1].at(-1), claudeSid);
  s.activeWorkspace = "X:\\Second";
  v.inputEl.value = "wrong directory";
  await v.handleSend();
  assert.equal(calls.length, 2);
  s.vendors.claude.mode = "api";
  v.inputEl.value = "wrong provider";
  await v.handleSend();
  assert.equal(apiCalls, 0);
  assert.equal(c.sourceCwd, "X:\\First");
});

test("Claude Code: ignore invalid paths, mismatched results and nonzero exits without retry", async t => {
  const v = claudeView();
  const { file } = claudeFixture(t);
  assert.equal(I.readClaudeSessionSnapshot(file.replace("projects", "other"), claudeSid).messages.length, 0);
  assert.equal(I.readClaudeSessionSnapshot(file, otherSid).messages.length, 0);
  const c = v.getCurrentConversation();
  c.sessionId = claudeSid;
  c.sourceCwd = "X:\\First";
  let calls = 0;
  v.spawnCliCommand = async (_, args, cwd, input, onLine) => {
    calls++;
    return calls === 1 ? claudeResponse(onLine, otherSid) : { ...claudeResponse(onLine), code: 1, stderr: "mock error" };
  };
  for (const text of ["mismatch", "error"]) {
    v.inputEl.value = text;
    await v.handleSend();
    assert(I.RUN_FAILED.test(c.messages.at(-1).content));
    assert.equal(c.sessionId, claudeSid);
  }
  c.sessionId = "--continue";
  v.inputEl.value = "invalid";
  await v.handleSend();
  assert.equal(calls, 2);
});

test("session list: async, limited concurrency, vendor isolation, cache and force refresh", async (t) => {
  const original = mockFs.promises;
  t.after(() => {
    mockFs.promises = original;
  });
  const v = getView();
  v.syncActiveConversationFromDisk = async () => {};
  let stats = 0,
    opens = 0,
    active = 0,
    peak = 0;
  const fileList = Array.from({ length: 5000 }, (_, i) => ({
    name: "file-" + i + ".jsonl",
    isDirectory: () => false,
    isFile: () => true,
  }));
  mockFs.promises = {
    readdir: async (p) => (p.endsWith("sessions") ? fileList : []),
    stat: async (p) => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;
      return { mtimeMs: ++stats };
    },
    readFile: async (p) =>
      p.endsWith("session_index.jsonl")
        ? fileList.map((f) => JSON.stringify({ id: f.name, thread_name: "Demo" })).join("\n")
        : "{}",
    open: async (p) => {
      opens++;
      return {
        read: async (b) => ({
          bytesRead: b.write(
            JSON.stringify({
              type: "session_meta",
              payload: { id: path.basename(p), cwd: "X:\\Demo" },
              timestamp: "2026-01-01",
            }),
          ),
        }),
        close: async () => {},
      };
    },
  };
  await v.refreshStateAndRender();
  await v.refreshStateAndRender();
  assert.equal(stats, 0);
  await Promise.all([v.loadSessionList("codex"), v.loadSessionList("codex")]);
  assert.equal(v.codexSessions.length, 40);
  assert.equal(stats, 5000);
  assert.equal(opens, 40);
  assert(peak <= 16);
  assert.equal(v.codexSessions[0].id, "file-4999.jsonl");
  await v.loadSessionList("codex");
  assert.equal(stats, 5000);
  await v.loadSessionList("codex", true);
  assert.equal(stats, 10000);
  await v.loadSessionList("antigravity");
  await v.loadSessionList("kimi");
  assert.equal(stats, 10000);
});

test("API approval stays per file, rejects if disabled while modal is open", async () => {
  const v = getView(),
    before = mockWrites.length;
  let count = 0;
  v.plugin.settings.permissionMode = "workspace-ask";
  const run = { context: v.captureTurnContext("ollama") };
  v.requestWriteConfirmation = async () => {
    count++;
    if (count === 2) v.plugin.settings.permissionMode = "read-only";
    return true;
  };
  const first = await v.executeWorkspaceTool("write_file", { path: "one.md", content: "1" }, run);
  const second = await v.executeWorkspaceTool("write_file", { path: "two.md", content: "2" }, run);
  assert(first.status);
  assert(second.error);
  assert.equal(count, 2);
  assert.equal(mockWrites.length, before + 1);
});
test("missing workspace does not fall back to the vault", async () => {
  const v = getView();
  v.plugin.settings.activeWorkspace = "X:\\Offline";
  let sent = 0;
  request = async () => {
    sent++;
    return simple();
  };
  await v.handleSend();
  assert.equal(sent, 0);
  assert.match(v.getCurrentConversation().messages.at(-1).content, /工作空间已不可用/);
});
test("session IDs that have not appeared yet cannot be mixed between providers", async () => {
  const v = getView();
  const id = v.getCurrentConversation().id;
  v.enqueueCurrentDraft();
  v.plugin.settings.activeVendor = "codex";
  let sent = 0;
  request = async () => {
    sent++;
    return simple();
  };
  await v.resumeQueueForConv(id);
  assert.equal(sent, 1);
  assert.equal(v.plugin.settings.conversationsByVendor.ollama[0].messages.length, 2);
  assert.equal(v.getCurrentConversation().messages.length, 0);
});
test("Codex read only sandbox is applied both on resume and new session", () => {
  const make = (sid) =>
    I.buildCodexArgs({
      permissionMode: "read-only",
      workspacePath: "X:\\First",
      sessionId: sid,
      tmpOut: "out",
      imagePaths: [],
    }).join(" ");
  assert.match(make(""), /-s read-only/);
  assert.match(make("demo"), /sandbox_mode="read-only"/);
});
test("cached write permission never authorizes a queued CLI after downgrade", async () => {
  const v = getView(),
    s = v.plugin.settings;
  s.activeVendor = "codex";
  let args,
    asked = 0;
  v.spawnCliCommand = async (bin, a) => {
    args = a;
    return { stdout: "ok", stderr: "", code: 0 };
  };
  v.requestWriteConfirmation = async () => {
    asked++;
    return true;
  };
  v.enqueueCurrentDraft();
  s.permissionMode = "read-only";
  await v.resumeQueueForConv(v.getCurrentConversation().id);
  assert.equal(asked, 0);
  assert(args.includes("read-only"));
});

// Each locale gets its own plugin module, as it would in a separate Obsidian window.
function localizedPlugin(hostLanguage) {
  const runtime = vm.createContext({
    ...ctx,
    module: { exports: {} },
    require: (name) =>
      name === "obsidian" ? { ...mockObs, getLanguage: () => hostLanguage } : mocks[name],
  });
  vm.runInContext(src, runtime, { timeout: 1500, filename: "main.js" });
  const PluginClass = runtime.module.exports;
  const plugin = new PluginClass();
  return {
    plugin,
    api: PluginClass._internals,
    local: PluginClass._internals,
  };
}

test("language follows the host, supports overrides and keeps existing preferences", async () => {
  const hosts = [
    ["zh", "zh"], ["zh-CN", "zh"], ["zh-Hans-HK", "zh"], ["zh-SG", "zh"],
    ["zh_TW", "zh-Hant"], ["zh-Hant", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-MO", "zh-Hant"],
    ["en", "en"], ["fr", "fr"], ["fr-CA", "fr"], ["KO_kr", "ko"], ["ja-JP", "ja"],
    ["de-AT", "de"], ["es-419", "es"], ["it", "en"], [undefined, "en"],
  ];
  for (const [locale, expected] of hosts) {
    const { api } = localizedPlugin(locale);
    assert.equal(api.resolveLanguage(), expected, locale);
    assert.equal(api.resolveLanguage("en"), "en");
    assert.equal(api.resolveLanguage("zh"), "zh");
    assert.equal(api.mergeSettings({ language: "invalid" }).language, "auto");
    assert.equal(api.mergeSettings({}).language, "auto");
  }
  const { plugin, api } = localizedPlugin("zh");
  const old = {
    language: "en",
    activeVendor: "ollama",
    activeWorkspace: "X:\\First",
    vendors: { ollama: { model: "user-model" } },
    permissionMode: "workspace-ask",
    conversationsByVendor: { ollama: [{ id: "z", title: "研究记录", messages: [] }] },
  };
  plugin.loadData = async () => old;
  await plugin.loadSettings();
  assert.equal(plugin.settings.language, "en");
  assert.equal(plugin.settings.activeWorkspace, old.activeWorkspace);
  assert.equal(plugin.settings.vendors.ollama.model, "user-model");
  assert.equal(plugin.settings.permissionMode, "workspace-ask");
  assert.equal(plugin.settings.conversationsByVendor.ollama[0].title, "研究记录");
  assert.equal(api.VENDORS.find((v) => v.id === "doubao").shortLabel, "Doubao");
  assert.equal(api.MODEL_PRESETS.ollama[0].label, "Qwen3 32B (local)");
  plugin.loadData = async () => ({ language: "zh" });
  await plugin.loadSettings();
  assert.equal(api.VENDORS.find((v) => v.id === "doubao").shortLabel, "豆包");
});

test("switching languages preserves saved titles and recognizes both kinds of placeholders", () => {
  const { local, api } = localizedPlugin("en");
  const saved = { title: "新对话 7", messages: [] };
  assert.equal(local.conversationTitle(saved), "New chat 7");
  assert.equal(saved.title, "新对话 7");
  assert.equal(local.conversationTitle({ title: "新对话技巧", messages: [] }), "新对话技巧");
  assert.equal(local.conversationTitle({ ...saved, messages: [{}] }), "新对话 7");
  assert.equal(localizedPlugin("zh").local.conversationTitle({ title: "New chat 2" }), "新对话 2");
  const chats = api.deduplicateLocalConversations([
    { ...saved, id: "a" },
    { title: "New chat", id: "b", messages: [] },
    { title: "New chat design", id: "c", messages: [] },
  ]);
  assert.equal(chats.length, 2);
  assert.equal(chats[1].title, "New chat design");
});

test("both CLI footers round-trip and user strings are never interpolated twice", () => {
  const english = localizedPlugin("en").local;
  const chinese = localizedPlugin("zh").local;
  const prompt = "First {0} $& {1} 研究引用";
  for (const [sender, reader] of [[english, chinese], [chinese, english]]) {
    const withFooter = sender.maybeAppendCliQuestionProtocol(prompt);
    assert.match(withFooter, /mais-question/);
    assert.equal(reader.maybeAppendCliQuestionProtocol(withFooter), withFooter);
    assert.equal(reader.stripCliInjectedFooter(withFooter), prompt);
    assert.equal(reader.cleanSessionTitle(withFooter), prompt);
  }
  assert(english.RUN_FAILED.test("**执行失败**：x"));
  assert(chinese.RUN_FAILED.test("**Run failed**: x"));
  assert(english.AGY_ERROR.test("Antigravity 执行状态: ERROR"));
  assert(chinese.AGY_ERROR.test("Antigravity status: ERROR"));
});

test("localized catalogs keep model origins and tool permissions independent of labels", () => {
  for (const language of ["en", "zh"]) {
    const { api, local } = localizedPlugin(language);
    const catalog = api.getVendorCatalog("ollama", [], ["private-test"], ["synced-test"]);
    assert.equal(catalog.find((m) => m.value === "private-test").isCustom, true);
    assert.equal(catalog.find((m) => m.value === "synced-test").isSynced, true);
    const mode = api.PERMISSION_MODES.find((p) => p.value === "workspace-ask");
    const cli = local.permissionForUi(mode, "codex", {});
    assert.equal(cli.shortLabel, language === "en" ? "Ask per turn" : "本轮确认");
    assert.equal(mode.shortLabel, language === "en" ? "Ask to write" : "写前确认");
    assert.equal(api.getToolsForPermissionMode("chat-only").length, 0);
    const tools = api.getAgentToolsForPermissionMode("read-only");
    assert(!tools.some((t) => t.function.name === "write_file"));
    assert(tools.some((t) => t.function.name === "ask_user_question"));
    assert.equal(/[\u4e00-\u9fff]/.test(JSON.stringify(tools)), language === "zh");
  }
});

test("English workspace errors stop the turn before any request", async () => {
  const { plugin, local, api } = localizedPlugin("en");
  plugin.settings = api.mergeSettings({ activeVendor: "ollama", activeWorkspace: "X:\\Offline" });
  const view = new local.MultiAISidebarView({}, plugin);
  view.app = { vault: { adapter: { basePath: "X:\\Vault" } } };
  await assert.rejects(
    view.prepareTurn("ollama", { workspacePath: "X:\\Offline", useObsidianVault: false }, {}, ""),
    /workspace selected when sending is unavailable/,
  );
});

const languageSamples = {
  en: ["New chat", "Ask per turn", "Ask to write", "Interface language"],
  zh: ["新对话", "本轮确认", "写前确认", "界面语言"],
  "zh-Hant": ["新對話", "每輪確認", "寫前確認", "介面語言"],
  ja: ["新しいチャット", "ターンごとに確認", "書き込み確認", "表示言語"],
  ko: ["새 채팅", "매 턴 확인", "쓰기 확인", "인터페이스 언어"],
  es: ["Nuevo chat", "Por turno", "Confirmar escritura", "Idioma de la interfaz"],
  fr: ["Nouvelle discussion", "Par tour", "Confirmer l’écriture", "Langue de l’interface"],
  de: ["Neuer Chat", "Pro Runde", "Schreiben bestätigen", "Sprache der Oberfläche"],
};

test("all languages can override the host without changing workspace permissions", async () => {
  const { api, local, plugin } = localizedPlugin("fr-CA");
  assert.deepEqual(Object.keys(api.UI_LANGUAGES), Object.keys(languageSamples));
  for (const [language, [title, turn, write, setting]] of Object.entries(languageSamples)) {
    plugin.loadData = async () => ({ language, permissionMode: "workspace-ask" });
    await plugin.loadSettings();
    assert.equal(plugin.settings.language, language);
    assert.equal(api.resolveLanguage(language), language);
    assert.equal(local.tr("Interface language", "界面语言"), setting);
    assert.equal(local.conversationTitle({}), title);
    const mode = api.PERMISSION_MODES.find((p) => p.value === plugin.settings.permissionMode);
    assert.equal(local.permissionForUi(mode, "codex", {}).shortLabel, turn);
    assert.equal(local.permissionForUi(mode, "ollama", {}).shortLabel, write);
    assert.equal(api.getToolsForPermissionMode("chat-only").length, 0);
    const readOnly = api.getAgentToolsForPermissionMode("read-only");
    assert(!readOnly.some((t) => t.function.name === "write_file"));
    assert(readOnly.some((t) => t.function.name === "ask_user_question"));
  }
  plugin.loadData = async () => ({ language: "auto" });
  await plugin.loadSettings();
  assert.equal(local.conversationTitle({}), languageSamples.fr[0]);
});

test("all literal tr calls have complete translations with the same numbered slots", () => {
  const { local } = localizedPlugin("en");
  const slots = (s) => (s.match(/\{\d+\}/g) || []).sort();
  const literal = /(?<!\w)tr\(\s*("(?:[^"\\]|\\.)*"),\s*("(?:[^"\\]|\\.)*")/g;
  const pairs = [...src.matchAll(literal)].map(([, en, zh]) => [JSON.parse(en), JSON.parse(zh)]);
  assert(pairs.length > 600);
  for (const [lang, table] of Object.entries(local.TRANSLATIONS)) {
    const source = new Set();
    for (const [en, zh] of pairs) {
      const key = lang === "zh-Hant" ? zh : en;
      source.add(key);
      assert(Object.hasOwn(table, key) && table[key].trim(), lang + " missing " + key);
      assert.deepEqual(slots(table[key]), slots(en), lang + " slots for " + en);
    }
    assert.deepEqual(Object.keys(table).sort(), [...source].sort(), lang + " unused entries");
  }
});

test("generated titles, failure markers and CLI guidance survive every language switch", () => {
  const locales = Object.keys(languageSamples).map((code) => localizedPlugin(code).local);
  for (const sender of locales) {
    const title = sender.tr("New chat {0}", "新对话 {0}", 27);
    const error = sender.tr("**Run failed**: {0}", "**执行失败**：{0}", "Test");
    const status = sender.tr("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}", "ERROR", "", "");
    const untitled = sender.tr("Untitled session ({0})", "未命名会话 ({0})", "04/01");
    const prompt = "Quoted $& {0} {1} 原文";
    const wire = sender.maybeAppendCliQuestionProtocol(prompt);
    assert.match(wire, /mais-question/);
    for (const reader of locales) {
      assert.equal(reader.conversationTitle({ title, messages: [] }), reader.conversationTitle({}) + " 27");
      assert.equal(reader.conversationTitle({ title, messages: [{}] }), title);
      assert(reader.RUN_FAILED.test(error));
      assert(reader.AGY_ERROR.test(status));
      assert(reader.UNTITLED_SESSION.test(untitled));
      assert.equal(reader.stripCliInjectedFooter(wire), prompt);
      assert.equal(reader.maybeAppendCliQuestionProtocol(wire), wire);
    }
  }
});

// 3.4 review and provenance regression cases. All paths are fictitious.
test("line review keeps Unicode, original line numbers, trailing newline and separate hunks", () => {
  const a = "one\n测量\nsame\nold\n", b = "one\n🙂\nsame\nnew";
  const rows = I.lineChanges(a, b);
  assert.equal(rows.filter(r => r.oldLine).map(r => r.text).join("\n"), a);
  assert.equal(rows.filter(r => r.newLine).map(r => r.text).join("\n"), b);
  assert.equal(rows.find(r => r.text === "测量").oldLine, 2);
  assert.equal(rows.find(r => r.text === "测量").newLine, null);
  assert.equal(rows.find(r => r.text === "same").op, " ");
  assert.equal(I.lineChanges("", "").length, 0);
  assert.equal(I.lineChanges("a\nb\nc\nd\ne\nf", "a\nb\nc\nd\ne\nX")[0].oldLine, 3);
});

test("large rewrites retain the last line even when the LCS matrix is skipped", () => {
  const content = prefix => Array.from({ length: 2500 }, (_, i) => prefix + i).join("\n");
  const rows = I.lineChanges(content("old"), content("new"));
  assert.equal(rows.length, 5000);
  assert.equal(rows.at(-1).text, "new2499");
  assert.equal(rows.at(-1).newLine, 2500);
});

test("insert keeps a selection by default, can replace, and never re-targets a stale edit", () => {
  let value = "abc DEF tail", calls = 0;
  const editor = {
    getValue: () => value, getCursor: where => where === "from" ? 4 : 7,
    posToOffset: p => p, offsetToPos: p => p,
    replaceRange: (s, a, b) => { value = value.slice(0, a) + s + value.slice(b); calls++; },
  };
  const keep = I.editorPlan(editor, "after", "reply"), replace = I.editorPlan(editor, "replace", "reply");
  assert.equal(keep.after, "abc DEF\n\nreply tail");
  assert.equal(replace.after, "abc reply tail");
  I.applyEditorPlan(editor, replace);
  assert.equal(value, replace.after);
  assert.throws(() => I.applyEditorPlan(editor, keep));
  assert.equal(calls, 1);
});

test("multiline sources match LF, CRLF and mixed text without shifting the selection", () => {
  for (const nl of ["\n", "\r\n"]) {
    const part = "目标 🧭" + nl + "第二行\nend";
    const text = "first\r\n介绍：" + part + "\r\ntrailing";
    for (const excerpt of ["目标 🧭\n第二行\nend", "目标 🧭\r\n第二行\r\nend"]) {
      const hit = I.locateExcerpt(text, { excerpt });
      assert.deepEqual({ ...hit }, { line: 1, ch: 3, length: part.length });
      const start = text.indexOf("目标");
      assert.equal(text.slice(start, start + hit.length), part);
    }
  }
  const repeated = "a\nb\nxxa\r\nb";
  assert.equal(I.locateExcerpt(repeated, { excerpt: "a\nb" }), null);
  const hit = I.locateExcerpt(repeated, { excerpt: "a\nb", line: 3, ch: 2 });
  assert.deepEqual({ ...hit }, { line: 2, ch: 2, length: 4 });
});

test("external preview highlights the entire CRLF source, including its original line breaks", async t => {
  const v = getView();
  const element = { append() {}, createEl(tag, opts) {
    if (tag === "mark") highlight = opts.text;
    return element;
  } };
  let highlight;
  const proto = mockObs.Modal.prototype;
  const oldRead = mockFs.promises.readFile;
  t.after(() => {
    mockFs.promises.readFile = oldRead;
    delete proto.open;
    delete proto.contentEl;
  });
  proto.contentEl = element;
  proto.open = noop;
  mockFs.promises.readFile = async () => "before\r\n\r\nsource: first\r\nnext\r\nafter";
  await I.revealSource(v, { external: v.getActiveWorkspacePath(), path: "sample.md",
    line: 3, excerpt: "first\r\nnext" });
  assert.equal(highlight, "first\r\nnext");
});

function reviewVault() {
  const v = getView(), file = { path: "sample.md", extension: "md" };
  const storage = new Map([[file.path, { file, text: "original" }]]);
  v.plugin.app = v.app;
  v.plugin.settings.activeWorkspace = "";
  v.plugin.settings.permissionMode = "workspace-ask";
  Object.assign(v.app.vault, {
    getName: () => "Test",
    configDir: ".custom-settings",
    getAbstractFileByPath: p => storage.get(p)?.file || null,
    read: async f => storage.get(f.path).text,
    cachedRead: async f => storage.get(f.path).text,
    create: async (p, text) => {
      assert(!storage.has(p));
      const file = { path: p };
      storage.set(p, { file, text });
      return file;
    },
    process: async (f, fn) => {
      const entry = storage.get(f.path);
      entry.text = fn(entry.text);
    },
    trash: async f => storage.delete(f.path),
    getRoot: () => ({ children: [file] }),
  });
  v.plugin.settings.includeActiveNote = false;
  const run = { context: v.captureTurnContext("ollama") };
  const write = (content, path = file.path) => v.executeWorkspaceTool("write_file", { path, content }, run);
  return { v, run, write, storage, entry: storage.get(file.path) };
}

function approveUndo(t, answer) {
  const proto = I.WriteApprovalModal.prototype, old = proto.open;
  t.after(() => { if (old) proto.open = old; else delete proto.open; });
  proto.open = function () { assert(this.opts.undo); this.opts.onResolve(answer); };
}

test("vault preview receives both complete snapshots and denial leaves no undo entry", async () => {
  const { v, entry, write } = reviewVault();
  const content = "A".repeat(9000) + "END";
  let called = false;
  v.requestWriteConfirmation = async (ws, path, next, run, cli, previous) => {
    called = true;
    assert.equal(previous, "original");
    assert.equal(next, content);
    assert.equal(cli, false);
    return false;
  };
  assert((await write(content)).error);
  assert(called);
  assert.equal(entry.text, "original");
  assert(!v.plugin.recentEdits?.length);
});

test("a file edited while waiting for approval wins, including when another file is created", async () => {
  const { v, entry, storage, write } = reviewVault();
  v.requestWriteConfirmation = async () => { entry.text = "manual"; return true; };
  assert((await write("stale")).error);
  assert.equal(entry.text, "manual");
  v.requestWriteConfirmation = async () => { await v.app.vault.create("new.md", "manual"); return true; };
  assert((await write("stale", "new.md")).error);
  assert.equal(storage.get("new.md").text, "manual");
});

test("confirmed undo is conditional and snapshots stay out of saved settings", async t => {
  const { v, entry, write } = reviewVault();
  approveUndo(t, true);
  v.requestWriteConfirmation = async () => true;
  assert.equal((await write("changed")).status, "updated");
  assert(!JSON.stringify(v.plugin.settings).includes("original"));
  entry.text = "subsequent";
  await assert.rejects(I.undoAstralEdit(v.plugin));
  assert.equal(entry.text, "subsequent");
  entry.text = "changed";
  await I.undoAstralEdit(v.plugin);
  assert.equal(entry.text, "original");
  assert.equal(v.plugin.recentEdits.length, 0);
});

test("undo trashes only the same, unchanged new file", async t => {
  const { v, storage, write } = reviewVault();
  approveUndo(t, true);
  v.requestWriteConfirmation = async () => true;
  assert.equal((await write("test", "new.md")).status, "created");
  const created = storage.get("new.md");
  created.text += "!";
  await assert.rejects(I.undoAstralEdit(v.plugin));
  assert.equal(storage.get("new.md").text, "test!");
  created.text = "test";
  await I.undoAstralEdit(v.plugin);
  assert(!storage.has("new.md"));
});

test("scoped Markdown search skips protected directories and stops after 20 hits", async () => {
  const { v, run } = reviewVault();
  const folder = { path: "Research", children: [
    { name: ".custom-settings", get children() { throw Error("protected folder"); } },
    { name: ".obsidian", get children() { throw Error("protected folder"); } },
    { name: ".git", get children() { throw Error("protected folder"); } },
    { name: "image.png", extension: "png" },
    { name: "Notes", children: Array.from({ length: 24 }, (_, n) => ({
      name: n + ".md", extension: "md", path: "Research/Notes/" + n + ".md"
    })) },
  ] };
  let reads = 0;
  v.app.vault.getRoot = () => { throw Error("unrelated folder"); };
  v.app.vault.getAbstractFileByPath = p => p === folder.path ? folder : null;
  v.app.vault.cachedRead = async f => { assert.match(f.path, /^Research\/Notes\//); reads++; return "needle"; };
  const search = folder => v.executeWorkspaceTool("search_files", { folder, query: "needle" }, run);
  for (const invalid of ["../Research", ".git", "bad", ".custom-settings", "X:\\First"]) {
    assert((await search(invalid)).error);
  }
  assert.equal(reads, 0);
  const result = await search("Research");
  assert.equal(result.matches.length, 20);
  assert.equal(reads, 20);
  assert.equal(result.matches[0].path, "Research/Notes/0.md");
});

test("search discards an in-flight result when permission is revoked", async () => {
  const { v, run } = reviewVault();
  v.app.vault.cachedRead = async () => { v.plugin.settings.permissionMode = "chat-only"; return "needle"; };
  const result = await v.executeWorkspaceTool("search_files", { query: "needle" }, run);
  assert(result.error);
  assert(!result.matches && !run.sources?.length);
});

test("copy only reports success after the clipboard write has completed", async t => {
  let calls = 0;
  t.after(() => { delete ctx.navigator; });
  assert.equal(await I.copyReply("not available"), false);
  ctx.navigator = { clipboard: {
    writeText: async text => { calls++; assert.equal(text, "reply"); }
  } };
  assert.equal(calls, 0);
  assert.equal(await I.copyReply("reply"), true);
  assert.equal(calls, 1);
  ctx.navigator.clipboard.writeText = async () => { throw Error("denied"); };
  assert.equal(await I.copyReply("denied"), false);
});

test("native CLI arguments stay literal and batch wrappers reject shell syntax", () => {
  const args = ["one & two", "multi\nline", 'model="alpha"'];
  const native = I.cliLaunch("X:\\Tools\\kimi.exe", args, {});
  assert.equal(native.args, args);
  assert.equal(native.windowsVerbatimArguments, undefined);
  for (const value of [...args, "%PATH%", "!x!", "a|b", "<file", "a^b", "x\ry"]) {
    assert.throws(() => I.cliLaunch("X:\\Tools\\cli.CMD", [value], {}));
  }
  assert.throws(() => I.cliLaunch("tools&more.bat", [], {}));
  const plan = I.cliLaunch("X:\\Tools folder\\cli.bat", ["two words"], { SystemRoot: "C:\\Windows" });
  assert.equal(plan.bin, "C:\\Windows\\System32\\cmd.exe");
  assert.deepEqual([...plan.args], ["/d", "/v:off", "/s", "/c", '""X:\\Tools folder\\cli.bat" "two words""']);
});

test("the npm Codex shim uses a resolved Node executable for quoted CLI options", () => {
  const args = ['sandbox_mode="read-only"', "-"];
  const plan = I.cliLaunch("X:\\First\\npm\\codex.cmd", args, { APPDATA: "X:\\First" });
  assert.equal(plan.bin, "X:\\First\\npm\\node.exe");
  assert.equal(plan.args[0], "X:\\First\\npm\\node_modules\\@openai\\codex\\bin\\codex.js");
  assert.deepEqual([...plan.args.slice(1)], args);
});

test("3.5.2 keeps the CSS compatibility fixes and copies the source without transformations", () => {
  const read = file => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", file), "utf8");
  assert.equal(read("src/astronote.js"), src);
  const css = read("styles.css");
  assert.equal(read("src/astronote.css"), css);
  assert.doesNotMatch(css, /:has\(|!important|mjx-container|(?:-webkit-)?mask(?:-image|-composite)?\s*:/);
  assert.match(css, /\.modal\.mais-review-dialog/);
  assert.match(css, /stroke-dashoffset/);
});

test("read and search keep only real matches with page or line information", async () => {
  const { v, run, entry } = reviewVault();
  entry.text = "intro\nsecond\nNeedle in text";
  assert((await v.executeWorkspaceTool("read_file", { path: "missing.md" }, run)).error);
  assert(!run.sources?.length);
  await v.executeWorkspaceTool("read_file", { path: "sample.md" }, run);
  await v.executeWorkspaceTool("search_files", { query: "needle" }, run);
  assert.equal(run.sources.length, 2);
  assert.equal(run.sources[0].path, "sample.md");
  assert.equal(run.sources[1].line, 3);
  assert(run.sources[1].search);
  assert.equal(I.locateExcerpt("moved\n" + entry.text, run.sources[1]).line, 3);
  assert.equal(I.locateExcerpt("changed", run.sources[1]), null);
  assert.equal(I.locateExcerpt("x\nx", { excerpt: "x" }), null);
  assert.equal(I.locateExcerpt("x\nx", { excerpt: "x", line: 2 }).line, 1);
});

test("configuration folders, traversal, absolute paths and linked targets stay outside file tools", async t => {
  for (const p of [".CUSTOM-settings/data.json", "notes/.git/config", ".obsidian/a", "../outside", "/absolute", "D:\\file"]) {
    assert(!I.resolvePathInsideRoot("X:\\First", p, ".custom-settings").ok);
  }
  const realpath = mockFs.promises.realpath;
  t.after(() => { mockFs.promises.realpath = realpath; });
  mockFs.promises.realpath = async p => p.endsWith(".md") ? "X:\\Second\\outside.md" : p;
  const v = getView(), run = { context: v.captureTurnContext("ollama") };
  const previous = mockWrites.length;
  assert((await v.executeWorkspaceTool("write_file", { path: "file.md", content: "test" }, run)).error);
  assert.equal(mockWrites.length, previous);
});

test("queued turn cites its own note and successful read, never model-invented paths", async () => {
  const v = getView(), id = v.getCurrentConversation().id;
  let i = 0;
  request = async () => i++ ? response({ content: "look at [[Invented.md]]" }) : toolsCall("read_file");
  note = "Attached";
  v.enqueueCurrentDraft();
  note = "Other";
  await v.resumeQueueForConv(id);
  const sources = v.getCurrentConversation().messages.at(-1).sources;
  assert.deepEqual(Array.from(sources, s => s.path), ["Attached.md", "Sample.md"]);
  assert.equal(sources[1].external, "X:\\First");
  assert.equal(v.getCurrentConversation().sourceCwd, "X:\\First");
});

test("chat-only mode keeps explicitly quoted PDFs, omits automatic context and private metadata", async () => {
  const v = getView();
  v.inputEl.focus = noop;
  v.plugin.settings.permissionMode = "chat-only";
  const source = { path: "Papers/A.pdf", page: 7, box: [100, 500, 2500, 5000] };
  v.addQuoteAttachment({ text: "excerpt", sourcePath: source.path, source });
  let payload;
  request = async opts => { payload = opts.body; return simple(); };
  await v.handleSend();
  assert(payload.includes("p. 7"));
  assert(!payload.includes("FAKE NOTE"));
  const sources = v.getCurrentConversation().messages.at(-1).sources;
  assert.equal(sources.length, 1);
  assert.equal(sources[0].page, 7);
  assert(!payload.includes("2500,5000"));
});

test("PDF region coordinates scale with the page and reopen the correct page", async () => {
  const file = { path: "Papers/p.pdf", extension: "pdf" };
  const page = {
    closest: () => null,
    getAttribute: () => "4",
    getBoundingClientRect: () => ({ left: 10, top: 100, width: 200, height: 500 }),
  };
  const node = { closest: () => page };
  let opened;
  const app = {
    workspace: {
      iterateAllLeaves: fn => fn({ view: { file, containerEl: { contains: n => n === node } } }),
      openLinkText: async link => { opened = link; },
      getLeavesOfType: () => [],
    },
    vault: { getAbstractFileByPath: () => file },
  };
  const source = I.regionSource(app, node, { left: 30, top: 150, right: 110, bottom: 350 });
  assert.deepEqual(Array.from(source.box), [1000, 1000, 5000, 5000]);
  await I.revealSource({ app }, source);
  assert.equal(opened, "Papers/p.pdf#page=4");
  assert(I.markdownSource(source).includes("(10%, 10%)"));
});

test("repeated responses retain separate evidence when CLI history is refreshed", () => {
  const v = getView(), conv = v.getCurrentConversation();
  conv.messages = ["one.md", "two.md"].map(path => ({ role: "assistant", content: "OK", sources: [{ path }] }));
  const fresh = Array.from({ length: 3 }, () => ({ role: "assistant", content: "OK" }));
  v.reconcileMessagesFromSnapshot(conv, fresh);
  assert.equal(conv.messages[0].sources[0].path, "one.md");
  assert.equal(conv.messages[1].sources[0].path, "two.md");
  assert(!conv.messages[2].sources);
});

test("cross-project library deduplicates by vendor and session ID and indexes local messages", async () => {
  const v = getView(), s = v.plugin.settings;
  const meta = { id: "sid", cwd: "X:\\Project", title: "older", filePath: "X:\\First\\log" };
  v.kimiSessions = [meta];
  v.codexSessions = [{ ...meta, title: "other provider" }];
  s.conversationsByVendor.kimi = [{ id: "one", sessionId: "sid", title: "Research", messages: [{ role: "user", content: "Searchable content" }] }];
  const rows = I.sessionLibrary(v);
  assert.equal(rows.filter(r => r.sid === "sid").length, 2);
  const matches = I.searchSessions(rows, "project SEARCHABLE", false);
  assert.equal(matches.length, 1);
  await I.toggleFavorite(v.plugin, matches[0]);
  assert(!JSON.stringify(s.favoriteSessions).includes("Searchable content"));
  v.plugin.settings = I.mergeSettings(JSON.parse(JSON.stringify(s)));
  v.kimiSessions = [];
  const saved = I.searchSessions(I.sessionLibrary(v), "", true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].vendor, "kimi");
  await I.toggleFavorite(v.plugin, saved[0]);
  assert(!I.searchSessions(I.sessionLibrary(v), "", true).length);
});

test("export builds an outline with linked sources and excludes failures and hidden fields", () => {
  const source = { path: "A.md", line: 2, excerpt: "Key sentence" };
  const messages = [
    { role: "user", content: "Question one", attachments: [{ kind: "quote", source }, { kind: "image", dataUrl: "PRIVATE" }] },
    { role: "assistant", content: "Answer one", sources: [source], reasoning: "PRIVATE", toolTrace: ["PRIVATE"] },
    { role: "user", content: "Question two" },
    { role: "assistant", content: "Answer two", sources: [{ path: "b.txt", external: "X:\\PRIVATE" }] },
    { role: "user", content: "Question three" },
    { role: "assistant", content: "**Run failed**: PRIVATE" },
  ];
  const turns = I.researchTurns({ messages });
  assert.equal(turns.length, 2);
  assert.equal(turns[0].sources.length, 1);
  const text = I.researchMarkdown("Summary", turns);
  assert(text.includes("[[A.md|A.md · L2]]"));
  assert(text.includes("[[#2. Question two]]"));
  assert(text.includes("Answer two"));
  assert(!text.includes("PRIVATE"));
  assert(!text.includes("[[b.txt"));
  assert(!/[\\/]/.test(I.safeNoteTitle("../../bad:name/hello.md")));
  assert.equal(I.safeNoteTitle("CON.md"), "Astronote");
});

test("settings cover all providers using the same searchable rows and legacy fallback", () => {
  const { plugin, local } = localizedPlugin("en");
  plugin.settings = I.mergeSettings({});
  const tab = new local.MultiAISettingTab({}, plugin);
  const groups = tab.getSettingDefinitions();
  assert.equal(groups.length, 13);
  assert.equal(groups.flatMap(g => g.items).length, 41);
  assert(groups.every(g => g.heading && g.items.every(i => i.name && typeof i.render === "function")));
});

test("sponsorship stays hidden without a valid, publisher-supplied HTTPS link", () => {
  const { plugin, local } = localizedPlugin("en");
  plugin.settings = local.mergeSettings({});
  plugin.settings.fundingUrl = "https://example.org/ignored";
  const tab = new local.MultiAISettingTab({}, plugin);
  for (const fundingUrl of [undefined, null, "", {}, "not a URL", "javascript:void(0)",
    "http://example.org/unsafe", "https://name:password@example.org"]) {
    plugin.manifest = { fundingUrl };
    assert.equal(tab.getSettingDefinitions().length, 13);
  }
});

test("one optional sponsor link renders in every language without changing the vault settings", () => {
  const fundingUrl = "https://example.org/support";
  for (const code of Object.keys(languageSamples)) {
    const { plugin, local } = localizedPlugin(code);
    plugin.manifest = { fundingUrl };
    plugin.settings = local.mergeSettings({});
    const before = JSON.stringify(plugin.settings);
    const tab = new local.MultiAISettingTab({}, plugin);
    const groups = tab.getSettingDefinitions();
    assert.equal(groups.length, 14);
    const group = groups.at(-1);
    assert.equal(group.items.length, 1);
    const item = group.items[0];
    assert.match(item.name, /Astronote/);
    const links = [];
    item.render({
      setDesc: text => assert.match(text, /Astronote/),
      controlEl: { createEl: (tag, opts) => links.push([tag, opts]) }
    });
    assert.equal(links.length, 1);
    const [[tag, link]] = links;
    assert.equal(tag, "a");
    assert.equal(link.text, "example.org");
    assert.equal(link.attr.href, fundingUrl);
    assert.equal(link.attr.target, "_blank");
    assert.equal(link.attr.rel, "noopener noreferrer");
    assert.equal(JSON.stringify(plugin.settings), before);
  }
});

test("the shipped sponsor link points to the public creator profile", () => {
  const { plugin, local } = localizedPlugin("zh");
  plugin.manifest = require("../manifest.json");
  plugin.settings = local.mergeSettings({});
  const tab = new local.MultiAISettingTab({}, plugin);
  const row = tab.getSettingDefinitions().at(-1).items[0];
  assert.equal(row.name, "赞助 Astronote");
  const hrefs = [];
  row.render({ setDesc: noop, controlEl: { createEl: (tag, opts) => hrefs.push(opts.attr.href) } });
  assert.deepEqual(hrefs, ["https://ifdian.net/a/apocalypse303"]);
});

// The command palette and the Hotkeys screen use the same plugin registrations.
async function commandFixture(t) {
  const v = getView(), plugin = v.plugin;
  const commands = new Map(), icons = testIcons, cleanup = [];
  t.after(() => icons.clear());
  let ribbon, focused = 0;
  const leaf = { view: v };
  Object.assign(v.app.workspace, {
    getLeavesOfType: () => [leaf], revealLeaf: async () => {}, on: noop,
    onLayoutReady: callback => callback(),
    getActiveViewOfType: () => ({ editor: {}, file: { extension: "md" } })
  });
  v.closePopover = noop;
  v.inputEl.focus = () => focused++;
  Object.assign(plugin, {
    app: v.app, loadSettings: async () => {}, addSettingTab: noop,
    registerView: noop, register: cb => cleanup.push(cb), registerEvent: noop,
    setupSelectionToolbar: noop, setupTranslatorOverlapGuard: noop,
    addRibbonIcon: id => { ribbon = id; },
    addCommand: cmd => {
      assert(!commands.has(cmd.id));
      assert(!Object.hasOwn(cmd, "hotkeys"));
      commands.set(cmd.id, cmd);
    }
  });
  await plugin.onload();
  return { v, plugin, ribbon, icons, cleanup, commands, focus: () => focused,
    run: id => commands.get(id).callback() };
}

test("ten unbound commands and one shared, disposable Astronote icon", async t => {
  const { commands, icons, cleanup, ribbon, v } = await commandFixture(t);
  assert.equal(commands.size, 10);
  for (const id of ["session-library", "save-research-note", "open-multi-ai-sidebar",
    "quote-selection-to-ai", "box-select-region-to-ai", "undo-astral-change"]) assert(commands.has(id));
  const manifest = require("../manifest.json");
  assert.equal(manifest.id, "multi-ai-sidebar");
  assert.equal(manifest.name, "Astronote");
  assert.equal(v.getDisplayText(), manifest.name);
  assert.equal(ribbon, "multi-ai-sidebar-orbit");
  for (const id of ["open-multi-ai-sidebar", "quote-selection-to-ai", "undo-astral-change"]) {
    assert.ok(commands.get(id).name.includes(manifest.name), id);
  }
  assert.equal(v.getIcon(), ribbon);
  assert.equal(icons.size, 1);
  assert.match(icons.get(ribbon), /currentColor/);
  cleanup.forEach(fn => fn());
  assert.equal(icons.size, 0);
});

test("focus keeps the current draft and new chat preserves the previous session", async t => {
  const { v, run, focus } = await commandFixture(t);
  const initial = v.getCurrentConversation();
  initial.messages.push({role: "user", content: "previous"});
  await run("focus-composer");
  assert.equal(v.getCurrentConversation(), initial);
  assert.equal(v.inputEl.value, "dummy prompt");
  assert.equal(focus(), 1);
  await run("new-chat");
  assert.notEqual(v.getCurrentConversation().id, initial.id);
  assert.equal(v.getCurrentConversation().messages.length, 0);
  assert.equal(initial.messages[0].content, "previous");
  assert.equal(focus(), 2);
});

test("latest reply opens only the review modal and ignores empty, pending and failed replies", async t => {
  const { v, run, plugin } = await commandFixture(t);
  const conv = v.getCurrentConversation();
  const seen = [];
  mockObs.Modal.prototype.open = function () { seen.push(this.content); };
  t.after(() => { delete mockObs.Modal.prototype.open; });
  run("preview-latest-reply");
  conv.messages.push({role:"assistant", content:"old"}, {role:"user",content:"pending"});
  run("preview-latest-reply");
  conv.messages.push({role:"assistant",content:"**Run failed**: unavailable"});
  run("preview-latest-reply");
  conv.messages.push({role:"assistant",content:"latest",reasoning:"hidden"});
  v.activeRunsByConv.set(conv.id, {});
  run("preview-latest-reply");
  v.activeRunsByConv.delete(conv.id);
  run("preview-latest-reply");
  v.app.workspace.getActiveViewOfType = () => ({file:{extension:"pdf"}});
  run("preview-latest-reply");
  assert.deepEqual(seen, ["latest"]);
  assert(!plugin.recentEdits?.length);
});

test("stop interrupts only the active chat, even with two simultaneous generations", async t => {
  const { v, run } = await commandFixture(t);
  const id = v.getCurrentConversation().id;
  v.syncBusyUiForCurrentConv = noop;
  v.renderQueueTray = noop;
  const current = new AbortController(), other = new AbortController();
  v.activeRunsByConv.set("background", {abortController: other});
  run("stop-current-generation");
  assert.equal(other.signal.aborted, false);
  v.activeRunsByConv.set(id,{abortController:current});
  run("stop-current-generation");
  assert.equal(current.signal.aborted,true);
  assert.equal(other.signal.aborted,false);
  assert(v.activeRunsByConv.has("background"));
  assert(!v.activeRunsByConv.has(id));
});
