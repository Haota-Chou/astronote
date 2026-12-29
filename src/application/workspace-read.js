"use strict";

const fs = require("fs");
const path = require("path");
const { noteRevision } = require("../infrastructure/note-reference.js");
const { noteLimit } = require("../core/review/vault.js");
const { documentKind, documentLimit, imageKinds, documentArguments } = require("../core/document.js");
const { plainVaultPath, privateText } = require("../core/vault-operations.js");
const { linkedPath } = require("../core/vault-links.js");
const { markdownInFolder, protectedFolder } = require("../core/paths.js");
const { tr } = require("../i18n/index.js");
const { recordSource } = require("../core/sources.js");
const { resolvePathInsideRoot } = require("../infrastructure/paths.js");
const { openMarkdown } = require("../infrastructure/editor.js");
const { verifyDiskTarget } = require("../infrastructure/storage/workspace.js");
const { readTextWindow, windowFromText } = require("../infrastructure/storage/text-window.js");
const { readDocument } = require("../infrastructure/documents/read.js");

const formats = /\.(?:md|mdx|markdown|txt|log|tex|rst|org|rmd|typ|py|js|mjs|cjs|jsx|ts|tsx|json|jsonl|yaml|yml|toml|ini|xml|html?|css|less|scss|csv|tsv|rs|go|c|cpp|h|hpp|java|kt|cs|rb|php|lua|r|m|sql|sh|ps1|bat|cmd|vue|svelte)$/i;
const invalid = () => ({code:"invalid_cursor",error:"Invalid cursor or search term."});
const refused = () => ({code:"disabled",error:tr("Permissions changed. Run canceled.", "权限已更改，已取消运行。")});
const changed = () => ({code:"changed_file",error:"The file changed. Read it again."});
const missing = p => ({error:tr("File not found: {0}", "文件不存在：{0}", p)});
const noFolder = p => ({error:tr("Folder not found: {0}", "目录不存在：{0}", p)});
const hidden = () => ({code:"protected",error:"This path is protected."});

function workspaceReads(view,run,active) {
  const {workspacePath:root,useObsidianVault:internal} = run.context;
  const vault = view.app.vault, config = vault.configDir;
  const session = run.browser?.enhanced ? run.browser : null;
  const disk = !internal || !!session || !!vault.adapter?.getBasePath;
  const allowed = rel => plainVaultPath(rel,config) &&
    !/(?:^|\/)(?:id_(?:rsa|ed25519|ecdsa)|auth\.json|login data|web data|keychain)(?:[./]|$)|\.(?:key|pem|pfx|p12|kdbx?)$/i.test(rel);
  const check = rel => resolvePathInsideRoot(root,rel,config);
  const source = path => ({path,...(!internal ? {external:root} : {})});
  async function verify(target,physical) {
    if (!active() || !target.ok || !allowed(target.relPath)) return false;
    try { if (disk) await verifyDiskTarget(root,target,physical); }
    catch (_) { return false; }
    return active();
  }

  async function folderScope(a) {
    const name = String(a.folder ?? "").trim();
    if (!name || name === ".") return {relPath:"",absPath:root};
    const folder = check(name);
    if (!folder.ok) return {error:folder.error};
    if (!await verify(folder)) return refused();
    if (!internal && !(await fs.promises.stat(folder.absPath).catch(()=>null))?.isDirectory()) return noFolder(name);
    return folder;
  }
  function group(folder) {
    return folder.relPath ? vault.getAbstractFileByPath(folder.relPath) : vault.getRoot();
  }
  async function list(a) {
    const offset = a.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) return invalid();
    const folder = await folderScope(a);
    if (folder.error) return folder;
    const children = internal ? group(folder)?.children : await fs.promises.readdir(folder.absPath,{withFileTypes:true});
    if (!Array.isArray(children)) return noFolder(folder.relPath);
    const entries = [];
    let count = 0;
    for (const child of children) {
      const name = child.name || path.basename(child.path);
      const rel = internal ? child.path : folder.relPath ? folder.relPath+"/"+name : name;
      if (!allowed(rel) || !internal && child.isSymbolicLink()) continue;
      if (count++<offset) continue;
      if (entries.length === 120) break;
      entries.push({name,path:rel,type:(internal ? Array.isArray(child.children) : child.isDirectory()) ? "folder" : "file"});
    }
    const more = count>offset+entries.length;
    return active() ? {entries,...(more ? {next:{folder:folder.relPath,offset:offset+entries.length}} : {})} : refused();
  }
  async function text(target,file,args) {
    if (!active()) return refused();
    if (internal && /\.md$/i.test(target.relPath)) {
      const editor = openMarkdown(view.app,file)?.editor;
      if (editor || !disk || (args.revision?.startsWith("m") && file.stat?.size <= noteLimit)) {
        const body = editor ? editor.getValue() : await vault.cachedRead(file);
        if (!active()) return refused();
        const revision = noteRevision(target.relPath,body);
        return windowFromText(body,args,revision);
      }
    }
    if (internal && !disk) {
      if (!vault.readBinary) return {code:"not_text",error:"No binary-safe reader available."};
      const bytes = new Uint8Array(await vault.readBinary(file));
      try { return windowFromText(new TextDecoder("utf-8",{fatal:true}).decode(bytes),args); }
      catch (_) { return {code:"not_text",error:"Not a UTF-8 text file."}; }
    }
    return readTextWindow(target.absPath,args,active);
  }
  async function doc(target,file,kind,args) {
    if (imageKinds.includes(kind)) return {code:"visual_required",error:"Use the authorized vision tool for images."};
    const stat = internal ? file.stat : await fs.promises.lstat(target.absPath);
    if (!stat || !internal && (!stat.isFile() || stat.nlink !== 1)) return refused();
    if (!stat.size || stat.size>documentLimit) return {code:"size",error:"Empty document or above the document size budget."};
    const revision = String(internal ? stat.mtime : stat.mtimeMs)+"-"+stat.size;
    if (args.revision != null && revision !== args.revision) return changed();
    if (!active()) return refused();
    const data = internal ? await vault.readBinary(file) : await fs.promises.readFile(target.absPath);
    if (!active() || data.byteLength !== stat.size) return changed();
    const parsed = await readDocument(kind,data,{...args,visual:false},active,run.abortController?.signal);
    if (privateText(parsed.text)) return hidden();
    const after = internal ? vault.getAbstractFileByPath(target.relPath)?.stat : await fs.promises.lstat(target.absPath);
    if (!after || String(internal ? after.mtime : after.mtimeMs)+"-"+after.size !== revision) return changed();
    return {...parsed,revision};
  }
  async function read(a) {
    if (!documentArguments({...a,offset:undefined}) || "revision" in a && typeof a.revision !== "string" ||
        a.offset!==undefined && (!Number.isSafeInteger(a.offset) || a.offset < 0)) return invalid();
    const target = check(a.path);
    if (!target.ok) return {error:target.error};
    const rel = target.relPath, kind = documentKind(rel);
    if (internal && session?.callVault && (linkedPath(rel) || kind && kind !== "txt")) {
      const request = {action:"read",path:rel};
      for (const k of ["page","offset","query"]) if (Object.hasOwn(a,k)) request[k] = a[k];
      const {text,...r} = await session.callVault(request);
      if (!active()) return refused();
      if (r.error || privateText(text)) return r.error ? r : hidden();
      return {...r,content:text};
    }
    if (!allowed(rel)) return hidden();
    if (!await verify(target)) return refused();
    const file = internal && vault.getAbstractFileByPath(rel);
    if (internal ? !file || file.children : !fs.existsSync(target.absPath)) return missing(rel);
    if (!active()) return refused();
    const structured = kind && kind !== "txt";
    if (!structured && a.page > 1) return invalid();
    const result = structured ? await doc(target,file,kind,a) : await text(target,file,a);
    if (!active()) return refused();
    if (result.error) return result;
    if (!await verify(target) || internal && file !== vault.getAbstractFileByPath(rel)) return changed();
    const {text:content,...info} = result;
    if (content !== undefined) recordSource(run,{...source(rel),...(info.line ? {line:info.line} : {}),...(kind==="pdf" ? {page:info.page} : {})});
    if (info.next) {
      info.continueWith = "read_range";
      info.next = {path:rel,...info.next,...(info.revision ? {revision:info.revision} : {})};
    }
    if (info.nextMatch) info.nextMatch = {path:rel,...info.nextMatch,...(info.revision ? {revision:info.revision} : {})};
    return {path:rel,content,...info};
  }

  async function* walk(folder,interrupted,skipped) {
    const stack = [folder];
    while (stack.length && !interrupted()) {
      const current = stack.pop();
      let children;
      try {
        await verifyDiskTarget(root,current);
        children = await fs.promises.readdir(current.absPath,{withFileTypes:true});
      } catch (_) { skipped.paths++; continue; }
      for (const ent of children) {
        if (interrupted()) return;
        if (ent.isSymbolicLink() || protectedFolder(ent.name,config) || ent.name === "node_modules") continue;
        const rel = current.relPath ? current.relPath+"/"+ent.name : ent.name;
        if (!allowed(rel)) continue;
        if (ent.isDirectory()) stack.push({relPath:rel,absPath:path.join(current.absPath,ent.name)});
        else if (ent.isFile() && formats.test(ent.name)) yield {path:rel};
      }
    }
  }
  async function search(a) {
    const query = typeof a.query === "string" ? a.query.trim() : "";
    const offset = a.offset ?? 0;
    if (!query) return {error:tr("Enter a search term", "搜索关键词不能为空")};
    if (!documentArguments({query}) || !Number.isSafeInteger(offset) || offset < 0 || privateText(query)) return invalid();
    const folder = await folderScope(a);
    if (folder.error) return folder;
    const found = [], skipped = {paths:0,unreadable:0}, matches = [];
    const interrupted = () => !active();
    const groupRoot = internal && group(folder);
    if (internal && !Array.isArray(groupRoot?.children)) return noFolder(folder.relPath);
    const rows = internal ? markdownInFolder(groupRoot,config,interrupted) : walk(folder,interrupted,skipped);
    const physical = disk && await fs.promises.realpath(root);
    const started = Date.now();
    let index = 0, more = false;
    for await (const f of rows) {
      if (!active()) break;
      if (index < offset) { index++; continue; }
      if (matches.length >= 20 || index>offset && (index-offset>=1000 || Date.now()-started>8500)) { more = true; break; }
      index++;
      const target = check(f.path);
      if (!await verify(target,physical)) { skipped.paths++; continue; }
      let value;
      try { value = await text(target,f,{query}); } catch (_) { skipped.unreadable++; continue; }
      if (!active()) break;
      if (value.error) { skipped.unreadable++; continue; }
      const idx = value.match == null ? -1 : value.match-value.offset;
      if (idx < 0 && !f.path.toLowerCase().includes(query.toLowerCase())) continue;
      const snippet = idx<0 ? "" : value.text.slice(Math.max(0,idx-40),idx+140).replace(/\s+/g," ");
      matches.push({path:f.path,snippet,...(idx<0 ? {} : {line:value.line,match:value.match})});
      found.push({...source(f.path),search:true,...(idx<0 ? {} : {line:value.line,excerpt:value.text.slice(idx,idx+120)})});
    }
    if (!active()) return {error:tr("Search stopped", "搜索已停止")};
    for (const item of found) recordSource(run,item);
    return {matches,skipped,scanned:Math.max(0,index-offset),...(more ? {next:{query,offset:index,folder:folder.relPath}} : {})};
  }
  return {read,list,search};
}

module.exports = { workspaceReads };
