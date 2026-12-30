"use strict";

const { test, assert, ctx, mockWrites } = require("../fixture.cjs");
const layer = name => ctx.bundledModules["application/execution/" + name + ".js"];
const { turnDraft, beginTurnRecord } = layer("turn-record");
const { turnHooks, turnStream } = layer("stream");
const { dispatchTurn } = layer("dispatch");
const { releaseRun } = layer("lifecycle");

function begin(payload = {}) {
  const conv = { id: "c", title: "New chat", messages: [], updatedAt: 123 };
  const previous = { _taskCheckpoint: { at: 1 } };
  const draft = turnDraft({ rawPrompt: "Test", ...payload }, conv, "openai", { cfg: {}, workspacePath: "x" });
  const run = { conv }, events = [], queue = [];
  const io = {
    current: () => true, queued: () => false, requeue: item => queue.push(item),
    flush: () => events.push("flush"), pauseQueue: () => events.push("pause"),
    save: async () => {}, dispatched: token => events.push(token),
    refresh: () => events.push("refresh"), warn: () => events.push("warn")
  };
  const record = beginTurnRecord(run, draft, payload, previous, io);
  return { conv, previous, draft, run, events, queue, io, record };
}

test("turn record commits exactly once without a sidebar and ignores stale callbacks", async () => {
  const { conv, previous, draft, run, events, queue, io, record } = begin();
  assert.equal(run.question._pendingDispatch.answer, false);
  assert.equal(await record.persist(true), true);
  const undo = run.restoreDraft;
  io.current = () => false;
  run.markDispatched();
  assert.equal(run.recoverable, draft);
  assert.ok(previous._taskCheckpoint);
  io.current = () => true;
  run.markDispatched();
  run.markDispatched();
  undo();
  assert.deepEqual(events, [draft.draftToken, "refresh"]);
  assert.equal(previous._taskCheckpoint, undefined);
  assert.equal(conv.messages.length, 1);
  assert.equal(run.question._pendingDispatch, undefined);
  assert.equal(queue.length, 0);
});

test("a failed first write restores a single retry with the same attachments and keeps later edits", async () => {
  const payload = { attachments: [{ kind: "file", name: "a.pdf" }] };
  const { conv, draft, run, queue, io, record, events } = begin(payload);
  assert.notEqual(payload.attachments, draft.attachments);
  payload.attachments.length = 0;
  const undo = run.restoreDraft;
  conv.title = "User edit";
  let calls = 0;
  io.save = async provisional => {
    assert.equal(provisional, true);
    if (++calls === 1) throw Error("offline");
  };
  assert.equal(await record.persist(true), false);
  undo(true);
  run.markDispatched();
  assert.equal(record.failed, true);
  assert.equal(calls, 2);
  assert.equal(conv.title, "User edit");
  assert.equal(conv.updatedAt, 123);
  assert.equal(conv.messages.length, 0);
  assert.deepEqual(queue, [draft]);
  assert.equal(queue[0].attachments[0].name, "a.pdf");
  assert.equal(events.filter(e => e === "warn").length, 1);
});

test("turn streams coalesce bursts and ignore delayed callbacks after losing ownership", () => {
  const restore = ctx.window;
  const renders = [], steps = [], pending = new Map();
  let seq = 0, active = true;
  ctx.window = {
    setTimeout(f, ms) { assert.equal(ms, 75); pending.set(++seq, f); return seq; },
    clearTimeout(i) { pending.delete(i); }
  };
  try {
    const run = {
      conv: {}, context: { profile: { modelId: "m" } }, vendorId: "openai",
      liveController: { startStep: x => steps.push(x) }
    };
    const stream = turnStream(run, { render: x => renders.push(x) }, 123, "Prompt", () => active);
    const hooks = turnHooks(run, () => active, spec => steps.push(spec));
    stream.delta("one");
    stream.delta("one two");
    assert.equal(pending.size, 1);
    pending.get(1)();
    pending.delete(1);
    hooks.startStep("first");
    stream.delta("last");
    const late = pending.get(2);
    active = false;
    stream.stop();
    late();
    hooks.startStep("late");
    hooks.onQuestion("late");
    stream.delta("stale");
    assert.deepEqual(renders, ["one two"]);
    assert.equal(stream.text(), "last");
    assert.deepEqual(steps, ["first"]);
    assert.equal(pending.size, 0);
  } finally { ctx.window = restore; }
});

test("cancel during file binding never creates an orphan image or calls a provider", async () => {
  let done, active = true, sent = false;
  const count = mockWrites.length;
  const turn = dispatchTurn({
    bindAttachmentTools: () => new Promise(resolve => { done = resolve; }),
    runCodexTurn: () => { sent = true; },
    formatAttachmentsAsText: () => ""
  }, {
    vendorId: "codex", context: { cfg: {} }, tempImageFiles: [],
    attachmentsToSend: [{ kind: "file" }, { kind: "image", base64: "eA==" }],
    liveHooks: { isCurrent: () => active }
  });
  active = false;
  done();
  await turn;
  assert.equal(mockWrites.length, count);
  assert.equal(sent, false);
});

test("releasing a run revokes ownership first and cleans independent resources exactly once", () => {
  const events = [], view = { activeRunsByConv: new Map() };
  const run = {
    cleanupTimers() { events.push("timer"); throw Error("timer"); },
    cleanupFiles() { events.push("files"); throw Error("files"); },
    liveController: { destroy() { events.push("ui"); } },
    abortController: { abort() { events.push(view.activeRunsByConv.has("c") ? "late" : "aborted"); } },
    child: { kill() { events.push("kill"); } }
  };
  view.activeRunsByConv.set("c", run);
  assert.ok(releaseRun(view, "c", run, "cancel"));
  assert.equal(releaseRun(view, "c", run, "cancel"), false);
  assert.deepEqual(events, ["timer", "files", "ui", "aborted", "kill"]);
});
