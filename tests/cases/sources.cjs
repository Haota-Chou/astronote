"use strict";
const { assert, path, noop, state, I, getView, response, simple, toolsCall, test } = require("../fixture.cjs");

test("queued turn cites its own note and successful read, never model-invented paths", async () => {
  const v = getView(), id = v.getCurrentConversation().id;
  let i = 0;
  state.request = async () => i++ ? response({ content: "look at [[Invented.md]]" }) : toolsCall("read_file");
  state.note = "Attached";
  v.enqueueCurrentDraft();
  state.note = "Other";
  await v.resumeQueueForConv(id);
  const sources = v.getCurrentConversation().messages.at(-1).sources;
  assert.deepEqual(Array.from(sources, s => s.path), ["Attached.md", "Sample.md"]);
  assert.equal(sources[0].attachedNote,true);
  assert.equal(sources[1].attachedNote,undefined);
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
  state.request = async opts => { payload = opts.body; return simple(); };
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
