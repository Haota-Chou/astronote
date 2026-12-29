"use strict";

const { test, assert, getView, state, response, noop } = require("../fixture.cjs");

test("a late reply cannot finish the replacement turn or release the same controller twice", { timeout: 5000 }, async () => {
  const view = getView(), conv = view.getCurrentConversation();
  const destroyed = [];
  view.createLiveExecutionController = () => {
    const index = destroyed.push(0) - 1;
    return new Proxy({ destroy() { destroyed[index]++; } }, { get: (target, key) => target[key] || noop });
  };
  const starts = [Promise.withResolvers(), Promise.withResolvers()];
  const pending = [Promise.withResolvers(), Promise.withResolvers()];
  let calls = 0;
  state.request = () => {
    const k = calls++;
    starts[k].resolve();
    return pending[k].promise;
  };
  const first = view.handleSend();
  await starts[0].promise;
  await view.abortConvRun(conv.id, { fromClose: true });
  view.inputEl.value = "second";
  const second = view.handleSend();
  await starts[1].promise;
  const replacement = view.getRunForConv(conv.id);
  try {
    pending[0].resolve(response({ content: "late" }));
    await first;
    assert.ok(replacement);
    assert.equal(view.getRunForConv(conv.id), replacement);
    assert.deepEqual(destroyed, [1, 0]);
  } finally {
    pending[1].resolve(response({ content: "current" }));
    await second;
  }
  assert.deepEqual(destroyed, [1, 1]);
  assert.deepEqual(Array.from(conv.messages, m => m.content), ["dummy prompt", "second", "current"]);
  assert.equal(view.getRunningConvCount(), 0);
  assert.equal(calls, 2);
});

test("run cleanup continues after an individual failure and ignores stale owners", () => {
  const { releaseRun } = require("../../src/application/execution/lifecycle.js");
  const events = [];
  const run = {
    runToken: 1,
    restoreDraft() { events.push("draft"); throw Error("detached editor"); },
    browser: { close(reason) { events.push(reason); } },
    cleanupTimers() { events.push("timers"); throw Error("gone"); },
    liveController: {
      markAborted() { events.push("aborted"); throw Error("detached"); },
      destroy() { events.push("destroy"); }
    },
    pendingQuestionReject() { events.push("reject"); },
    abortController: { abort() { events.push("abort"); } },
    child: { kill() { events.push("kill"); } },
    questionCardEl: { isConnected: true, remove() { events.push("remove"); } }
  };
  const view = { activeRunsByConv: new Map([["a", run]]) };
  assert.equal(releaseRun(view, "a", run, "cancel"), true);
  assert.equal(view.activeRunsByConv.size, 0);
  const next = { runToken: 2 };
  view.activeRunsByConv.set("a", next);
  assert.equal(releaseRun(view, "a", run, "complete"), false);
  assert.equal(view.activeRunsByConv.get("a"), next);
  assert.deepEqual(events, ["draft", "stopped", "timers", "aborted", "destroy", "reject", "abort", "kill", "remove"]);
});
