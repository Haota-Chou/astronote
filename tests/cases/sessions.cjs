"use strict";
const { assert, path, noop, state, mockWrites, mockFs, mockObs, ctx, I, getView, simple, test } = require("../fixture.cjs");

for (const vendor of ["codex", "antigravity", "kimi", "claude"]) {
  test(vendor + " CLI: native plan mode, no blanket grant, explicit write and chat-only remain distinct", async () => {
    for (const mode of ["workspace-ask", "workspace-write", "read-only", "chat-only"]) {
      const v = getView(),
        s = v.plugin.settings;
      s.activeVendor = vendor;
      s.vendors[vendor].mode = "cli";
      s.permissionMode = mode;
      let asked = 0,
        calls = 0,
        argv = [];
      v.requestWriteConfirmation = async () => { asked++; return false; };
      v.spawnCliCommand = async (bin, args, wd) => {
        calls++;
        argv = args;
        return { code: 0, stdout: "demo", stderr: "" };
      };
      await v.handleSend();
      assert.equal(asked, 0);
      const reply = v.getCurrentConversation().messages.at(-1).content;
      assert.equal(calls, mode === "chat-only" ? 0 : 1, mode + " " + reply);
      if (mode === "read-only" || mode === "workspace-ask") {
        if (vendor === "antigravity") assert.ok(argv.includes("--sandbox"));
        assert(
          argv.includes(vendor === "codex" ? "read-only" : vendor === "kimi" ? "--plan" : "plan"),
          argv.join(","),
        );
      }
      if (mode === "workspace-write") {
        if (vendor === "kimi") assert.ok(!argv.includes("--plan"));
        else assert.ok(argv.includes({antigravity:"accept-edits",codex:"workspace-write",claude:"acceptEdits"}[vendor]));
      }
      assert.ok(!argv.includes("--dangerously-skip-permissions"));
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
  state.request = async () => {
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
  state.request = async () => {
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
