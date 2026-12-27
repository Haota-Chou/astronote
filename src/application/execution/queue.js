"use strict";

const { tr } = require("../../i18n/index.js");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");

function getRunForConv(view, convId) {
  if (!convId || !view.activeRunsByConv) return null;
  return view.activeRunsByConv.get(String(convId)) || null;
}

function isConvBusy(view, convId) {
  return Boolean(view.getRunForConv(convId) || view.queueDrainTimersByConv?.has(convId));
}

function getActiveConvRun(view) {
  const conv = view.getCurrentConversation();
  return conv ? view.getRunForConv(conv.id) : null;
}

function getRunningConvCount(view) {
  return view.activeRunsByConv ? view.activeRunsByConv.size : 0;
}

function isViewingConv(view, convId, vendorId = "") {
  if (!convId) return false;
  if (vendorId && view.plugin && view.plugin.settings && view.plugin.settings.activeVendor !== vendorId) {
    return false;
  }
  const cur = view.getCurrentConversation();
  return Boolean(cur && cur.id === convId);
}

function clearQueueDrainTimer(view, convId) {
  if (!convId || !view.queueDrainTimersByConv) return;
  const key = String(convId);
  const timer = view.queueDrainTimersByConv.get(key);
  if (timer) {
    window.clearTimeout(timer);
    view.queueDrainTimersByConv.delete(key);
  }
}

function syncBusyUiForCurrentConv(view) {
  const conv = view.getCurrentConversation();
  const busy = Boolean(conv && view.isConvBusy(conv.id));
  view.setBusy(busy);
}

function getQueueForConv(view, convId) {
  const id = String(convId || "");
  if (!view.messageQueuesByConv) view.messageQueuesByConv = new Map();
  if (!view.messageQueuesByConv.has(id)) {
    view.messageQueuesByConv.set(id, []);
  }
  return view.messageQueuesByConv.get(id);
}

function getActiveQueue(view) {
  const conv = view.getCurrentConversation();
  return conv ? view.getQueueForConv(conv.id) : [];
}

function enqueueCurrentDraft(view) {
  const rawPrompt = (view.inputEl && view.inputEl.value ? view.inputEl.value : "").trim();
  const attachmentsToSend = view.pendingAttachments.slice();
  if (!rawPrompt && attachmentsToSend.length === 0) return false;

  const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
  const vendorId = view.plugin.settings.activeVendor;
  const conv = view.getCurrentConversation();
  const queue = view.getQueueForConv(conv.id);
  queue.push({
    id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    convId: conv.id,
    vendorId,
    context: view.captureTurnContext(vendorId),
    rawPrompt,
    effectivePrompt,
    attachments: attachmentsToSend,
    createdAt: Date.now()
  });
  if (view.queuePausedByConv) view.queuePausedByConv.delete(conv.id);

  view.inputEl.value = "";
  view.resetInputHistoryNav();
  view.pendingAttachments = [];
  view.renderContextRow();
  view.autoResizeTextarea();
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
  return true;
}

function removeQueuedItem(view, convId, itemId) {
  const queue = view.getQueueForConv(convId);
  const idx = queue.findIndex((item) => item.id === itemId);
  if (idx < 0) return;
  queue.splice(idx, 1);
  if (queue.length === 0 && view.queuePausedByConv) {
    view.queuePausedByConv.delete(convId);
  }
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
}

function moveQueuedItemUp(view, convId, itemId) {
  const queue = view.getQueueForConv(convId);
  const idx = queue.findIndex((item) => item.id === itemId);
  if (idx <= 0) return;
  const [item] = queue.splice(idx, 1);
  queue.splice(idx - 1, 0, item);
  view.renderQueueTray();
}

function editQueuedItem(view, convId, itemId) {
  const queue = view.getQueueForConv(convId);
  const idx = queue.findIndex((item) => item.id === itemId);
  if (idx < 0) return;
  const [item] = queue.splice(idx, 1);
  if (queue.length === 0 && view.queuePausedByConv) {
    view.queuePausedByConv.delete(convId);
  }
  if (view.inputEl) {
    const existing = (view.inputEl.value || "").trim();
    const restored = item.rawPrompt || item.effectivePrompt || "";
    view.inputEl.value = existing && restored ? `${existing}\n${restored}` : restored || existing;
  }
  if (Array.isArray(item.attachments) && item.attachments.length > 0) {
    view.pendingAttachments.push(...item.attachments);
  }
  view.renderContextRow();
  view.autoResizeTextarea();
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
  if (view.inputEl) view.inputEl.focus();
}

function clearQueueForConv(view, convId) {
  const queue = view.getQueueForConv(convId);
  queue.length = 0;
  if (view.queuePausedByConv) view.queuePausedByConv.delete(convId);
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
}

async function resumeQueueForConv(view, convId) {
  if (view.isConvBusy(convId)) return;
  const queue = view.getQueueForConv(convId);
  if (queue.length === 0) return;
  if (view.queuePausedByConv) view.queuePausedByConv.delete(convId);
  const nextItem = queue.shift();
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
  if (nextItem) {
    await view.executeTurnPayload(nextItem);
  }
}

async function interruptAndRunPayload(view, payload) {
  if (!payload) return;
  if (!payload.context) payload.context = view.captureTurnContext(payload.vendorId || view.plugin.settings.activeVendor);
  const targetConvId = payload.convId || (view.getCurrentConversation() && view.getCurrentConversation().id) || "";
  view.clearQueueDrainTimer(targetConvId);

  const runCtx = view.getRunForConv(targetConvId);
  if (runCtx) {
    runCtx.runToken = -1;
    view.activeRunsByConv.delete(targetConvId);

    const snap = runCtx.liveController
      ? runCtx.liveController.getSnapshot()
      : { reasoning: "", toolTrace: [] };
    const rawPartial = runCtx.getStreamText ? runCtx.getStreamText() : "";
    const cleanPartial = parseQuestionBlocksFromText(rawPartial).cleanText.trim();

    if (runCtx.cleanupTimers) {
      try {
        runCtx.cleanupTimers();
      } catch (_) { /* Continue canceling the outstanding request. */ }
    }
    if (runCtx.liveController) {
      try {
        runCtx.liveController.finishAllRunning("error");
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

    const prevConv = runCtx.conv || view.getCurrentConversation();
    if (prevConv) {
      prevConv.updatedAt = Date.now();
      prevConv.messages.push({
        role: "assistant",
        content: cleanPartial
          ? tr("{0}\n\n> *(Interrupted by a new instruction.)*", "{0}\n\n> *（本轮已由新插入的指令打断接管）*", cleanPartial)
          : tr("*(Interrupted by a new instruction.)*", "*（本轮执行已由新插入的指令打断接管）*"),
        reasoning: snap.reasoning || "",
        toolTrace: snap.toolTrace || []
      });
    }

    if (view._activeRunConvId === targetConvId) {
      view._activeRunConvId = "";
      view._activeLivePanelEl = null;
      view._activeLiveStreamEl = null;
      view._activeLiveController = null;
      view._activeLiveStreamTextGetter = null;
      view._activeQuestionCardEl = null;
    }
    view.syncBusyUiForCurrentConv();
    // The next turn saves both the interruption and its replacement together.
  }

  if (view.queuePausedByConv && targetConvId) {
    view.queuePausedByConv.delete(targetConvId);
  }
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
  await view.executeTurnPayload(payload);
}

async function steerCurrentDraft(view) {
  const rawPrompt = (view.inputEl && view.inputEl.value ? view.inputEl.value : "").trim();
  const attachmentsToSend = view.pendingAttachments.slice();
  if (!rawPrompt && attachmentsToSend.length === 0) return false;

  const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
  const vendorId = view.plugin.settings.activeVendor;
  const conv = view.getCurrentConversation();

  view.inputEl.value = "";
  view.resetInputHistoryNav();
  view.pendingAttachments = [];
  view.renderContextRow();
  view.autoResizeTextarea();

  await view.interruptAndRunPayload({
    convId: conv.id,
    vendorId,
    rawPrompt,
    effectivePrompt,
    attachments: attachmentsToSend
  });
  return true;
}

async function steerQueuedItem(view, convId, itemId) {
  const queue = view.getQueueForConv(convId);
  const idx = queue.findIndex((item) => item.id === itemId);
  if (idx < 0) return false;
  const [item] = queue.splice(idx, 1);
  view.renderQueueTray();
  view.syncHeaderSyncIndicators();
  await view.interruptAndRunPayload(item);
  return true;
}

module.exports = {
  clearQueueDrainTimer,
  clearQueueForConv,
  editQueuedItem,
  enqueueCurrentDraft,
  getActiveConvRun,
  getActiveQueue,
  getQueueForConv,
  getRunForConv,
  getRunningConvCount,
  interruptAndRunPayload,
  isConvBusy,
  isViewingConv,
  moveQueuedItemUp,
  removeQueuedItem,
  resumeQueueForConv,
  steerCurrentDraft,
  steerQueuedItem,
  syncBusyUiForCurrentConv,
};
