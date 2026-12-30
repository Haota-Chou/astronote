"use strict";

const { tr } = require("../../i18n/index.js");
const { setIcon } = require("obsidian");
const { getVendorMeta } = require("../../core/models/vendors.js");
const path = require("path");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { branchBanner } = require("../study/message.js");
const { ASTRAL_ICON } = require("../../constants.js");
const { foregroundWebView } = require("../../infrastructure/web-viewer.js");

function renderRecovery(container, conv) {
  const recovery = container.createEl("details", { cls: "mais-trace" });
  recovery.createEl("summary", { text: tr("Delivery unconfirmed. Copy the text before closing.", "发送状态未确认，关闭前请复制原文。") });
  for (const held of conv._unconfirmed) {
    recovery.createEl("pre", { text: held.content || "" });
    for (const item of held.attachments || []) {
      if (item?.kind === "quote") recovery.createEl("pre", { text: item.text || "" });
    }
  }
}

function renderStarters(view, container, conv, vendorId) {
  const vendorMeta = getVendorMeta(vendorId);
  const cfg = view.plugin.settings.vendors[vendorId] || {};
  const empty = container.createDiv({ cls: "mais-empty" });
  const mark = empty.createDiv({ cls: "mais-empty-mark" });
  setIcon(mark, ASTRAL_ICON);

  empty.createDiv({ cls: "mais-empty-title", text: tr("What would you like to work on?", "今天想处理什么？") });
  const wsName = path.basename(view.getActiveWorkspacePath()) || view.getActiveWorkspacePath();
  const subParts = [`${vendorMeta.shortLabel || vendorMeta.label}`, wsName];
  if (conv.sessionId) subParts.push(`Session ${conv.sessionId.slice(0, 8)}`);
  empty.createDiv({ cls: "mais-empty-sub", text: subParts.join(" · ") });

  branchBanner(view,empty);
  const needsApiKey =
    !vendorMeta.noKeyRequired &&
    (vendorMeta.modeType === "api" || (vendorMeta.modeType === "hybrid" && cfg.mode !== "cli")) &&
    !getVendorKey(view.app, cfg);
  if (needsApiKey) {
    const hintEl = empty.createDiv({ cls: "mais-empty-hint" });
    hintEl.createSpan({ text: tr("This provider needs an API key.", "尚未配置当前厂家 API Key。") });
    const cfgBtn = hintEl.createEl("button", {
      cls: "mais-inline-link",
      attr: { type: "button" },
      text: tr("Open settings", "打开设置")
    });
    cfgBtn.addEventListener("click", () => {
      if (view.app.setting) {
        view.app.setting.open();
        view.app.setting.openTabById(view.plugin.manifest.id);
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
      const next = index === 0 && !!foregroundWebView(view);
      if (web === next) return;
      web = next;
      setIcon(mark, web ? "globe" : icon);
      label.setText(web ? tr("Summarize this page", "总结当前网页要点") : prompt);
    };
    sync();
    if (!index) view._syncStarter = sync;
    setIcon(chip.createSpan({ cls: "mais-starter-tail", attr: { "aria-hidden": "true" } }), "arrow-up-left");
    chip.addEventListener("click", () => view.stageStarter(label.textContent, !web && needsNote));
  }
}

module.exports = { renderRecovery, renderStarters };
