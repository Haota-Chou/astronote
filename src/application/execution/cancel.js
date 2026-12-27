"use strict";


async function abortConvRun(view, convId, { fromClose = false, pauseQueue = true } = {}) {
  const targetId = String(convId || "");
  view.clearQueueDrainTimer(targetId);
  const runCtx = view.getRunForConv(targetId);
  if (!runCtx) {
    if (pauseQueue && view.getQueueForConv(targetId).length) view.queuePausedByConv.set(targetId, true);
    if (!fromClose) view.syncBusyUiForCurrentConv();
    return;
  }

  runCtx.userAborted = true;
  runCtx.runToken = -1;
  view.activeRunsByConv.delete(targetId);

  if (runCtx.cleanupTimers) {
    try {
      runCtx.cleanupTimers();
    } catch (_) { /* Continue canceling the outstanding request. */ }
  }
  if (runCtx.liveController) {
    try {
      runCtx.liveController.markAborted();
      runCtx.liveController.destroy();
    } catch (_) { /* The live output row may already be gone. */ }
  }
  if (runCtx.pendingQuestionReject) {
    try {
      runCtx.pendingQuestionReject();
    } catch (_) { /* The question may already have settled. */ }
    runCtx.pendingQuestionReject = null;
  }
  if (runCtx.abortController) {
    try {
      runCtx.abortController.abort();
    } catch (_) { /* Continue tearing down the remaining resources. */ }
    runCtx.abortController = null;
  }
  if (runCtx.child) {
    try {
      runCtx.child.kill();
    } catch (_) { /* The process may already have exited. */ }
    runCtx.child = null;
  }
  if (runCtx.questionCardEl && runCtx.questionCardEl.isConnected) {
    runCtx.questionCardEl.remove();
  }
  runCtx.questionCardEl = null;

  if (view._activeRunConvId === targetId) {
    view._activeRunConvId = "";
    view._activeLivePanelEl = null;
    view._activeLiveStreamEl = null;
    view._activeLiveController = null;
    view._activeQuestionCardEl = null;
    view._activeLiveStreamTextGetter = null;
  }

  if (!fromClose && pauseQueue && view.getQueueForConv(targetId).length > 0) {
    if (!view.queuePausedByConv) view.queuePausedByConv = new Map();
    view.queuePausedByConv.set(targetId, true);
  }

  if (!fromClose) {
    view.syncBusyUiForCurrentConv();
    if (view.isViewingConv(targetId, runCtx.vendorId)) {
      await view.renderMessages({ preserveScroll: true });
      view.startLiveSessionSync();
    } else {
      view.renderQueueTray();
      view.syncHeaderSyncIndicators();
    }
  }
}

function abortCurrentRun(view, { fromClose = false } = {}) {
  if (fromClose) {
    if (view.queueDrainTimersByConv) {
      for (const timer of Array.from(view.queueDrainTimersByConv.values())) {
        window.clearTimeout(timer);
      }
      view.queueDrainTimersByConv.clear();
    }
    const runningIds = view.activeRunsByConv ? Array.from(view.activeRunsByConv.keys()) : [];
    for (const cid of runningIds) {
      view.abortConvRun(cid, { fromClose: true, pauseQueue: false });
    }
    if (view.pendingQuestionReject) {
      try {
        view.pendingQuestionReject();
      } catch (_) { /* The question may already have settled. */ }
      view.pendingQuestionReject = null;
    }
    if (view.activeAbort) {
      try {
        view.activeAbort.abort();
      } catch (_) { /* Continue tearing down the remaining resources. */ }
      view.activeAbort = null;
    }
    if (view.activeChild) {
      try {
        view.activeChild.kill();
      } catch (_) { /* The process may already have exited. */ }
      view.activeChild = null;
    }
    view.setBusy(false);
    return;
  }
  const cur = view.getCurrentConversation();
  if (cur && view.isConvBusy(cur.id)) {
    view.abortConvRun(cur.id, { fromClose: false, pauseQueue: true });
    return;
  }
  view.syncBusyUiForCurrentConv();
}

module.exports = { abortConvRun, abortCurrentRun };
