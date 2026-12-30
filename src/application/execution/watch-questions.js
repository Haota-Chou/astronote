"use strict";

const fs = require("fs");
const { extractLatestCodexTurnQuestion, findCodexRolloutPathBySessionId } = require("../../providers/codex/history.js");
const { extractLatestAgyPendingQuestion, findAgyTranscriptPathBySessionId } = require("../../providers/antigravity/history.js");

// Only legacy, non-duplex turns need disk polling. A watcher is an
// optimization, not a prerequisite for receiving the pending question.
function watchTurnQuestions(run, started, current, state, present) {
  const { conv, vendorId, context } = run;
  const codex = vendorId === "codex";
  const enabled = codex || (vendorId === "antigravity" && context.cfg.mode === "cli");
  let watcher, timer, stopped = false, ticks = 0;
  const listening = () => enabled && !stopped && !run.duplex && !run.contextFree &&
    current() && run.child && conv.sessionId && !state.spec;

  function poll() {
    if (!listening()) return;
    try {
      if (codex) {
        const spec = extractLatestCodexTurnQuestion(conv.sessionId, started);
        if (spec) present(spec, { haltCliForUserChoice: true });
      } else {
        const pending = extractLatestAgyPendingQuestion(conv.sessionId, started);
        if (pending?.spec) present(pending.spec, {
          haltCliForUserChoice: true, assistantText: pending.content || ""
        });
      }
    } catch (_) { /* A partially flushed transcript is retried on the next tick. */ }
  }

  function stopWatching() {
    if (timer) window.clearTimeout(timer);
    timer = null;
    try { watcher?.close(); } catch (_) { /* Already closed during shutdown. */ }
    watcher = null;
  }

  function changed() {
    if (!listening()) return;
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => { timer = null; poll(); }, 25);
  }

  function watch() {
    try {
      const path = codex ? findCodexRolloutPathBySessionId(conv.sessionId) : findAgyTranscriptPathBySessionId(conv.sessionId);
      if (!path || !fs.existsSync(path)) return;
      const active = fs.watch(path, changed);
      watcher = active;
      active.on?.("error", () => { if (active === watcher) stopWatching(); });
    } catch (_) { stopWatching(); }
  }
  return {
    tick() {
      if (!listening()) return;
      if (!watcher && ticks % 3 === 0) watch();
      ticks++;
      if (ticks % (watcher ? 8 : 3) === 0) poll();
    },
    stop() { stopped = true; stopWatching(); }
  };
}

module.exports = { watchTurnQuestions };
