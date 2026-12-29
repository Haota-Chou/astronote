"use strict";

const { tr } = require("../../i18n/index.js");
const { normalizeQuestionSpec, parseQuestionBlocksFromText } = require("../../core/questions.js");
const { releaseRun } = require("./lifecycle.js");

function createQuestionPresenter(view, runCtx, isRunCurrent, persist) {
  const { conv, vendorId, context, liveController } = runCtx;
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
      const snap = liveController.getSnapshot();
      if (!releaseRun(view, conv.id, runCtx, "question")) return;
      const cleanPartial = parseQuestionBlocksFromText(runCtx.getStreamText()).cleanText.trim();
      conv.updatedAt = Date.now();
      conv.messages.push({
        role: "assistant",
        content: String(assistantText || "").trim() || cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
        reasoning: snap.reasoning || "",
        toolTrace: snap.toolTrace || [],
        questionSpec: spec,
        questionAnswered: false
      });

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
    const answer = { role: "assistant", questionSpec: spec, ...(runCtx.contextFree ? {_contextFree:true} : {}) };
    const cardEl = view.renderQuestionCardElement(mountHost, spec, async (ans) => {
      if (!isRunCurrent() || liveQuestionState.answered || runCtx.questionCardEl !== cardEl) return;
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
        try {runCtx.onStudyDecision?.(spec,ans);}catch (_) { /* The user can still continue. */ }
        const snap = liveController.getSnapshot();
        if (!releaseRun(view, conv.id, runCtx, "question")) return;
        const cleanPartial = parseQuestionBlocksFromText(runCtx.getStreamText()).cleanText.trim();
        conv.updatedAt = Date.now();
        Object.assign(answer, {
          content: cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
          reasoning: snap.reasoning || "",
          toolTrace: snap.toolTrace || [],
          questionAnswered: true,
          questionAnswerSummary: answerText
        });

        conv.messages.push(answer);
        view.syncBusyUiForCurrentConv();

        const followUpText = isMultiQ
          ? tr("My answers to the {0} questions are\n{1}", "针对以上 {0} 个问题，我的选择如下：\n{1}", spec.questions.length, answerText)
          : tr("For “{0}”, my choice is {1}", "针对「{0}」，我的选择是：{1}", spec.question, answerText);
        await view.executeTurnPayload({
          convId: conv.id,
          context,
          vendorId,
          answerTo: answer,
          rawPrompt: followUpText,
          effectivePrompt: followUpText,
          attachments: []
        });
      }
    }, answer);
    cardEl.classList.add("is-live-question");
    liveQuestionState.cardEl = cardEl;
    runCtx.questionCardEl = cardEl;

    if (viewingThisConv && view.messagesEl && view.messagesEl.isConnected) {
      view.messagesEl.scrollTop = view.messagesEl.scrollHeight;
    }
  };

  return { liveQuestionState, presentLiveQuestion };
}

module.exports = { createQuestionPresenter };
