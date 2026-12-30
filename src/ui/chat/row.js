"use strict";

const { replyToQuestion } = require("../../application/execution/present-question.js");
const { sessionInfo } = require("../shared/session-info.js");
const { offerChoice, replyText } = require("./choice-reply.js");
const { listedQuestion, answerSummary } = require("../../core/choice-text.js");
const { reportSaveFailure } = require("../../infrastructure/storage/settings.js");
const { RUN_FAILED, tr } = require("../../i18n/index.js");
const { renderSources } = require("../sources/reveal.js");
const { MarkdownRenderer, setIcon } = require("obsidian");
const { messageOptions } = require("../study/message.js");
const { trackMessage } = require("./anchors.js");
const { normalizeChatMath, renderPlainChatText } = require("./text.js");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");
const { prepareReadingBlocks } = require("./reading.js");
const { bindReplyLinks } = require("./links.js");
const { replyCopyButton } = require("../clipboard.js");
const { astralButton } = require("../shared/controls.js");
const { ResearchNoteModal } = require("../modal/research.js");
const { formatCompactCount, formatTokenSpeed } = require("../../core/telemetry.js");

function renderTraces(view, wrap, msg) {
  if (msg.reasoning) {
    view.createTraceBlock(wrap, "brain", tr("Reasoning", "已思考"), (body) => {
      body.createDiv({ cls: "mais-reasoning-body", text: msg.reasoning });
    });
  }

  if (Array.isArray(msg.toolTrace) && msg.toolTrace.length > 0) {
    const count = Number.isSafeInteger(msg.webSteps) && msg.webSteps > 0 && msg.webSteps <= msg.toolTrace.length ? msg.webSteps : 0;
    const rows = list => body => {
      for (const t of list) body.createDiv({ cls: "mais-trace-item", text: t });
    };
    if (count) {
      const label = msg.webNoText === true
        ? tr("Web · No page text", "网页 · 未读正文")
        : tr("Web browsing · {0} steps", "网页浏览 · {0} 步", count);
      view.createTraceBlock(wrap, "globe", label, rows(msg.toolTrace.slice(0, count)));
    }
    const rest = msg.toolTrace.slice(count);
    if (rest.length) view.createTraceBlock(wrap, "wrench", tr("Workspace · Steps: {0}", "工作空间操作 · {0} 步", rest.length), rows(rest));
  }
}

function renderChoices(view, wrap, context, questionSpec, asking) {
  const { conv, idx, msg, vendorId } = context;
  let qCardEl = null;
  const ownsMessage = () => view.isViewingConv(conv.id,vendorId) && conv.messages[idx] === msg;
  if (Array.isArray(msg.choices)) {
    for (const item of msg.choices) {
      if (item?.spec?.question) offerChoice(view,wrap,conv,item,item.spec,{summary:item.summary,active:ownsMessage});
    }
  }
  if (asking) {
    qCardEl = view.renderQuestionCardElement(wrap, questionSpec, async (ans) => {
      if (view._closed || msg.questionAnswered || conv.messages.at(-1) !== msg ||
          !view.isViewingConv(conv.id, vendorId) || view.isConvBusy(conv.id)) return;
      msg.questionAnswered = true;
      const answerText = answerSummary(questionSpec,ans);
      msg.questionAnswerSummary = ans.skipped ? tr("Skipped", "已跳过") : answerText;
      if (ans.skipped || !view.inputEl) {
        try {
          await view.plugin.saveSettings();
          view._questionDrafts?.delete(msg);
        } catch (error) {
          msg.questionAnswered = false;
          delete msg.questionAnswerSummary;
          reportSaveFailure(view.plugin);
          if (view.isViewingConv(conv.id, vendorId)) await view.renderMessages();
        }
        view.renderQueueTray();
        return;
      }
      // Reserve the answer synchronously. One save covers both the card and its reply.
      const followUp = replyText(questionSpec,answerText);
      await replyToQuestion(view,conv,vendorId,msg,followUp);
      if (msg.questionAnswered) view._questionDrafts?.delete(msg);
    }, msg);
  } else if (questionSpec) {
    qCardEl = offerChoice(view,wrap,conv,msg,questionSpec, {
      active:ownsMessage, summary:msg.questionAnswered && msg.questionAnswerSummary
    });
  }
  return qCardEl;
}

function renderMetrics(actBar, tm) {
  const metricParts = [];
  if (tm.ctxUsed > 0) metricParts.push(`↑${formatCompactCount(tm.ctxUsed)}`);
  if (tm.outputTokens > 0) metricParts.push(`↓${formatCompactCount(tm.outputTokens)}`);
  if (tm.outTokPerSec > 0) metricParts.push(formatTokenSpeed(tm.outTokPerSec));
  if (tm.durationSec > 0) metricParts.push(`${Number(tm.durationSec).toFixed(1)}s`);
  if (metricParts.length > 0) {
    actBar.createSpan({
      cls: "mais-msg-metrics",
      text: metricParts.join(" · "),
      attr: {
        title: [sessionInfo(tm),tm.cacheReadTokens>0 ? tr("Cache hits: {0} tokens", "缓存命中: {0} tokens", tm.cacheReadTokens.toLocaleString()) : "",
          tr("Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}", "上下文: {0} / {1} ({2}%)\n输入速度: {3} · 输出速度: {4}", Number(tm.ctxUsed || 0).toLocaleString(), Number(tm.ctxMax || 0).toLocaleString(), Number(tm.ctxPct || 0).toFixed(1), formatTokenSpeed(tm.inTokPerSec), formatTokenSpeed(tm.outTokPerSec))].filter(Boolean).join("\n")
      }
    });
  }
}

function renderActions(view, wrap, bodyEl, context, cleanText, isError, noReply) {
  const { conv, msg, idx, total } = context;
  const actBar = wrap.createDiv({ cls: "mais-msg-actions" });
  if (idx < total - 1) actBar.classList.add("is-prior");
  if (noReply) actBar.classList.add("is-question-only");
  replyCopyButton(actBar, msg);

  const insertLabel = tr("Insert into note", "插入笔记");
  const insertBtn = actBar.createEl("button", {
    cls: "mais-action-btn",
    attr: {
      type: "button", title: tr("Insert at the cursor in the current note", "插入到当前笔记光标处"),
      "aria-label": insertLabel
    }
  });
  const insIcon = insertBtn.createSpan({ cls: "mais-reply-icon" });
  setIcon(insIcon, "corner-down-left");
  insertBtn.createSpan({ cls: "mais-reply-label", text: insertLabel });
  insertBtn.addEventListener("click", () => {
    view.plugin.previewInsertion(cleanText || msg.content || "");
  });

  if (!isError) {
    astralButton(actBar, tr("Save this reply", "保存此回复"), "file-plus",
      button => new ResearchNoteModal(view.plugin, conv, idx).open(button), "mais-action-btn", true);
  }

  messageOptions(view,actBar,bodyEl,conv,msg,idx,cleanText);
  if (msg.telemetry) renderMetrics(actBar, msg.telemetry);
  return actBar;
}

function renderRow(view, page, context, owner, pending) {
  const { msg, conv, idx, total, convBusy, sourcePath, animateLastAssistant } = context;
  if (msg.role === "user") {
    const uWrap = page.createDiv({ cls: "mais-msg-user" });
    trackMessage(uWrap, msg, idx);
    view.renderUserAttachments(uWrap, msg.attachments);
    if (msg.content) {
      const userText=uWrap.createDiv({ cls: "mais-msg-user-text" });
      pending.push(renderPlainChatText(userText,msg.content));
      messageOptions(view,uWrap,userText,conv,msg,idx);
    }
    return { node: uWrap };
  }

  const isError = typeof msg.content === "string" && RUN_FAILED.test(msg.content);
  const wrap = page.createDiv({
    cls: isError ? "mais-msg-assistant mais-msg-error" : "mais-msg-assistant"
  });

  trackMessage(wrap, msg, idx);
  renderTraces(view, wrap, msg);
  const { cleanText, questionSpec: textQuestionSpec } = parseQuestionBlocksFromText(msg.content || "");
  const structured = msg.questionSpec || textQuestionSpec;
  const listed = !isError && !structured && listedQuestion(cleanText);
  const questionSpec = structured || listed?.spec;

  const bodyEl = wrap.createDiv({ cls: "mais-msg-body" });
  bindReplyLinks(view, bodyEl, sourcePath);
  const asking = !!structured && idx === total - 1 && !msg.questionAnswered && !convBusy;
  const placeholder = tr("Choose an option below.", "请在下方选项卡片中确认：");
  const visibleText = listed ? listed.introduction :
    structured && (cleanText === placeholder || cleanText === structured.question) ? "" : cleanText;
  if (!visibleText && questionSpec) bodyEl.hidden = true;
  const markdown = normalizeChatMath(visibleText);
  pending.push(MarkdownRenderer.render(view.app, markdown, bodyEl, sourcePath || tr("Home.md", "主页.md"), owner)
    .then(() => prepareReadingBlocks(bodyEl), () => bodyEl.setText(visibleText)));

  const qCardEl = renderChoices(view, wrap, context, questionSpec, asking);
  if (!isError) renderSources(view, wrap, msg.sources);
  // Keep options / branch controls on questions with no reply body,
  // but never offer to insert an empty string or a placeholder note.
  const noReply=!visibleText && !listed && (structured || msg.choices?.length);
  const actBar = renderActions(view, wrap, bodyEl, context, cleanText, isError, noReply);
  let reveal;
  // Anchor the pending action to the bottom even with sources and metrics.
  if (asking && !noReply) wrap.appendChild(qCardEl);
  if (noReply && asking && !msg.telemetry) {
    const more=actBar.querySelector?.(".mais-study-more");
    const header=qCardEl?.querySelector?.(".mais-q-head");
    if (more && header) header.appendChild(more);
    actBar.hidden=true;
  }
  if (animateLastAssistant && idx === total - 1 && !isError && !convBusy) {
    const controls = [actBar, qCardEl].filter(Boolean);
    reveal = () => view.startProgressiveReveal(bodyEl, controls);
  }
  return { node: wrap, actions: actBar, asking, structured: !!structured, reveal };
}

module.exports = { renderRow };
