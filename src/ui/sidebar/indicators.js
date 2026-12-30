"use strict";

const { PERMISSION_MODES, getVendorMeta } = require("../../core/models/vendors.js");
const { createVendorLogoEl } = require("../shared/logos.js");
const { conversationTitle, tr } = require("../../i18n/index.js");
const { attachOrbitEdgeEffect, isGeminiCrimsonActive } = require("../shared/orbit.js");
const path = require("path");
const { permissionForUi } = require("../../core/permissions.js");
const { setIcon } = require("obsidian");
const { buildTurnTelemetry, estimateTokensFromText, formatCompactCount, formatTokenSpeed } = require("../../core/telemetry.js");
const { resolveModelContextWindow } = require("../../core/models/profiles.js");

const { sessionInfo } = require("../shared/session-info.js");
const { retireIfChanged } = require("../../infrastructure/cli/session.js");
const { decisionLabel } = require("./tasks.js");

const sidebarIndicatorsMethods = {
  updateControlsDisplay() {
    const vendorId = this.plugin.settings.activeVendor;
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    const conv = this.getCurrentConversation();

    retireIfChanged(this,conv);
    const profile = this.getActiveModelProfile(vendorId);
    if (this.rootEl) {
      this.rootEl.setAttribute("data-vendor", vendorId);
    }

    if (this.vendorLogoEl) {
      while (this.vendorLogoEl.firstChild) this.vendorLogoEl.removeChild(this.vendorLogoEl.firstChild);
      this.vendorLogoEl.appendChild(createVendorLogoEl(vendorId, 15));
    }
    if (this.vendorTextEl) {
      this.vendorTextEl.setText(vendorMeta.shortLabel || vendorMeta.label);
      this.vendorBtnEl.title = tr("Switch provider", "切换 AI 厂商") + " · " + vendorMeta.label;
    }
    if (this.vendorDotEl) {
      const isCliMode = vendorMeta.modeType === "cli" || (vendorMeta.modeType === "hybrid" && cfg.mode === "cli");
      this.vendorDotEl.classList.toggle("is-api", !isCliMode);
      this.vendorDotEl.title = isCliMode ? tr("Local CLI", "本机 CLI 模式") : tr("Cloud API", "云端 API 模式");
    }

    if (this.threadTextEl) {
      this.threadTextEl.setText(conversationTitle(conv));
      this.threadBtnEl.title = conversationTitle(conv);
    }

    if (this.fastBoltEl) {
      this.fastBoltEl.style.display = profile.supportsFastMode && profile.fastMode ? "inline-flex" : "none";
    }
    if (this.modelNameEl) {
      this.modelNameEl.setText(profile.modelLabel || tr("Default model", "默认模型"));
    }
    const isPeakEffort =
      profile.reasoningMode === "slider" &&
      Array.isArray(profile.levels) &&
      profile.levels.length >= 2 &&
      profile.effectiveEffort === profile.levels[profile.levels.length - 1];

    const pillSpeed =
      profile.reasoningMode === "slider"
        ? profile.effectiveEffort
        : profile.reasoningMode === "toggle"
          ? profile.thinkingEnabled
            ? "high"
            : "muted"
          : profile.reasoningMode === "fixed-on"
            ? "high"
            : "medium";
    const gemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);

    this.composerCardEl?.classList.toggle("is-model-only", !profile.stateText && !(profile.supportsFastMode && profile.fastMode));
    if (this.modelStateEl) {
      this.modelStateEl.setAttribute("data-vendor", vendorId);
      if (gemCrimson) {
        this.modelStateEl.setAttribute("data-gemini-crimson", "true");
      } else {
        this.modelStateEl.removeAttribute("data-gemini-crimson");
      }
      if (profile.stateText) {
        this.modelStateEl.removeClass("is-hidden");
        this.modelStateEl.setText(profile.stateText);
        this.modelStateEl.setAttribute("data-tone", profile.stateTone || "medium");
        this.modelStateEl.setAttribute("data-warp", isPeakEffort ? "peak" : "none");
      } else {
        this.modelStateEl.addClass("is-hidden");
        this.modelStateEl.removeAttribute("data-warp");
      }
    }
    if (this.modelPillBtnEl) {
      attachOrbitEdgeEffect(this.modelPillBtnEl, isPeakEffort ? "warp" : profile.stateTone || "default", "pill", {
        vendorId,
        speed: pillSpeed,
        geminiCrimson: gemCrimson
      });
    }

    const activeWs = this.getActiveWorkspacePath();
    if (this.wsTextEl) {
      this.wsTextEl.setText(path.basename(activeWs) || activeWs);
    }
    if (this.wsBtnEl) {
      this.wsBtnEl.setAttr("title", tr("Workspace: {0}", "工作空间：{0}", activeWs));
    }
    if (this.wsDotEl) {
      this.wsDotEl.classList.toggle("is-external", !this.isUsingVaultWorkspace());
    }

    const permVal = this.plugin.settings.permissionMode || "read-only";
    const permMeta = permissionForUi(PERMISSION_MODES.find((p) => p.value === permVal) || PERMISSION_MODES[1],
      vendorId, this.plugin.settings.vendors[vendorId] || {});
    if (this.permIconEl) {
      this.permIconEl.empty();
      setIcon(this.permIconEl, permMeta.icon || "shield-check");
    }
    if (this.permTextEl) {
      this.permTextEl.setText(permMeta.shortLabel || permMeta.label);
    }
    if (this.permBtnEl) {
      this.permBtnEl.classList.toggle("is-danger", permMeta.value === "full-access");
    }

    this.syncBusyUiForCurrentConv();
    this.renderContextRow();
    this.renderQueueTray();
    this.autoResizeTextarea();
    this.updateTelemetryDisplay();
    this.syncHeaderSyncIndicators();
  },

  syncHeaderSyncIndicators() {
    this.refreshTaskTray?.();
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const curBusy = conv ? this.isConvBusy(conv.id) : false;
    const run = curBusy && this.getRunForConv?.(conv.id);
    const task = run?.task;
    const waiting = this._decisionLabel = decisionLabel(run, this._actionPending);
    this.rootEl?.classList.toggle("mais-awaiting", !!waiting);
    const totalRunning = this.getRunningConvCount();
    const diskTarget = this.resolveConversationDiskTarget(vendorId, conv);
    const hasSyncTarget = Boolean(diskTarget && conv && conv.sessionId);
    const isExtWriting = Boolean(this.externalLiveState && this.externalLiveState.active && !curBusy);
    this.rootEl?.classList.toggle("mais-producing", !waiting && !task?.gate && (curBusy || isExtWriting));
    const activeQueueCount = conv ? this.getQueueForConv(conv.id).length : 0;
    if (curBusy && this.inputEl && task) {
      const placeholder = task.gate
        ? tr("Paused · Enter to queue…", "任务暂停中，按 Enter 加入队列…")
        : tr("Running · Enter to queue, Ctrl+Enter to interrupt…", "任务执行中：Enter 加入队列 · Ctrl+Enter 立即插入执行…");
      if (this.inputEl.placeholder !== placeholder) this.inputEl.setAttr("placeholder", placeholder);
    }

    if (this.syncPillEl) {
      this.syncPillEl.classList.toggle("is-hidden", !hasSyncTarget);
      this.syncPillEl.classList.toggle("is-writing", isExtWriting);
      if (hasSyncTarget) {
        this.syncPillEl.setAttr(
          "title",
          isExtWriting
            ? tr("The agent is updating local session {0}. Click to refresh.", "Agent 正在本机写入会话 ({0})，点击立即刷新", conv.sessionId.slice(0, 8))
            : tr("Syncing local session {0}. Click to refresh.", "已关联本机会话 {0}，自动实时同步中（点击立即刷新）", conv.sessionId.slice(0, 8))
        );
      }
    }

    if (this.teleSyncChipEl) {
      // The actionable task row already names the decision. Keep queue
      // depth visible without announcing the same state in two places.
      const inTray = !!(waiting && task && this.taskTrayEl);
      this.teleSyncChipEl.classList.toggle("is-hidden", inTray ? !activeQueueCount : !hasSyncTarget && !curBusy && totalRunning === 0);
      this.teleSyncChipEl.classList.toggle("is-waiting", !!waiting);
      this.teleSyncChipEl.classList.toggle("is-writing", !waiting && !task?.paused && (curBusy || isExtWriting || totalRunning > 0));
      if (this.teleSyncTextEl) {
        if (curBusy && activeQueueCount) this.teleSyncChipEl.setAttribute("data-queued", String(activeQueueCount));
        else this.teleSyncChipEl.removeAttribute("data-queued");
        if (waiting) {
          this.teleSyncTextEl.setText(inTray ? tr("Queued: {0}", "队列 {0}", activeQueueCount) : waiting);
        } else if (task?.gate) {
          this.teleSyncTextEl.setText(task.paused ? tr("Paused", "已暂停") : tr("Pausing…", "等待暂停…"));
        } else if (curBusy) {
          this.teleSyncTextEl.setText(activeQueueCount > 0 ? tr("Generating · Queued: {0}", "生成中 · 队列 {0}", activeQueueCount) : tr("Generating", "生成中"));
        } else if (totalRunning > 0) {
          this.teleSyncTextEl.setText(tr("Background: {0}", "后台并行 {0}", totalRunning));
        } else if (isExtWriting) {
          this.teleSyncTextEl.setText(tr("Syncing", "实时同步中"));
        } else if (hasSyncTarget) {
          this.teleSyncTextEl.setText(tr("Synced", "已同步"));
        } else {
          this.teleSyncTextEl.setText(tr("Idle", "待命"));
        }
        const status = waiting ? waiting + (activeQueueCount ? " · " + tr("Queued: {0}", "队列 {0}", activeQueueCount) : "")
          : this.teleSyncTextEl.textContent;
        this.teleSyncChipEl.setAttribute("aria-label", status);
        this.teleSyncChipEl.title = hasSyncTarget && !curBusy
          ? status + " · " + tr("Local session sync. Click to refresh.", "会话实时同步状态（点击立即刷新）")
          : status;
      }
    }
  },

  updateTelemetryDisplay(liveOverride = null) {
    if (!this.teleBarEl) return;
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const profile = this.getActiveModelProfile(vendorId);
    // Approval dialogs can settle independently of text streaming. Reuse
    // the meter tick without polling session files on every frame.
    if (liveOverride && conv && this._decisionLabel !== undefined &&
        this._decisionLabel !== decisionLabel(this.getRunForConv?.(conv.id), this._actionPending)) {
      this.syncHeaderSyncIndicators();
    }

    let tele = liveOverride || (conv && conv.telemetry) || null;
    if (!tele) {
      let msgEst = 0;
      for (const m of (conv && conv.messages) || []) {
        msgEst += estimateTokensFromText(m && m.content ? m.content : "");
      }
      const draftEst = estimateTokensFromText(this.inputEl ? this.inputEl.value : "");
      tele = buildTurnTelemetry({
        vendorId,
        modelId: profile.modelId,
        codexCatalog: this.codexModels,
        inputTokens: msgEst + draftEst,
        cacheReadTokens: 0,
        cacheIncludedInInput: false,
        outputTokens: 0,
        estimated: true
      });
    }

    const ctxUsed = Number(tele.ctxUsed || 0);
    const ctxMax = Number(tele.ctxMax || resolveModelContextWindow(vendorId, profile.modelId, this.codexModels, 0));
    const ctxPct = Number.isFinite(Number(tele.ctxPct))
      ? Number(tele.ctxPct)
      : ctxMax > 0
      ? Math.min(100, Math.max(0, (ctxUsed / ctxMax) * 100))
      : 0;
    const level = ctxPct >= 85 ? "hot" : ctxPct >= 60 ? "warn" : "ok";

    if (this.teleCtxGroupEl) {
      this.teleCtxGroupEl.setAttribute("data-level", level);
      const estMark = tele.estimated ? tr(" (estimated)", "（估算）") : "";
      const tipLines = [
        sessionInfo(tele),
        tr("Context{0}: {1} / {2} ({3}%)", "上下文占用{0}: {1} / {2} ({3}%)", estMark, ctxUsed.toLocaleString(), ctxMax.toLocaleString(), ctxPct.toFixed(1)),
        tele.cacheReadTokens > 0 ? tr("Cache hits: {0} tokens", "缓存命中: {0} tokens", tele.cacheReadTokens.toLocaleString()) : "",
        tr("Input: {0} · Output: {1}", "输入吞吐: {0} · 输出速度: {1}", formatTokenSpeed(tele.inTokPerSec), formatTokenSpeed(tele.outTokPerSec)),
        tele.durationSec > 0 ? tr("Last run: {0}s", "最近耗时: {0}s", Number(tele.durationSec).toFixed(1)) : ""
      ].filter(Boolean);
      this.teleCtxGroupEl.setAttr("title", tipLines.join("\n"));
    }

    if (this.teleRingArcEl) {
      const circumference = 36.442;
      const clamped = Math.max(0, Math.min(100, ctxPct));
      const visualPct = ctxUsed > 0 && clamped < 2 ? 2 : clamped;
      const offset = circumference * (1 - visualPct / 100);
      this.teleRingArcEl.setAttribute("stroke-dashoffset", offset.toFixed(2));
    }

    if (this.teleCtxPctEl) {
      const pctText = ctxPct >= 10 || ctxPct === 0 ? `${Math.round(ctxPct)}%` : `${ctxPct.toFixed(1)}%`;
      this.teleCtxPctEl.setText(pctText);
    }
    if (this.teleCtxDetailEl) {
      const prefix = tele.estimated && ctxUsed > 0 ? "~" : "";
      this.teleCtxDetailEl.setText(prefix + formatCompactCount(ctxUsed));
      this.teleCtxMaxEl?.setText("/" + formatCompactCount(ctxMax));
    }
    this.teleBarEl.classList.toggle("has-speed", tele.inTokPerSec > 0 || tele.outTokPerSec > 0);
    if (this.teleInSpeedEl) {
      const speed = formatTokenSpeed(tele.inTokPerSec);
      this.teleInSpeedEl.setText(speed);
      this.teleInSpeedEl.title = tr("Input processing speed", "输入/预处理吞吐速度") + " · " + speed;
    }
    if (this.teleOutSpeedEl) {
      const speed = formatTokenSpeed(tele.outTokPerSec);
      this.teleOutSpeedEl.setText(speed);
      this.teleOutSpeedEl.title = tr("Output speed", "输出生成速度") + " · " + speed;
    }
  },

  setBusy(busy) {
    this.isBusy = busy;
    this.composerCardEl?.classList.toggle("is-queueing", busy);
    if (this.stopBtnEl) {
      this.stopBtnEl.classList.toggle("is-hidden", !busy);
    }
    if (this.steerBtnEl) {
      this.steerBtnEl.classList.toggle("is-hidden", !busy);
    }
    if (this.sendBtnEl) {
      this.sendBtnEl.empty();
      this.sendBtnEl.classList.remove("is-stop");
      this.sendBtnEl.classList.toggle("is-queue", busy);
      if (busy) {
        this.sendBtnEl.setAttr("title", tr("Add to queue (Enter)", "加入待执行队列（Enter）"));
        this.sendBtnEl.setAttr("aria-label", tr("Add to queue", "加入待执行队列"));
        setIcon(this.sendBtnEl, "list-plus");
        if (!this.sendBtnEl.querySelector("svg")) {
          setIcon(this.sendBtnEl, "plus");
        }
      } else {
        this.sendBtnEl.setAttr("title", tr("Send", "发送"));
        this.sendBtnEl.setAttr("aria-label", tr("Send", "发送"));
        setIcon(this.sendBtnEl, "arrow-up");
      }
      this.autoResizeTextarea();
    }
    if (this.inputEl) {
      this.inputEl.setAttr(
        "placeholder",
        busy
          ? tr("Running · Enter to queue, Ctrl+Enter to interrupt…", "任务执行中：Enter 加入队列 · Ctrl+Enter 立即插入执行…")
          : tr("Ask a question or type @ to quote a note…", "输入问题，@ 引用笔记…")
      );
    }
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
  }
};

module.exports = { sidebarIndicatorsMethods };
