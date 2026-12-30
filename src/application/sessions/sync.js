"use strict";

const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { isClaudeTranscript } = require("../../providers/claude/history.js");
const fs = require("fs");
const { findAgyTranscriptPathBySessionId } = require("../../providers/antigravity/history.js");
const { findCodexRolloutPathBySessionId } = require("../../providers/codex/history.js");
const { NATIVE_HISTORY, nativeSnapshot } = require("./library.js");
const { AGY_ERROR, NEW_CHAT, RUN_FAILED, tr } = require("../../i18n/index.js");
const { computeConversationFingerprint } = require("../../core/sessions/identity.js");
const { cleanSessionTitle } = require("../../core/sessions/protocol.js");
const { Notice } = require("obsidian");
const path = require("path");

function resolveConversationDiskTarget(view, vendorId, conv) {
  if (!conv || !conv.sessionId) return "";
  if (vendorId === "claude") {
    // Never replace older, plugin-only messages with a shorter native log.
    return isClaudeTranscript(conv.sourceFile, conv.sessionId) ? conv.sourceFile : "";
  }
  if (conv.sourceFile && fs.existsSync(conv.sourceFile)) {
    return conv.sourceFile;
  }
  if (vendorId === "antigravity") {
    const found = findAgyTranscriptPathBySessionId(conv.sessionId);
    if (found) conv.sourceFile = found;
    return found;
  }
  if (vendorId === "codex") {
    const found = findCodexRolloutPathBySessionId(conv.sessionId);
    if (found) conv.sourceFile = found;
    return found;
  }
  if (vendorId === "kimi") {
    const meta = (view.kimiSessions || []).find((s) => s.id === conv.sessionId);
    const found = meta && meta.filePath && fs.existsSync(meta.filePath) ? meta.filePath : "";
    if (found) conv.sourceFile = found;
    return found;
  }
  return "";
}

function reconcileMessagesFromSnapshot(view, conv, snapshotMessages) {
  const messages = Array.isArray(conv.messages) ? conv.messages : [];
  const prevMsgs = messages.filter(m=>!m?._contextFree);
  // Native logs may lag, rotate or consist of a trailing page. Only extend a
  // known sequence. Unmatched history must never delete plugin-only messages.
  const key = m => m?.role + "\n" + String(m?.content || "").trim();
  const before = prevMsgs.map(key);
  const incoming = snapshotMessages.map(key);
  if (!incoming.length) return;
  let offset = 0;
  const matches = start => incoming.every((value, i) =>
    start + i >= before.length || before[start + i] === value);
  if (before.length && !matches(0)) {
    // Require a unique turn boundary, not a repeated one-word assistant reply.
    const candidates = [];
    for (let i = Math.max(1, before.length - incoming.length + 1); i < before.length - 1; i++) {
      if (before[i] === incoming[0] && matches(i)) candidates.push(i);
    }
    if (candidates.length !== 1) return;
    offset = candidates[0];
  }
  if (offset + incoming.length < before.length) return;
  const aligned = snapshotMessages.map((sm, i) => {
    const previous = prevMsgs[offset + i];
    if (!previous) return { ...sm };
    const copy = { ...previous, ...sm };
    if (previous.toolTrace?.length && (conv.cliProtocol==="acp" || !sm.toolTrace?.length)) {
      copy.toolTrace = previous.toolTrace;
      if (previous.webSteps) copy.webSteps = previous.webSteps;
    }
    // The warm client may have resolved a request before the rollout flushed
    // its matching output. Preserve the user's receipt across both appends.
    if (previous.choices?.length) {
      copy.choices=sm.choices?.length ? sm.choices.map((choice,index)=>{
        const prior=previous.choices[index];
        if (prior && JSON.stringify(prior.spec)===JSON.stringify(choice.spec) &&
            (!choice.summary || prior.summary===choice.summary)) return prior;
        return choice;
      }) : previous.choices;
      if (copy.choices.length===previous.choices.length && copy.choices.every((c,i)=>c===previous.choices[i]))
        copy.choices=previous.choices;
    }
    if (copy.questionSpec && copy.choices?.some(c=>c.summary &&
        JSON.stringify(c.spec)===JSON.stringify(copy.questionSpec)) && !previous.questionSpec)
      delete copy.questionSpec;
    if (previous.sources?.length && !sm.sources?.length) copy.sources = previous.sources;
    if (previous.attachments?.length && !sm.attachments?.length) copy.attachments = previous.attachments;
    if (previous.questionAnswered && previous.questionSpec?.question === copy.questionSpec?.question) {
      copy.questionAnswered = true;
      copy.questionAnswerSummary = previous.questionAnswerSummary || "";
    }
    // A sync with no visual change leaves the mounted buttons in place.
    // Retain their owner identity, including drafts keyed by message.
    if (previous.questionSpec && JSON.stringify(previous.questionSpec)===JSON.stringify(copy.questionSpec))
      copy.questionSpec=previous.questionSpec;
    if (Object.keys(copy).length===Object.keys(previous).length &&
        Object.keys(copy).every(k=>copy[k]===previous[k])) return previous;
    return copy;
  });
  const updated = prevMsgs.slice(0, offset).concat(aligned);
  let cursor=0;
  conv.messages = messages.map(m=>m?._contextFree ? m : updated[cursor++]).concat(updated.slice(cursor));
}

async function syncActiveConversationFromDisk(view, { force = false, notify = false, animateNew = !force } = {}) {
  const curConv = view.getCurrentConversation();
  if ((curConv && view.isConvBusy(curConv.id)) || view._liveSyncInFlight) return false;
  const vendorId = view.plugin.settings.activeVendor;
  if (!NATIVE_HISTORY[vendorId]) {
    view.externalLiveState = null;
    view.renderExternalLiveRow();
    view.syncHeaderSyncIndicators();
    return false;
  }

  const conv = view.getCurrentConversation();
  const targetPath = view.resolveConversationDiskTarget(vendorId, conv);
  if (!targetPath || !fs.existsSync(targetPath)) {
    view.externalLiveState = null;
    view.renderExternalLiveRow();
    view.syncHeaderSyncIndicators();
    return false;
  }

  let st = null;
  try {
    st = fs.statSync(targetPath);
  } catch (_) {
    return false;
  }

  const sameConv = view._lastWatchedConvId === conv.id && view._lastWatchedPath === targetPath;
  if (
    !force &&
    sameConv &&
    st.mtimeMs === view._lastDiskMtimeMs &&
    st.size === view._lastDiskSize &&
    !(view.externalLiveState && view.externalLiveState.active)
  ) {
    return false;
  }

  view._liveSyncInFlight = true;
  try {
    const snapshot = nativeSnapshot(view, vendorId, targetPath, conv.sessionId);

    view._lastDiskMtimeMs = snapshot.mtimeMs || st.mtimeMs;
    view._lastDiskSize = snapshot.size || st.size;
    view._lastWatchedPath = targetPath;
    view._lastWatchedConvId = conv.id;

    let didChangeMessages = false;
    let shouldAnimateAssistant = false;
    if (Array.isArray(snapshot.messages) && snapshot.messages.length > 0) {
      const curMsgs = Array.isArray(conv.messages) ? conv.messages : [];
      const tailMsg = curMsgs.length > 0 ? curMsgs[curMsgs.length - 1] : null;
      const prevTailKey = tailMsg ? `${tailMsg.role}:${String(tailMsg.content || "")}` : "";
      const hasFreshLocalErr =
        tailMsg &&
        typeof tailMsg.content === "string" &&
        (AGY_ERROR.test(tailMsg.content) || RUN_FAILED.test(tailMsg.content)) &&
        !force &&
        Number(conv._lastLocalErrorAt || 0) > 0 &&
        snapshot.mtimeMs <= Number(conv._lastLocalErrorAt) + 1500;

      const hasPendingLocalQuestion = Boolean(
        tailMsg &&
          tailMsg.role === "assistant" &&
          tailMsg.questionSpec &&
          !tailMsg.questionAnswered
      );
      const snapUserCount = snapshot.messages.filter((m) => m && m.role === "user").length;
      const localUserCount = curMsgs.filter((m) => m && !m._contextFree && m.role === "user").length;
      const protectPendingQuestion = Boolean(
        hasPendingLocalQuestion && !force && snapUserCount <= localUserCount
      );

      if (!hasFreshLocalErr && !protectPendingQuestion) {
        const prevFp = computeConversationFingerprint(curMsgs);
        view.reconcileMessagesFromSnapshot(conv, snapshot.messages);
        const nextFp = computeConversationFingerprint(conv.messages);
        if (prevFp !== nextFp) {
          didChangeMessages = true;
          const nextTail = conv.messages.length > 0 ? conv.messages[conv.messages.length - 1] : null;
          const nextTailKey = nextTail ? `${nextTail.role}:${String(nextTail.content || "")}` : "";
          shouldAnimateAssistant = Boolean(
            animateNew &&
              nextTail &&
              nextTail.role === "assistant" &&
              nextTailKey !== prevTailKey
          );
          conv._lastLocalErrorAt = 0;
          conv.updatedAt = snapshot.mtimeMs || Date.now();
          if (!conv.title || NEW_CHAT.test(conv.title)) {
            const firstUser = conv.messages.find((m) => m.role === "user" && m.content);
            if (firstUser) {
              conv.title = cleanSessionTitle(firstUser.content) || conv.title;
              if (view.threadTextEl) view.threadTextEl.setText(conv.title);
            }
          }
        }
      }
    }

    if (snapshot.telemetry) {
      const last=conv.messages?.at(-1);
      const state=last?.role==="assistant" && last.content===snapshot.messages?.at(-1)?.content && last.telemetry;
      conv.telemetry = state?.sessionAction ? {...snapshot.telemetry,sessionAction:state.sessionAction,reusedNote:state.reusedNote} : snapshot.telemetry;
    }
    view.externalLiveState = snapshot.liveActivity || null;

    if (didChangeMessages) {
      await view.renderMessages({
        preserveScroll: true,
        animateLastAssistant: shouldAnimateAssistant
      });
      const now = Date.now();
      if (force || !view.externalLiveState || now - view._lastSyncSaveAt > 3000) {
        view._lastSyncSaveAt = now;
        if (!await saveViewState(view.plugin)) notify = false;
      }
    } else {
      view.renderExternalLiveRow();
    }

    view.updateTelemetryDisplay();
    view.syncHeaderSyncIndicators();

    if (notify) {
      new Notice(
        didChangeMessages
          ? tr("Synced the latest conversation ({0} messages)", "已同步最新对话 ({0} 条)", conv.messages.length)
          : view.externalLiveState && view.externalLiveState.active
          ? tr("The agent is running locally. Live sync is on.", "Agent 正在本机执行，已开启实时同步")
          : tr("Already up to date", "当前已是最新记录")
      );
    }
    return didChangeMessages;
  } finally {
    view._liveSyncInFlight = false;
  }
}

function stopLiveSessionSync(view) {
  view.cancelProgressiveReveal();
  if (view._liveSyncTimer) {
    window.clearInterval(view._liveSyncTimer);
    view._liveSyncTimer = null;
  }
  if (view._liveWatchDebounce) {
    window.clearTimeout(view._liveWatchDebounce);
    view._liveWatchDebounce = null;
  }
  if (view._liveWatcher) {
    try {
      view._liveWatcher.close();
    } catch (_) { /* The file watcher may already be closed. */ }
    view._liveWatcher = null;
  }
  view._lastWatchedPath = "";
  view._lastWatchedConvId = "";
}

function startLiveSessionSync(view) {
  const vendorId = view.plugin.settings.activeVendor;
  const conv = view.getCurrentConversation();
  const targetPath = view.resolveConversationDiskTarget(vendorId, conv);

  if (!targetPath) {
    view.stopLiveSessionSync();
    view.syncHeaderSyncIndicators();
    return;
  }

  if (view._liveWatcher && view._lastWatchedPath === targetPath && view._lastWatchedConvId === conv.id) {
    return;
  }

  view.stopLiveSessionSync();
  view._lastWatchedPath = targetPath;
  view._lastWatchedConvId = conv.id;

  const triggerDebounced = () => {
    if (view.isConvBusy(conv.id) || (typeof activeDocument !== "undefined" && activeDocument.hidden)) return;
    if (view._liveWatchDebounce) window.clearTimeout(view._liveWatchDebounce);
    view._liveWatchDebounce = window.setTimeout(() => {
      view._liveWatchDebounce = null;
      view.syncActiveConversationFromDisk({ force: false });
    }, 220);
  };

  try {
    const watchDir = path.dirname(targetPath);
    const targetName = path.basename(targetPath).toLowerCase();
    if (fs.existsSync(watchDir)) {
      view._liveWatcher = fs.watch(watchDir, { persistent: false }, (_eventType, filename) => {
        if (!filename || String(filename).toLowerCase() === targetName) {
          triggerDebounced();
        }
      });
    }
  } catch (_) {
    view._liveWatcher = null;
  }

  view._liveSyncTimer = window.setInterval(() => {
    if (view.isConvBusy(conv.id)) return;
    if (typeof activeDocument !== "undefined" && activeDocument.hidden) return;
    if (!view._isViewVisible) return;
    view.syncActiveConversationFromDisk({ force: false });
  }, 1200);

  view.syncHeaderSyncIndicators();
}

module.exports = {
  reconcileMessagesFromSnapshot,
  resolveConversationDiskTarget,
  startLiveSessionSync,
  stopLiveSessionSync,
  syncActiveConversationFromDisk,
};
