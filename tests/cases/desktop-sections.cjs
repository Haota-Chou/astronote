"use strict";

const { test, assert, getView, I, state, simple } = require("../fixture.cjs");
const { noteAtCursor, noteCandidate, noteMatches, exactNote } = require("../../src/core/note-mentions.js");
const { headingSections, matchingSections, sectionText } = require("../../src/core/sections.js");

function setup(nl = "\n") {
  const view = getView(), file = { path: "项目/记录.md", name: "记录.md", extension: "md", stat: { mtime: 2, size: 0 } };
  const rows = ["# 记录", "PRIVATE", "## 对齐", "第一次。", "### 设备", "旧数据", "## 对齐",
    "第二次。", "### 设备", "要比较的正文", "~~~", "## 仅代码", "~~~", "## 下一节", "TAIL"];
  const text = rows.join(nl);
  file.stat.size = Buffer.byteLength(text);
  const headings = [0, 2, 4, 6, 8, 13].map(line => {
    const [mark, heading] = rows[line].split(" ");
    const start = { line, offset: rows.slice(0, line).reduce((n, s) => n + s.length + nl.length, 0) };
    return { heading, level: mark.length, position: { start } };
  });
  const note = noteCandidate(file);
  const sections = headingSections(headings, file.stat);
  view.inputEl = { value: "核对", focus() {} };
  view.app.vault.configDir = ".obsidian";
  view.plugin.settings.permissionMode = "chat-only";
  view.plugin.settings.includeActiveNote = false;
  view.app.vault.getAbstractFileByPath = p => p === file.path ? file : null;
  view.app.workspace.getActiveFile = () => file;
  view.app.metadataCache = { getFileCache: () => ({ headings }) };
  return { view, file, headings, text, rows, note, sections, target: { ...note, section: sections[3] } };
}

test("typed # is local to a live mention and repeated names must be disambiguated", () => {
  const { file, note } = setup();
  const here = s => noteAtCursor(s, s.length, s.length);
  assert.equal(here("请看 @项目/记录#对齐").query, "项目/记录#对齐");
  assert.equal(here("@#设备").query, "#设备");
  for (const example of ["a@n#b", "@a##b", "https://site/@n#h", "@n#h ", "(@x #y"]) assert.equal(here(example), null);
  const notes = [note, noteCandidate({ ...file, path: "备份/记录.md" }, ["历史"])];
  const resolve = q => exactNote(noteMatches(notes, q), q);
  assert.equal(resolve("记录"), null);
  assert.equal(resolve("项"), null);
  assert.equal(resolve("项目/记录.md"), note);
  assert.equal(resolve("历史"), notes[1]);
});

test("heading boundaries use host offsets, preserve line endings, include children and separate repeated titles", () => {
  for (const nl of ["\n", "\r\n"]) {
    const { rows, text, sections, headings, file } = setup(nl);
    assert.equal(sections.length, 6);
    assert.equal(sections[4].parent, "记录 › 对齐");
    assert.equal(sections[3].line, 7);
    assert.deepEqual(matchingSections(sections, "对齐").map(s => s.line), [3, 7]);
    assert.equal(matchingSections(sections, "仅代码").length, 0);
    assert.equal(sectionText(text, sections[1]), rows.slice(2, 6).join(nl));
    assert.equal(sectionText(text, sections[3]), rows.slice(6, 13).join(nl));
    assert.equal(sectionText(text, sections[5]), rows.slice(13).join(nl));
    assert.equal(sectionText(text.replace("第二次", "第二次附注"), sections[3]), null);
    assert.equal(sectionText("x" + text, sections[3]), null);
    assert.deepEqual(headingSections([headings[1], headings[0]], file.stat), []);
    assert.deepEqual(headingSections([headings[0], {}], file.stat), []);
    assert.deepEqual(headingSections(undefined, file.stat), []);
  }
});

test("a stale section never becomes a whole-note attachment, even after a delayed read", async () => {
  for (const reason of ["size", "mtime", "next", "heading", "missing", "text", "before", "draft", "renamed"]) {
    const { view, file, headings, target, text } = setup();
    const current = I.notePickerContext(view);
    let reads = 0;
    if (reason === "before") file.stat.mtime++;
    view.app.vault.cachedRead = async () => {
      reads++;
      if (reason === "size") file.stat.size++;
      if (reason === "mtime") file.stat.mtime++;
      if (reason === "next") headings[5].position.start.offset++;
      if (reason === "heading") headings[3].heading = "别处";
      if (reason === "missing") headings.pop();
      if (reason === "draft") view.inputEl.value += "…";
      if (reason === "renamed") file.path = "renamed.md";
      return reason === "text" ? "INVALID" : text;
    };
    assert.equal(await I.readNoteQuote(view, target, current), null, reason);
    assert.equal(reads, reason === "before" ? 0 : 1);
    assert.equal(view.pendingAttachments.length, 0);
  }
});

test("a selected section is the only part of its file sent or saved, even when auto-attach is on", async () => {
  for (const auto of [false, true]) {
    const { view, target, file, text } = setup();
    view.plugin.settings.permissionMode = auto ? "read-only" : "chat-only";
    view.plugin.settings.includeActiveNote = auto;
    let reads = 0;
    view.app.vault.cachedRead = async () => { reads++; return text; };
    const input = await I.readNoteQuote(view, target, I.notePickerContext(view));
    assert.ok(input);
    assert.equal(input.source.line, 7);
    assert.equal(input.source.ch, 0);
    view.addQuoteAttachment(input);
    const staged = view.pendingAttachments[0];
    assert.equal(staged.sectionTitle, "对齐");
    assert.equal(staged.lineInfo, "L7");
    assert.equal(staged.source.path, file.path);
    assert.deepEqual(Object.keys(staged).includes("truncated"), false);
    const calls = [];
    state.request = async ({body}) => { calls.push(body); return simple(); };
    await view.handleSend();
    assert.equal(calls.length, 1);
    assert.equal(reads, 1);
    assert.equal(view.plugin.settings.includeActiveNote, auto);
    for (const output of [calls[0], JSON.stringify(view.getCurrentConversation().messages)]) {
      assert.match(output, /要比较的正文/);
      assert.doesNotMatch(output, /PRIVATE|第一次|TAIL|sectionTitle|vaultNote/);
    }
  }
});

test("a queued section wins over the same automatic note only for the captured turn", async () => {
  const { view, file, target, text } = setup();
  view.plugin.settings.permissionMode = "read-only";
  view.plugin.settings.includeActiveNote = true;
  let reads = 0;
  view.app.vault.cachedRead = async () => { reads++; return text; };
  view.addQuoteAttachment(await I.readNoteQuote(view, target, I.notePickerContext(view)));
  assert.equal(view.enqueueCurrentDraft(), true);
  const queued = view.getActiveQueue()[0];
  assert.equal(queued.context.notePath, "");
  assert.equal(await queued.context.note, "");
  assert.equal(queued.attachments[0].sectionTitle, "对齐");
  assert.equal(reads, 1);
  const next = view.captureTurnContext("ollama", []);
  assert.equal(next.notePath, file.path);
  assert.match(await next.note, /PRIVATE/);
  assert.equal(reads, 2);
  assert.equal(view.plugin.settings.includeActiveNote, true);
});

test("a live picker allows actual spaces in a filename without swallowing unrelated prose", () => {
  const name = "Timing Guide", file = { path: name + ".md" };
  const token = value => noteAtCursor(value, value.length, value.length, true);
  const notes = [noteCandidate(file), noteCandidate({ path: "Else.md" }, ["Clock offset"])];
  for (const s of ["Timing ", "Timing Guide", "Timing Guide#Off", "Clock offset"]) {
    assert.equal(token("审阅 @" + s).query, s);
    assert.equal(noteMatches(notes, s.split("#")[0], 32, true).length, 1);
  }
  for (const s of ["Timing Guide ", "Timing guess", "Clock other"]) {
    assert.equal(noteMatches(notes, s, 32, true).length, 0);
  }
  for (const s of ["@ name", "@Timing\tGuide", "@Timing\nGuide", "me@Timing Guide"]) assert.equal(token(s), null);
  assert.equal(noteMatches(notes, "Timing G", 32).length, 1);
});

test("active-note shorthand cancels an in-flight read if the active file changes", async () => {
  const { view, target, file, text } = setup();
  view.app.vault.cachedRead = async () => {
    view.app.workspace.getActiveFile = () => ({ ...file, path: "other.md" });
    return text;
  };
  assert.equal(await I.readNoteQuote(view, { ...target, activeOnly:true }, I.notePickerContext(view)), null);
  assert.equal(view.pendingAttachments.length, 0);
  assert.ok(await I.readNoteQuote(view, target, I.notePickerContext(view)));
});

test("same-length replacements of either section boundary are rejected", () => {
  const { text, sections } = setup();
  const source = sections[3];
  for (const original of ["## 对齐", "## 下一节"]) {
    const offset = text.lastIndexOf(original);
    const replaced = text.slice(0, offset) + "* " + text.slice(offset + 2);
    assert.equal(replaced.length, text.length);
    assert.equal(sectionText(replaced, source), null);
  }
});

test("truncating a quote never leaves half of a surrogate pair", () => {
  const { view, file } = setup();
  const common = { sourcePath: file.path, source: { path: file.path }, vaultNote: true };
  view.addQuoteAttachment({ ...common, text: "A".repeat(5999) + "🪐" });
  view.addQuoteAttachment({ ...common, text: "A".repeat(5998) + "🪐" });
  const [cut, full] = view.pendingAttachments;
  assert.equal(cut.truncated, true);
  assert.equal(cut.text.slice(0, 5999), "A".repeat(5999));
  assert.equal(cut.text[5999], "\n");
  assert.equal(full.truncated, undefined);
  assert.equal(full.text.length, 6000);
  assert.ok(full.text.endsWith("🪐"));
});
