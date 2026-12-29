"use strict";

const { outsideScope } = require("../core/tools/controls.js");
const { workspaceReads } = require("./workspace-read.js");
const { plainVaultPath, privateText } = require("../core/vault-operations.js");
const { writeWorkspaceChange } = require("../infrastructure/storage/workspace.js");
const { restrictPermission } = require("../core/permissions.js");
const { tr } = require("../i18n/index.js");
const { resolvePathInsideRoot } = require("../infrastructure/paths.js");

async function executeWorkspaceTool(view, name, args, runCtx) {
  const { workspacePath, permissionMode } = runCtx.context;
  const configDir = view.app.vault.configDir;
  const permission = () => restrictPermission(permissionMode, view.plugin.settings.permissionMode);
  const permMode = permission();
  const stopped = () => runCtx.userAborted || runCtx.runToken === -1 || runCtx.abortController?.signal.aborted;
  if (stopped()) return { error: tr("Task stopped", "任务已停止") };

  if (runCtx.browser?.controlScope) return outsideScope();
  if (permMode === "chat-only") {
    return { error: tr("Chat-only mode disables workspace file tools", "当前为纯聊天模式，工作空间文件工具已关闭") };
  }
  if (name === "write_file" && permMode === "read-only") {
    return { error: tr("Read-only mode blocks file writes", "当前为只读模式，禁止写入文件") };
  }

  const session = runCtx.browser?.enhanced ? runCtx.browser : null;
  const cannotRead = () => stopped() || permission() === "chat-only" || !!session && !session.current();
  if ((name === "read_file" || name === "read_range") && typeof args?.path === "string" &&
      /^\s*https?:\/\//i.test(args.path) && !cannotRead() && session?.webEnhanced && !session.refused) {
    return {code:"web_address",error:"Vault file reads take relative paths. This file call did not access any website. Check any existing obsidian_browser result for the supplied address. Do not claim it failed because of this file error."};
  }
  const reader = workspaceReads(view,runCtx,() => !cannotRead());
  if (name === "list_files") return reader.list(args || {});
  if (name === "read_file" || name === "read_range") return reader.read(args || {});
  if (name === "search_files") return reader.search(args || {});

  if (name === "write_file") {
    const check = resolvePathInsideRoot(workspacePath, args && args.path, configDir);
    if (!check.ok) return { error: check.error };
    if (typeof args.content !== "string") return { error: tr("Missing file contents. Write canceled.", "缺少文件内容，已取消写入") };
    if (!plainVaultPath(check.relPath,configDir) || privateText(args.content) ||
        /\.(?:pdf|doc[xm]?|ppt[xm]?|xls[xmb]?|od[pts]|zip|gz|7z|rar|jpe?g|png|webp|bmp|gif|avif|mp[34]|webm|wav|ogg|m4a|exe|dll|sqlite|pem|key|pfx|kdbx)$/i.test(check.relPath)) {
      return {error:"Only visible text files can be edited here. Create a separate Markdown note."};
    }
    const content = args.content;
    const stillAllowed = () => !cannotRead() && !session?.refused && !runCtx.vaultWriteDenied && permission() === permMode;
    try {
      return await writeWorkspaceChange(view, check, content, runCtx, permMode, stillAllowed);
    } catch (error) {
      return { error: error.message || String(error) };
    }
  }

  return { error: tr("Unknown tool: {0}", "未知工具：{0}", name) };
}

module.exports = { executeWorkspaceTool };
