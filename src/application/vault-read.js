"use strict";

const { extension, plainVaultPath } = require("../core/vault-operations.js");
const { recordSource } = require("../core/sources.js");
const { assertAllowed, assertTarget, failure, noteLimit, resultError } = require("../core/review/vault.js");
const { target, vaultPath } = require("../infrastructure/storage/vault-files.js");
const { openMarkdown } = require("../infrastructure/editor.js");
const { viewEntries, notePosition, noteLayout } = require("../infrastructure/window-view.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");

function pointOnPage(entry) {
  const body = entry.body;
  const selection = body.ownerDocument.getSelection();
  const node = selection?.anchorNode;
  if (!node || !body.contains(node) || !body.contains(selection.focusNode)) return;
  const page = (node.nodeType === 1 ? node : node.parentElement)?.closest(".page[data-page-number]");
  if (page && body.contains(page) && /^[1-9]\d*$/.test(page.dataset.pageNumber)) return Number(page.dataset.pageNumber);
}

async function readView(view,env,runCtx,a) {
  const {app,allowed} = env;
  const layout = a.action === "layout";
  const grant = () => allowed() && (!layout || view.plugin.settings.windowActions === true);
  if (!grant()) return {code:"restricted",error:"Enable Obsidian window access to inspect the split layout."};
  const active = mainLeaf(view), panes = [];
  for (const entry of viewEntries(view,true)) {
    const {item,leaf,body} = entry;
    if ((!layout && leaf !== active) || !item.path || !["markdown","pdf"].includes(item.type)) continue;
    let file;
    try { file = (await target(env,item.path)).file; }
    catch (e) { if (!layout) throw e; continue; }
    assertAllowed(grant);
    if (!file || !body || leaf.view.file !== file || !item.visible) continue;
    const position = notePosition(entry,a.action === "selection");
    if (layout) {
      panes.push({...item,...position,...noteLayout(entry)});
      if (panes.length === 32) break;
      continue;
    }
    assertTarget(mainLeaf(view) === leaf);
    const {mode,firstVisibleLine,cursor,selections,selection,selectionLength} = position;
    const page = item.type === "pdf" ? (selection && pointOnPage(entry)) || position.page : undefined;
    const info = {path:file.path,type:item.type,mode,firstVisibleLine,page,cursor,selections};
    if (a.action === "cursor" && !cursor) return {...info,error:"The active file has no editing cursor."};
    if (a.action !== "selection") return info;
    if (!selection) return {error:"No selection in the active note or PDF."};
    const line = cursor ? leaf.view.editor.getCursor("from").line+1 : firstVisibleLine;
    recordSource(runCtx,{path:file.path,...(page ? {page} : line ? {line} : {})});
    return {...info,line,text:selection,truncated:selectionLength > selection.length};
  }
  assertAllowed(grant);
  return layout ? {panes,truncated:panes.length === 32} : {error:"Activate a visible note or PDF in this window first."};
}

function truncateRead(row,length) {
  if (!row.text || row.text.length <= length) return row;
  const text = row.text.slice(0,length).replace(/[\uD800-\uDBFF]$/,"");
  return {...row,text,truncated:true,next:{page:row.page || 1,offset:(row.offset || 0)+text.length}};
}

async function readMany(env,a,read) {
  const files = [];
  const {paths,...args} = a;
  for (const path of paths) {
    assertAllowed(env.allowed);
    try {
      const row = await read({...args,action:"read",path});
      files.push({path,...truncateRead(row,Math.min(12000,Math.floor(48000/paths.length)))});
    } catch (e) { files.push({path,...resultError(e)}); }
  }
  assertAllowed(env.allowed);
  return {files};
}

function excerpt(text,match) {
  const at = match.index;
  const line = text.slice(0,at).split("\n").length;
  const column = at-text.lastIndexOf("\n",at-1);
  const snippet = text.slice(Math.max(0,at-80),at+match[0].length+120)
    .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,"");
  return {line,column,offset:at,snippet};
}

async function browseFiles(env,runCtx,a) {
  const {app,allowed} = env, {vault,metadataCache} = app;
  const search = a.action === "fulltext", media = a.action === "attachments";
  const path = a.path ? vaultPath(env,a.path).relPath : "";
  const node = path ? vault.getAbstractFileByPath(path) : vault.getRoot();
  if (!node || !node.children && !media) throw failure("missing","Folder not found in the vault.");
  if (path) await target(env,path,!!node.children);
  const recursive = search || media || a.recursive;
  const visible = name => plainVaultPath(name,vault.configDir);
  const candidates = !node.children ? [node] : recursive ? vault.getAllLoadedFiles() : node.children;
  const rows = candidates.filter(f => visible(f.path) && (!path || f === node && !node.children || f.path.startsWith(path+"/")) &&
    (!search || !f.children && ["md","txt"].includes(extension(f.path))) &&
    (!media || !f.children && extension(f.path) !== "md")).sort((l,r)=>l.path < r.path ? -1 : l.path > r.path ? 1 : 0);
  const pattern = search && new RegExp(a.query.trim().replace(/[.*+?^$()|[\]\\{}]/g,"\\$&"),"iu");
  const entries = [], links = new Map();
  if (media) {
    const wanted = new Set(rows.slice(a.offset || 0,(a.offset || 0)+100).map(f=>f.path));
    for (const [from,to] of Object.entries(metadataCache.resolvedLinks || {})) {
      if (!visible(from)) continue;
      for (const dest of Object.keys(to)) {
        if (!wanted.has(dest)) continue;
        if (!links.has(dest)) links.set(dest,[]);
        links.get(dest).push(from);
      }
    }
  }
  let next = a.offset || 0, scanned = 0, skipped = 0, bytes = 0;
  while (next < rows.length && scanned < (search ? 500 : 100) && entries.length < (search ? 50 : 100)) {
    assertAllowed(allowed);
    const f = rows[next++], name = f.path;
    scanned++;
    try {
      const {stat,file} = await target(env,name,!!f.children);
      assertTarget(f === file);
      if (search) {
        if (stat.size > noteLimit) { skipped++; continue; }
        const text = openMarkdown(app,f)?.editor.getValue() ?? await vault.read(f);
        assertAllowed(allowed);
        assertTarget(f.path === name && vault.getAbstractFileByPath(name) === f);
        bytes += stat.size;
        const found = pattern.exec(text);
        if (found) {
          const hit = excerpt(text,found);
          entries.push({path:name,...hit});
          recordSource(runCtx,{path:name,line:hit.line,ch:hit.column-1,excerpt:found[0],search:true});
        }
        if (bytes >= 32000000) break;
      } else {
        const row = {path:name,type:f.children ? "folder" : "file"};
        if (!f.children) Object.assign(row,{kind:extension(name),size:stat.size,modified:stat.mtimeMs});
        if (media) {
          const refs = links.get(name) || [];
          Object.assign(row,{backlinks:refs.slice(0,32),references:refs.length});
        }
        entries.push(row);
      }
    } catch (_) { assertAllowed(allowed); skipped++; }
  }
  assertAllowed(allowed);
  return {[search ? "results" : "entries"]:entries,scanned,skipped,
    ...(next < rows.length ? {truncated:true,next:{offset:next}} : {})};
}

module.exports = { browseFiles, readMany, readView };
