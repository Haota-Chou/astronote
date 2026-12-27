"use strict";

const { releaseRun } = require("./lifecycle.js");

async function abortConvRun(view, convId, { fromClose = false, pauseQueue = true } = {}) {
  const targetId = String(convId || "");
  view.clearQueueDrainTimer(targetId);
  const runCtx = view.getRunForConv(targetId);
  if (!runCtx) {
    if (pauseQueue && view.getQueueForConv(targetId).length) view.queuePausedByConv.set(targetId, true);
    if (!fromClose) view.syncBusyUiForCurrentConv();
    return;
  }

  if (!releaseRun(view, targetId, runCtx, "cancel")) return;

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
