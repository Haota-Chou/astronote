"use strict";

const { AGY_ERROR, NEW_CHAT, tr } = require("../../i18n/index.js");
const { usesCli } = require("../../core/permissions.js");
const { buildTurnTelemetry, estimateTokensFromText } = require("../../core/telemetry.js");
const fs = require("fs");
const { normalizeQuestionSpec, parseQuestionBlocksFromText } = require("../../core/questions.js");
const { extractLatestCodexTurnQuestion, findCodexRolloutPathBySessionId } = require("../../providers/codex/history.js");
const { extractLatestAgyPendingQuestion, findAgyTranscriptPathBySessionId } = require("../../providers/antigravity/history.js");
const path = require("path");
const { attachmentSource, recordSource, uniqueSources } = require("../../core/sources.js");
const os = require("os");
const { reportSaveFailure } = require("../../infrastructure/storage/settings.js");

async function executeTurnPayload(view, payload, renderStreamText) {
  if (!payload || view._closed) return;
  const vendorId = payload.vendorId || view.plugin.settings.activeVendor;
  view.ensureDefaultConversation(vendorId);
  const convList = view.plugin.settings.conversationsByVendor[vendorId] || [];
  const conv = convList.find((c) => c.id === payload.convId);
  if (!conv) return;
  const context = payload.context || view.captureTurnContext(vendorId);
  const queueItem = () => ({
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

  const original = { title: conv.title, sourceCwd: conv.sourceCwd, updatedAt: conv.updatedAt, _lastLocalErrorAt: conv._lastLocalErrorAt };
  if (conv.messages.length === 0 && NEW_CHAT.test(conv.title)) {
    conv.title = effectivePrompt.replace(/\s+/g, " ").slice(0, 22);
  }

  const storedAttachments = attachmentsToSend.map((att) => {
    if (att.kind === "image") {
      const keepThumb = att.dataUrl && att.dataUrl.length <= 420000;
      return { kind: "image", name: att.name, source: att.source, dataUrl: keepThumb ? att.dataUrl : "" };
    }
    if (att.kind === "quote") {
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
    attachments: storedAttachments
  };
  conv.messages.push(question);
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
  for (const m of conv.messages.slice(-12, -1)) {
    estInputTok += estimateTokensFromText(m && m.content ? m.content : "");
  }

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
      if (runCtx.approvalModal) runCtx.approvalModal.close();
      cleanupTempImages();
    }
  };

  view.activeRunsByConv.set(conv.id, runCtx);
  const isRunCurrent = () =>
    Boolean(view.activeRunsByConv.get(conv.id) === runCtx && runCtx.runToken === runToken);


  let saveFailed = false;
  async function persist(beforeSend = false) {
    try {
      await view.plugin.saveSettings();
      return true;
    } catch (error) {
      saveFailed = true;
      if (beforeSend && isRunCurrent() && conv.messages.at(-1) === question) {
        // Keep the unsent attachment payload out of future API history.
        conv.messages.pop();
        Object.assign(conv, original);
        view.getQueueForConv(conv.id).unshift(queueItem());
      }
      if (view.getQueueForConv(conv.id).length) view.queuePausedByConv.set(conv.id, true);
      reportSaveFailure(beforeSend);
      return false;
    }
  }

  const liveQuestionState = {
    spec: null,
    answered: false,
    answerSummary: "",
    cardEl: null
  };
  const previouslyAnsweredQuestions = new Set(
    (conv.messages || [])
      .filter((m) => m && m.questionSpec && m.questionAnswered && m.questionSpec.question)
      .map((m) => m.questionSpec.question)
  );

  const presentLiveQuestion = async (rawSpec, { fromDiskPoll = false, haltCliForUserChoice = false, assistantText = "" } = {}) => {
    if (!isRunCurrent() || liveQuestionState.answered) return;
    const spec = normalizeQuestionSpec(rawSpec);
    if (!spec) return;
    if (liveQuestionState.spec && liveQuestionState.spec.question === spec.question) return;
    if (fromDiskPoll && previouslyAnsweredQuestions.has(spec.question)) return;

    liveQuestionState.spec = spec;
    liveController.startStep({
      id: "live-question",
      kind: "question",
      title: tr("Waiting for your choice", "等待你的选择"),
      detail: spec.question
    });
    liveController.setStatus(tr("Waiting for your choice below…", "等待你在下方选项卡片中确认…"));

    if (haltCliForUserChoice) {
      runCtx.runToken = -1;
      view.activeRunsByConv.delete(conv.id);
      runCtx.cleanupTimers();
      const snap = liveController.getSnapshot();
      liveController.destroy();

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

      const cleanPartial = parseQuestionBlocksFromText(latestStreamText).cleanText.trim();
      conv.updatedAt = Date.now();
      conv.messages.push({
        role: "assistant",
        content: String(assistantText || "").trim() || cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
        reasoning: snap.reasoning || "",
        toolTrace: snap.toolTrace || [],
        questionSpec: spec,
        questionAnswered: false
      });
      runCtx.questionCardEl = null;

      if (view.getQueueForConv(conv.id).length > 0) {
        if (!view.queuePausedByConv) view.queuePausedByConv = new Map();
        view.queuePausedByConv.set(conv.id, true);
      }

      view.syncBusyUiForCurrentConv();
      await persist();
      view.updateControlsDisplay();
      if (view.isViewingConv(conv.id, vendorId)) {
        await view.renderMessages();
      }
      return;
    }

    if (liveQuestionState.cardEl && liveQuestionState.cardEl.isConnected) {
      liveQuestionState.cardEl.remove();
    }
    const viewingThisConv = view.isViewingConv(conv.id, vendorId);
    const mountHost = viewingThisConv && view.messagesEl ? view.messagesEl : activeDocument.createElement("div");
    const cardEl = view.renderQuestionCardElement(mountHost, spec, async (ans) => {
      liveQuestionState.answered = true;
      const isMultiQ = Array.isArray(spec.questions) && spec.questions.length > 1;
      const answerText = isMultiQ
        ? [ans.selected.join("；"), ans.note].filter(Boolean).join("；")
        : [ans.selected.join("、"), ans.note].filter(Boolean).join(" · ");
      liveQuestionState.answerSummary = ans.skipped ? tr("Skipped", "已跳过") : answerText;
      liveController.finishStep("live-question", {
        status: "done",
        outputPreview: liveQuestionState.answerSummary
      });
      if (runCtx.questionCardEl === cardEl) {
        runCtx.questionCardEl = null;
      }
      if (ans.skipped) {
        return;
      }

      // Mid-turn selection while CLI/run is still active: stop remaining turn & auto-resume same sessionId
      if (isRunCurrent()) {
        runCtx.runToken = -1;
        view.activeRunsByConv.delete(conv.id);
        runCtx.cleanupTimers();
        const snap = liveController.getSnapshot();
        liveController.destroy();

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

        const cleanPartial = parseQuestionBlocksFromText(latestStreamText).cleanText.trim();
        conv.updatedAt = Date.now();
        conv.messages.push({
          role: "assistant",
          content: cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
          reasoning: snap.reasoning || "",
          toolTrace: snap.toolTrace || [],
          questionSpec: spec,
          questionAnswered: true,
          questionAnswerSummary: answerText
        });
        runCtx.questionCardEl = null;

        view.syncBusyUiForCurrentConv();
        if (!await persist()) return;

        const followUpText = isMultiQ
          ? tr("My answers to the {0} questions are\n{1}", "针对以上 {0} 个问题，我的选择如下：\n{1}", spec.questions.length, answerText)
          : tr("For “{0}”, my choice is {1}", "针对「{0}」，我的选择是：{1}", spec.question, answerText);
        await view.executeTurnPayload({
          convId: conv.id,
          context,
          vendorId,
          rawPrompt: followUpText,
          effectivePrompt: followUpText,
          attachments: []
        });
      }
    });
    cardEl.classList.add("is-live-question");
    liveQuestionState.cardEl = cardEl;
    runCtx.questionCardEl = cardEl;

    if (viewingThisConv && view.messagesEl && view.messagesEl.isConnected) {
      view.messagesEl.scrollTop = view.messagesEl.scrollHeight;
    }
  };

  const checkDiskPendingQuestion = () => {
    if (!isRunCurrent() || !runCtx.child || liveQuestionState.spec || !conv.sessionId) return;
    try {
      if (vendorId === "codex") {
        const polledSpec = extractLatestCodexTurnQuestion(conv.sessionId);
        if (polledSpec) {
          presentLiveQuestion(polledSpec, { fromDiskPoll: true, haltCliForUserChoice: true });
        }
      } else if (
        vendorId === "antigravity" &&
        context.cfg.mode === "cli"
      ) {
        const pending = extractLatestAgyPendingQuestion(conv.sessionId, turnStartMs);
        if (pending && pending.spec) {
          presentLiveQuestion(pending.spec, {
            fromDiskPoll: true,
            haltCliForUserChoice: true,
            assistantText: pending.content || ""
          });
        }
      }
    } catch (_) { /* The transcript may still be flushing. Retry on the next change. */ }
  };

  const ensureDiskQuestionWatcher = () => {
    if (!isRunCurrent() || !runCtx.child || !conv.sessionId || liveTranscriptWatcher) return;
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
    const { cleanText, questionSpec: streamQuestionSpec } = parseQuestionBlocksFromText(latestStreamText);
    if (streamQuestionSpec) {
      presentLiveQuestion(streamQuestionSpec);
    }
    if (!cleanText) {
      liveStreamEl.classList.add("is-hidden");
      return;
    }
    liveStreamEl.classList.remove("is-hidden");
    void renderStreamText(liveStreamBodyEl, cleanText);
    if (liveStreamEl.isConnected && view.messagesEl && view.messagesEl.isConnected) {
      const nearBottom = view.messagesEl.scrollHeight - view.messagesEl.scrollTop - view.messagesEl.clientHeight < 100;
      if (nearBottom) {
        view.messagesEl.scrollTop = view.messagesEl.scrollHeight;
      }
    }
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
      const baseCtxIn = prevTelemetry && prevTelemetry.ctxUsed > 0 ? prevTelemetry.ctxUsed : estInputTok;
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
    setStatus: setLiveStatus,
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
    if (view.isViewingConv(conv.id, vendorId)) await view.renderMessages();
    if (!isRunCurrent()) return;
    const note = await context.note;
    if (!isRunCurrent()) return;
    if (vendorId === "claude" && conv.sessionId) {
      if (!usesCli(vendorId, context.cfg)) throw new Error(tr("Switch {0} to CLI mode", "将 {0} 切换为 CLI 模式", "Claude"));
      if (conv.sourceCwd && path.relative(context.workspacePath, conv.sourceCwd) !== "") {
        throw new Error(tr("Switch to this folder · {0}", "切到当前目录 · {0}", conv.sourceCwd));
      }
    }
    await view.prepareTurn(vendorId, context, runCtx, effectivePrompt);
    if (!isRunCurrent()) return;
    const activeCtx = view.plugin.settings.includeActiveNote && runCtx.context.permissionMode !== "chat-only" ? note : "";
    runCtx.sources = uniqueSources(storedAttachments.map(attachmentSource));
    if (activeCtx && context.notePath) recordSource(runCtx, { path: context.notePath });
    const extraAttachText = view.formatAttachmentsAsText(attachmentsToSend);
    let reply = { content: "", reasoning: "", toolTrace: [] };

    if (vendorId === "codex" || ((vendorId === "antigravity" || vendorId === "kimi") && context.cfg.mode === "cli")) {
      for (const att of attachmentsToSend) {
        if (att.kind === "image" && att.base64) {
          const ext = att.mediaType && att.mediaType.includes("jpeg") ? "jpg" : att.mediaType && att.mediaType.includes("webp") ? "webp" : "png";
          const tmpImg = path.join(os.tmpdir(), `obsidian-${vendorId}-img-${Date.now()}-${runToken}-${tempImageFiles.length}.${ext}`);
          fs.writeFileSync(tmpImg, Buffer.from(att.base64, "base64"));
          tempImageFiles.push(tmpImg);
        }
      }
      if (vendorId === "codex") {
        reply = await view.runCodexTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
      } else if (vendorId === "antigravity") {
        reply = await view.runAgyTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
      } else {
        reply = await view.runKimiTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
      }
    } else if (vendorId === "claude") {
      if (context.cfg.mode === "cli") {
        reply = await view.runClaudeTurn(conv, effectivePrompt + extraAttachText + activeCtx, setLiveStatus, onStreamDelta, liveHooks);
      } else {
        reply = await view.runAnthropicTurn(conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
      }
    } else {
      reply = await view.runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
    }

    if (!isRunCurrent()) return;

    const turnEndMs = Date.now();
    if (!reply.telemetry) {
      const outTok = estimateTokensFromText(reply.content || "");
      reply.telemetry = buildTurnTelemetry({
        vendorId,
        modelId: profile.modelId,
        codexCatalog: view.codexModels,
        inputTokens: estInputTok,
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
    finalQuestionSpec =
      reply.questionSpec || liveQuestionState.spec || parseQuestionBlocksFromText(reply.content || "").questionSpec || null;
    conv.telemetry = reply.telemetry;
    conv.updatedAt = turnEndMs;
    conv.messages.push({
      role: "assistant",
      content: reply.content || (finalQuestionSpec ? tr("Choose an option below.", "请在下方选项卡片中确认：") : tr("(No text output)", "(无文本输出)")),
      reasoning: reply.reasoning || "",
      sources: uniqueSources(runCtx.sources || []),
      toolTrace: reply.toolTrace || [],
      telemetry: reply.telemetry,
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
    const msg = err && err.message ? err.message : String(err);
    conv._lastLocalErrorAt = Date.now();
    conv.messages.push({
      role: "assistant",
      content: tr("**Run failed**: {0}", "**执行失败**：{0}", msg)
    });
    await persist();
  } finally {
    runCtx.cleanupTimers();
    liveController.destroy();
    if (isRunCurrent()) {
      runCtx.child = null;
      runCtx.abortController = null;
      runCtx.pendingQuestionReject = null;
      runCtx.questionCardEl = null;
      view.activeRunsByConv.delete(conv.id);

      const pendingQueue = view.getQueueForConv(conv.id);
      const awaitingQuestion = Boolean(finalQuestionSpec && !liveQuestionState.answered);
      if (awaitingQuestion || saveFailed) {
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
        await view.renderMessages({ animateLastAssistant: shouldAnimateFinal });
      }
    }
  }
}

module.exports = { executeTurnPayload };
