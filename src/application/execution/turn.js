"use strict";

const { bindQuality } = require("../study/review.js");
const { flushDraft } = require("../sessions/recovery.js");
const { Notice } = require("obsidian");
const { AGY_ERROR, tr } = require("../../i18n/index.js");
const { usesCli } = require("../../core/permissions.js");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");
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
const { dispatchTurn, temporaryImages } = require("./dispatch.js");
const { createQuestionPresenter } = require("./present-question.js");
const { releaseDraftNotice, reportSaveFailure } = require("../../infrastructure/storage/settings.js");
const { turnDraft, beginTurnRecord } = require("./turn-record.js");
const { turnStream, turnHooks } = require("./stream.js");
const { watchTurnQuestions } = require("./watch-questions.js");

function recordActions(view, run, current) {
  const { conv } = run;
  const { plugin } = view;
  const flush = () => flushDraft(view, conv);
  return {
    current, flush,
    save: draft => plugin.saveSettings({ draft }),
    warn: token => reportSaveFailure(plugin, token),
    queued: token => !view._closed && view.messageQueuesByConv?.get(conv.id)?.some(item => item.draftToken === token),
    requeue: draft => view.getQueueForConv(conv.id).unshift(draft),
    pauseQueue() {
      if (view.getQueueForConv(conv.id).length) view.queuePausedByConv.set(conv.id, true);
    },
    dispatched(token) {
      flush();
      releaseDraftNotice(plugin, token);
      if (run.collectEvidence) try {
        recordContext(run);
        run.onStudyDispatched?.();
      } catch (_) { run.observationIncomplete = true; }
    },
    refresh: () => view.refreshTaskTray?.()
  };
}

function startMeter(run, stream, watcher, current) {
  const timer = window.setInterval(() => {
    if (!current()) return;
    const now = Date.now();
    stream.tick(now);
    run.liveController.tick(now);
    run.task.tick(now);
    watcher.tick();
  }, 250);
  return () => {
    window.clearInterval(timer);
    stream.stop();
    watcher.stop();
  };
}

async function prepareInput(view, runCtx, draft, payload, previous, stream, liveHooks) {
  const { context, conv, vendorId, contextFree, question, task } = runCtx;
  const { effectivePrompt } = draft;
  const isRunCurrent = liveHooks.isCurrent;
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
    stream.include(runCtx.browser?.packet);
  }
  const activeCtx = !contextFree && view.plugin.settings.includeActiveNote && runCtx.context.permissionMode !== "chat-only" &&
    (!context.notePath || mayAutoAttach(view,context.notePath,conv,context,vendorId)) ?
    filterExcerpt(view.plugin.journal?.data,note,note?.length) : "";
  runCtx.activeNotePath = activeCtx ? context.notePath : "";
  task.includedNote = !!activeCtx;
  runCtx.sources = uniqueSources(question.attachments.map(attachmentSource));
  if (activeCtx && context.notePath) recordSource(runCtx, { path: context.notePath, attachedNote: true });
  if (runCtx.collectEvidence) {
    contextFor(view,runCtx,effectivePrompt,context);
    bindQuality(view,runCtx);
    stream.include(runCtx.study?.text);
  }
  return activeCtx;
}

function recordReply(runCtx, reply, stream, liveQuestionState) {
  const { conv, question, task } = runCtx;
  const marker = runCtx.contextFree ? { _contextFree: true } : {};
  runCtx.markDispatched();
  task.finished = true;
  delete question._taskCheckpoint;
  const turnEndMs = Date.now();
  if (!reply.telemetry) reply.telemetry = stream.estimate(turnEndMs, reply.content || "");
  const failed = reply.isErrorReply || AGY_ERROR.test(reply.content || "");
  if (failed) conv._lastLocalErrorAt = turnEndMs;
  const parsed = parseQuestionBlocksFromText(reply.content);
  const finalQuestionSpec = reply.questionSpec || parsed.questionSpec || liveQuestionState.spec;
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
  return { finalQuestionSpec, animate: !failed && !stream.text() };
}

function recordFailure(run, payload, error) {
  const { conv, question, task } = run;
  // Preflight failures (including a declined CLI prompt) never reached a provider.
  task.finished = true;
  delete question._taskCheckpoint;
  if (run.collectEvidence) run.studyStatus="failed";
  const retryCard = Boolean((payload.answerTo || payload.checkpoint) && run.restoreDraft);
  run.restoreDraft?.();
  const msg = error?.message || String(error);
  if (retryCard) {
    // Keep the question last so the editor can be restored with its draft.
    new Notice(tr("**Run failed**: {0}", "**执行失败**：{0}", msg));
    return;
  }
  conv._lastLocalErrorAt = Date.now();
  conv.messages.push({
    ...(run.contextFree ? { _contextFree: true } : {}), role: "assistant",
    content: tr("**Run failed**: {0}", "**执行失败**：{0}", msg)
  });
}

async function completeTurn(view, run, pause, animate) {
  const { conv, vendorId } = run;
  if (!releaseRun(view, conv.id, run, "complete")) return;
  const pending = view.getQueueForConv(conv.id);
  if (pause && pending.length) {
    view.queuePausedByConv.set(conv.id, true);
    view.renderQueueTray();
    view.syncHeaderSyncIndicators();
  }
  if (!pause && !run.userAborted && pending.length) {
    // Leave the item in the queue until dispatch. A stop or a new send cannot lose it.
    const dTimer = window.setTimeout(() => {
      view.queueDrainTimersByConv.delete(conv.id);
      if (!view._closed && !view.queuePausedByConv.get(conv.id)) void view.resumeQueueForConv(conv.id);
    }, 45);
    view.queueDrainTimersByConv.set(conv.id, dTimer);
  } else if (view.isViewingConv(conv.id, vendorId)) {
    view.startLiveSessionSync();
  }
  view.updateControlsDisplay();
  if (view.isViewingConv(conv.id, vendorId)) {
    await view.renderMessages({ preserveScroll: true, animateLastAssistant: animate });
  }
}

async function executeTurnPayload(view, payload, openDisplay) {
  if (!payload || view._closed) return;
  const vendorId = payload.vendorId || view.plugin.settings.activeVendor;
  view.ensureDefaultConversation(vendorId);
  const convList = view.plugin.settings.conversationsByVendor[vendorId] || [];
  const conv = convList.find((c) => c.id === payload.convId);
  if (!conv) return;
  const previous = conv.messages.at(-1);
  if (payload.checkpoint && (view.isConvBusy(conv.id) || checkpointFor(conv) !== payload.checkpoint)) return;
  const context = payload.context || view.captureTurnContext(vendorId, payload.attachments, payload.webTicket, payload.effectivePrompt || payload.rawPrompt, conv);
  const draft = turnDraft(payload, conv, vendorId, context);
  if (view.isConvBusy(conv.id)) {
    const queue = view.getQueueForConv(conv.id);
    queue.push(draft);
    view.renderQueueTray();
    view.syncHeaderSyncIndicators();
    return;
  }

  // Reserve synchronously. Every callback, including cancellation and late
  // disk reads, must be scoped to this exact run, never just the chat ID.
  const turnStartMs = Date.now();
  const runToken = ++view._runTokenSeq;
  const run = {
    convId: conv.id, vendorId, context, conv, runToken, capturedContext: context,
    contextFree: context.contextFree === true || payload.answerTo?._contextFree === true,
    webTicket: payload.webTicket,
    decisionAnswer: payload.answerTo ? {
      question: payload.answerTo.questionSpec?.question, answer: payload.answerTo.questionAnswerSummary
    } : undefined,
    userAborted: false, child: null, abortController: null, pendingQuestionReject: null, questionCardEl: null
  };
  const current = () => view.activeRunsByConv.get(conv.id) === run && run.runToken === runToken;
  const record = beginTurnRecord(run, draft, payload, previous, recordActions(view, run, current));
  if (view.isViewingConv(conv.id, vendorId)) {
    view.externalLiveState = null;
    view.stopLiveSessionSync();
  }
  const display = openDisplay(view, run, turnStartMs);
  const stream = turnStream(run, display, turnStartMs, draft.effectivePrompt, current);
  const images = temporaryImages();
  Object.assign(run, {
    liveController: display.controller, livePanelEl: display.controller.el, liveStreamEl: display.stream,
    getStreamText: stream.text, cleanupFiles: images.clear
  });
  view.activeRunsByConv.set(conv.id, run);
  flushDraft(view, conv);
  const task = trackTask(view, run, turnStartMs);
  const { liveQuestionState, presentLiveQuestion } = createQuestionPresenter(view, run, current, record.persist);
  const liveHooks = turnHooks(run, current, presentLiveQuestion);
  const watcher = watchTurnQuestions(run, turnStartMs, current, liveQuestionState, presentLiveQuestion);
  run.cleanupTimers = startMeter(run, stream, watcher, current);

  let result;
  try {
    view.updateControlsDisplay();
    if (!await record.persist(true) || !current()) return;
    if (display.visible()) await view.renderMessages({ preserveScroll: Boolean(payload.id) });
    if (!current()) return;
    const activeCtx = await prepareInput(view, run, draft, payload, previous, stream, liveHooks);
    if (!current()) return;
    const reply = await dispatchTurn(view, {
      conv, vendorId, context, activeCtx, runToken, turnStartMs, liveHooks,
      attachmentsToSend: draft.attachments.slice(), effectivePrompt: draft.effectivePrompt,
      tempImageFiles: images.files, setLiveStatus: liveHooks.setStatus, onStreamDelta: stream.delta
    });
    if (!current()) return;
    result = recordReply(run, reply, stream, liveQuestionState);
    await record.persist();
  } catch (err) {
    if (!current()) return;
    recordFailure(run, payload, err);
    await record.persist();
  } finally {
    if (current()) {
      const awaiting = result?.finalQuestionSpec && !liveQuestionState.answered;
      const pause = awaiting || record.failed || task.saveFailed || view.queuePausedByConv.get(conv.id);
      await completeTurn(view, run, pause, result?.animate || false);
    }
  }
}

module.exports = { executeTurnPayload };
