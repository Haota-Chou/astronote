"use strict";

const { tr } = require("../i18n/index.js");
const { protectedFolder } = require("../core/paths.js");
const path = require("path");
const { normalizePath } = require("obsidian");

function resolvePathInsideRoot(rootDir, rawRelPath, configDir) {
  if (!rootDir || typeof rootDir !== "string") {
    return { ok: false, error: tr("No workspace selected", "工作空间目录未配置") };
  }
  if (!rawRelPath || typeof rawRelPath !== "string") {
    return { ok: false, error: tr("Enter a path", "路径不能为空") };
  }
  const cleaned = rawRelPath.replace(/\\/g, "/").trim();
  if (!cleaned) return { ok: false, error: tr("Enter a path", "路径不能为空") };
  if (/[:\0]/.test(cleaned) || cleaned.startsWith("/")) {
    return { ok: false, error: tr("Use a relative path inside the selected workspace", "只允许当前工作空间内的相对路径，禁止绝对路径") };
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === ".." || p === ".")) {
    return { ok: false, error: tr("Path segments \".\" and \"..\" are not allowed", "禁止使用 .. 或 . 越界路径") };
  }
  if (parts.some(name => protectedFolder(name, configDir))) {
    return { ok: false, error: tr("Access to configuration and Git folders is blocked", "禁止访问配置目录和 Git 目录") };
  }

  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(rootAbs, ...parts);
  const relFromRoot = path.relative(rootAbs, targetAbs);
  if (!relFromRoot || relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    return { ok: false, error: tr("The target is outside the selected workspace", "目标路径超出当前工作空间边界") };
  }

  return {
    ok: true,
    relPath: normalizePath(parts.join("/")),
    absPath: targetAbs
  };
}

module.exports = { resolvePathInsideRoot };
