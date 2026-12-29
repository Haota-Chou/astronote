"use strict";

const { tr } = require("../i18n/index.js");
const { PERMISSION_MODES } = require("./models/vendors.js");

function usesCli(vendorId, cfg) {
  return vendorId === "codex" || (["antigravity", "kimi", "claude"].includes(vendorId) && cfg.mode === "cli");
}

function permissionForUi(mode, vendorId, cfg) {
  if (!usesCli(vendorId, cfg)) return mode;
  if (mode.value === "workspace-ask") {
    return { ...mode, desc: tr("Use native read-only or plan mode. Review writes made through Astronote.", "CLI 使用原生只读或计划模式。经 Astronote 写入时单独确认") };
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
