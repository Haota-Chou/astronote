"use strict";

const { currentPage, mainLeaf } = require("../../infrastructure/web-viewer.js");
const { omissions, takeOmissions } = require("./omit.js");
const { activeTask } = require("../../core/study/tasks.js");
const { supplement } = require("./continuity.js");
const { currentScope } = require("./journal.js");
const { privateText } = require("../../core/private-text.js");
const { canRefer, clean, canRemember, workspaceKey } = require("../../core/study/state.js");
const { foregroundRead } = require("../../core/tools/foreground.js");
const { makePacket, localClock, intentFor, rememberVisit, pickFacts } = require("../../core/study/context.js");
const { publicLocation } = require("../../core/viewer.js");
const { notePosition, boxOf } = require("../../infrastructure/window-view.js");

const bound = new WeakMap();
function allowedFile(view,s,path) {
  const vault = view.app.vault;
  if (!canRefer(s.j.data,s.project,path,vault.configDir)) return false;
  const file = vault.getAbstractFileByPath(path);
  return !!file && !file.children && file.path===path;
}

// The foreground is a candidate, not permission to read an entire file.
// Never ask Obsidian for the last Markdown note behind a web view.
function focusOf(view,s,options) {
  if (!s?.j.data.enabled || s.chat.muted || options.mode==="chat-only") return null;
  try {
    const leaf = mainLeaf(view), v = leaf?.view, type = v?.getViewType?.();
    if (!leaf || leaf.getRoot()!==view.app.workspace.rootSplit ||
        v?.containerEl?.ownerDocument!==view.rootEl?.ownerDocument) return null;
    if (type==="webviewer") {
      if (!options.online) return null;
      const page = currentPage(view);
      const url = page && publicLocation(page.url);
      return url && canRemember(s.j.data,url) ? {web:true,url} : null;
    }
    const file = v?.file;
    if (!options.vault || !file || !allowedFile(view,s,file.path)) return null;
    const note = {path:file.path,kind:clean(file.extension,14)};
    const body = v.contentEl || v.containerEl;
    const area = boxOf(body);
    if (area && (type==="markdown" || type==="pdf")) {
      const position = notePosition({leaf,body,item:{type,area}},options.selection);
      if (position.cursor) note.cursor=position.cursor;
      if (position.page) note.page=position.page;
      if (position.firstVisibleLine) note.firstVisibleLine=position.firstVisibleLine;
      if (position.scroll?.maxY>0) note.readPercent=Math.round(100*position.scroll.y/position.scroll.maxY);
      if (position.selection) {
        const editor = v.editor;
        const anchors = position.cursor && editor ? [editor.getLine(editor.getCursor("from").line),editor.getLine(editor.getCursor("to").line)] :
          [body.ownerDocument.getSelection()?.anchorNode?.parentElement?.closest(".textLayer,p,li,tr,pre")?.textContent];
        if (!anchors.some(privateText)) {
          note.selection=clean(position.selection,1500);
          if (position.selectionLength>1500) note.selectionPartial=true;
        }
      }
    }
    return note;
  } catch (_) { return null; }
}

function observeFocus(view) {
  const s = currentScope(view);
  if (!s) return;
  const vault = workspaceKey(s.root)===workspaceKey(view.getVaultBasePath());
  const item = focusOf(view,s,{vault,mode:view.plugin.settings.permissionMode});
  if (item?.path) rememberVisit(s,{path:item.path,kind:"opened"},view.app.vault.configDir);
}

function captureFocus(view,context,vendor,prompt,ticket,conv) {
  if (!view.plugin.journal || !prompt) return;
  const s = currentScope(view,{vendor,root:context.workspacePath,conv});
  if (!s) return;
  const request = intentFor(prompt);
  const hidden = takeOmissions(s.conv);
  if (!s.j.data.enabled || s.chat.muted) return;
  const online = !!ticket && !ticket.scope?.().localOnly;
  const focus = !request.suppress && request.focus && !hidden.includes("*") && focusOf(view,s,{
    vault:context.useObsidianVault,mode:context.permissionMode,online,selection:request.wantsSelection
  });
  bound.set(context,{today:localClock().today,chatId:s.chatId,id:s.id,focus,online,skip:hidden.includes("*"),ignored:hidden,ignoreWeb:hidden.includes("web"),
    taskId:s.chat.active || "",taskPathVersion:activeTask(s)?.pathVersion || 0,taskEdited:activeTask(s)?.edited || 0,
    pins:s.project.pins.slice(),recent:s.chat.recent.map(r=>({...r})),
    facts:pickFacts(s,prompt).map(({id,updated})=>({id,updated}))});
}

function collectEvidence(view,run,prompt,original) {
  const snapshot=bound.get(original);
  return !run.contextFree && !!snapshot && view.plugin.journal?.data.enabled && !snapshot.skip && !intentFor(prompt).suppress &&
    run.context.permissionMode!=="chat-only";
}

function contextFor(view,run,prompt,original) {
  const {context,conv,vendorId} = run;
  const s = currentScope(view,{conv,vendor:vendorId,root:context.workspacePath});
  const snapshot = bound.get(original || context);
  if (!s || !s.j.data.enabled || !snapshot || s.chatId!==snapshot.chatId || snapshot.id!==s.id || s.chat.muted) return;
  const result = !run.contextFree && !run.browser?.controlScope && makePacket(s,snapshot,prompt,{
    summary:supplement(view,s,prompt,snapshot,context.useObsidianVault),
    pageAnswer:foregroundRead(run),
    publicLookup:run.browser?.publicLookup && !run.browser.fragment && !run.activeNotePath && !run.question?.attachments?.length,
    foregroundUrl:run.browser?.packet && !run.foregroundResult?.result?.error ? run.foregroundResult?.result?.url : undefined,
    vault:context.useObsidianVault,configDir:view.app.vault.configDir,privateOnly:context.permissionMode==="chat-only",
    online:snapshot.online && run.browser?.current?.() && !run.browser.localOnly,
    exists:p=>allowedFile(view,s,p),attachments:run.question?.attachments?.length
  });
  run.study = {scope:s,today:snapshot.today,taskId:snapshot.taskId,fold:s.chat.fold,skipHistory:snapshot.skip || intentFor(prompt).suppress,
    ignored:snapshot.ignored,omitted:!collectEvidence(view,run,prompt,original),packet:result?.packet,ids:result?.ids || [],text:result?.text || ""};
}

function recordContext(run) {
  const record = run.study;
  if (!record || record.omitted) return;
  const {scope:s,packet,ids} = record;
  const current = packet?.current;
  const all=pickFacts(s,"",Infinity);
  const last = {at:Date.now(),ids,used:ids.map(id=>({id,updated:all.find(f=>f.id===id)?.updated})),
    attached:run.activeNotePath || "",attachments:(run.question?.attachments||[]).map(a=>clean(a.name || a.sourcePath || a.web?.host || "",180)).filter(t=>t && canRemember(s.j.data,t)), ...(current ? {current:{path:current.path,url:current.url,page:current.page,
    kind:current.kind,selection:!!current.selection}} : {}),pinned:packet?.pinned || [],recent:packet?.recent || []};
  s.chat.last = last;
  s.j.save();
}

function mayAutoAttach(view,path,prompt="",conv,context,vendor) {
  if (intentFor(prompt).suppress) return false;
  const s = currentScope(view,{conv,root:context?.workspacePath,vendor});
  if (!s) return true;
  if (!s.j.data.enabled || s.chat.muted || !canRefer(s.j.data,s.project,path,view.app.vault.configDir)) return false;
  const snapshot=context && bound.get(context);
  if (snapshot) return snapshot.chatId===s.chatId && snapshot.id===s.id && !snapshot.skip && !snapshot.ignored.includes(path);
  const set=!context && omissions(s.conv);
  return !set || !set.has("*") && !set.has(path);
}

module.exports = { captureFocus, collectEvidence, contextFor, recordContext, focusOf, observeFocus, allowedFile, omissions, mayAutoAttach };
