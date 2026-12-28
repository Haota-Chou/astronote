"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openReplyDocument } = require("../../src/ui/chat/open-document.js");

function harness() {
  const frames = [], moves = [], marks = [], opened = [];
  const file = { path: "Study.md" };
  const area = { top: 60, bottom: 780 };
  const row = {
    getBoundingClientRect: () => ({ top: 37, bottom: 64 }),
    scrollIntoView: opts => moves.push(opts.block),
    animate: (_frames, duration) => marks.push(duration)
  };
  const body = {
    rows: Array(240).fill(row), closest: () => null,
    getBoundingClientRect: () => ({ top:-2420, bottom:4000 })
  };
  const root = {
    ownerDocument: { defaultView: { requestAnimationFrame: cb => frames.push(cb) } },
    isConnected: true, getBoundingClientRect: () => area, querySelectorAll: () => [body]
  };
  const preview = { getScroll: () => 88.003, applyScroll: line => moves.push(line), containerEl: root };
  const target = { file, previewMode: preview, getMode: () => "preview" };
  const leaf = { view: target, openFile: async (f,opts) => { opened.push({f,opts}); } };
  const cache = { sections: [{ type: "table", position: { start: { line: 6 }, end: { line: 247 } } }] };
  const view = { app: { workspace: { activeLeaf: leaf }, metadataCache: { getFileCache: () => cache } } };
  const run = async (eState = { line: 88 }) => openReplyDocument(view, leaf, file, eState);
  const flush = () => { for (let n = 0; n < 12 && frames.length; ++n) frames.shift()(); assert.equal(frames.length, 0); };
  return { file, moves, marks, opened, run, flush, frames, root, row, body, preview, target, leaf, view, cache };
}

test("a reading-mode table line gets context only when the host lands at the requested coordinate", async () => {
  const h = harness();
  h.preview.getScroll = () => null;
  await h.run();
  assert.deepEqual(h.opened, [{ f: h.file, opts: { active:true, eState: { line:88 } } }]);
  h.frames.shift()();
  assert.deepEqual(h.moves, []);
  h.preview.getScroll = () => 88.02;
  h.flush();
  assert.deepEqual(h.moves, [86,"center"]);
  assert.equal(h.marks.length, 1);
});

test("pending table corrections cannot take over a new tab, changed file, later click or manual scroll", async () => {
  for (const action of ["away","closed","file","rename","edit","leaf","unloaded","source","scroll","newer"]) {
    const h = harness();
    await h.run();
    if (action === "away") h.view.app.workspace.activeLeaf = {};
    if (action === "closed") h.view._closed = true;
    if (action === "rename") h.file.path = "Renamed.md";
    if (action === "edit") h.file.stat = { mtime: 91 };
    if (action === "file") h.target.file = { path: h.file.path };
    if (action === "leaf") h.leaf.view = { ...h.target };
    if (action === "unloaded") h.root.isConnected = false;
    if (action === "source") h.target.getMode = () => "source";
    if (action === "scroll") h.preview.getScroll = () => 100;
    if (action === "newer") await h.run({ subpath:"#next" });
    h.flush();
    assert.deepEqual(h.moves, [], action);
    assert.deepEqual(h.marks, [], action);
  }
});

test("ordinary document opens, editor mode, table syntax and unavailable metadata keep native positioning", async () => {
  for (const key of ["source","paragraph","header","separator","pdf","missing","theme"]) {
    const h = harness();
    if (key === "source") h.target.getMode = () => "source";
    if (key === "missing") h.cache.sections = undefined;
    if (key === "theme") h.target.previewMode = undefined;
    await h.run(key === "pdf" ? { subpath:"#page=3" } :
      { line: key === "paragraph" ? 252 : key === "header" ? 6 : key === "separator" ? 7 : 88 });
    assert.equal(h.opened.length, 1);
    assert.equal(h.frames.length, 0);
    assert.deepEqual(h.moves, []);
  }
});

test("do not mark an embedded or ambiguous table, or the wrong row in a transformed table", async () => {
  for (const key of ["embed","duplicate","changed"]) {
    const h = harness();
    if (key === "embed") h.body.closest = () => ({});
    if (key === "duplicate") h.root.querySelectorAll = () => [h.body, { ...h.body }];
    if (key === "changed") h.body.rows.pop();
    await h.run();
    h.flush();
    assert.deepEqual(h.moves, [86]);
    assert.deepEqual(h.marks, []);
  }
});
