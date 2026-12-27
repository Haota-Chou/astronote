"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

const selectionToolbarMethods = {
  hideSelectionUi(opts = {}) {
    if (this.selTimer) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    const immediate =
      Boolean(opts && opts.immediate) ||
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    const dismiss = (el) => {
      if (!el) return;
      if (immediate || !el.isConnected) {
        el.remove();
        return;
      }
      el.classList.remove("is-open");
      el.classList.add("is-closing");
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener("animationend", finish);
        if (el.isConnected) el.remove();
      };
      el.addEventListener("animationend", finish);
      window.setTimeout(finish, 180);
    };

    if (this.selBarEl) {
      const bar = this.selBarEl;
      this.selBarEl = null;
      dismiss(bar);
    }
    if (this.selAskBoxEl) {
      const box = this.selAskBoxEl;
      this.selAskBoxEl = null;
      dismiss(box);
    }
  },

  showSelectionToolbar(ctx) {
    this.hideSelectionUi({ immediate: true });
    this.selPayload = ctx;

    const bar = activeDocument.createElement("div");
    bar.className = "mais-sel-bar";

    const askBtn = activeDocument.createElement("button");
    askBtn.type = "button";
    askBtn.className = "mais-sel-bar-btn";
    const askIcon = activeDocument.createElement("span");
    askIcon.className = "mais-sel-bar-icon";
    setIcon(askIcon, "sparkles");
    const askText = activeDocument.createElement("span");
    askText.textContent = tr("Ask AI", "询问 AI");

    askBtn.append(askIcon, askText);
    askBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    askBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.showInlineAskBox(ctx);
    });

    const sep = activeDocument.createElement("span");
    sep.className = "mais-sel-bar-sep";

    const quoteBtn = activeDocument.createElement("button");
    quoteBtn.type = "button";
    quoteBtn.className = "mais-sel-bar-btn";
    const quoteIcon = activeDocument.createElement("span");
    quoteIcon.className = "mais-sel-bar-icon";
    setIcon(quoteIcon, "quote");
    const quoteText = activeDocument.createElement("span");
    quoteText.textContent = tr("Quote", "引用");

    quoteBtn.append(quoteIcon, quoteText);
    quoteBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    quoteBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view) view.addQuoteAttachment(ctx);
    });

    bar.append(askBtn, sep, quoteBtn);
    activeDocument.body.appendChild(bar);
    this.selBarEl = bar;
    this.positionFloatingNode(bar, ctx.rect);
    void bar.offsetWidth;
    bar.classList.add("is-open");
    this.scheduleSelectionReposition();
  },

  showInlineAskBox(ctx) {
    this.hideSelectionUi({ immediate: true });
    this.selPayload = ctx;

    const box = activeDocument.createElement("div");
    box.className = "mais-sel-ask-box";

    const snippet = activeDocument.createElement("div");
    snippet.className = "mais-sel-ask-snippet";
    const qIcon = activeDocument.createElement("span");
    qIcon.className = "mais-note-chip-icon";
    setIcon(qIcon, "quote");
    const qText = activeDocument.createElement("span");
    qText.textContent = ctx.text.replace(/\s+/g, " ").slice(0, 64);
    snippet.append(qIcon, qText);

    const input = activeDocument.createElement("input");
    input.type = "text";
    input.className = "mais-sel-ask-input";
    input.placeholder = tr("Ask about the selected text…", "针对这段选定内容提问…");

    const footer = activeDocument.createElement("div");
    footer.className = "mais-sel-ask-footer";

    const cancelBtn = activeDocument.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "mais-sel-ask-cancel";
    cancelBtn.textContent = tr("Cancel", "取消");
    cancelBtn.addEventListener("click", () => this.hideSelectionUi());

    const sendBtn = activeDocument.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "mais-sel-ask-send";
    sendBtn.textContent = tr("Send question", "发送询问");

    const submit = async () => {
      const prompt = (input.value || "").trim() || tr("Please explain the quoted passage.", "请解释或分析上述引用内容。");
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view) {
        await view.askWithQuote({
          text: ctx.text,
          source: ctx.source,
          sourcePath: ctx.sourcePath,
          lineInfo: ctx.lineInfo,
          prompt
        });
      }
    };

    sendBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        submit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.hideSelectionUi();
      }
    });

    footer.append(cancelBtn, sendBtn);
    box.append(snippet, input, footer);
    activeDocument.body.appendChild(box);
    this.selAskBoxEl = box;
    this.positionFloatingNode(box, ctx.rect);
    void box.offsetWidth;
    box.classList.add("is-open");
    this.scheduleSelectionReposition();
    window.setTimeout(() => {
      if (box.isConnected && !box.classList.contains("is-closing")) {
        input.focus({ preventScroll: true });
      }
    }, 10);
  },

  setupSelectionToolbar() {
    const scheduleCheck = () => {
      if (this.selTimer) window.clearTimeout(this.selTimer);
      this.selTimer = window.setTimeout(() => {
        if (this.selAskBoxEl) return;
        const ctx = this.captureCurrentSelectionContext();
        if (ctx) {
          this.showSelectionToolbar(ctx);
        } else {
          this.hideSelectionUi();
        }
      }, 90);
    };

    this.registerDomEvent(activeDocument, "mouseup", (ev) => {
      if (
        (this.selBarEl && this.selBarEl.contains(ev.target)) ||
        (this.selAskBoxEl && this.selAskBoxEl.contains(ev.target))
      ) {
        return;
      }
      scheduleCheck();
    });

    this.registerDomEvent(activeDocument, "keyup", (ev) => {
      if (ev.key === "Escape") {
        this.hideSelectionUi();
        return;
      }
      if (ev.shiftKey) scheduleCheck();
    });

    this.registerDomEvent(activeDocument, "mousedown", (ev) => {
      if (
        (this.selBarEl && this.selBarEl.contains(ev.target)) ||
        (this.selAskBoxEl && this.selAskBoxEl.contains(ev.target))
      ) {
        return;
      }
      this.hideSelectionUi();
    });

    this.registerDomEvent(activeDocument, "scroll", () => {
      if (this.selBarEl) this.hideSelectionUi();
    }, true);
  }
};

module.exports = { selectionToolbarMethods };
