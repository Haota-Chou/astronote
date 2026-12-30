"use strict";

const { NEW_CHAT, tr } = require("../../i18n/index.js");
const { usesCli } = require("../../core/permissions.js");

// Use the same item across initial dispatch, queueing and a failed preflight.
function turnDraft(payload, conv, vendorId, context) {
  const draftToken = payload.draftToken || Symbol("draft");
  return {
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
  };
}

function stageQuestion(conv, draft, contextFree, answer) {
  const { vendorId, context, effectivePrompt, attachments } = draft;
  const marker = contextFree ? {_contextFree:true} : {};
  const original = { title: conv.title, sourceCwd: conv.sourceCwd, updatedAt: conv.updatedAt, _lastLocalErrorAt: conv._lastLocalErrorAt };
  if (conv.messages.length === 0 && NEW_CHAT.test(conv.title)) {
    conv.title = effectivePrompt.replace(/\s+/g, " ").slice(0, 22);
  }

  const storedAttachments = attachments.map((att) => {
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
      version: 1, answer,
      ...(conv.title !== original.title ? { previousTitle: original.title, provisionalTitle: conv.title } : {})
    }
  };
  conv.messages.push(question);
  const staged = Object.fromEntries(Object.keys(original).map(key => [key, conv[key]]));
  return { question, original, staged };
}

// No view or provider is needed to test a write or a rollback. The owner
// supplies only the actions that touch the queue, persistence and notices.
function beginTurnRecord(run, draft, payload, previous, io) {
  const { conv } = run;
  const { draftToken } = draft;
  const { question, original, staged } = stageQuestion(conv, draft, run.contextFree, Boolean(payload.answerTo));
  run.question = question;
  const retryable = !payload.answerTo && !payload.checkpoint;
  if (retryable) run.recoverable = draft;
  let failed = false;
  run.markDispatched = () => {
    if (!io.current() || !run.restoreDraft || !question._pendingDispatch) return;
    delete run.recoverable;
    io.dispatched(draftToken);
    delete question._pendingDispatch;
    if (previous?._taskCheckpoint) delete previous._taskCheckpoint;
    run.restoreDraft = null;
    io.refresh();
  };

  // Only pending input can roll back. Later title changes belong to the user.
  run.restoreDraft = (correctStorage = false, draftOnly = false) => {
    if (!run.restoreDraft) return;
    run.restoreDraft = null;
    delete run.recoverable;
    const index = conv.messages.indexOf(question);
    if (index >= 0) conv.messages.splice(index, 1);
    for (const [key, value] of Object.entries(original)) {
      if (conv[key] === staged[key]) conv[key] = value;
    }
    if (payload.answerTo) {
      payload.answerTo.questionAnswered = false;
      delete payload.answerTo.questionAnswerSummary;
    } else if (retryable) {
      io.requeue(draft);
    }
    io.pauseQueue();
    io.flush();
    if (correctStorage) {
      // A provisional prompt may already be in a pending host write.
      void io.save(draftOnly).catch(() => {
        if (!draftOnly && !failed) io.warn(io.queued(draftToken) ? draftToken : null);
      });
    }
  };

  async function persist(beforeSend = false) {
    const draftOnly = beforeSend && retryable && !payload.hasInterruption;
    try {
      await io.save(draftOnly);
      return true;
    } catch (_) {
      if (beforeSend && !io.current()) return false;
      failed = true;
      if (beforeSend) run.restoreDraft?.(true, draftOnly);
      if (io.current()) io.pauseQueue();
      io.warn(beforeSend && retryable ? draftToken : null);
      return false;
    }
  }
  return { persist, get failed() { return failed; } };
}

module.exports = { turnDraft, beginTurnRecord };
