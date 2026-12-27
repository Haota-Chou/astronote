"use strict";
const { assert, path, src, noop, mockWrites, mockFs, mockObs, ctx, I, getView, test } = require("../fixture.cjs");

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
  const read = file => require("node:fs").readFileSync(require("node:path").join(__dirname, "../..", file), "utf8");
  const expected = require("../../scripts/build.cjs").compile();
  assert.equal(expected.js, src);
  assert.ok(src.includes(read("src/main.js")));
  const css = read("styles.css");
  assert.equal(expected.css, css);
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
