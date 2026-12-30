"use strict";

const { savePreferences } = require("../../infrastructure/storage/settings.js");
const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { attachOrbitEdgeEffect, isGeminiCrimsonActive } = require("../shared/orbit.js");
const { getVendorMeta } = require("../../core/models/vendors.js");

function renderModelList(view, { stage, profile, vendorId, outerPop, render }, showBackHeader) {
  const cfg = view.plugin.settings.vendors[vendorId];
  const vendorMeta = getVendorMeta(vendorId);
  function addToggle(field, icon, name, description) {
    const enabled = profile[field];
    const row = view.createPopElement(stage, "div", "mais-toggle-row");
    const left = view.createPopElement(row, "div", "mais-toggle-label-wrap");
    setIcon(view.createPopElement(left, "span", "mais-pop-item-icon"), icon);
    const text = view.createPopElement(left, "div", "mais-pop-item-main");
    view.createPopElement(text, "span", "mais-pop-item-title", name);
    view.createPopElement(text, "span", "mais-pop-item-sub", description);
    const toggle = view.createPopElement(row, "button", "mais-switch-pill" + (enabled ? " is-on" : ""));
    toggle.type = "button";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", name);
    toggle.setAttribute("aria-checked", String(enabled));
    view.createPopElement(toggle, "span", "mais-switch-knob");
    toggle.addEventListener("click", async () => {
      await savePreferences(view.plugin, cfg, { [field]: !enabled });
      view.updateControlsDisplay();
      render();
    });
  }

  const listSpeed =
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
  attachOrbitEdgeEffect(outerPop, profile.stateTone || "default", "card", {
    vendorId,
    speed: listSpeed,
    geminiCrimson: gemCrimson
  });

  if (showBackHeader) {
    const toolbar = view.createPopElement(stage, "div", "mais-pop-toolbar");
    const backBtn = view.createPopElement(toolbar, "button", "mais-pop-tool-btn");
    backBtn.type = "button";
    const backIcon = view.createPopElement(backBtn, "span");
    setIcon(backIcon, "chevron-left");
    view.createPopElement(backBtn, "span", "", tr("Back to slider", "返回滑块"));
    backBtn.addEventListener("click", () => {
      render("slider");
    });
    view.createPopElement(toolbar, "span", "mais-pop-badge", vendorMeta.shortLabel || vendorId);
  } else if (profile.reasoningMode === "toggle" || profile.supportsFastMode) {
    if (profile.reasoningMode === "toggle") {
      addToggle("thinkingEnabled", "brain", tr("Deep reasoning", "深度思考"),
        profile.thinkingEnabled ? tr("Reasoning enabled", "已开启推理链路") : tr("Standard response", "标准快速响应"));
    }
    if (profile.supportsFastMode) {
      addToggle("fastMode", "zap", tr("Fast mode", "快速模式"), profile.fastDesc || tr("Faster output", "极速输出"));
    }
    view.createPopElement(stage, "div", "mais-pop-divider");
  }

  const list = view.createPopElement(stage, "div", "mais-pop-list");
  for (const m of profile.catalog) {
    let badge = m.isCustom ? tr("Custom", "自定义") : m.isSynced ? tr("Synced", "同步") : "";
    if (!badge) {
      if (m.reasoningMode === "slider") badge = tr("Levels", "分级");
      else if (m.reasoningMode === "fixed-on") badge = tr("Reasoning", "推理");
      else if (m.reasoningMode === "toggle") badge = tr("Toggle", "开关");
    }
    view.createPopItem(list, {
      title: m.label,
      sub: m.desc || "",
      badge,
      active: profile.modelId === m.value,
      onClick: async () => {
        const choice = { model: m.value };
        if (m.reasoningMode === "slider" && Array.isArray(m.levels) && m.levels.length &&
            cfg.reasoningEffort && !m.levels.includes(cfg.reasoningEffort)) {
          choice.reasoningEffort = "";
        }
        await savePreferences(view.plugin, cfg, choice);
        view.updateControlsDisplay();
        const nextProfile = view.getActiveModelProfile(vendorId);
        if (showBackHeader && nextProfile.reasoningMode === "slider") {
          render("slider");
        } else {
          view.closePopover();
        }
      }
    });
  }

  view.createPopElement(list, "div", "mais-pop-divider");
  if (vendorId !== "codex") {
    view.createPopItem(list, {
      title: vendorId === "ollama" ? tr("Sync local Ollama models", "同步本机 Ollama 模型") : tr("Sync account models", "同步账号模型列表"),
      icon: "refresh-cw",
      onClick: async () => {
        const ok = await view.syncVendorModelsFromApi(vendorId);
        if (ok) {
          view.updateControlsDisplay();
          render();
        }
      }
    });
  }
  view.createPopItem(list, {
    title: tr("Custom model ID…", "自定义模型 ID…"),
    icon: "plus",
    onClick: () => {
      view.closePopover();
      view.openCustomModelModal(vendorId);
    }
  });
}

module.exports = { renderModelList };
