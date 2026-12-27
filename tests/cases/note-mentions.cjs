"use strict";

const { test, assert, getView, I, state, simple } = require("../fixture.cjs");
const { noteAtCursor, noteCandidate, noteMatches, allowedNote } = require("../../src/core/note-mentions.js");

function file(path) {
  return { path, name: path.split("/").pop(), extension: path.split(".").pop() };
}

test("mention detection uses the caret, supports Chinese and paths, and leaves unrelated text alone", () => {
  assert.deepEqual(noteAtCursor("看 @项目/实验", 8, 8), { start: 2, end: 8, query: "项目/实验" });
  assert.deepEqual(noteAtCursor("参考@设备，其余", 5, 5), { start: 2, end: 5, query: "设备" });
  assert.deepEqual(noteAtCursor("a\n@", 3, 3), { start: 2, end: 3, query: "" });
  for (const text of ["alex@example", "https://host/@tag", "abc@", "@@", "x @a@b", "x @out。", "@n\n", "text",
    "x @note ", "x @note  hi", "@" + "a".repeat(201), "  " + String.fromCharCode(96) + "@file",
    String.fromCharCode(96).repeat(3) + "js\n@name"]) {
    assert.equal(noteAtCursor(text, text.length, text.length), null, text);
  }
  assert.equal(noteAtCursor("a @notes", 3, 8), null);
});

test("picker excludes directories, traversal, absolute paths, protected areas and other file types", () => {
  for (const p of ["/vault/X.md", ".git/H.md", ".obsidian/P.md", "UserConfig/X.md", ".astronote-edit-cxS001/X.md",
    "C:/notes/X.md", "Folder/A.pdf", "../X.md", "folder/../A.md", "A.md\nB.md", "file:///X.md"]) {
    assert.equal(allowedNote(file(p), "userconfig"), false, p);
  }
  assert.equal(allowedNote({ ...file("folder.md"), children: [] }, ""), false);
  assert.equal(allowedNote(file("学术/2026/方案.MD"), "config"), true);
  assert.equal(allowedNote(null), false);
});

test("note ranking distinguishes paths, exact filenames, aliases, recent files and case", () => {
  const items = [
    noteCandidate(file("Other/Old Text.md"), ["实验", "IMU 校验", "", 3], 3),
    noteCandidate(file("Plans/实验.md"), [], 2),
    noteCandidate(file("Lab/实验.md"), [], 0),
    noteCandidate(file("Old/实验记录.md"), [], 1),
    noteCandidate(file("团队/实验设计.MD"), [], 4),
  ];
  const names = (q, n) => noteMatches(items, q, n).map(it => it.path);
  assert.deepEqual(names("实验", 2), ["Lab/实验.md", "Plans/实验.md"]);
  assert.equal(names("lab/实验.md")[0], "Lab/实验.md");
  assert.deepEqual(names("IMu 校"), ["Other/Old Text.md"]);
  assert.equal(names("团队 实验")[0], "团队/实验设计.MD");
  assert.deepEqual(names("", 2), ["Lab/实验.md", "Old/实验记录.md"]);
  assert.equal(names("old\\xyz").length, 0);
  assert.equal(names("ＰＬＡＮＳ\\实验")[0], "Plans/实验.md");
  assert.equal(names("absent").length, 0);
});

function setup() {
  const view = getView();
  const one = file("实验/笔记.md");
  const two = file("存档/笔记.md");
  const others = [file("Notes/Another.md"), file("Notes/Private.pdf"), file(".config/Test.md")];
  const files = [two, ...others, one];
  view.plugin.settings.permissionMode = "chat-only";
  view.app.vault.configDir = ".config";
  view.app.vault.getMarkdownFiles = () => files;
  view.app.vault.getAbstractFileByPath = p => files.find(f => f.path === p);
  view.app.workspace.getActiveFile = () => one;
  view.app.workspace.getLastOpenFiles = () => [two.path, one.path];
  view.app.metadataCache = { getFileCache: f => ({ frontmatter: { aliases: [f === two ? "归档" : "例子"] } }) };
  view.inputEl = { value: "manual", focus() {} };
  return { view, one, two, files };
}

test("vault picker searches metadata only and excludes automatic context and staged whole notes", async () => {
  const { view, one, two } = setup();
  view.app.vault.cachedRead = () => assert.fail("no read before choosing");
  const search = async q => noteMatches(await I.indexNotes(view, () => false), q).map(n => n.path);
  assert.deepEqual(await search(""), [one.path, two.path, "Notes/Another.md"]);
  assert.deepEqual(await search("归档"), [two.path]);
  view.plugin.settings.permissionMode = "read-only";
  assert.deepEqual(await search("笔记"), [two.path]);
  view.pendingAttachments.push({ kind: "quote", sourcePath: two.path, text: "selection" });
  assert.deepEqual(await search("笔记"), [two.path]);
  view.pendingAttachments[0].vaultNote = true;
  assert.deepEqual(await search("笔记"), []);
  view.app.metadataCache.getFileCache = () => { throw new Error("malformed"); };
  assert.deepEqual(await search("Other"), ["Notes/Another.md"]);
});

test("a canceled, stale or retargeted read cannot stage a quote", async () => {
  for (const reason of ["cancel", "mode", "workspace", "vendor", "chat", "closed", "input", "draft", "delete",
    "rename", "replace", "vault", "private", "duplicate", "automatic", "blank"]) {
    const { view, one, files } = setup();
    const opts = view.plugin.settings;
    opts.includeActiveNote = false;
    opts.permissionMode = "read-only";
    const n = noteCandidate(one);
    const same = I.notePickerContext(view);
    let live = true;
    let reads = 0;
    view.app.vault.cachedRead = async f => {
      ++reads;
      assert.equal(f, one);
      const change = {
        cancel: () => { live = false; },
        mode: () => { opts.permissionMode = "workspace-write"; },
        workspace: () => { opts.activeWorkspace = "X:\\Second"; },
        vendor: () => { opts.activeVendor = "other"; },
        chat: () => { view.getCurrentConversation = () => ({}); },
        closed: () => { view._closed = true; },
        input: () => { view.inputEl = { ...view.inputEl }; },
        draft: () => { view.inputEl.value += "!"; },
        delete: () => files.pop(),
        rename: () => { one.path = "Renamed.md"; },
        replace: () => { files[files.indexOf(one)] = file(one.path); },
        vault: () => { view.app.vault = { ...view.app.vault }; },
        private: () => { view.app.vault.configDir = "实验"; },
        duplicate: () => view.pendingAttachments.push({ vaultNote: true, sourcePath: one.path }),
        automatic: () => { opts.includeActiveNote = true; },
        blank: () => {}
      };
      change[reason]();
      return reason === "blank" ? " \n " : "synthetic note";
    };
    assert.equal(await I.readNoteQuote(view, n, () => live && same()), null, reason);
    assert.equal(reads, 1, reason);
  }
});

test("the vault identity is checked before reading, including protected and retired files", async () => {
  const { view, one, files } = setup();
  const same = I.notePickerContext(view);
  view.app.vault.cachedRead = () => assert.fail("stale read");
  for (const file of [files[2], files[3], { ...one }]) {
    assert.equal(await I.readNoteQuote(view, noteCandidate(file), same), null);
  }
  assert.equal(await I.readNoteQuote(view, noteCandidate(one), () => false), null);
  files.pop();
  assert.equal(await I.readNoteQuote(view, noteCandidate(one), same), null);
});

test("a manual vault quote uses existing chat-only attachment and source persistence, with no workspace tools or opt-in", async () => {
  for (const keep of [true, false]) {
    const { view, two } = setup();
    const calls = [];
    state.request = async ({body}) => { calls.push(body); return simple(); };
    view.plugin.settings.includeActiveNote = false;
    view.app.vault.cachedRead = async () => "USER-CHOSEN-NOTE " + "x".repeat(7000) + "OVER-LIMIT";
    const data = await I.readNoteQuote(view, noteCandidate(two), I.notePickerContext(view));
    view.addQuoteAttachment(data);
    assert.equal(calls.length, 0);
    assert.ok(view.pendingAttachments[0].vaultNote);
    assert.equal(JSON.stringify(view.plugin.settings).includes("USER-CHOSEN-NOTE"), false);
    if (!keep) view.pendingAttachments = [];
    await view.handleSend();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].includes("USER-CHOSEN-NOTE"), keep);
    assert.equal(calls[0].includes("OVER-LIMIT"), false);
    assert.deepEqual(JSON.parse(calls[0]).tools.map(t => t.function.name), ["ask_user_question"]);
    assert.equal(view.plugin.settings.includeActiveNote, false);
    const chat = view.getCurrentConversation().messages;
    assert.equal(JSON.stringify(chat[0]).includes("USER-CHOSEN-NOTE"), keep);
    assert.equal(JSON.stringify(chat).includes("vaultNote"), false);
    assert.equal(chat[1].sources.some(s => s.path === two.path), keep);
  }
});
test("multi-word search favors a title starting with the first word over a distant match", () => {
  const notes = ["长标题中的导航数据记录 2026", "导航推导 2026", "资料/导航 2026 补充"].map(s => noteCandidate(file(s + ".md")));
  assert.deepEqual(noteMatches(notes, "导航 2026").map(n => n.title),
    ["导航 2026 补充", "导航推导 2026", "长标题中的导航数据记录 2026"]);
});

test("display only the directory components needed to tell same-named sources apart", () => {
  const group = ["甲/采集/记录.md", "乙/采集/记录.md", "乙/标注/记录.md", "乙/分析.md", "记录.md"].map(path => ({path}));
  assert.deepEqual(group.map(s => I.sourceLabel(s, group)),
    ["甲/采集/记录.md", "乙/采集/记录.md", "标注/记录.md", "分析.md", "记录.md"]);
  assert.equal(I.sourceLabel({ ...group[0], line: 22 }, [group[0], group[0]]), "记录.md · L22");
  assert.equal(I.sourceLabel({ path: "甲/来源.pdf", page: 8 }), "来源.pdf · p. 8");
});

test("big-vault first page stays stable and canceled indexing stops at a yield", async () => {
  const { view, files, one, two } = setup();
  files.unshift(...Array.from({ length: 1500 }, (_, i) => file("Synthetic/Note " + i + ".md")));
  let prefix;
  const all = await I.indexNotes(view, () => false, page => { prefix = noteMatches(page, ""); });
  assert.equal(prefix.length, 32);
  assert.deepEqual(prefix.map(n => n.path), noteMatches(all, "").map(n => n.path));
  assert.deepEqual(prefix.slice(0, 2).map(n => n.path), [one.path, two.path]);
  assert.equal(all.length, 1503);
  assert.equal(new Set(all.map(n => n.path)).size, all.length);
  let aborted = false;
  const stopped = await I.indexNotes(view, () => aborted, () => { aborted = true; });
  assert.equal(stopped.length, 0);
});

test("a late exact title and recent note outrank arbitrarily many early partial matches", () => {
  const notes = Array.from({ length: 500 }, (_, i) => noteCandidate(file("A/Query" + i + ".md")));
  notes.push(noteCandidate(file("Z/Query-early.md"), [], 0), noteCandidate(file("Z/Query.md")));
  assert.deepEqual(noteMatches(notes, "query", 3).map(n => n.title), ["Query", "Query-early", "Query0"]);
});
