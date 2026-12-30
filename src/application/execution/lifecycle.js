"use strict";

// A detached UI control or an exited process must not block the other disposals.
function dispose(action) {
  try {
    action();
  } catch (_) { /* Cleanup can race host teardown. Each action is independent. */ }
}

function releaseRun(view, id, run, reason) {
  if (!run || view.activeRunsByConv.get(id) !== run) return false;
  // Invalidate ownership before any callback (including abort handlers) can run.
  view.activeRunsByConv.delete(id);
  if (reason !== "complete") run.runToken = -1;
  if (reason === "cancel") run.userAborted = true;
  dispose(() => run.task?.release(reason));
  dispose(() => run.finishStudy?.(reason));
  dispose(() => run.finishDiagnostics?.(reason));
  if (run.restoreDraft && (reason === "cancel" || reason === "interrupt")) {
    dispose(() => run.restoreDraft(true));
  }
  if (view._activeRunConvId === id) {
    view._activeRunConvId = "";
    view._activeLivePanelEl = null;
    view._activeLiveStreamEl = null;
    view._activeLiveController = null;
    view._activeQuestionCardEl = null;
    view._activeLiveStreamTextGetter = null;
  }

  dispose(() => run.browser?.close(reason === "complete" ? "complete" : "stopped"));
  dispose(() => run.cleanupTimers?.());
  dispose(() => run.cleanupFiles?.());
  dispose(() => run.approvalModal?.close());
  if (reason === "cancel") dispose(() => run.liveController?.markAborted());
  if (reason === "interrupt") dispose(() => run.liveController?.finishAllRunning("error"));
  dispose(() => run.liveController?.destroy());
  if (reason !== "complete") {
    dispose(() => run.pendingQuestionReject?.());
    dispose(() => run.abortController?.abort());
    dispose(() => run.child?.kill());
  }
  dispose(() => {
    if (run.questionCardEl?.isConnected) run.questionCardEl.remove();
  });
  dispose(() => run.asyncChoicesEl?.remove());
  run.asyncChoicesEl = null;
  run.pendingQuestionReject = null;
  run.abortController = null;
  run.child = null;
  run.questionCardEl = null;
  run.approvalModal = null;
  return true;
}

module.exports = { releaseRun };
