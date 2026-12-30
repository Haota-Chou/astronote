"use strict";

const { dirtyDraft, flushAll } = require("../../application/sessions/recovery.js");
const { attachPanel } = require("../study/panel.js");
const { beginContextPress } = require("./context-press.js");
const { handlePageKey } = require("./web-context.js");
const { bindMessageScroll } = require("../chat/scroll.js");
const { bindComposerDrop } = require("./drop.js");
const { handleMentionInput } = require("./note-picker.js");
const { Scope, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { astralButton } = require("../shared/controls.js");
const { SessionLibraryModal } = require("../modal/sessions.js");
const { ResearchNoteModal } = require("../modal/research.js");
const { undoAstralEdit } = require("../review/undo.js");

// The host may consume Mod+Enter before it reaches the textarea (e.g. its
// checklist shortcut). Override it only for an active run in this composer.
function bindInterruptKey(view) {
  const input = view.inputEl;
  const { keymap, scope: parent } = view.app;
  if (!Scope || !keymap?.pushScope || !keymap?.popScope || !parent) return;
  const scope = new Scope(parent);
  let bound = false;
  scope.register(["Mod"], "Enter", ev => {
    if (!bound || view._closed || !view.isBusy || input !== view.inputEl ||
        input.ownerDocument.activeElement !== input || ev.target !== input) return;
    if (!ev.isComposing && ev.keyCode !== 229 && !ev.repeat) {
      if (view._notePicker) view.closePopover({ immediate: true });
      view.steerCurrentDraft();
    }
    return false;
  });
  const attach = () => {
    if (!bound && !view._closed) {
      keymap.pushScope(scope);
      bound = true;
    }
  };
  const detach = () => {
    if (bound) {
      keymap.popScope(scope);
      bound = false;
    }
  };
  input.addEventListener("focus", attach);
  input.addEventListener("blur", detach);
  view.register(() => {
    detach();
    input.removeEventListener("focus", attach);
    input.removeEventListener("blur", detach);
  });
}

function mountSaveStatus(view, dock) {
  const plugin = view.plugin;
  const panel = dock.createDiv({ cls: "mais-queue-tray mais-save-status is-hidden" });
  const label = panel.createDiv({ cls: "mais-queue-title is-paused", attr: { role: "alert" } });
  const retry = panel.createEl("button", {
    cls: "mais-btn mais-btn-primary mais-save-retry", attr: { type: "button" },
    text: tr("Retry save", "重试保存")
  });
  const update = unverified => {
    panel.classList.toggle("is-hidden", !unverified);
    label.setText(unverified ? tr("Changes not saved. Copy important text before closing.", "更改未保存，关闭前请先复制重要内容。") : "");
  };
  const listeners = plugin._saveStatusListeners ||= new Set();
  listeners.add(update);
  view.register(() => listeners.delete(update));
  update(plugin._saveUnverified);
  retry.addEventListener("click", async () => {
    if (retry.disabled || !plugin._saveUnverified || view._closed) return;
    retry.disabled = true;
    try {
      // Queued drafts and model requests have a separate, explicit resume action.
      await plugin.saveSettings();
    } catch (error) {
      label.setText(tr("Still unsaved. Check disk space and write access.", "仍未保存，请检查磁盘空间和写入权限。"));
    } finally {
      retry.disabled = false;
    }
  });
}

const sidebarShellMethods = {
  createTelemetryRingSvg() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = activeDocument.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "mais-ctx-ring-svg");

    const bg = activeDocument.createElementNS(ns, "circle");
    bg.setAttribute("class", "mais-ctx-ring-bg");
    bg.setAttribute("cx", "8");
    bg.setAttribute("cy", "8");
    bg.setAttribute("r", "5.8");

    const arc = activeDocument.createElementNS(ns, "circle");
    arc.setAttribute("class", "mais-ctx-ring-arc");
    arc.setAttribute("cx", "8");
    arc.setAttribute("cy", "8");
    arc.setAttribute("r", "5.8");
    arc.setAttribute("stroke-dasharray", "36.442");
    arc.setAttribute("stroke-dashoffset", "36.442");

    svg.appendChild(bg);
    svg.appendChild(arc);
    return { svg, arc };
  },

  createTriggerChevron(parent) {
    const chev = parent.createSpan({ cls: "mais-chevron" });
    setIcon(chev, "chevron-down");
    return chev;
  },

  buildShell() {
    const root = this.contentEl;
    root.empty();
    root.addClass("mais-root");
    root.classList.toggle("mais-tracking",this.plugin.settings.studyMode===true);
    this.rootEl = root;

    // 1. Single-row ghost header
    const header = root.createDiv({ cls: "mais-header" });
    this.headerEl = header;
    const headerLeft = header.createDiv({ cls: "mais-header-left" });

    this.vendorBtnEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-vendor-trigger",
      attr: { type: "button", title: tr("Switch provider", "切换 AI 厂商") }
    });
    this.vendorLogoEl = this.vendorBtnEl.createSpan({ cls: "mais-vendor-logo" });
    this.vendorTextEl = this.vendorBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.vendorDotEl = this.vendorBtnEl.createSpan({ cls: "mais-vendor-dot" });
    this.createTriggerChevron(this.vendorBtnEl);
    this.vendorBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openVendorMenu(this.vendorBtnEl);
    });

    headerLeft.createSpan({ cls: "mais-header-sep", attr: { "aria-hidden": "true" } });

    this.threadBtnEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-thread-trigger",
      attr: { type: "button", title: tr("Find or switch conversations", "切换或搜索历史对话") }
    });
    this.threadTextEl = this.threadBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.threadBtnEl);
    this.threadBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openThreadMenu(this.threadBtnEl);
    });

    this.syncPillEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-sync-pill is-hidden",
      attr: { type: "button", title: tr("Sync with local agent sessions now", "点击立即与本机 Agent 会话日志同步") }
    });
    this.syncDotEl = this.syncPillEl.createSpan({ cls: "mais-sync-dot" });
    this.syncPillEl.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      await this.syncActiveConversationFromDisk({ force: true, notify: true, animateNew: true });
    });

    const headerActions = header.createDiv({ cls: "mais-header-actions" });
    this.libraryBtnEl = astralButton(headerActions, tr("Session library", "会话库"), "library", button => {
      this.closePopover();
      new SessionLibraryModal(this).open(button);
    }, "mais-icon-btn", true);
    this.researchBtnEl = astralButton(headerActions, tr("Save research note", "整理为研究笔记"), "notebook-pen", button => {
      this.closePopover();
      new ResearchNoteModal(this.plugin, this.getCurrentConversation()).open(button);
    }, "mais-icon-btn", true);
    this.undoBtnEl = astralButton(headerActions, tr("Undo last Astronote change", "撤销上次 Astronote 修改"), "undo-2",
      () => undoAstralEdit(this.plugin), "mais-icon-btn", true);
    this.undoBtnEl.classList.toggle("is-hidden", !this.plugin.recentEdits?.length);

    const newBtn = headerActions.createEl("button", {
      cls: "mais-icon-btn",
      attr: { type: "button", title: tr("New chat", "新建对话"), "aria-label": tr("New chat", "新建对话") }
    });
    setIcon(newBtn, "square-pen");
    newBtn.addEventListener("click", () => {
      this.closePopover();
      this.createNewConversation();
    });

    const settingsBtn = headerActions.createEl("button", {
      cls: "mais-icon-btn",
      attr: { type: "button", title: tr("Open settings", "打开设置"), "aria-label": tr("Open settings", "打开设置") }
    });
    setIcon(settingsBtn, "settings");
    settingsBtn.addEventListener("click", () => {
      this.closePopover();
      if (this.app.setting) {
        this.app.setting.open();
        this.app.setting.openTabById(this.plugin.manifest.id);
      }
    });

    // 2. Open conversation canvas
    this.messagesEl = root.createDiv({ cls: "mais-messages" });

    // 3. Bottom Telemetry Strip + Composer Dock + Footer Strip
    const dock = root.createDiv({ cls: "mais-dock" });

    this.teleBarEl = dock.createDiv({ cls: "mais-telemetry-bar" });
    this.teleCtxGroupEl = this.teleBarEl.createDiv({ cls: "mais-tele-ctx" });
    const ring = this.createTelemetryRingSvg();
    this.teleCtxGroupEl.appendChild(ring.svg);
    attachPanel(this);
    this.teleRingArcEl = ring.arc;
    this.teleCtxPctEl = this.teleCtxGroupEl.createSpan({ cls: "mais-tele-pct", text: "0%" });
    const detail = this.teleCtxGroupEl.createSpan({ cls: "mais-tele-ctx-detail" });
    this.teleCtxDetailEl = detail.createSpan({ text: "0" });
    this.teleCtxMaxEl = detail.createSpan({ cls: "mais-tele-ctx-max", text: "/1M" });

    this.teleBarEl.createSpan({ cls: "mais-tele-sep", attr: { "aria-hidden": "true" } });

    const speedsWrap = this.teleBarEl.createDiv({ cls: "mais-tele-speeds" });
    const inBadge = speedsWrap.createSpan({ cls: "mais-tele-metric is-in", attr: { title: tr("Input processing speed", "输入/预处理吞吐速度") } });
    inBadge.createSpan({ cls: "mais-tele-arrow", text: "↑" });
    this.teleInSpeedEl = inBadge.createSpan({ cls: "mais-tele-val", text: "--" });

    this.messageScroll = bindMessageScroll(this, this.teleBarEl, speedsWrap);
    const outBadge = speedsWrap.createSpan({ cls: "mais-tele-metric is-out", attr: { title: tr("Output speed", "输出生成速度") } });
    outBadge.createSpan({ cls: "mais-tele-arrow", text: "↓" });
    this.teleOutSpeedEl = outBadge.createSpan({ cls: "mais-tele-val", text: "--" });

    this.teleSyncChipEl = this.teleBarEl.createEl("button", {
      cls: "mais-tele-sync",
      attr: { type: "button", title: tr("Local session sync. Click to refresh.", "会话实时同步状态（点击立即刷新）") }
    });
    this.teleSyncDotEl = this.teleSyncChipEl.createSpan({ cls: "mais-tele-sync-dot" });
    this.teleSyncTextEl = this.teleSyncChipEl.createSpan({ cls: "mais-tele-sync-text", text: tr("Idle", "待命") });
    this.teleSyncChipEl.addEventListener("click", async () => {
      if (this._decisionLabel) {
        const conv = this.getCurrentConversation();
        const run = conv && this.getRunForConv?.(conv.id);
        if (run?.questionCardEl?.isConnected && !run.approvalModal && !this._actionPending) {
          this.messageScroll?.latest();
        }
        return;
      }
      await this.syncActiveConversationFromDisk({ force: true, notify: true, animateNew: true });
    });

    mountSaveStatus(this, dock);
    this.taskTrayEl = dock.createDiv({ cls: "mais-task-tray is-hidden" });
    this.recoveredTrayEl = dock.createDiv({cls:"mais-queue-tray mais-draft-recovered is-hidden"});
    this.queueTrayEl = dock.createDiv({ cls: "mais-queue-tray is-hidden" });

    this.composerCardEl = dock.createDiv({ cls: "mais-composer-card" });

    this.dropOverlayEl = this.composerCardEl.createDiv({
      cls: "mais-drop-overlay",
      text: tr("Drop images, notes, or code files here", "松开添加到对话（支持图片 / 笔记 / 代码文件）")
    });

    this.fileInputEl = this.composerCardEl.createEl("input", {
      cls: "mais-hidden-file-input",
      attr: {
        type: "file",
        multiple: "multiple",
        accept: "image/*,.md,.pdf,.docx,.pptx,.xlsx,.doc,.ppt,.xls,.odt,.ods,.odp,.txt,.json,.tsv,.csv,.yaml,.yml,.toml,.py,.js,.ts,.tsx,.jsx,.tex,.html,.css"
      }
    });
    this.fileInputEl.addEventListener("change", async () => {
      if (this.fileInputEl.files && this.fileInputEl.files.length > 0) {
        await this.addAttachmentFiles(this.fileInputEl.files);
        this.fileInputEl.value = "";
      }
    });

    bindComposerDrop(this);

    this.contextRowEl = this.composerCardEl.createDiv({ cls: "mais-context-row is-hidden" });
    this.contextRowEl.addEventListener("pointerdown", event => {
      const target = event.target.closest?.("button,a");
      if (target && this.contextRowEl.contains(target)) beginContextPress(this, target, event);
    }, { capture: true });

    this.inputEl = this.composerCardEl.createEl("textarea", {
      cls: "mais-textarea",
      attr: {
        rows: "2",
        "aria-label": tr("Ask a question or type @ to quote a note…", "输入问题，@ 引用笔记…"),
        "aria-description": tr("Paste images or drop files. Enter sends, Shift+Enter adds a line.", "可粘贴图片或拖放文件。Enter 发送，Shift+Enter 换行。"),
        placeholder: tr("Ask a question or type @ to quote a note…", "输入问题，@ 引用笔记…")
      }
    });
    const saveDrafts=()=>{if(!this._closed)flushAll(this);};
    this.registerDomEvent?.(this.inputEl.ownerDocument.defaultView,"pagehide",saveDrafts);
    this.inputEl.addEventListener("blur",saveDrafts);
    this.inputEl.addEventListener("input", (ev) => {
      dirtyDraft(this);
      if (this._webChoice) this._webRead?.abort();
      if (this._webChoice || (this._starterDraft && !this.inputEl.value.trim())) {
        this._webChoice = null;
        this.renderContextRow();
      }
      this.resetInputHistoryNav();
      this.autoResizeTextarea();
      handleMentionInput(this, ev);
    });
    this.inputEl.addEventListener("mousedown", () => {
      this._inputHistoryBrowsing = false;
    });
    this.inputEl.addEventListener("paste", async (ev) => {
      const cd = ev.clipboardData;
      if (!cd) return;
      const files = [];
      if (cd.items) {
        for (const item of cd.items) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      } else if (cd.files && cd.files.length > 0) {
        for (const f of cd.files) files.push(f);
      }
      if (files.length > 0) {
        ev.preventDefault();
        await this.addAttachmentFiles(files);
      }
    });
    bindInterruptKey(this);
    this.inputEl.addEventListener("keydown", (ev) => {
      // Let the IME handle its own keys. A bubbling Escape would return focus
      // to the Markdown editor in the middle of composing the draft.
      if (ev.isComposing || ev.keyCode === 229) {
        ev.stopPropagation();
        return;
      }
      if (this._notePicker?.inline && this._notePicker.keydown(ev)) return;
      if (handlePageKey(this, ev)) return;
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        // Holding Enter to confirm a suggestion must never send the draft.
        if (ev.repeat) return;
        if (this.isBusy && (ev.ctrlKey || ev.metaKey)) {
          this.steerCurrentDraft();
        } else {
          this.handleSend();
        }
        return;
      }
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End") {
        this._inputHistoryBrowsing = false;
        return;
      }
      if (
        (ev.key === "ArrowUp" || ev.key === "ArrowDown") &&
        !ev.isComposing &&
        !ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey
      ) {
        this.handleComposerHistoryKey(ev);
      }
    });

    const composerBar = this.composerCardEl.createDiv({ cls: "mais-composer-bar" });
    const composerLeft = composerBar.createDiv({ cls: "mais-composer-left" });

    this.modelPillBtnEl = composerLeft.createEl("button", {
      cls: "mais-trigger mais-model-pill",
      attr: { type: "button", title: tr("Choose a model, reasoning level, or fast mode", "切换模型、思考强度与快速模式") }
    });
    this.fastBoltEl = this.modelPillBtnEl.createSpan({ cls: "mais-fast-bolt" });
    setIcon(this.fastBoltEl, "zap");
    this.modelNameEl = this.modelPillBtnEl.createSpan({ cls: "mais-model-pill-name" });
    this.modelStateEl = this.modelPillBtnEl.createSpan({ cls: "mais-model-pill-state" });
    this.createTriggerChevron(this.modelPillBtnEl);
    this.modelPillBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openModelControlPopover(this.modelPillBtnEl);
    });

    const composerRight = composerBar.createDiv({ cls: "mais-composer-right" });

    this.cropBtnEl = composerRight.createEl("button", {
      cls: "mais-icon-btn mais-crop-btn",
      attr: { type: "button", title: tr("Select a region to ask about", "框选主栏区域截图询问"), "aria-label": tr("Capture region", "框选区域截图") }
    });
    setIcon(this.cropBtnEl, "crop");
    this.cropBtnEl.addEventListener("click", () => {
      this.closePopover();
      this.plugin.startRegionBoxSelect();
    });

    this.attachBtnEl = composerRight.createEl("button", {
      cls: "mais-icon-btn mais-attach-btn",
      attr: { type: "button", title: tr("Add a note, file, or image", "添加笔记、文件或图片"), "aria-label": tr("Add attachment", "添加附件") }
    });
    setIcon(this.attachBtnEl, "paperclip");
    this.attachBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openAttachMenu(this.attachBtnEl);
    });

    this.stopBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle mais-stop-circle is-stop is-hidden",
      attr: { type: "button", title: tr("Stop current task", "停止当前任务"), "aria-label": tr("Stop current task", "停止当前任务") }
    });
    setIcon(this.stopBtnEl, "square");
    this.stopBtnEl.addEventListener("click", () => {
      this.abortCurrentRun();
    });

    this.steerBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle mais-steer-circle is-empty is-hidden",
      attr: { type: "button", "aria-disabled": "true", title: tr("Insert now (Ctrl+Enter). A new context can interrupt this task.", "立即插入（Ctrl+Enter），切换上下文可能中断本轮。"), "aria-label": tr("Run now", "立即插入执行") }
    });
    setIcon(this.steerBtnEl, "zap");
    this.steerBtnEl.addEventListener("click", () => {
      this.steerCurrentDraft();
    });

    this.sendBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle is-empty",
      attr: { type: "button", "aria-disabled": "true", title: tr("Send", "发送"), "aria-label": tr("Send", "发送") }
    });
    setIcon(this.sendBtnEl, "arrow-up");
    this.sendBtnEl.addEventListener("click", () => {
      this.handleSend();
    });

    // Codex Footer Strip: Workspace (left) & Permission (right)
    const footer = dock.createDiv({ cls: "mais-footer" });

    this.wsBtnEl = footer.createEl("button", {
      cls: "mais-trigger mais-footer-trigger",
      attr: { type: "button", title: tr("Switch workspace", "切换工作空间目录") }
    });
    this.wsDotEl = this.wsBtnEl.createSpan({ cls: "mais-ws-status-dot" });
    this.wsTextEl = this.wsBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.wsBtnEl);
    this.wsBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openWorkspaceMenu(this.wsBtnEl);
    });

    this.permBtnEl = footer.createEl("button", {
      cls: "mais-trigger mais-footer-trigger mais-perm-trigger",
      attr: { type: "button", title: tr("Change file access and approvals", "切换读写与审批权限") }
    });
    this.permIconEl = this.permBtnEl.createSpan({ cls: "mais-footer-icon" });
    this.permTextEl = this.permBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.permBtnEl);
    this.permBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openPermissionMenu(this.permBtnEl);
    });
  }
};

module.exports = { sidebarShellMethods };
