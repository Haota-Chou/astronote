"use strict";

const { makeVaultTool, validVaultAction } = require("../core/action-tools.js");
const { documentKind, documentLimit, documentPage, requestedPage } = require("../core/document.js");
const { normalizePathForCompare, protectedFolder } = require("../core/paths.js");
const { linkedPath, noteRange, vaultLocation } = require("../core/vault-links.js");
const { restrictPermission } = require("../core/permissions.js");
const { recordSource } = require("../core/sources.js");
const { readDocument } = require("../infrastructure/documents/read.js");
const { openMarkdown } = require("../infrastructure/editor.js");
const { resolvePathInsideRoot } = require("../infrastructure/paths.js");
const { verifyDiskTarget, writeWorkspaceChange } = require("../infrastructure/storage/workspace.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");
const { tr } = require("../i18n/index.js");

function canUseVault(view, context) {
  const same = path => !!path && normalizePathForCompare(context.workspacePath) === normalizePathForCompare(path);
  return !!context.useObsidianVault && same(view.getActiveWorkspacePath()) && same(view.getVaultBasePath()) &&
    restrictPermission(context.permissionMode,view.plugin.settings.permissionMode) !== "chat-only";
}

function noteDetails(app,file) {
  const meta = app.metadataCache.getFileCache(file) || {};
  const tag = meta.frontmatter?.tags ?? meta.frontmatter?.tag;
  const alias = meta.frontmatter?.aliases ?? meta.frontmatter?.alias;
  const strings = raw => (Array.isArray(raw) ? raw : [raw]).filter(v => typeof v === "string" && v.length <= 180).slice(0,32);
  const tags = [...(meta.tags || []).slice(0,50).map(t => t.tag),...strings(tag).flatMap(t => t.split(/[,\s]+/))];
  return {path:file.path,tags:[...new Set(tags.filter(Boolean).map(t => t.startsWith("#") ? t : "#" + t))].slice(0,40),aliases:strings(alias)};
}

function commands(app) {
  return (app.commands?.listCommands?.() || []).filter(c => typeof c.id === "string" && typeof c.name === "string" &&
    !/multi-ai-sidebar|app:(?:quit|reload|restart)|dev-tools|open-devtools/i.test(c.id) &&
    !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(c.id + c.name) && c.name.length <= 240 && c.id.length <= 180);
}

function vaultActions(view,hooks,session,openLocal) {
  const { app } = view, { vault, metadataCache } = app, { runCtx } = hooks, { context } = runCtx;
  if (!canUseVault(view,context)) return null;
  const mode = () => restrictPermission(context.permissionMode,view.plugin.settings.permissionMode);
  const writable = () => ["workspace-write","workspace-ask","full-access"].includes(mode());
  const allowEdits = writable(), trace = [];
  const current = () => session.current() && canUseVault(view,context);
  const visible = path => typeof path === "string" && path.length <= 1024 && !/[\u0000-\u001f:]/.test(path) &&
    !path.split(/[\\/]/).some(part => part.startsWith(".") || protectedFolder(part,vault.configDir));
  const ended = () => ({error:"Vault access ended or the file changed. Stop."});
  const refused = () => ({error:"Not approved. Do not retry or use another tool."});
  const refs = new Map();
  let count = 0, sequence = 0;

  async function call(arg) {
    if (!current()) return ended();
    if (!validVaultAction(arg,allowEdits && writable(),session.visual)) return {error:"Unknown action, invalid arguments or insufficient vault permission."};
    if (++count > 64) return {error:"Vault operation limit reached. Summarize the results."};
    const action = arg.action;
    const labels = {
      tabs:tr("Open files","已打开的文件"), search:tr("Find in vault","查找库内文件"), selection:tr("Read selection","读取选区"),
      outline:tr("Read outline","读取大纲"), links:tr("Read links","读取双向链接"), open:tr("Open file","打开文件"),
      read:tr("Read file","读取文件"), create:tr("Create note","新建笔记"), append:tr("Append to note","追加到笔记"),
      replace:tr("Edit note","修改笔记"), trash:tr("Move to local trash","移到库内回收站"),
      commands:tr("Find command","查找命令"), run:tr("Run command","执行命令")
    };
    const label = labels[action];
    hooks.setStatus?.(label);
    const step = {id:"vault-action-" + count,kind:["trash","create","replace","append","run"].includes(action) ? "write" : "read",title:label,detail:""};
    hooks.startStep?.(step);
    let result;
    try {
      result = await perform(arg);
      if (!current()) result = ended();
    } catch (_) { result = {error:"Obsidian could not complete the operation. Check the file and permissions before continuing."}; }
    const title = result.error ? tr("{0} · not completed","{0} · 未完成",label) : label;
    trace.push(title);
    hooks.finishStep?.(step.id,{status:result.error ? "error" : "done"});
    return result;
  }

  async function perform(arg) {
    const {action} = arg;
    const leaf = mainLeaf(view);
    if (action === "tabs") {
      const files = [];
      app.workspace.iterateAllLeaves(l => {
        const path = l.view?.file?.path || l.getViewState?.().state?.file;
        if (files.length < 80 && visible(path) && l.getRoot() === app.workspace.rootSplit) files.push({path,active:l === leaf});
      });
      return {files};
    }
    if (action === "search") {
      const results = [], q = arg.query.trim().toLowerCase();
      let scanned = 0;
      for (const f of vault.getFiles()) {
        if (!visible(f.path)) continue;
        if (++scanned % 500 === 0) {
          await new Promise(resolve => setTimeout(resolve,0));
          if (!current()) return ended();
        }
        const data = noteDetails(app,f);
        if ([data.path,...data.tags,...data.aliases].some(s => s.toLowerCase().includes(q))) results.push(data);
        if (results.length === 50) return {results,truncated:true};
      }
      return {results};
    }
    if (session.localOnly && ["commands","run"].includes(action)) return {error:"Commands unavailable during an offline request."};
    if (action === "commands") {
      const q = arg.query.trim().toLowerCase();
      refs.clear();
      sequence++;
      const rows = commands(app).filter(c => (c.id + " " + c.name).toLowerCase().includes(q)).slice(0,32);
      return {commands:rows.map(({id,name},i) => {
        const ref = "c" + sequence + "-" + (i+1);
        refs.set(ref,{id,name,command:app.commands.commands?.[id]});
        return {ref,id,name};
      })};
    }
    if (action === "run") {
      const item = refs.get(arg.ref);
      refs.clear();
      if (!item || session.localOnly || !item.command) return {error:"No current command available."};
      const ok = await session.confirm({title:tr("Run an Obsidian command?","执行 Obsidian 命令？"),target:item.name,
        detail:item.id + "\n" + tr("The command can affect files, plugins or external services. Its own behavior applies.","此命令可能修改文件、调用插件或访问外部服务，具体行为由命令决定。"),
        approve:tr("Run once","执行一次")});
      if (!ok) return refused();
      if (!current() || !writable() || app.commands.commands?.[item.id] !== item.command ||
          !commands(app).some(c => c.id === item.id && c.name === item.name)) return ended();
      return app.commands.executeCommandById(item.id) ? {status:"dispatched",command:item.id} : {error:"Command unavailable here."};
    }
    if (linkedPath(arg.path) && ["open","read"].includes(action)) {
      const loc = vaultLocation(app,arg.path,leaf?.view?.file?.path || "");
      if (!loc || (loc.page && arg.page && loc.page !== arg.page) ||
          (loc.heading && arg.heading && loc.heading !== arg.heading)) return {error:"Missing or conflicting vault link. Search for its exact path."};
      arg = {...arg,...loc};
      if (!validVaultAction(arg,false,session.visual)) return {error:"Invalid link location."};
    }
    const raw = arg.path || leaf?.view?.file?.path;
    if (!visible(raw)) return {error:"Supply a vault file path or activate a note first."};
    const check = resolvePathInsideRoot(context.workspacePath,raw,vault.configDir);
    if (!check.ok) return {error:check.error};
    const path = check.relPath, file = vault.getAbstractFileByPath(path);
    const markdown = /\.md$/i.test(path), kind = documentKind(path);
    if (!markdown && !kind || file?.children || (action === "create" ? !!file : !file)) return {error:"Invalid file, missing file or existing create target."};
    await verifyDiskTarget(context.workspacePath,check);
    const matches = () => current() && vault.getAbstractFileByPath(path) === file && (!file || file.path === path);
    if (!matches()) return ended();
    const range = arg.heading && markdown && noteRange(metadataCache.getFileCache(file),arg.heading);
    if (arg.heading && !range) return {error:"Heading or block missing or ambiguous. Use outline to check."};
    if (action === "open") {
      if (!markdown && kind !== "pdf" || arg.page && kind !== "pdf") return {error:"Open supports a note with an optional heading or a PDF page."};
      return openLocal(file,arg.page ? {subpath:"#page=" + arg.page} : range ? {line:range.start,subpath:"#" + arg.heading} : {});
    }
    if (arg.visual && (kind !== "pdf" || !session.reserveImage())) return {error:"Page images require a PDF and an available visual slot."};
    if (action === "read" && kind) {
      if (!file.stat?.size || file.stat.size > documentLimit) return {error:"Empty file or larger than 24 MiB."};
      const revision = file.stat.mtime;
      const valid = () => matches() && file.stat.mtime === revision;
      const data = await vault.readBinary(file);
      if (!valid()) return ended();
      const page = !arg.page && !arg.query && arg.offset === undefined && requestedPage(runCtx.question?.content,path);
      const result = await readDocument(kind,data,page ? {...arg,page} : arg,valid,session.signal);
      if (!valid()) return ended();
      if (result.text || result.image) recordSource(runCtx,{path,...(kind === "pdf" ? {page:result.page} : {})});
      return {path,...result};
    }
    if (!markdown) return {error:"Use read for this document type."};
    if (action === "outline") {
      const headings = metadataCache.getFileCache(file)?.headings || [];
      return {...noteDetails(app,file),headings:headings.slice(0,200).map(h => ({heading:h.heading.slice(0,300),level:h.level,line:h.position.start.line+1})),truncated:headings.length > 200};
    }
    if (action === "links") {
      const links = metadataCache.resolvedLinks || {};
      const outgoing = Object.keys(links[path] || {}).filter(visible);
      const backlinks = Object.keys(links).filter(p => visible(p) && Object.hasOwn(links[p],path));
      return {path,outgoing:outgoing.slice(0,120),backlinks:backlinks.slice(0,120),truncated:outgoing.length > 120 || backlinks.length > 120};
    }
    if (action === "selection") {
      const editor = leaf?.view?.file === file && leaf.view.editor;
      const text = editor?.getSelection?.();
      if (!text) return {error:"No selection in the active note editor."};
      const line = editor.getCursor("from").line + 1;
      recordSource(runCtx,{path,line});
      return {path,line,text:text.slice(0,12000),truncated:text.length > 12000};
    }
    if (file?.stat?.size > 4000000) return {error:"Note larger than 4 MB."};
    const before = !file ? "" : openMarkdown(app,file)?.editor.getValue() ?? await vault.read(file);
    if (!matches()) return ended();
    if (action === "read") {
      const text = range ? before.split(/\r?\n/).slice(range.start,range.end).join("\n") : before;
      const result = await documentPage({kind:"md",count:1,text:() => text},arg,matches);
      if (result.text) recordSource(runCtx,{path,line:(range?.start || 0) + text.slice(0,result.match ?? result.offset).split("\n").length});
      return {path,...(range ? {heading:arg.heading,line:range.start+1} : {}),...result};
    }
    const permission = mode();
    const allowed = () => matches() && writable() && mode() === permission;
    if (!allowed()) return ended();
    if (action === "trash") {
      const revision = file.stat.mtime;
      const ok = await session.confirm({title:tr("Move this note to trash?","将笔记移到回收站？"),target:path,
        detail:tr("Moves this file to .trash in your vault. Related links may stop working.","文件会移到库内的 .trash 文件夹，指向它的链接可能失效。"),
        approve:tr("Move to trash","移到回收站"),danger:true});
      if (!ok) return refused();
      if (!allowed()) return ended();
      await verifyDiskTarget(context.workspacePath,check);
      if (!allowed() || before !== await vault.read(file) || !allowed() || file.stat.mtime !== revision ||
          (openMarkdown(app,file)?.editor.getValue() ?? before) !== before) return ended();
      await vault.trash(file,false);
      return {status:"trashed",path};
    }
    let content = arg.text;
    if (action === "append") content = before + arg.text;
    if (action === "replace") {
      const at = before.indexOf(arg.before);
      if (at < 0 || before.lastIndexOf(arg.before) !== at) return {error:"The expected passage must occur exactly once. Read again."};
      content = before.slice(0,at) + arg.text + before.slice(at + arg.before.length);
    }
    return writeWorkspaceChange(view,check,content,runCtx,permission,allowed,{file,before});
  }
  async function insert(leaf,text) {
    const editor = leaf.view?.editor, file = leaf.view?.file, permission = mode();
    if (!editor || !file || !visible(file.path) || !file.path.endsWith(".md") || !current() || !writable()) return ended();
    const check = resolvePathInsideRoot(context.workspacePath,file.path,vault.configDir);
    if (!check.ok) return ended();
    const before = editor.getValue(), start = editor.posToOffset(editor.getCursor("from")), end = editor.posToOffset(editor.getCursor("to"));
    const content = before.slice(0,start)+text+before.slice(end);
    const allowed = () => current() && writable() && permission === mode() && mainLeaf(view) === leaf && file === leaf.view?.file &&
      editor === leaf.view.editor && file.path === check.relPath;
    await verifyDiskTarget(context.workspacePath,check);
    if (!allowed() || editor.getValue() !== before) return ended();
    return writeWorkspaceChange(view,check,content,runCtx,permission,allowed,{file,before});
  }
  return {insert,current,writable,get tool() { return makeVaultTool(allowEdits,session.visual,session.localOnly); },call,trace};
}

module.exports = { canUseVault, vaultActions };
