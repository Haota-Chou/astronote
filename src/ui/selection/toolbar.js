"use strict";

const { bindSelectionWindows, selectionDocument } = require("./windows.js");
const { selectionActions } = require("./actions.js");
const { dismissSurface, moveSurface, selectionPath, stopMotion } = require("../shared/motion.js");
const { ASTRAL_ICON } = require("../../constants.js");
const { setIcon, Notice } = require("obsidian");
const { bindViewerSelection } = require("./web.js");
const { tr } = require("../../i18n/index.js");

let questionId = 0;

const selectionToolbarMethods = {
  hideSelectionUi(opts = {}) {
    this.selPayload = null;
    this.selPaneObserver?.disconnect();
    this.selPaneObserver = null;
    if (this.selTimer) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    if (opts.immediate) stopMotion(this.closingSelection);
    const dismiss = el => {
      this.closingSelection = el;
      dismissSurface(el, selectionPath(el._placement), opts.immediate, () => {
        if (this.closingSelection === el) this.closingSelection = null;
      });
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

  trackSelectionPane(ctx) {
    this.selPayload = ctx;
    if (!ctx.containerEl || typeof ResizeObserver !== "function") return;
    this.selPaneObserver = new ResizeObserver(() => this.repositionActiveSelectionUi());
    this.selPaneObserver.observe(ctx.containerEl);
  },

  showSelectionToolbar(ctx) {
    this.hideSelectionUi({ immediate: true });
    this.trackSelectionPane(ctx);
    const doc = selectionDocument(this,ctx);
    const returnTo = doc.activeElement;

    const bar = doc.createElement("div");
    bar.className = "mais-sel-bar";

    // The guest signals a rectangle only. An explicit trusted click may now
    // retrieve that exact selection. Failed reads cannot use the whole page.
    let reading = false;
    const choose = async (ev, ask) => {
      ev.stopPropagation();
      if (!ev.isTrusted || this.selBarEl !== bar || reading || this._unloading) return;
      let quote = ctx;
      if (ctx.read) {
        reading = true;
        bar.setAttribute("aria-busy","true");
        let result;
        try { result = await ctx.read(); } catch (_) { /* Page closed. */ }
        if (this.selBarEl !== bar || this._unloading) return;
        if (!result) {
          this.hideSelectionUi();
          new Notice(tr("No readable page text. Select text and copy it, or capture a region.", "未能读取网页正文。可以选中文字复制粘贴，或框选区域截图。"));
          return;
        }
        quote = {...result,rect:ctx.rect,containerEl:ctx.containerEl};
      }
      if (ask) return this.showInlineAskBox(quote, returnTo);
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view && !this._unloading) view.addQuoteAttachment(quote);
    };

    const askBtn = doc.createElement("button");
    askBtn.type = "button";
    askBtn.className = "mais-sel-bar-btn";
    const askIcon = doc.createElement("span");
    askIcon.className = "mais-sel-bar-icon";
    setIcon(askIcon, ASTRAL_ICON);
    const askText = doc.createElement("span");
    askText.textContent = tr("Ask AI", "询问 AI");

    askBtn.setAttribute("aria-label", askText.textContent);
    askBtn.title = askText.textContent;
    askBtn.append(askIcon, askText);
    askBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    askBtn.addEventListener("click", ev => choose(ev,true));

    const sep = doc.createElement("span");
    sep.className = "mais-sel-bar-sep";

    const quoteBtn = doc.createElement("button");
    quoteBtn.type = "button";
    quoteBtn.className = "mais-sel-bar-btn";
    const quoteIcon = doc.createElement("span");
    quoteIcon.className = "mais-sel-bar-icon";
    setIcon(quoteIcon, "quote");
    const quoteText = doc.createElement("span");
    quoteText.textContent = tr("Quote", "引用");

    quoteBtn.setAttribute("aria-label", quoteText.textContent);
    quoteBtn.title = quoteText.textContent;
    quoteBtn.append(quoteIcon, quoteText);
    quoteBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    quoteBtn.addEventListener("click", ev => choose(ev,false));

    bar.append(askBtn, sep, quoteBtn);
    if (!ctx.read) selectionActions(this,bar,ctx,returnTo);
    doc.body.appendChild(bar);
    this.selBarEl = bar;
    this.positionFloatingNode(bar, ctx.rect);
    bar.classList.add("is-open");
    moveSurface(bar, selectionPath(bar._placement), 1, 0);
    this.scheduleSelectionReposition();
  },

  showInlineAskBox(ctx, returnTo, preset="") {
    const doc = selectionDocument(this,ctx);
    if (returnTo === undefined) returnTo = doc.activeElement;
    this.hideSelectionUi({ immediate: true });
    this.trackSelectionPane(ctx);

    const box = doc.createElement("div");
    box.className = "mais-sel-ask-box";
    box.setAttribute("role", "group");
    const id = "mais-question-" + (++questionId);
    box.setAttribute("aria-labelledby", id + "-excerpt");
    const cancel = () => {
      if (this.selAskBoxEl !== box) return;
      this.hideSelectionUi();
      if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    };

    const snippet = doc.createElement("div");
    snippet.className = "mais-sel-ask-snippet";
    const qIcon = doc.createElement("span");
    qIcon.className = "mais-sel-bar-icon";
    setIcon(qIcon, "quote");
    const qText = doc.createElement("span");
    qText.className = "mais-sel-ask-text";
    qText.id = id + "-excerpt";
    qText.textContent = ctx.text.replace(/\s+/g, " ").slice(0, 64);
    snippet.append(qIcon, qText);

    const input = doc.createElement("input");
    input.type = "text";
    if(preset)input.value=preset;
    input.className = "mais-sel-ask-input";
    input.placeholder = tr("Ask about this selection…", "针对选文提问…");

    // Obsidian renders aria-label as a floating tip over the selected text.
    // Keep an explicit, stable accessible name even in compact mode.
    const label = doc.createElement("span");
    label.id = id + "-prompt";
    label.hidden = true;
    label.textContent = input.placeholder;
    input.setAttribute("aria-labelledby", label.id);
    const footer = doc.createElement("div");
    footer.className = "mais-sel-ask-footer";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "mais-sel-ask-cancel";
    cancelBtn.title = tr("Cancel", "取消");
    cancelBtn.setAttribute("aria-label", cancelBtn.title);
    setIcon(cancelBtn, "x");
    cancelBtn.addEventListener("click", cancel);

    const sendBtn = doc.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "mais-sel-ask-send";
    sendBtn.title = tr("Send question", "发送询问");
    sendBtn.setAttribute("aria-label", sendBtn.title);
    setIcon(sendBtn, "arrow-up");

    const submit = async () => {
      if (this.selAskBoxEl !== box) return;
      const prompt = (input.value || "").trim() || tr("Please explain the quoted passage.", "请解释或分析上述引用内容。");
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view) {
        await view.askWithQuote({
          text: ctx.text,
          source: ctx.source,
          sourcePath: ctx.sourcePath,
          lineInfo: ctx.lineInfo,
          ...(ctx.web && {web:ctx.web,truncated:ctx.truncated}),
          prompt
        });
      }
    };

    sendBtn.addEventListener("click", e=>{if(e?.isTrusted)return submit();});
    box.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) {
        ev.stopPropagation();
        return;
      }
      if (ev.key === "Enter" && ev.target === input) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.isTrusted && !ev.repeat) void submit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      }
    });

    snippet.append(cancelBtn);
    footer.append(label, input, sendBtn);
    box.append(snippet, footer);
    doc.body.appendChild(box);
    this.selAskBoxEl = box;
    this.positionFloatingNode(box, ctx.rect);
    box.classList.add("is-open");
    moveSurface(box, selectionPath(box._placement), 1, 0);
    this.scheduleSelectionReposition();
    window.setTimeout(() => {
      if (box.isConnected && !box.classList.contains("is-closing")) {
        input.focus({ preventScroll: true });
      }
    }, 10);
  },

  setupSelectionToolbar() {
    bindViewerSelection(this);
    bindSelectionWindows(this, doc => {
      const inside = e => this.selBarEl?.contains(e.target) || this.selAskBoxEl?.contains(e.target);
      let timer;
      const cancel = () => {
        if (timer) window.clearTimeout(timer);
        if (this.selTimer === timer) this.selTimer = null;
        timer = null;
      };
      const scheduleCheck = () => {
        if (this.selTimer) window.clearTimeout(this.selTimer);
        this.selTimer = timer = window.setTimeout(() => {
          cancel();
          if (this._unloading || doc.defaultView?.closed || this.selAskBoxEl) return;
          // In a detached note activeDocument can still point at the workspace.
          if (doc !== activeDocument && (!doc.hasFocus() ||
              this.app.workspace.activeLeaf?.view?.containerEl?.ownerDocument !== doc)) return;
          const ctx = this.captureCurrentSelectionContext(doc);
          if (ctx) this.showSelectionToolbar(ctx);
          else this.hideSelectionUi();
        }, 90);
      };
      const events = {
        mouseup: e => {
          if (e.button === 0 && !inside(e)) scheduleCheck();
        },
        keyup: e => {
          if (e.isComposing || e.keyCode === 229 || this.selAskBoxEl?.contains(e.target)) return;
          if (e.key === "Escape") this.hideSelectionUi();
          else if (e.shiftKey || e.key === "Shift" || ((e.ctrlKey || e.metaKey) && e.key === "a")) scheduleCheck();
        },
        mousedown: e => {
          if (!inside(e)) this.hideSelectionUi();
        },
        scroll: e => {
          const pane = this.selPayload?.containerEl;
          if (this.selBarEl?.ownerDocument === doc &&
              (!pane || e.target === doc || pane.contains(e.target) || e.target.contains?.(pane))) this.hideSelectionUi();
        }
      };
      // Capture mouseup before an editor or a PDF extension consumes it.
      const capture = { capture: true };
      for (const [name, handler] of Object.entries(events)) doc.addEventListener(name, handler, capture);
      return () => {
        cancel();
        for (const [name, handler] of Object.entries(events)) doc.removeEventListener(name, handler, capture);
      };
    });
  }
};

module.exports = { selectionToolbarMethods };
