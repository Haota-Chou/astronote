"use strict";

const { linkedPath } = require("../core/vault-links.js");
const { documentKind } = require("../core/document.js");
const { restrictPermission } = require("../core/permissions.js");
const { tr } = require("../i18n/index.js");
const { resolvePathInsideRoot } = require("../infrastructure/paths.js");
const { markdownInFolder, protectedFolder } = require("../core/paths.js");
const fs = require("fs");
const { verifyDiskTarget, writeWorkspaceChange } = require("../infrastructure/storage/workspace.js");
const { recordSource } = require("../core/sources.js");
const path = require("path");

async function executeWorkspaceTool(view, name, args, runCtx) {
  const { workspacePath, useObsidianVault, permissionMode } = runCtx.context;
  const configDir = view.app.vault.configDir;
  const permission = () => restrictPermission(permissionMode, view.plugin.settings.permissionMode);
  const permMode = permission();
  const stopped = () => runCtx.userAborted || runCtx.runToken === -1 || runCtx.abortController?.signal.aborted;
  if (stopped()) return { error: tr("Task stopped", "任务已停止") };

  if (permMode === "chat-only") {
    return { error: tr("Chat-only mode disables workspace file tools", "当前为纯聊天模式，工作空间文件工具已关闭") };
  }
  if (name === "write_file" && permMode === "read-only") {
    return { error: tr("Read-only mode blocks file writes", "当前为只读模式，禁止写入文件") };
  }

  const session = runCtx.browser?.enhanced ? runCtx.browser : null;
  const cannotRead = () => stopped() || permission() === "chat-only" || !!session && !session.current();
  // The existing file tools are also available to the same turn. Apply
  // the native vault boundary even when a provider uses those tools.
  const checkVault = async (check, root) => {
    if (!check.ok || check.relPath.split("/").some(part => part.startsWith("."))) return false;
    try { await verifyDiskTarget(workspacePath,check,root); }
    catch (_) { return false; }
    return !cannotRead();
  };
  const denied = () => ({ error: tr("Permissions changed. Run canceled.", "权限已更改，已取消运行。") });

  if (name === "list_files") {
    const folderArg = (args && args.folder ? String(args.folder) : "").trim();
    if (folderArg) {
      const check = resolvePathInsideRoot(workspacePath, folderArg, configDir);
      if (!check.ok) return { error: check.error };
      if (useObsidianVault) {
        if (session && !await checkVault(check)) return denied();
        const folder = view.app.vault.getAbstractFileByPath(check.relPath);
        if (!folder || !Array.isArray(folder.children)) {
          return { error: tr("Folder not found: {0}", "目录不存在：{0}", check.relPath) };
        }
        return {
          entries: folder.children
            .filter(c => !protectedFolder(c.name, configDir))
            .map((c) => ({
              name: c.name,
              path: c.path,
              type: Array.isArray(c.children) ? "folder" : "file"
            }))
            .slice(0, 120)
        };
      }
      if (!fs.existsSync(check.absPath) || !fs.statSync(check.absPath).isDirectory()) {
        return { error: tr("Folder not found: {0}", "目录不存在：{0}", check.relPath) };
      }
      await verifyDiskTarget(workspacePath, check);
      const entries = (await fs.promises.readdir(check.absPath, { withFileTypes: true }))
        .filter(e => !e.isSymbolicLink() && !protectedFolder(e.name, configDir))
        .map((e) => ({
          name: e.name,
          path: `${check.relPath}/${e.name}`,
          type: e.isDirectory() ? "folder" : "file"
        }))
        .slice(0, 120);
      return cannotRead() ? denied() : { entries };
    }

    if (useObsidianVault) {
      const root = view.app.vault.getRoot();
      return {
        entries: root.children
          .filter(c => !protectedFolder(c.name, configDir))
          .map((c) => ({
            name: c.name,
            path: c.path,
            type: Array.isArray(c.children) ? "folder" : "file"
          }))
          .slice(0, 120)
      };
    }
    const entries = (await fs.promises.readdir(workspacePath, { withFileTypes: true }))
      .filter(e => !e.isSymbolicLink() && !protectedFolder(e.name, configDir))
      .map((e) => ({
        name: e.name,
        path: e.name,
        type: e.isDirectory() ? "folder" : "file"
      }))
      .slice(0, 120);
    return cannotRead() ? denied() : { entries };
  }

  if (name === "read_file") {
    const check = resolvePathInsideRoot(workspacePath, args && args.path, configDir);
    if (!check.ok) return { error: check.error };
    if (useObsidianVault && session?.callVault && (documentKind(check.relPath) || linkedPath(check.relPath) ||
        ["page","offset","query"].some(k => Object.hasOwn(args,k)) && /\.md$/i.test(check.relPath))) {
      const request = {action:"read",path:check.relPath};
      for (const key of ["page","offset","query"]) if (Object.hasOwn(args,key)) request[key] = args[key];
      const value = await session.callVault(request);
      return value.error ? value : {...value,content:value.text,text:undefined};
    }
    if (useObsidianVault) {
      if (session && !await checkVault(check)) return denied();
      const file = view.app.vault.getAbstractFileByPath(check.relPath);
      if (!file || Array.isArray(file.children)) {
        return { error: tr("File not found: {0}", "文件不存在：{0}", check.relPath) };
      }
      const text = await view.app.vault.cachedRead(file);
      if (cannotRead()) return denied();
      recordSource(runCtx, { path: file.path });
      return {
        path: file.path,
        content: text.length > 12000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", text.slice(0, 12000)) : text
      };
    }
    if (!fs.existsSync(check.absPath) || !fs.statSync(check.absPath).isFile()) {
      return { error: tr("File not found: {0}", "文件不存在：{0}", check.relPath) };
    }
    await verifyDiskTarget(workspacePath, check);
    const text = await fs.promises.readFile(check.absPath, "utf8");
    if (cannotRead()) return denied();
    recordSource(runCtx, { path: check.relPath, external: workspacePath });
    return {
      path: check.relPath,
      content: text.length > 12000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", text.slice(0, 12000)) : text
    };
  }

  if (name === "search_files") {
    const q = (args && args.query ? String(args.query) : "").trim().toLowerCase();
    if (!q) return { error: tr("Enter a search term", "搜索关键词不能为空") };
    const folder = args.folder == null ? "" : String(args.folder).trim();
    const scope = folder && folder !== "." ? resolvePathInsideRoot(workspacePath, folder, configDir) : null;
    if (scope && !scope.ok) return { error: scope.error };
    const interrupted = cannotRead;
    const searchStopped = () => ({ error: tr("Search stopped", "搜索已停止") });
    if (useObsidianVault) {
      const vault = view.app.vault;
      const root = scope ? vault.getAbstractFileByPath(scope.relPath) : vault.getRoot();
      if (!Array.isArray(root?.children)) return { error: tr("Folder not found: {0}", "目录不存在：{0}", folder) };
      const physicalRoot = session && await fs.promises.realpath(workspacePath);
      if (session && scope && !await checkVault(scope,physicalRoot)) return denied();
      const hits = [];
      for (const f of markdownInFolder(root, configDir, interrupted)) {
        if (f.path.split("/").some(part => protectedFolder(part, configDir))) continue;
        if (session && !await checkVault(resolvePathInsideRoot(workspacePath,f.path,configDir),physicalRoot)) continue;
        const titleHit = f.path.toLowerCase().includes(q);
        const body = await vault.cachedRead(f);
        if (interrupted()) return searchStopped();
        const idx = body.toLowerCase().indexOf(q);
        if (titleHit || idx >= 0) {
          const snippet =
            idx >= 0
              ? body.slice(Math.max(0, idx - 40), Math.min(body.length, idx + 140)).replace(/\s+/g, " ")
              : "";
          hits.push({ path: f.path, snippet });
          recordSource(runCtx, { path: f.path, search: true, ...(idx >= 0 ? {
            line: body.slice(0, idx).split("\n").length, excerpt: body.slice(idx, idx + 120)
          } : {}) });
          if (hits.length >= 20) break;
        }
      }
      return interrupted() ? searchStopped() : { matches: hits };
    }

    if (scope) {
      await verifyDiskTarget(workspacePath, scope);
      if (!(await fs.promises.stat(scope.absPath).catch(() => null))?.isDirectory()) {
        return { error: tr("Folder not found: {0}", "目录不存在：{0}", folder) };
      }
    }
    const hits = [];
    const walkSearch = async (dir, relBase, depth) => {
      if (depth > 5 || hits.length >= 20 || interrupted()) return;
      let entries = [];
      try {
        await verifyDiskTarget(workspacePath, { absPath: dir });
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (_) {
        return;
      }
      for (const ent of entries) {
        if (hits.length >= 20 || stopped() || permission() === "chat-only") break;
        if (ent.isSymbolicLink()) continue;
        if (protectedFolder(ent.name, configDir) || ent.name === "node_modules") continue;
        const full = path.join(dir, ent.name);
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          await walkSearch(full, rel, depth + 1);
        } else if (/\.(md|txt|py|js|ts|json|yaml|yml|toml)$/i.test(ent.name)) {
          try {
            const st = await fs.promises.lstat(full);
            if (!st.isFile() || st.size > 512 * 1024 || interrupted()) continue;
            const body = await fs.promises.readFile(full, "utf8");
            if (interrupted()) return;
            const idx = body.toLowerCase().indexOf(q);
            if (rel.toLowerCase().includes(q) || idx >= 0) {
              const snippet =
                idx >= 0
                  ? body.slice(Math.max(0, idx - 40), Math.min(body.length, idx + 140)).replace(/\s+/g, " ")
                  : "";
              hits.push({ path: rel, snippet });
              recordSource(runCtx, { path: rel, external: workspacePath, search: true, ...(idx >= 0 ? {
                line: body.slice(0, idx).split("\n").length, excerpt: body.slice(idx, idx + 120)
              } : {}) });
            }
          } catch (_) { /* The file may have been removed during the search. */ }
        }
      }
    };
    await walkSearch(scope?.absPath || workspacePath, scope?.relPath || "", 0);
    if (stopped() || permission() === "chat-only") return { error: tr("Search stopped", "搜索已停止") };
    return { matches: hits };
  }

  if (name === "write_file") {
    const check = resolvePathInsideRoot(workspacePath, args && args.path, configDir);
    if (!check.ok) return { error: check.error };
    if (typeof args.content !== "string") return { error: tr("Missing file contents. Write canceled.", "缺少文件内容，已取消写入") };
    if (session && (/\.(?:pdf|doc[xm]?|ppt[xm]?|xls[xmb]?|od[pts]|zip)$/i.test(check.relPath) ||
        useObsidianVault && check.relPath.split("/").some(part => part.startsWith(".")))) {
      return {error:"Only visible text files can be edited here. Create a separate Markdown note."};
    }
    const content = args.content;
    const stillAllowed = () => !cannotRead() && permission() === permMode;
    try {
      return await writeWorkspaceChange(view, check, content, runCtx, permMode, stillAllowed);
    } catch (error) {
      return { error: error.message || String(error) };
    }
  }

  return { error: tr("Unknown tool: {0}", "未知工具：{0}", name) };
}

module.exports = { executeWorkspaceTool };
