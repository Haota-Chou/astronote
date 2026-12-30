"use strict";

const { replyToQuestion } = require("../../application/execution/present-question.js");
const { sessionInfo } = require("../shared/session-info.js");
const { offerChoice, replyText } = require("./choice-reply.js");
const { listedQuestion, answerSummary } = require("../../core/choice-text.js");
const { reportSaveFailure } = require("../../infrastructure/storage/settings.js");
const { RUN_FAILED, tr } = require("../../i18n/index.js");
const { quoteDocument, sourceLabel } = require("../../core/sources.js");
const { renderAttachmentImage, renderSources, sourceButton } = require("../sources/reveal.js");
const { Component, MarkdownRenderer, setIcon } = require("obsidian");
const { getVendorMeta } = require("../../core/models/vendors.js");
const path = require("path");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { branchBanner, messageOptions } = require("../study/message.js");
const { trackMessage } = require("./anchors.js");
const { planTranscript, markMatch } = require("./position.js");
const { ASTRAL_ICON } = require("../../constants.js");
const { normalizeChatMath, renderPlainChatText } = require("./text.js");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");
const { prepareReadingBlocks } = require("./reading.js");
const { closeNotePreview } = require("./preview-position.js");
const { bindReplyLinks, replyOrigin } = require("./links.js");
const { replyCopyButton } = require("../clipboard.js");
const { astralButton } = require("../shared/controls.js");
const { foregroundWebView } = require("../../infrastructure/web-viewer.js");
const { pageButton } = require("../modal/page.js");
const { ResearchNoteModal } = require("../modal/research.js");
const { formatCompactCount, formatTokenSpeed } = require("../../core/telemetry.js");

const chatMessagesMethods = {
  renderUserAttachments(parentEl, attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return;
    const row = parentEl.createDiv({ cls: "mais-msg-atts" });
    const sources = attachments.map(att => quoteDocument(att, this.app.vault.configDir));
    for (const [index, att] of attachments.entries()) {
      const source = sources[index];
      if (att.kind === "quote" && att.web) {
        pageButton(this.app, row, att, "mais-msg-att-pill");
      } else if (source) {
        const label = sourceLabel(source, sources);
        const excerpt = (source.excerpt || "").replace(/\s+/g, " ").trim().slice(0, 32);
        sourceButton(this, row, source, excerpt ? label + " · " + excerpt : label,
          source.page ? "book-open" : "quote", "mais-msg-att-pill");
      } else if (att.kind === "image" && att.dataUrl) {
        const imgBox = row.createDiv({ cls: "mais-msg-thumb", attr: { title: att.name || tr("Image", "图片") } });
        renderAttachmentImage(this.app, imgBox, att);
      } else {
        const chip = row.createDiv({ cls: "mais-msg-att-pill" });
        const icon = chip.createSpan({ cls: "mais-note-chip-icon" });
        setIcon(icon, att.kind === "quote" ? "quote" : att.kind === "image" ? "image" : "file-code");
        const label =
          att.kind === "quote"
            ? tr("Quote: {0}", "引用：{0}", (att.text || "").replace(/\s+/g, " ").slice(0, 32))
            : att.name || tr("Attachment", "附件");
        chip.createSpan({ text: label });
      }
    }
  },

  async renderMessages(opts = {}) {
    const container = this.messagesEl;
    if (!container || this._closed) return;
    const conv = this.getCurrentConversation();
    if (opts.earlier && (!opts.earlier.isConnected || this._readingPage?.conversation !== conv)) return;
    const page = opts.earlier ? container.ownerDocument.createElement("div") : container;
    this.cancelProgressiveReveal();
    const preserveScroll = Boolean(opts && opts.preserveScroll);
    const animateLastAssistant = Boolean(opts && opts.animateLastAssistant);
    const prevScrollTop = container.scrollTop;
    const prevScrollHeight = container.scrollHeight;
    const reading = this.messageScroll?.begin() ?? null;
    const previous = this._readingPage?.conversation;
    const plan = planTranscript(this, conv, opts, reading);
    const restore = pos => {
      if (this.messageScroll) this.messageScroll.restore(pos);
      else container.scrollTop = pos ?? container.scrollHeight;
      if (opts.latest || (previous && previous !== conv)) this.messageScroll?.arrive?.(opts.latest);
    };

    const renderSeq = (this._renderSeq = (this._renderSeq || 0) + 1);
    if (!opts.earlier) {
      closeNotePreview(this);
      this._syncStarter = null;
      this._externalLiveRowEl = null;
      // Embedded notes register render children with the owner. Removing
      // their DOM alone would keep every old embed alive until sidebar close.
      if (this._markdownOwner) this.removeChild(this._markdownOwner);
      this._markdownOwner = null;
      container.empty();
    }
    const owner = this._markdownOwner || (this._markdownOwner = this.addChild(new Component()));

    const vendorId = this.plugin.settings.activeVendor;
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    if (!opts.earlier && conv?._unconfirmed?.length) {
      const recovery = container.createEl("details", { cls: "mais-trace" });
      recovery.createEl("summary", { text: tr("Delivery unconfirmed. Copy the text before closing.", "发送状态未确认，关闭前请复制原文。") });
      for (const held of conv._unconfirmed) {
        recovery.createEl("pre", { text: held.content || "" });
        for (const item of held.attachments || []) {
          if (item?.kind === "quote") recovery.createEl("pre", { text: item.text || "" });
        }
      }
    }
    const runCtx = conv ? this.getRunForConv(conv.id) : null;
    const convBusy = Boolean(runCtx || (this.isBusy && conv && this._activeRunConvId === conv.id));
    const activeFile = this.app.workspace.getActiveFile();
    const activePath = activeFile?.path || "";

    if ((!conv.messages || conv.messages.length === 0) && !convBusy) {
      const empty = container.createDiv({ cls: "mais-empty" });
      const mark = empty.createDiv({ cls: "mais-empty-mark" });
      setIcon(mark, ASTRAL_ICON);

      empty.createDiv({ cls: "mais-empty-title", text: tr("What would you like to work on?", "今天想处理什么？") });
      const wsName = path.basename(this.getActiveWorkspacePath()) || this.getActiveWorkspacePath();
      const subParts = [`${vendorMeta.shortLabel || vendorMeta.label}`, wsName];
      if (conv.sessionId) subParts.push(`Session ${conv.sessionId.slice(0, 8)}`);
      empty.createDiv({ cls: "mais-empty-sub", text: subParts.join(" · ") });

      branchBanner(this,empty);
      const needsApiKey =
        !vendorMeta.noKeyRequired &&
        (vendorMeta.modeType === "api" || (vendorMeta.modeType === "hybrid" && cfg.mode !== "cli")) &&
        !getVendorKey(this.app, cfg);
      if (needsApiKey) {
        const hintEl = empty.createDiv({ cls: "mais-empty-hint" });
        hintEl.createSpan({ text: tr("This provider needs an API key.", "尚未配置当前厂家 API Key。") });
        const cfgBtn = hintEl.createEl("button", {
          cls: "mais-inline-link",
          attr: { type: "button" },
          text: tr("Open settings", "打开设置")
        });
        cfgBtn.addEventListener("click", () => {
          if (this.app.setting) {
            this.app.setting.open();
            this.app.setting.openTabById(this.plugin.manifest.id);
          }
        });
      }

      const starters = [
        { icon: "file-text", prompt: tr("Summarize this note", "总结当前笔记要点"), needsNote: true },
        { icon: "pen-line", prompt: tr("Review style and structure", "润色并检查结构"), needsNote: true },
        { icon: "folder-open", prompt: tr("Explore the workspace", "浏览工作空间目录"), needsNote: false }
      ];
      const starterList = empty.createDiv({ cls: "mais-starter-list" });
      for (const [index, { prompt, needsNote, icon }] of starters.entries()) {
        const chip = starterList.createEl("button", {
          cls: "mais-starter-chip",
          attr: { type: "button" }
        });
        const mark = chip.createSpan({ cls: "mais-starter-icon", attr: { "aria-hidden": "true" } });
        const label = chip.createSpan({ cls: "mais-starter-text" });
        let web;
        const sync = () => {
          const next = index === 0 && !!foregroundWebView(this);
          if (web === next) return;
          web = next;
          setIcon(mark, web ? "globe" : icon);
          label.setText(web ? tr("Summarize this page", "总结当前网页要点") : prompt);
        };
        sync();
        if (!index) this._syncStarter = sync;
        setIcon(chip.createSpan({ cls: "mais-starter-tail", attr: { "aria-hidden": "true" } }), "arrow-up-left");
        chip.addEventListener("click", () => this.stageStarter(label.textContent, !web && needsNote));
      }
      restore(null);
      return;
    }

    const total = conv.messages.length;
    const { start, end } = plan;
    let earlier;
    if (start > 0) {
      earlier = page.createEl("button", {
        cls: "mais-starter-chip mais-earlier",
        text: tr("Show earlier messages ({0} remaining)", "查看更早的消息（还有 {0} 条）", start),
        attr: { type: "button" }
      });
      earlier.disabled = true;
      earlier.addEventListener("click", () => {
        if (renderSeq !== this._renderSeq) return;
        earlier.disabled = true;
        void this.renderMessages({ earlier });
      });
    }
    const pending = [];
    let explicitAttachments;
    // A paginated slice may begin in the middle of a turn.
    for (let i = start - 1; i >= 0; i--) {
      if (conv.messages[i]?.role === "user") {
        explicitAttachments = conv.messages[i].attachments;
        break;
      }
    }
    let revealLast;
    for (let idx = start; idx < end; idx++) {
      const msg = conv.messages[idx];
      if (msg.role === "user") {
        const uWrap = page.createDiv({ cls: "mais-msg-user" });
        trackMessage(uWrap, msg, idx);
        explicitAttachments = msg.attachments;
        this.renderUserAttachments(uWrap, msg.attachments);
        if (msg.content) {
          const userText=uWrap.createDiv({ cls: "mais-msg-user-text" });
          pending.push(renderPlainChatText(userText,msg.content));
          messageOptions(this,uWrap,userText,conv,msg,idx);
        }
        continue;
      }

      const isError = typeof msg.content === "string" && RUN_FAILED.test(msg.content);
      const wrap = page.createDiv({
        cls: isError ? "mais-msg-assistant mais-msg-error" : "mais-msg-assistant"
      });

      trackMessage(wrap, msg, idx);
      if (msg.reasoning) {
        this.createTraceBlock(wrap, "brain", tr("Reasoning", "已思考"), (body) => {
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
          this.createTraceBlock(wrap, "globe", label, rows(msg.toolTrace.slice(0, count)));
        }
        const rest = msg.toolTrace.slice(count);
        if (rest.length) this.createTraceBlock(wrap, "wrench", tr("Workspace · Steps: {0}", "工作空间操作 · {0} 步", rest.length), rows(rest));
      }

      const { cleanText, questionSpec: textQuestionSpec } = parseQuestionBlocksFromText(msg.content || "");
      const structured = msg.questionSpec || textQuestionSpec;
      const listed = !isError && !structured && listedQuestion(cleanText);
      const questionSpec = structured || listed?.spec;

      const bodyEl = wrap.createDiv({ cls: "mais-msg-body" });
      const sourcePath = replyOrigin(this.app.vault, explicitAttachments, activePath, msg.sources);
      bindReplyLinks(this, bodyEl, sourcePath);
      const asking = structured && idx === total - 1 && !msg.questionAnswered && !convBusy;
      const placeholder = tr("Choose an option below.", "请在下方选项卡片中确认：");
      const visibleText = listed ? listed.introduction :
        structured && (cleanText === placeholder || cleanText === structured.question) ? "" : cleanText;
      if (!visibleText && questionSpec) bodyEl.hidden = true;
      const markdown = normalizeChatMath(visibleText);
      pending.push(MarkdownRenderer.render(this.app, markdown, bodyEl, sourcePath || tr("Home.md", "主页.md"), owner)
        .then(() => prepareReadingBlocks(bodyEl), () => bodyEl.setText(visibleText)));

      let qCardEl = null;
      const ownsMessage = () => this.isViewingConv(conv.id,vendorId) && conv.messages[idx] === msg;
      if (Array.isArray(msg.choices)) {
        for (const item of msg.choices) {
          if (item?.spec?.question) offerChoice(this,wrap,conv,item,item.spec,{summary:item.summary,active:ownsMessage});
        }
      }
      if (asking) {
        qCardEl = this.renderQuestionCardElement(wrap, questionSpec, async (ans) => {
          if (this._closed || msg.questionAnswered || conv.messages.at(-1) !== msg ||
              !this.isViewingConv(conv.id, vendorId) || this.isConvBusy(conv.id)) return;
          msg.questionAnswered = true;
          const answerText = answerSummary(questionSpec,ans);
          msg.questionAnswerSummary = ans.skipped ? tr("Skipped", "已跳过") : answerText;
          if (ans.skipped || !this.inputEl) {
            try {
              await this.plugin.saveSettings();
              this._questionDrafts?.delete(msg);
            } catch (error) {
              msg.questionAnswered = false;
              delete msg.questionAnswerSummary;
              reportSaveFailure(this.plugin);
              if (this.isViewingConv(conv.id, vendorId)) await this.renderMessages();
            }
            this.renderQueueTray();
            return;
          }
          // Reserve the answer synchronously. One save covers both the card and its reply.
          const followUp = replyText(questionSpec,answerText);
          await replyToQuestion(this,conv,vendorId,msg,followUp);
          if (msg.questionAnswered) this._questionDrafts?.delete(msg);
        }, msg);
      } else if (questionSpec) {
        qCardEl = offerChoice(this,wrap,conv,msg,questionSpec, {
          active:ownsMessage, summary:msg.questionAnswered && msg.questionAnswerSummary
        });
      }

      if (!isError) renderSources(this, wrap, msg.sources);
      const actBar = wrap.createDiv({ cls: "mais-msg-actions" });
      if (idx < total - 1) actBar.classList.add("is-prior");
      // Keep options / branch controls on questions with no reply body,
      // but never offer to insert an empty string or a placeholder note.
      const noReply=!visibleText && !listed && (structured || msg.choices?.length);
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
        this.plugin.previewInsertion(cleanText || msg.content || "");
      });

      if (!isError) {
        astralButton(actBar, tr("Save this reply", "保存此回复"), "file-plus",
          button => new ResearchNoteModal(this.plugin, conv, idx).open(button), "mais-action-btn", true);
      }

      messageOptions(this,actBar,bodyEl,conv,msg,idx,cleanText);
      if (msg.telemetry) {
        const tm = msg.telemetry;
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
        revealLast = () => this.startProgressiveReveal(bodyEl, controls);
      }
    }

    await Promise.all(pending);
    if (this._closed || renderSeq !== this._renderSeq) return;
    if (earlier) earlier.disabled = false;
    if (opts.earlier) {
      opts.earlier.replaceWith(...page.childNodes);
      restore(prevScrollTop + container.scrollHeight - prevScrollHeight);
      return;
    }
    if (plan.page.partial) {
      const later = page.createEl("button", {
        cls: "mais-starter-chip mais-later",
        text: tr("Show later messages ({0} remaining)", "查看后续消息（还有 {0} 条）", total - end),
        attr: { type: "button" }
      });
      later.addEventListener("click", () => {
        if (!later.isConnected || this._readingPage !== plan.page || this.getCurrentConversation() !== conv) return;
        later.disabled = true;
        void this.renderMessages({ later: true, preserveScroll: true });
      });
    }
    if (this.externalLiveState && this.externalLiveState.active && !convBusy) {
      this.renderExternalLiveRow();
    }

    if (runCtx) {
      if (runCtx.livePanelEl) {
        container.appendChild(runCtx.livePanelEl);
      }
      if (runCtx.liveStreamEl) {
        container.appendChild(runCtx.liveStreamEl);
      }
      if (runCtx.asyncChoicesEl) container.appendChild(runCtx.asyncChoicesEl);
      if (runCtx.questionCardEl) {
        container.appendChild(runCtx.questionCardEl);
      }
    } else if (this.isBusy && this._activeRunConvId === conv.id) {
      if (this._activeLivePanelEl) {
        container.appendChild(this._activeLivePanelEl);
      }
      if (this._activeLiveStreamEl) {
        container.appendChild(this._activeLiveStreamEl);
      }
      if (this._activeQuestionCardEl) {
        container.appendChild(this._activeQuestionCardEl);
      }
    }

    const target = markMatch(this, plan);
    restore(target ?? plan.position?.() ?? (preserveScroll ? reading : null));
    revealLast?.();
  }
};

module.exports = { chatMessagesMethods };
