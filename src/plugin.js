"use strict";

const { checkBuild } = require("./infrastructure/storage/build-info.js");
const { prepareProfile } = require("./infrastructure/storage/windows-profile.js");
const { flushAll } = require("./application/sessions/recovery.js");
const { MarkdownView, Notice, Plugin: ObsidianPlugin, addIcon, removeIcon } = require("obsidian");
const { ASTRAL_ICON, ASTRAL_SVG, VIEW_TYPE_MULTI_AI } = require("./constants.js");
const { MultiAISidebarView } = require("./ui/sidebar.js");
const { AGY_ERROR, RUN_FAILED, tr } = require("./i18n/index.js");
const { undoAstralEdit } = require("./ui/review/undo.js");
const { closeWindows } = require("./ui/modal/window.js");
const { stopAllMotion } = require("./ui/shared/motion.js");
const { SessionLibraryModal } = require("./ui/modal/sessions.js");
const { ResearchNoteModal } = require("./ui/modal/research.js");
const { sourceFromView } = require("./ui/sources/selection.js");
const { MultiAISettingTab } = require("./ui/settings.js");
const { InsertReviewModal } = require("./ui/modal/insert.js");
const { parseQuestionBlocksFromText } = require("./core/questions.js");
const { refreshFiles } = require("./application/study/catalog.js");
const { createJournal } = require("./application/study/journal.js");
const { loadSettings, saveSettings } = require("./infrastructure/storage/settings.js");
const { installViewMethods } = require("./ui/shared/compose.js");
const { selectionLayoutMethods } = require("./ui/selection/layout.js");
const { selectionTranslationMethods } = require("./ui/selection/translation.js");
const { selectionToolbarMethods } = require("./ui/selection/toolbar.js");
const { selectionRegionMethods } = require("./ui/selection/region.js");

class MultiAISidebarPlugin extends ObsidianPlugin {
  async onload() {
    // Obsidian exposes the plugin object before async onload has finished.
    // Publish the barrier before the first await so an early activation waits
    // for registered views as well as a fully restored layout.
    this._unloading = false;
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    this._sidebarReady = ready;
    this._releaseStartup = release;
    try {
      await prepareProfile(this.app);
      if (this._sidebarReady !== ready) return;
      this.journal = createJournal(this.app);
      await this.loadSettings();
      if (this._sidebarReady !== ready) return;
      this.journal.activateSharing(this.settings.studyMode);
      this.registerSidebar();
      // A restored leaf can still report "empty" at onLayoutReady.
      this.app.workspace.onLayoutReady(() => window.setTimeout(release, 0));
    } catch (error) {
      if (this._sidebarReady === ready) {
        this._sidebarReady = null;
        this._releaseStartup = null;
        this._unloading = true;
      }
      release();
      throw error;
    }
    void ready.then(() => {
      if (this._sidebarReady !== ready) return;
      this._releaseStartup = null;
      return this.ensureSidebarLeaf(false);
    }).catch(() => {
      // The ribbon and palette can retry a failed initial open.
      if (!this._unloading) console.warn("Astronote: could not open the sidebar at startup.");
    });
  }

  registerSidebar() {
    this.buildInfo=checkBuild(this);
    if(this.buildInfo.matches===false)new Notice(tr("Installed files differ from the loaded build. Check the update before continuing.","已安装文件与运行版本不一致，请先检查更新。"),12000);
    refreshFiles(this);
    this.selBarEl = null;
    this.selAskBoxEl = null;
    this.boxOverlayEl = null;
    this.selPayload = null;
    this.selTimer = null;

    addIcon(ASTRAL_ICON, ASTRAL_SVG);
    this.register(() => removeIcon(ASTRAL_ICON));
    this.registerHoverLinkSource(this.manifest.id, { display: this.manifest.name, defaultMod: true });
    this.registerView(VIEW_TYPE_MULTI_AI, (leaf) => new MultiAISidebarView(leaf, this));
    this.updateUndo = () => {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)) {
        if (leaf.view.undoBtnEl) leaf.view.undoBtnEl.classList.toggle("is-hidden", !this.recentEdits?.length);
      }
    };
    this.addCommand({
      id: "undo-astral-change", name: tr("Undo last Astronote change", "撤销上次 Astronote 修改"),
      callback: () => undoAstralEdit(this).catch(error => new Notice(error.message))
    });
    this.addCommand({
      id: "session-library", name: tr("Session library", "会话库"),
      callback: async () => {
        const view = await this.activateView();
        if (view) new SessionLibraryModal(view).open(view.libraryBtnEl);
      }
    });
    this.addCommand({
      id: "save-research-note", name: tr("Save research note", "整理为研究笔记"),
      callback: async () => {
        const view = await this.activateView();
        if (view) new ResearchNoteModal(this, view.getCurrentConversation()).open(view.researchBtnEl);
      }
    });


    this.registerConversationCommands();
    this.addRibbonIcon(ASTRAL_ICON, tr("Open Astronote", "打开 Astronote"), () => {
      this.activateView();
    });

    this.addCommand({
      id: "open-multi-ai-sidebar",
      name: tr("Open Astronote sidebar", "打开 Astronote 指挥台"),
      callback: () => this.activateView()
    });

    this.addCommand({
      id: "quote-selection-to-ai",
      name: tr("Quote selection in Astronote", "引用选中内容到 Astronote"),
      callback: async () => {
        const ctx = this.captureCurrentSelectionContext();
        if (!ctx || !ctx.text) {
          new Notice(tr("Select text in a note or an Astronote conversation first", "请先在主栏或 Astronote 对话中选中一段文本"));
          return;
        }
        this.showInlineAskBox(ctx);
      }
    });

    this.addCommand({
      id: "box-select-region-to-ai",
      name: tr("Capture a region and ask AI", "框选区域截图并询问 AI"),
      callback: () => this.startRegionBoxSelect()
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const selected = editor && editor.getSelection ? editor.getSelection().trim() : "";
        if (!selected) return;
        const activeFile = this.app.workspace.getActiveFile();
        const sourcePath = activeFile ? activeFile.path : "";
        const source = sourceFromView({ file: activeFile, editor }, selected);
        menu.addItem((item) =>
          item
            .setTitle(tr("Ask AI about selection", "向 AI 询问选中内容"))
            .setIcon("sparkles")
            .onClick(async () => {
              const ctx = this.captureCurrentSelectionContext() || {
                text: selected,
                source,
                sourcePath,
                rect: { left: 260, top: 180, right: 420, bottom: 210 }
              };
              this.showInlineAskBox(ctx);
            })
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("Quote in sidebar", "引用到 AI 侧栏"))
            .setIcon("quote")
            .onClick(async () => {
              const view = await this.activateView();
              if (view) view.addQuoteAttachment({ text: selected, sourcePath, source });
            })
        );
      })
    );

    this.setupSelectionToolbar();
    this.setupTranslatorOverlapGuard();

    this.addSettingTab(new MultiAISettingTab(this.app, this));
  }

  onunload() {
    this._unloading = true;
    this._sidebarReady = null;
    this._releaseStartup?.();
    this._releaseStartup = null;
    for(const view of this.recoveryViews || [])flushAll(view);
    this.journal?.flush();
    closeWindows(this.app);
    stopAllMotion();
    this._sidebarOpening = null;
    this.hideSelectionUi({ immediate: true });
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    if (this.translatorBodyObserver) {
      try {
        this.translatorBodyObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.translatorBodyObserver = null;
    }
    if (this.translatorPopupObserver) {
      try {
        this.translatorPopupObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.translatorPopupObserver = null;
    }
    if (this.editingToolbarObserver) {
      try {
        this.editingToolbarObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.editingToolbarObserver = null;
    }
    if (this.toolbarHostObserver) {
      try {
        this.toolbarHostObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.toolbarHostObserver = null;
    }
    if (this.boxOverlayCleanup) {
      try {
        this.boxOverlayCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.boxOverlayCleanup = null;
    } else if (this.boxOverlayEl) {
      this.boxOverlayEl.remove();
      this.boxOverlayEl = null;
    }
    this.recentEdits = [];
  }

  previewInsertion(content) {
    const workspace = this.app.workspace;
    const target = workspace.getActiveViewOfType(MarkdownView) ||
      workspace.getMostRecentLeaf?.(workspace.rootSplit)?.view;
    if (!target?.editor || target.file?.extension !== "md") {
      new Notice(tr("Open a Markdown note first", "请先打开一篇 Markdown 笔记"));
      return;
    }
    new InsertReviewModal(this, target, content).open();
  }

  registerConversationCommands() {
    const openComposer = async (create) => {
      const view = await this.activateView();
      if (!view) return;
      view.closePopover();
      if (create) await view.createNewConversation();
      view.inputEl?.focus();
    };
    this.addCommand({
      id: "new-chat", name: tr("New chat", "新建对话"),
      callback: () => openComposer(true)
    });
    this.addCommand({
      id: "focus-composer", name: tr("Focus chat input", "聚焦对话输入框"),
      callback: () => openComposer(false)
    });
    this.addCommand({
      id: "jump-to-latest", name: tr("Jump to latest message", "回到最新消息"),
      callback: async () => {
        const view = await this.activateView();
        view?.messageScroll?.latest();
      }
    });
    this.addCommand({
      id: "preview-latest-reply", name: tr("Preview inserting the latest reply", "预览插入最新回复"),
      callback: () => {
        // Keep the Markdown target and selection intact. Do not activate a leaf.
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0]?.view;
        const vendor = this.settings.activeVendor;
        const active = this.settings.activeConversationByVendor[vendor];
        const saved = this.settings.conversationsByVendor[vendor] || [];
        const conv = view instanceof MultiAISidebarView
          ? view.getCurrentConversation() : saved.find(c => c.id === active) || saved[0];
        const msg = conv?.messages?.at(-1);
        const text = msg?.role === "assistant" ? String(msg.content || "") : "";
        const clean = parseQuestionBlocksFromText(text).cleanText;
        if (!clean.trim() || RUN_FAILED.test(text.trim()) || AGY_ERROR.test(text.trim()) ||
            (view instanceof MultiAISidebarView && view.isConvBusy(conv.id))) {
          new Notice(tr("No completed reply to preview", "暂无已完成的回复可预览"));
          return;
        }
        this.previewInsertion(clean);
      }
    });
    this.addCommand({
      id: "stop-current-generation", name: tr("Stop current generation", "停止当前生成"),
      callback: () => {
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0]?.view;
        if (!(view instanceof MultiAISidebarView) || !view.isConvBusy(view.getCurrentConversation().id)) {
          new Notice(tr("No generation in this chat", "当前对话没有正在生成的回复"));
          return;
        }
        view.abortCurrentRun();
      }
    });
  }

  async ensureSidebarLeaf(active) {
    if (this._unloading) return null;
    if (this._sidebarOpening) return this._sidebarOpening;
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0];
    if (existing) return existing;
    // Coalesce startup, hotkey and ribbon requests without retaining a leaf.
    const opening = Promise.resolve().then(async () => {
      if (this._unloading || this._sidebarOpening !== opening) return null;
      const restored = workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0];
      if (restored) return restored;
      const leaf = workspace.getRightLeaf(false);
      if (!leaf) return null;
      await leaf.setViewState({ type: VIEW_TYPE_MULTI_AI, active });
      return leaf;
    });
    this._sidebarOpening = opening;
    try { return await opening; }
    finally { if (this._sidebarOpening === opening) this._sidebarOpening = null; }
  }

  async activateView() {
    const ready = this._sidebarReady;
    await ready;
    if (this._unloading || ready !== this._sidebarReady) return null;
    const leaf = await this.ensureSidebarLeaf(true);
    if (!leaf || this._unloading || ready !== this._sidebarReady) return null;
    await this.app.workspace.revealLeaf(leaf);
    return !this._unloading && ready === this._sidebarReady && leaf.view instanceof MultiAISidebarView ? leaf.view : null;
  }

  loadSettings(...args) { return loadSettings(this, ...args); }
  saveSettings(...args) { return saveSettings(this, ...args); }
}

installViewMethods(MultiAISidebarPlugin, [
  selectionLayoutMethods,
  selectionTranslationMethods,
  selectionToolbarMethods,
  selectionRegionMethods,
]);

module.exports = { MultiAISidebarPlugin };
