"use strict";

const { getView, assert, test, state, simple } = require("../fixture.cjs");

function fresh() {
  const view = getView();
  view.plugin.settings.includeActiveNote = false;
  view.plugin.settings.permissionMode = "read-only";
  view.inputEl = { value: "", focus() {} };
  view.handleSend = () => assert.fail("unexpected send");
  view.pendingAttachments = [];
  const note = { name: "Example.md", path: "Work/Example.md", extension: "md" };
  view.app.workspace.getActiveFile = () => note;
  return { view, note };
}

test("starters fill the composer, preserve existing text, and never auto-send or attach", () => {
  const { view } = fresh();
  view.inputEl.value = "My unfinished thought";
  view.app.vault.cachedRead = () => assert.fail("unexpected note read");
  for (const prompt of ["A", "A", "B"]) view.stageStarter(prompt, true);
  assert.equal(view.inputEl.value, "My unfinished thought\nB");
  assert.equal(view.pendingAttachments.length, 0);
  assert.equal(view.plugin.settings.includeActiveNote, false);
  view.inputEl.value += " with my edit";
  view.stageStarter("C", false);
  assert.equal(view.inputEl.value, "My unfinished thought\nB with my edit\nC");
  assert.equal(view.suggestedNote(), null);
});

test("explicit starter quote is bounded, and never enables automatic note context", async () => {
  const { view, note } = fresh();
  view.app.vault.cachedRead = async () => "Z".repeat(7000);
  view.stageStarter("A", true);
  assert.equal(view.suggestedNote(), note);
  await view.quoteSuggestedNote(note);
  await view.quoteSuggestedNote(note);
  assert.equal(view.pendingAttachments.length, 1);
  const att = view.pendingAttachments[0];
  assert.equal(att.kind, "quote");
  assert.equal(att.source.path, note.path);
  assert.equal(att.text.match(/^Z+/)[0].length, 6000);
  assert.equal(view.plugin.settings.includeActiveNote, false);
  assert.equal(view.suggestedNote(), null);
});

test("no starter quote for chat-only, existing context, non-Markdown or stale reads", async () => {
  for (const reason of ["permissions", "automatic", "pdf", "switch", "clear", "close", "busy", "different draft"]) {
    const { view, note } = fresh();
    view.stageStarter("A", true);
    const change = {
      permissions: () => { view.plugin.settings.permissionMode = "chat-only"; },
      automatic: () => { view.plugin.settings.includeActiveNote = true; },
      pdf: () => { note.extension = "pdf"; },
      switch: () => { view.app.workspace.getActiveFile = () => null; },
      clear: () => { view.inputEl.value = ""; },
      close: () => { view._closed = true; },
      busy: () => { view.isConvBusy = () => true; },
      "different draft": () => { view.stageStarter("B", true); }
    };
    view.app.vault.cachedRead = async () => { change[reason](); return "private"; };
    await view.quoteSuggestedNote(note);
    assert.equal(view.pendingAttachments.length, 0, reason);
  }
});

test("explicit send includes the selected quote and source unless removed", async () => {
  for (const keep of [true, false]) {
    const { view, note } = fresh();
    const requests = [];
    state.request = async ({ body }) => { requests.push(body); return simple(); };
    view.app.vault.cachedRead = async () => "ONLY-IF-CHOSEN";
    view.stageStarter("Summarize", true);
    await view.quoteSuggestedNote(note);
    assert.equal(requests.length, 0);
    assert.equal(JSON.stringify(view.plugin.settings).includes("ONLY-IF-CHOSEN"), false);
    if (!keep) view.pendingAttachments = [];
    delete view.handleSend;
    await view.handleSend();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].includes("ONLY-IF-CHOSEN"), keep);
    const msgs = view.getCurrentConversation().messages;
    assert.equal(JSON.stringify(msgs[0]).includes("ONLY-IF-CHOSEN"), keep);
    assert.equal(msgs[1].sources.some(source => source.path === note.path), keep);
    assert.equal(view.plugin.settings.includeActiveNote, false);
  }
});
