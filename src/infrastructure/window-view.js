"use strict";

const { mainLeaf } = require("./web-viewer.js");
const { intersect, overlapReport } = require("../core/window-tools.js");
const { plainVaultPath, privateText, invalidNote } = require("../core/vault-operations.js");
const { tabId } = require("./viewer-tabs.js");

const leaves = new WeakMap();
let counter = 0;
const number = n => Math.round(n*100)/100;
function viewId(leaf) {
  if (!leaf) return "";
  if (!leaves.has(leaf)) leaves.set(leaf,"o"+(++counter));
  return leaves.get(leaf);
}
function boxOf(el) {
  if (!el?.isConnected || !el.getClientRects().length) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? {x:number(r.left),y:number(r.top),width:number(r.width),height:number(r.height)} : null;
}
function visiblePath(view,path) {
  return plainVaultPath(path,view.app.vault.configDir);
}
function viewEntries(view,localOnly = false) {
  const w = view.app.workspace, active = mainLeaf(view), entries = [];
  w.iterateAllLeaves(leaf => {
    if (leaf.getRoot() !== w.rootSplit || leaf.parent?.containerEl?.ownerDocument !== view.rootEl.ownerDocument) return;
    const type = leaf.view?.getViewType?.(), path = leaf.view?.file?.path || leaf.getViewState?.().state?.file;
    const allowed = visiblePath(view,path);
    if (!allowed && (type !== "webviewer" || localOnly)) return;
    const body = leaf.view?.contentEl || leaf.view?.containerEl;
    const area = boxOf(body);
    const item = {viewId:viewId(leaf),group:viewId(leaf.parent),type,active:leaf === active,visible:!!area,area,
      ...(allowed ? {path} : {tabId:tabId(leaf)})};
    entries.push({leaf,body,item});
  });
  return entries;
}

function scrollArea(entry) {
  const {body,leaf} = entry;
  if (leaf.view.getMode?.() === "preview") return body.querySelector(".markdown-preview-view") || body;
  if (entry.item?.type === "pdf") return body.querySelector(".pdf-viewer-container") || body.querySelector(".pdf-viewer") || body;
  return body.querySelector(".cm-scroller,.markdown-preview-view") || body;
}

function notePosition(entry,includeSelection = false) {
  const {leaf,body,item} = entry;
  const v = leaf.view, area = scrollArea(entry);
  const line = v.currentMode?.getScroll?.();
  const first = [...body.querySelectorAll(".markdown-preview-section > *, .cm-line,.page[data-page-number]")].find(el => {
    const r = boxOf(el);
    return r && item.area && intersect(r,item.area);
  });
  // The trailing edge of the preceding PDF page can be under the toolbar.
  // Only read the built-in numeric page control of a PDF view.
  const pdf = item.type === "pdf" && body.querySelector(".pdf-toolbar input.pdf-page-input[type=number]");
  const page = pdf && /^[1-9]\d{0,5}$/.test(pdf.value) ? pdf.value : first?.getAttribute("data-page-number");
  const out = {mode:v.getMode?.() || item.type,scroll:{x:number(area.scrollLeft),y:number(area.scrollTop),
    height:area.scrollHeight,visible:area.clientHeight,maxY:Math.max(0,area.scrollHeight-area.clientHeight)},
    ...(Number.isFinite(line) ? {firstVisibleLine:Math.max(1,Math.floor(line)+1)} : {}),
    ...(page && /^\d+$/.test(page) ? {page:Number(page)} : {})};
  const editor = v.editor;
  if (editor && item.type === "markdown" && v.getMode?.() !== "preview") {
    const point = p => ({line:p.line+1,column:p.ch+1});
    out.cursor = point(editor.getCursor());
    out.selections = editor.listSelections().slice(0,32).map(s => ({anchor:point(s.anchor),head:point(s.head)}));
    if (includeSelection) {
      const text = editor.getSelection();
      if (privateText(text) || invalidNote(text)) return {...out,protectedSelection:true};
      out.selection = text.slice(0,12000).replace(/[\uD800-\uDBFF]$/,"");
      out.selectionLength = text.length;
    }
  } else if (includeSelection) {
    const selected = body.ownerDocument.getSelection();
    if (selected?.anchorNode && body.contains(selected.anchorNode) && body.contains(selected.focusNode)) {
      const text = selected.toString();
      if (privateText(text) || invalidNote(text)) return {...out,protectedSelection:true};
      out.selection = text.slice(0,12000).replace(/[\uD800-\uDBFF]$/,"");
      out.selectionLength = text.length;
    }
  }
  return out;
}

function noteLayout(entry) {
  const {body,item} = entry;
  const box = item.area;
  if (!box || item.type !== "markdown") return {};
  const selector = ".sidenote,.marginnote,.margin-note,.side-note,.tufte-sidenote,.tufte-marginnote,[data-sidenote],[data-margin-note],.callout[data-callout=sidenote],.callout[data-callout=margin],.callout[data-callout=marginnote]";
  const markers = [...body.querySelectorAll(selector)].filter(m => !m.parentElement?.closest(selector)).map(boxOf)
    .filter(r => r && r.y < box.y+box.height && r.y+r.height > box.y);
  const objects = [];
  for (const el of body.querySelectorAll("img,svg,canvas,table,.math,.math-block,.MathJax,.mermaid,button")) {
    const r = boxOf(el);
    if (!r || !intersect(box,r) || el.parentElement?.closest("table,.math,.mermaid,button")) continue;
    const kind = el.matches(".math,.math-block,.MathJax") ? "formula" : el.matches(".mermaid,canvas,svg") ? "graphic" : el.localName;
    objects.push({kind,area:r});
    if (objects.length >= 100) break;
  }
  return {marginNotes:{...overlapReport(markers.slice(0,100),box),visibleCount:markers.length,partial:markers.length>100},objects};
}

function ownerWindow(view) {
  try {
    const doc = view.rootEl.ownerDocument;
    if (typeof document === "undefined" || doc !== document || view.app.workspace.rootSplit.containerEl.ownerDocument !== doc) return null;
    const win = require("electron").remote?.getCurrentWindow();
    if (!win || win.isDestroyed() || !win.webContents?.capturePage) return null;
    const rect = win.getContentBounds(), zoom = win.webContents.getZoomFactor();
    return {win,doc,meta:{x:rect.x,y:rect.y,width:window.innerWidth,height:window.innerHeight,
      zoom,dpr:window.devicePixelRatio,focused:win.isFocused(),units:"viewport CSS px, window origin in screen DIP"}};
  } catch (_) { return null; }
}

module.exports = { boxOf, ownerWindow, viewId, viewEntries, notePosition, noteLayout, scrollArea, visiblePath };
