"use strict";

const { closeNotePreview } = require("./chat/preview-position.js");

const { studyEnabled } = require("../application/study/mode.js");
const { finishContextPress } = require("./sidebar/context-press.js");
const { flushAll } = require("../application/sessions/recovery.js");
const { actionConfirmMethods } = require("./sidebar/action-confirm.js");
const { checkPageOwner } = require("./sidebar/web-context.js");
const { resetWebAccess } = require("../application/web-link.js");
const { ItemView } = require("obsidian");
const { closeWindows } = require("./modal/window.js");
const { SessionLibraryModal } = require("./modal/sessions.js");
const { retireClient } = require("../infrastructure/cli/session.js");
const { sidebarActions } = require("./sidebar/actions.js");
const { resetTranscript } = require("./chat/position.js");
const { ASTRAL_ICON, VIEW_TYPE_MULTI_AI } = require("../constants.js");
const os = require("os");
const { normalizePathForCompare } = require("../core/paths.js");
const { openThread } = require("../application/sessions/conversations.js");
const { observeFocus } = require("../application/study/focus.js");
const { executeTurnPayload } = require("../application/execution/turn.js");
const { installViewMethods } = require("./shared/compose.js");
const { sidebarAnimationsMethods } = require("./sidebar/animations.js");
const { sidebarShellMethods } = require("./sidebar/shell.js");
const { sidebarComposerMethods } = require("./sidebar/composer.js");
const { menusPopoverMethods } = require("./menus/popover.js");
const { menusThreadsMethods } = require("./menus/threads.js");
const { menusModelsMethods } = require("./menus/models.js");
const { menusWorkspaceMethods } = require("./menus/workspace.js");
const { sidebarIndicatorsMethods } = require("./sidebar/indicators.js");
const { chatExternalMethods } = require("./chat/external.js");
const { chatQuestionsMethods } = require("./chat/questions.js");
const { chatMessagesMethods } = require("./chat/messages.js");
const { releaseDraftNotice } = require("../infrastructure/storage/settings.js");
const { sidebarQueueMethods } = require("./sidebar/queue.js");
const { sidebarTaskMethods } = require("./sidebar/tasks.js");
const { chatLiveMethods, openTurnDisplay } = require("./chat/live.js");
const { reviewApprovalMethods } = require("./review/approval.js");

class MultiAISidebarView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.isBusy = false;
    this.activeAbort = null;
    this.activeChild = null;
    this.codexSessions = [];
    this.agySessions = [];
    this.kimiSessions = [];
    this.claudeSessions = [];
    this.rootEl = null;
    this._sessionCache = new Map();
    this._sessionLoads = new Map();
    this.codexDefaults = {};
    this.codexModels = [];
    this.pendingAttachments = [];
    this.pendingQuestionReject = null;

    this.headerEl = null;
    this.vendorBtnEl = null;
    this.vendorLogoEl = null;
    this.vendorDotEl = null;
    this.vendorTextEl = null;
    this.threadBtnEl = null;
    this.threadTextEl = null;
    this.messagesEl = null;
    this.composerCardEl = null;
    this.dropOverlayEl = null;
    this.contextRowEl = null;
    this.fileInputEl = null;
    this.inputEl = null;
    this.modelPillBtnEl = null;
    this.fastBoltEl = null;
    this.modelNameEl = null;
    this.modelStateEl = null;
    this.cropBtnEl = null;
    this.attachBtnEl = null;
    this.stopBtnEl = null;
    this.steerBtnEl = null;
    this.sendBtnEl = null;
    this.queueTrayEl = null;
    this.messageQueuesByConv = new Map();
    this.queuePausedByConv = new Map();
    this.activeRunsByConv = new Map();
    this.queueDrainTimersByConv = new Map();
    this._runTokenSeq = 0;
    this._activeRunToken = 0;
    this._activeRunConvId = "";
    this._activeLivePanelEl = null;
    this._activeLiveStreamEl = null;
    this._activeLiveController = null;
    this._activeQuestionCardEl = null;
    this._activeLiveQuestionStop = null;
    this._activeLiveStreamTextGetter = null;
    this._userAbortedRun = false;
    this._inputHistoryIndex = -1;
    this._inputHistoryDraft = "";
    this._inputHistoryConvId = "";
    this._inputHistoryBrowsing = false;
    this.wsBtnEl = null;
    this.wsDotEl = null;
    this.wsTextEl = null;
    this.permBtnEl = null;
    this.permIconEl = null;
    this.permTextEl = null;

    this.syncPillEl = null;
    this.syncDotEl = null;
    this.syncLabelEl = null;
    this.teleBarEl = null;
    this.teleCtxGroupEl = null;
    this.teleRingArcEl = null;
    this.teleCtxPctEl = null;
    this.teleCtxDetailEl = null;
    this.teleCtxMaxEl = null;
    this.teleInSpeedEl = null;
    this.teleOutSpeedEl = null;
    this.teleSyncChipEl = null;
    this.teleSyncDotEl = null;
    this.teleSyncTextEl = null;

    this.activePopoverEl = null;
    this.activePopoverAnchor = null;
    this.popoverCleanup = null;
    this._closingPopover = null;
    this._animLifecycleCleanup = null;
    this._isViewVisible = true;
    this._renderSeq = 0;
    this._codexLog = {};

    this._liveSyncTimer = null;
    this._liveWatcher = null;
    this._liveWatchDebounce = null;
    this._liveSyncInFlight = null;
    this._lastSyncSaveAt = 0;
    this._lastDiskMtimeMs = 0;
    this._lastDiskSize = 0;
    this._lastWatchedPath = "";
    this._lastWatchedConvId = "";
    this.externalLiveState = null;
    this._externalLiveRowEl = null;
    this._revealCleanup = null;
  }

  getViewType() {
    return VIEW_TYPE_MULTI_AI;
  }

  getDisplayText() {
    return "Astronote";
  }

  getIcon() {
    return ASTRAL_ICON;
  }

  getVaultBasePath() {
    const adapter = this.app && this.app.vault && this.app.vault.adapter;
    if (adapter && typeof adapter.basePath === "string" && adapter.basePath) {
      return adapter.basePath;
    }
    return os.homedir();
  }

  getActiveWorkspacePath() {
    const configured = (this.plugin.settings.activeWorkspace || "").trim();
    return configured || this.getVaultBasePath();
  }

  isUsingVaultWorkspace() {
    return (
      normalizePathForCompare(this.getActiveWorkspacePath()) ===
      normalizePathForCompare(this.getVaultBasePath())
    );
  }

  async onOpen() {
    this._closed = false;
    this.nativeSessions = true;
    this.buildShell();
    this.setupAnimationLifecycle();
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        checkPageOwner(this);
        if (studyEnabled(this.plugin)) observeFocus(this);
        this._syncStarter?.();
        this.renderContextRow();
      })
    );
    await this.refreshStateAndRender();
  }

  async onClose() {
    flushAll(this,true);
    this._closed = true;
    retireClient(this);
    closeNotePreview(this);
    this._questionDrafts = null;
    finishContextPress(this);
    if (this.rootEl) closeWindows(this.app, this.rootEl);
    this._syncStarter = null;
    this._actionPending?.();
    resetWebAccess(this);
    this._webRead?.abort();
    this._webRead = null;
    this._webChoice = null;
    this._renderSeq++;
    this._markdownOwner = null;
    this._codexLog = {};
    this._composerDrafts = null;
    this._composerOwner = null;
    resetTranscript(this);
    this._starterDraft = null;
    this.pendingAttachments = [];
    if (this.inputEl) this.inputEl.value = "";
    this.resetInputHistoryNav();
    this.cancelProgressiveReveal();
    this.stopLiveSessionSync();
    this.closePopover({ immediate: true });
    if (this._animLifecycleCleanup) {
      try {
        this._animLifecycleCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._animLifecycleCleanup = null;
    }
    if (this.queueDrainTimersByConv) {
      for (const timer of Array.from(this.queueDrainTimersByConv.values())) {
        window.clearTimeout(timer);
      }
      this.queueDrainTimersByConv.clear();
    }
    this.abortCurrentRun({ fromClose: true });
    if (this.plugin._saveTail) await this.plugin._saveTail;
    for (const queue of this.messageQueuesByConv.values()) {
      for (const item of queue) releaseDraftNotice(this.plugin, item.draftToken);
    }
    this.contentEl.empty();
  }

  openThread(value) { return openThread(this, value, SessionLibraryModal.resumeSession); }
  executeTurnPayload(payload) { return executeTurnPayload(this, payload, openTurnDisplay); }
}

installViewMethods(MultiAISidebarView, [
  sidebarAnimationsMethods,
  sidebarShellMethods,
  sidebarComposerMethods,
  actionConfirmMethods,
  menusPopoverMethods,
  menusThreadsMethods,
  menusModelsMethods,
  menusWorkspaceMethods,
  sidebarIndicatorsMethods,
  chatExternalMethods,
  chatQuestionsMethods,
  chatMessagesMethods,
  sidebarQueueMethods,
  sidebarTaskMethods,
  chatLiveMethods,
  reviewApprovalMethods,
], sidebarActions);

module.exports = { MultiAISidebarView };
