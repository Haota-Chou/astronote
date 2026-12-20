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
const mockObs = {
  getLanguage: () => "zh-CN",
  Plugin: class {},
  ItemView: class {},
  Modal: class {},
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
  document: { createElement: fakeElement },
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
};
vm.createContext(ctx);
vm.runInContext(src, ctx, { timeout: 1500, filename: "main.js" });
const View = vm.runInContext("MultiAISidebarView", ctx),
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
    local: vm.runInContext(
      "({ tr, TRANSLATIONS, conversationTitle, maybeAppendCliQuestionProtocol, stripCliInjectedFooter, cleanSessionTitle, permissionForUi, RUN_FAILED, AGY_ERROR, UNTITLED_SESSION, MultiAISidebarView, MultiAISettingTab })",
      runtime,
    ),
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
