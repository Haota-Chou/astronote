"use strict";

const { tr } = require("../../i18n/index.js");
const { quoteDocument, sourceLabel } = require("../../core/sources.js");
const { renderAttachmentImage, sourceButton } = require("../sources/reveal.js");
const { setIcon } = require("obsidian");
const { planTranscript, markMatch } = require("./position.js");
const { closeNotePreview } = require("./preview-position.js");
const { replyOrigin } = require("./links.js");
const { pageButton } = require("../modal/page.js");
const { renderRecovery, renderStarters } = require("./starters.js");
const { beginRows, mountRow } = require("./transcript-rows.js");
const { renderRow } = require("./row.js");

function renderEarlier(view, page, start, existing) {
  if (!start) return;
  const text = tr("Show earlier messages ({0} remaining)", "查看更早的消息（还有 {0} 条）", start);
  // Replacing the first child forces the whole transcript to be laid out.
  if (existing) {
    if (existing.textContent !== text) existing.setText(text);
    return existing;
  }
  const earlier = page.createEl("button", {
    cls: "mais-starter-chip mais-earlier",
    text,
    attr: { type: "button" }
  });
  earlier.disabled = true;
  earlier.addEventListener("click", () => {
    if (!view._transcriptRows?.ready || view._transcriptRows.earlier !== earlier || !earlier.isConnected) return;
    earlier.disabled = true;
    void view.renderMessages({ earlier });
  });
  if (view._transcriptRows.rows.size && page.firstChild !== earlier) page.insertBefore(earlier, page.firstChild);
  return earlier;
}

function renderLater(view, page, conv, plan, remaining) {
  const later = page.createEl("button", {
    cls: "mais-starter-chip mais-later",
    text: tr("Show later messages ({0} remaining)", "查看后续消息（还有 {0} 条）", remaining),
    attr: { type: "button" }
  });
  later.addEventListener("click", () => {
    if (!later.isConnected || view._readingPage !== plan.page || view.getCurrentConversation() !== conv) return;
    later.disabled = true;
    void view.renderMessages({ later: true, preserveScroll: true });
  });
}

function renderLive(view, container, runCtx, conv, convBusy) {
  if (view.externalLiveState && view.externalLiveState.active && !convBusy) {
    view.renderExternalLiveRow();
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
  } else if (view.isBusy && view._activeRunConvId === conv.id) {
    if (view._activeLivePanelEl) {
      container.appendChild(view._activeLivePanelEl);
    }
    if (view._activeLiveStreamEl) {
      container.appendChild(view._activeLiveStreamEl);
    }
    if (view._activeQuestionCardEl) {
      container.appendChild(view._activeQuestionCardEl);
    }
  }
}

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
    if (opts.earlier && (!opts.earlier.isConnected || !this._transcriptRows?.ready ||
        this._transcriptRows.earlier !== opts.earlier || this._readingPage?.conversation !== conv)) return;
    const page = opts.earlier ? container.ownerDocument.createElement("div") : container;
    this.cancelProgressiveReveal();
    const preserveScroll = Boolean(opts && opts.preserveScroll);
    const animateLastAssistant = Boolean(opts && opts.animateLastAssistant);
    const prevScrollTop = opts.earlier ? container.scrollTop : 0;
    const prevScrollHeight = opts.earlier ? container.scrollHeight : 0;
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
    }
    const vendorId = this.plugin.settings.activeVendor;
    const state = beginRows(this, conv, vendorId, plan, opts);
    if (!opts.earlier && conv._unconfirmed?.length) renderRecovery(container, conv);
    const runCtx = conv ? this.getRunForConv(conv.id) : null;
    const convBusy = Boolean(runCtx || (this.isBusy && conv && this._activeRunConvId === conv.id));
    const activeFile = this.app.workspace.getActiveFile();
    const activePath = activeFile?.path || "";

    if ((!conv.messages || conv.messages.length === 0) && !convBusy) {
      renderStarters(this, container, conv, vendorId);
      restore(null);
      return;
    }

    const total = conv.messages.length;
    const { start, end } = plan;
    const earlier = renderEarlier(this, page, start, !opts.earlier && state.earlier);
    state.earlier = earlier;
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
      if (msg.role === "user") explicitAttachments = msg.attachments;
      const sourcePath = msg.role === "user" ? "" : replyOrigin(this.app.vault, explicitAttachments, activePath, msg.sources);
      const context = { conv, msg, idx, total, convBusy, vendorId, sourcePath, animateLastAssistant };
      revealLast = mountRow(this, state, idx, sourcePath, convBusy,
        owner => renderRow(this, page, context, owner, pending));
    }

    await Promise.all(pending);
    if (this._closed || renderSeq !== this._renderSeq) return;
    state.ready = true;
    if (earlier?.disabled) earlier.disabled = false;
    if (opts.earlier) {
      opts.earlier.replaceWith(...page.childNodes);
      restore(prevScrollTop + container.scrollHeight - prevScrollHeight);
      return;
    }
    if (plan.page.partial) renderLater(this, page, conv, plan, total - end);
    renderLive(this, container, runCtx, conv, convBusy);

    const target = markMatch(this, plan);
    restore(target ?? plan.position?.() ?? (preserveScroll ? reading : null));
    revealLast?.();
  }
};

module.exports = { chatMessagesMethods };
