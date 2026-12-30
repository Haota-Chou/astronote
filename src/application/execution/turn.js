"use strict";

const { bindQuality } = require("../study/review.js");
const { flushDraft } = require("../sessions/recovery.js");
const { Notice } = require("obsidian");
const { AGY_ERROR, NEW_CHAT, tr } = require("../../i18n/index.js");
const { usesCli } = require("../../core/permissions.js");
const { buildTurnTelemetry, estimateTokensFromText } = require("../../core/telemetry.js");
const fs = require("fs");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");
const { extractLatestCodexTurnQuestion, findCodexRolloutPathBySessionId } = require("../../providers/codex/history.js");
const { extractLatestAgyPendingQuestion, findAgyTranscriptPathBySessionId } = require("../../providers/antigravity/history.js");
const path = require("path");
const { attachmentSource, recordSource, uniqueSources } = require("../../core/sources.js");
const { webTraceFields } = require("../../core/web-browse.js");
const { prepareBrowser } = require("../web-browse.js");
const { releaseRun } = require("./lifecycle.js");
const { filterExcerpt } = require("../../core/study/state.js");
const { mayAutoAttach } = require("../turn-options.js");
const { studyEnabled } = require("../study/mode.js");
const { collectEvidence, contextFor, recordContext } = require("../study/focus.js");
const { checkpointFor, trackTask, verifyContinuation } = require("./tasks.js");
const { dispatchTurn } = require("./dispatch.js");
const { createQuestionPresenter } = require("./present-question.js");
const { releaseDraftNotice, reportSaveFailure } = require("../../infrastructure/storage/settings.js");

async function executeTurnPayload(view, payload, renderStreamText) {
  if (!payload || view._closed) return;
  const vendorId = payload.vendorId || view.plugin.settings.activeVendor;
  view.ensureDefaultConversation(vendorId);
  const convList = view.plugin.settings.conversationsByVendor[vendorId] || [];
  const conv = convList.find((c) => c.id === payload.convId);
  if (!conv) return;
  const previous = conv.messages.at(-1);
  if (payload.checkpoint && (view.isConvBusy(conv.id) || checkpointFor(conv) !== payload.checkpoint)) return;
  const context = payload.context || view.captureTurnContext(vendorId, payload.attachments, payload.webTicket, payload.effectivePrompt || payload.rawPrompt, conv);
  // Preserve identity across retries, including drafts without an initial queue id.
  const draftToken = payload.draftToken || Symbol("draft");
  const queueItem = () => ({
    draftToken,
    webTicket: payload.webTicket,
    id: payload.id || `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    convId: conv.id,
    vendorId,
    context,
    rawPrompt: payload.rawPrompt || payload.effectivePrompt || "",
    effectivePrompt: payload.effectivePrompt || payload.rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。"),
    attachments: Array.isArray(payload.attachments) ? payload.attachments.slice() : [],
    createdAt: payload.createdAt || Date.now()
  });
  if (view.isConvBusy(conv.id)) {
    const queue = view.getQueueForConv(conv.id);
    queue.push(queueItem());
    view.renderQueueTray();
    view.syncHeaderSyncIndicators();
    return;
  }

  const attachmentsToSend = Array.isArray(payload.attachments) ? payload.attachments.slice() : [];
  const effectivePrompt = payload.effectivePrompt || payload.rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");

  const contextFree = context.contextFree===true || payload.answerTo?._contextFree===true;
  const marker = contextFree ? {_contextFree:true} : {};
  const original = { title: conv.title, sourceCwd: conv.sourceCwd, updatedAt: conv.updatedAt, _lastLocalErrorAt: conv._lastLocalErrorAt };
  if (conv.messages.length === 0 && NEW_CHAT.test(conv.title)) {
    conv.title = effectivePrompt.replace(/\s+/g, " ").slice(0, 22);
  }

  const storedAttachments = attachmentsToSend.map((att) => {
    if (att.kind === "image") {
      const keepThumb = !att.documentPage && att.dataUrl && att.dataUrl.length <= 420000;
      return { kind: "image", name: att.name, source: att.source, dataUrl: keepThumb ? att.dataUrl : "" };
    }
    if (att.kind === "quote") {
      if (att.web) return { kind: "quote", web: att.web, text: att.text };
      return { kind: "quote", source: att.source, sourcePath: att.sourcePath, lineInfo: att.lineInfo, text: att.text };
    }
    return { kind: "file", name: att.name };
  });

  if (!usesCli(vendorId, context.cfg) && !(vendorId === "claude" && conv.sessionId)) conv.sourceCwd = context.workspacePath;
  conv.updatedAt = Date.now();
  conv._lastLocalErrorAt = 0;
  const question = {
    role: "user",
    content: effectivePrompt,
    ...marker,
    attachments: storedAttachments,
    // Until the provider starts, a saved prompt is not confirmed history.
    _pendingDispatch: {
      version: 1, answer: Boolean(payload.answerTo),
      ...(conv.title !== original.title ? { previousTitle: original.title, provisionalTitle: conv.title } : {})
    }
  };
  conv.messages.push(question);
  const staged = Object.fromEntries(Object.keys(original).map(key => [key, conv[key]]));
  if (view.isViewingConv(conv.id, vendorId)) {
    view.externalLiveState = null;
    view.stopLiveSessionSync();
  }
  // Reserve this conversation synchronously, before the first save or render yields.

  const runToken = ++view._runTokenSeq;
  const turnStartMs = Date.now();
  const viewingNow = view.isViewingConv(conv.id, vendorId);
  const liveController = view.createLiveExecutionController(view.messagesEl, turnStartMs, { detached: !viewingNow });
  const streamHost = activeDocument.createElement("div");
  const liveStreamEl = streamHost.createDiv({ cls: "mais-msg-assistant mais-live-stream is-hidden" });
  const liveStreamBodyEl = liveStreamEl.createDiv({ cls: "mais-msg-body mais-live-stream-body" });

  let firstTokenMs = 0;
  let latestStreamText = "";
  let streamRenderTimer = null;
  let pollTickCount = 0;
  const profile = context.profile;
  const prevTelemetry = conv.telemetry || null;
  let estInputTok = estimateTokensFromText(effectivePrompt);

  const tempImageFiles = [];
  const cleanupTempImages = () => {
    while (tempImageFiles.length > 0) {
      const f = tempImageFiles.pop();
      try {
        if (f && fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) { /* Temporary files may already have been removed. */ }
    }
  };

  let liveTranscriptWatcher = null;
  let watchedTargetPath = "";
  let watchDebounceTimer = null;
  const stopQuestionWatcher = () => {
    if (watchDebounceTimer) {
      window.clearTimeout(watchDebounceTimer);
      watchDebounceTimer = null;
    }
    if (liveTranscriptWatcher) {
      try {
        liveTranscriptWatcher.close();
      } catch (_) { /* The file watcher may already be closed. */ }
      liveTranscriptWatcher = null;
    }
  };

  let liveMeterTimer = null;
  const runCtx = {
    convId: conv.id,
    vendorId,
    context,
    conv,
    runToken,
    question, contextFree, capturedContext:context, webTicket:payload.webTicket,
    decisionAnswer:payload.answerTo ? {question:payload.answerTo.questionSpec?.question,answer:payload.answerTo.questionAnswerSummary}:undefined,
    markDispatched() {
      if (runCtx.runToken === -1) return;
      if (question._pendingDispatch) {
        delete runCtx.recoverable;
        flushDraft(view,conv);
        releaseDraftNotice(view.plugin, draftToken);
        if (runCtx.collectEvidence) try {
          recordContext(runCtx);
          runCtx.onStudyDispatched?.();
        } catch (_) {runCtx.observationIncomplete=true;}
      }
      delete question._pendingDispatch;
      if (previous?._taskCheckpoint) delete previous._taskCheckpoint;
      runCtx.restoreDraft = null;
      view.refreshTaskTray?.();
    },
    // Only an unsent question can roll back. Never rewind later edits to the conversation.
    restoreDraft(correctStorage = false, draftOnly = false) {
      runCtx.restoreDraft = null;
      delete runCtx.recoverable;
      const index = conv.messages.indexOf(question);
      if (index >= 0) conv.messages.splice(index, 1);
      for (const [key, value] of Object.entries(original)) {
        if (conv[key] === staged[key]) conv[key] = value;
      }
      if (payload.answerTo) {
        payload.answerTo.questionAnswered = false;
        delete payload.answerTo.questionAnswerSummary;
      } else if (!payload.checkpoint) {
        view.getQueueForConv(conv.id).unshift(queueItem());
      }
      if (view.getQueueForConv(conv.id).length) view.queuePausedByConv.set(conv.id, true);
      flushDraft(view,conv);
      // Correct any in-flight save that already serialized the provisional question.
      if (correctStorage) {
        void view.plugin.saveSettings({ draft: draftOnly }).catch(() => {
          // persist already warned for a rejected send. A cancellation can
          // start a corrective write independently and still needs a warning.
          if (!draftOnly && !saveFailed) {
            const queued = !view._closed && view.messageQueuesByConv?.get(conv.id)?.some(item => item.draftToken === draftToken);
            reportSaveFailure(view.plugin, queued ? draftToken : null);
          }
        });
      }
    },
    userAborted: false,
    child: null,
    abortController: null,
    pendingQuestionReject: null,
    liveController,
    livePanelEl: liveController.el,
    liveStreamEl,
    questionCardEl: null,
    getStreamText: () => latestStreamText,
    cleanupTimers: () => {
      if (liveMeterTimer) {
        window.clearInterval(liveMeterTimer);
        liveMeterTimer = null;
      }
      if (streamRenderTimer) {
        window.clearTimeout(streamRenderTimer);
        streamRenderTimer = null;
      }
      stopQuestionWatcher();
      cleanupTempImages();
    }
  };

  if(!payload.answerTo && !payload.checkpoint)runCtx.recoverable=queueItem();
  view.activeRunsByConv.set(conv.id, runCtx);
  flushDraft(view,conv);
  const task = trackTask(view, runCtx, turnStartMs);
  const isRunCurrent = () =>
    Boolean(view.activeRunsByConv.get(conv.id) === runCtx && runCtx.runToken === runToken);


  let saveFailed = false;
  async function persist(beforeSend = false) {
    const draftOnly = beforeSend && !payload.answerTo && !payload.checkpoint && !payload.hasInterruption;
    try {
      await view.plugin.saveSettings({ draft: draftOnly });
      return true;
    } catch (error) {
      if (beforeSend && !isRunCurrent()) return false;
      saveFailed = true;
      if (beforeSend) runCtx.restoreDraft?.(true, draftOnly);
      if (isRunCurrent() && view.getQueueForConv(conv.id).length) view.queuePausedByConv.set(conv.id, true);
      reportSaveFailure(view.plugin, beforeSend && !payload.answerTo && !payload.checkpoint ? draftToken : null);
      return false;
    }
  }

  const { liveQuestionState, presentLiveQuestion } = createQuestionPresenter(view, runCtx, isRunCurrent, persist);

  const checkDiskPendingQuestion = () => {
    if (runCtx.duplex || contextFree || !isRunCurrent() || !runCtx.child || liveQuestionState.spec || !conv.sessionId) return;
    try {
      if (vendorId === "codex") {
        const polledSpec = extractLatestCodexTurnQuestion(conv.sessionId, turnStartMs);
        if (polledSpec) {
          presentLiveQuestion(polledSpec, { haltCliForUserChoice: true });
        }
      } else if (
        vendorId === "antigravity" &&
        context.cfg.mode === "cli"
      ) {
        const pending = extractLatestAgyPendingQuestion(conv.sessionId, turnStartMs);
        if (pending && pending.spec) {
          presentLiveQuestion(pending.spec, {
            haltCliForUserChoice: true,
            assistantText: pending.content || ""
          });
        }
      }
    } catch (_) { /* The transcript may still be flushing. Retry on the next change. */ }
  };

  const ensureDiskQuestionWatcher = () => {
    if (runCtx.duplex || contextFree || !isRunCurrent() || !runCtx.child || !conv.sessionId || liveTranscriptWatcher) return;
    let targetPath = "";
    if (vendorId === "codex") {
      targetPath = findCodexRolloutPathBySessionId(conv.sessionId);
    } else if (
      vendorId === "antigravity" &&
      context.cfg.mode === "cli"
    ) {
      targetPath = findAgyTranscriptPathBySessionId(conv.sessionId);
    }
    if (!targetPath || targetPath === watchedTargetPath || !fs.existsSync(targetPath)) return;
    stopQuestionWatcher();
    watchedTargetPath = targetPath;
    try {
      liveTranscriptWatcher = fs.watch(targetPath, () => {
        if (watchDebounceTimer) window.clearTimeout(watchDebounceTimer);
        watchDebounceTimer = window.setTimeout(() => {
          watchDebounceTimer = null;
          checkDiskPendingQuestion();
        }, 25);
      });
    } catch (_) {
      liveTranscriptWatcher = null;
    }
  };

  const flushStreamUi = () => {
    streamRenderTimer = null;
    if (!isRunCurrent()) return;
    if (!latestStreamText) return;
    // A streaming fence can still be followed by example text. Native tool
    // requests are handled immediately, text decisions only when complete.
    const parsedStream = parseQuestionBlocksFromText(latestStreamText);
    const { cleanText } = parsedStream;
    if (!cleanText && !parsedStream.questionSpec) {
      liveStreamEl.classList.add("is-hidden");
      return;
    }
    liveStreamEl.classList.remove("is-hidden");
    if (view.renderLiveChoice) view.renderLiveChoice(runCtx,liveStreamBodyEl,cleanText,renderStreamText,parsedStream.questionSpec);
    else void renderStreamText(liveStreamBodyEl, cleanText);
    if (liveStreamEl.isConnected) view.messageScroll?.refresh();
  };

  const onStreamDelta = (fullText) => {
    if (!isRunCurrent()) return;
    const next = String(fullText || "");
    if (!next) return;
    if (!firstTokenMs) firstTokenMs = Date.now();
    latestStreamText = next;
    if (!streamRenderTimer) {
      streamRenderTimer = window.setTimeout(flushStreamUi, 75);
    }
  };

  liveMeterTimer = window.setInterval(() => {
    if (!isRunCurrent()) return;
    const now = Date.now();
    if (view.isViewingConv(conv.id, vendorId)) {
      const outEst = latestStreamText ? estimateTokensFromText(latestStreamText) : 0;
      const priorSize = runCtx.sessionAction && runCtx.sessionAction!=="start" ?
        (prevTelemetry?.ctxUsed || 0)+(prevTelemetry?.outputTokens || 0) : 0;
      const baseCtxIn = runCtx.reportedContext ?? (priorSize+(runCtx.inputEstimate ?? (prevTelemetry?.ctxUsed || estInputTok)));
      view.updateTelemetryDisplay(
        buildTurnTelemetry({
          vendorId,
          modelId: profile.modelId,
          codexCatalog: view.codexModels,
          inputTokens: baseCtxIn,
          cacheReadTokens: 0,
          cacheIncludedInInput: false,
          outputTokens: outEst,
          startMs: turnStartMs,
          firstTokenMs,
          endMs: now,
          estimated: true
        })
      );
    }
    liveController.tick(now);
    task.tick(now);

    pollTickCount++;
    ensureDiskQuestionWatcher();
    if (pollTickCount % (liveTranscriptWatcher ? 8 : 3) === 0) checkDiskPendingQuestion();
  }, 250);

  const setLiveStatus = (text) => {
    if (!isRunCurrent()) return;
    liveController.setStatus(text);
  };

  const liveHooks = {
    runCtx,
    isCurrent: isRunCurrent,
    setStatus: setLiveStatus,
    setPlan: plan=>{ if (isRunCurrent()) liveController.setPlan(plan); },
    startStep: (spec) => {
      if (isRunCurrent()) liveController.startStep(spec);
    },
    updateStep: (id, patch) => {
      if (isRunCurrent()) liveController.updateStep(id, patch);
    },
    finishStep: (id, patch) => {
      if (isRunCurrent()) liveController.finishStep(id, patch);
    },
    finishAllRunning: (status) => {
      if (isRunCurrent()) liveController.finishAllRunning(status);
    },
    addStep: (spec) => {
      if (isRunCurrent()) liveController.addStep(spec);
    },
    appendReasoning: (delta, opts) => {
      if (isRunCurrent()) liveController.appendReasoning(delta, opts);
    },
    onQuestion: (spec, opts) => {
      if (isRunCurrent()) presentLiveQuestion(spec, opts);
    }
  };

  let shouldAnimateFinal = false;
  let finalQuestionSpec = null;
  try {
    view.updateControlsDisplay();
    if (!await persist(true) || !isRunCurrent()) return;
    if (view.isViewingConv(conv.id, vendorId)) await view.renderMessages({ preserveScroll: Boolean(payload.id) });
    if (!isRunCurrent()) return;
    const note = await context.note;
    if (!isRunCurrent()) return;
    if (vendorId === "claude" && conv.sessionId) {
      if (!usesCli(vendorId, context.cfg)) throw new Error(tr("Switch {0} to CLI mode", "将 {0} 切换为 CLI 模式", "Claude"));
      if (conv.sourceCwd && path.relative(context.workspacePath, conv.sourceCwd) !== "") {
        throw new Error(tr("Switch to this folder · {0}", "切到当前目录 · {0}", conv.sourceCwd));
      }
    }
    await view.prepareTurn(vendorId, context, runCtx);
    if (!isRunCurrent()) return;
    if (payload.checkpoint) {
      // Never restore write access from a checkpoint, including on a native resume.
      verifyContinuation(view, runCtx, previous, payload.checkpoint);
    }
    runCtx.collectEvidence = studyEnabled(view.plugin) && collectEvidence(view,runCtx,context);
    if (payload.webTicket && !contextFree) {
      await prepareBrowser(view, payload.webTicket, effectivePrompt, liveHooks);
      if (!isRunCurrent()) return;
      if (runCtx.browser?.packet) estInputTok += estimateTokensFromText(runCtx.browser.packet);
    }
    const activeCtx = !contextFree && view.plugin.settings.includeActiveNote && runCtx.context.permissionMode !== "chat-only" &&
      (!context.notePath || mayAutoAttach(view,context.notePath,conv,context,vendorId)) ?
      filterExcerpt(view.plugin.journal?.data,note,note?.length) : "";
    runCtx.activeNotePath = activeCtx ? context.notePath : "";
    task.includedNote = !!activeCtx;
    runCtx.sources = uniqueSources(storedAttachments.map(attachmentSource));
    if (activeCtx && context.notePath) recordSource(runCtx, { path: context.notePath, attachedNote: true });
    if (runCtx.collectEvidence) {
      contextFor(view,runCtx,effectivePrompt,context);
      bindQuality(view,runCtx);
      if (runCtx.study?.text) estInputTok += estimateTokensFromText(runCtx.study.text);
    }
    const reply = await dispatchTurn(view, {
      conv, vendorId, context, attachmentsToSend, effectivePrompt, activeCtx,
      runToken, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks
    });
    if (!isRunCurrent()) return;

    runCtx.markDispatched();
    task.finished = true;
    delete question._taskCheckpoint;
    const turnEndMs = Date.now();
    if (!reply.telemetry) {
      const outTok = estimateTokensFromText(reply.content || "");
      reply.telemetry = buildTurnTelemetry({
        vendorId,
        modelId: profile.modelId,
        codexCatalog: view.codexModels,
        inputTokens: (runCtx.inputEstimate ?? estInputTok) + (runCtx.sessionAction && runCtx.sessionAction!=="start"
          ? (prevTelemetry?.ctxUsed || 0)+(prevTelemetry?.outputTokens || 0) : 0),
        cacheReadTokens: 0,
        cacheIncludedInInput: false,
        outputTokens: outTok,
        startMs: turnStartMs,
        firstTokenMs,
        endMs: turnEndMs,
        estimated: true
      });
    }

    if (reply.isErrorReply || AGY_ERROR.test(reply.content || "")) {
      conv._lastLocalErrorAt = Date.now();
    } else if (!latestStreamText) {
      shouldAnimateFinal = true;
    }
    const parsed = parseQuestionBlocksFromText(reply.content);
    finalQuestionSpec = reply.questionSpec || parsed.questionSpec || liveQuestionState.spec;
    if (runCtx.collectEvidence) {
      runCtx.studyStatus=reply.isErrorReply ? "failed" : finalQuestionSpec && !liveQuestionState.answered ? "awaiting":"answered";
      if(runCtx.studyStatus==="awaiting")runCtx.pendingTopic=finalQuestionSpec.question;
      runCtx.diagnosticUsage = reply.telemetry;
    }
    if (runCtx.sessionAction && reply.telemetry) {
      reply.telemetry.sessionAction=runCtx.sessionAction;
      reply.telemetry.reusedNote=runCtx.reusedNote;
    }
    conv.telemetry = reply.telemetry;
    conv.updatedAt = turnEndMs;
    conv.messages.push({
      ...marker, role: "assistant",
      content: parsed.cleanText || (runCtx.choices?.length ? "" : finalQuestionSpec ? tr("Choose an option below.", "请在下方选项卡片中确认：") : tr("(No text output)", "(无文本输出)")),
      reasoning: reply.reasoning || "",
      sources: uniqueSources(runCtx.sources || []),
      ...webTraceFields(runCtx.browser, reply.toolTrace, tr("Page unavailable", "网页不可用")),
      telemetry: reply.telemetry,
      ...(runCtx.choices?.length ? {choices:runCtx.choices} : {}),
      ...(finalQuestionSpec ? { questionSpec: finalQuestionSpec } : {}),
      ...(finalQuestionSpec && liveQuestionState.answered
        ? {
            questionAnswered: true,
            questionAnswerSummary: liveQuestionState.answerSummary
          }
        : {})
    });
    await persist();
  } catch (err) {
    if (!isRunCurrent()) return;
    // Preflight failures (including a declined CLI prompt) never reached a provider.
    task.finished = true;
    delete question._taskCheckpoint;
    if (runCtx.collectEvidence) runCtx.studyStatus="failed";
    const retryCard = Boolean((payload.answerTo || payload.checkpoint) && runCtx.restoreDraft);
    runCtx.restoreDraft?.();
    const msg = err && err.message ? err.message : String(err);
    if (retryCard) {
      // Keep the question last so the editor can be restored with its draft.
      new Notice(tr("**Run failed**: {0}", "**执行失败**：{0}", msg));
      await persist();
      return;
    }
    conv._lastLocalErrorAt = Date.now();
    conv.messages.push({
      ...marker, role: "assistant",
      content: tr("**Run failed**: {0}", "**执行失败**：{0}", msg)
    });
    await persist();
  } finally {
    if (isRunCurrent() && releaseRun(view, conv.id, runCtx, "complete")) {
      const pendingQueue = view.getQueueForConv(conv.id);
      const awaitingQuestion = Boolean(finalQuestionSpec && !liveQuestionState.answered);
      if (awaitingQuestion || saveFailed || task.saveFailed || view.queuePausedByConv.get(conv.id)) {
        if (pendingQueue.length > 0) {
          if (!view.queuePausedByConv) view.queuePausedByConv = new Map();
          view.queuePausedByConv.set(conv.id, true);
          view.renderQueueTray();
          view.syncHeaderSyncIndicators();
        }
        if (view.isViewingConv(conv.id, vendorId)) view.startLiveSessionSync();
      } else if (!runCtx.userAborted && pendingQueue.length > 0) {
        // Leave the item in the queue until dispatch. A stop or a new send cannot lose it.
        const dTimer = window.setTimeout(() => {
          view.queueDrainTimersByConv.delete(conv.id);
          if (!view._closed && !view.queuePausedByConv.get(conv.id)) void view.resumeQueueForConv(conv.id);
        }, 45);
        view.queueDrainTimersByConv.set(conv.id, dTimer);
      } else {
        if (view.isViewingConv(conv.id, vendorId)) view.startLiveSessionSync();
      }
      view.updateControlsDisplay();
      if (view.isViewingConv(conv.id, vendorId)) {
        await view.renderMessages({ preserveScroll: true, animateLastAssistant: shouldAnimateFinal });
      }
    }
  }
}

module.exports = { executeTurnPayload };
