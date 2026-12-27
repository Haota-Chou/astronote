"use strict";

const { tr } = require("../i18n/index.js");
const { PERMISSION_MODES } = require("./models/vendors.js");

function usesCli(vendorId, cfg) {
  return vendorId === "codex" || (["antigravity", "kimi", "claude"].includes(vendorId) && cfg.mode === "cli");
}

function permissionForUi(mode, vendorId, cfg) {
  if (!usesCli(vendorId, cfg)) return mode;
  if (mode.value === "workspace-ask") {
    return { ...mode, shortLabel: tr("Ask per turn", "本轮确认"), label: tr("Confirm before running", "运行前确认"), desc: tr("Approve the whole CLI turn. Individual writes cannot be reviewed.", "每轮启动 CLI 前确认，无法逐文件审批") };
  }
  if (mode.value === "chat-only") {
    return { ...mode, desc: tr("API only. A CLI may still read files.", "仅 API 支持。CLI 无法保证不读文件") };
  }
  if (mode.value === "read-only" && vendorId !== "codex") {
    return { ...mode, shortLabel: tr("Plan mode", "计划模式"), label: tr("Plan mode", "计划模式"), desc: tr("Ask the CLI to use its native plan mode. The CLI enforces the limits.", "使用 CLI 原生计划模式，实际限制由 CLI 执行") };
  }
  if (mode.value === "workspace-write" && vendorId !== "codex") {
    return { ...mode, desc: tr("Use the CLI's editing mode. The CLI controls the scope.", "使用 CLI 的编辑模式，执行范围由 CLI 自身控制") };
  }
  return mode;
}

function restrictPermission(original, current) {
  const rank = (value) => PERMISSION_MODES.findIndex((p) => p.value === value);
  const index = Math.min(rank(original), rank(current));
  return index < 0 ? "chat-only" : PERMISSION_MODES[index].value;
}

module.exports = { permissionForUi, restrictPermission, usesCli };
