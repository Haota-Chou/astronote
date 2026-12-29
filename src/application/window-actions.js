"use strict";

const { windowTool, validWindowAction, intersect } = require("../core/window-tools.js");
const { problem } = require("../core/viewer.js");
const { tr } = require("../i18n/index.js");
const { boxOf, ownerWindow, viewEntries, notePosition, noteLayout, scrollArea } = require("../infrastructure/window-view.js");
const { windowPixels, blockedSurface } = require("../infrastructure/window-pixels.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");
const { delay } = require("../infrastructure/web-navigation.js");

function windowActions(view,session,vault,move,report) {
  let serial = 0, version = 0, shot = null, last = "", elements = new Map();
  const w = view.app.workspace;
  let observing, revision = 0;
  const observer = new MutationObserver(() => { revision++; });
  session.signal.addEventListener("abort",() => observer.disconnect(),{once:true});
  const valid = () => session.current() && !session.tabs?.background() && vault.current() && view.plugin.settings.windowActions === true;
  const stale = () => problem("stale_element");
  const denied = () => problem("restricted");
  const owner = () => ownerWindow(view);
  function sample() {
    const host = owner();
    if (!host || !valid()) return null;
    const entries = viewEntries(view,session.vaultLocalOnly), active = entries.find(e => e.item.active);
    if (observing !== active?.body) {
      observer.disconnect();
      observing = active?.body;
      if (observing) observer.observe(observing,{childList:true,subtree:true,characterData:true,attributes:true,
        attributeFilter:["aria-expanded","hidden","disabled","open","data-mode"]});
      revision++;
    }
    const controls = [], raw = [];
    const add = (kind,el,entry,enabled = true) => {
      const rect = boxOf(el);
      if (!rect) return;
      raw.push({kind,el,entry,enabled,rect});
      controls.push({kind,...(entry ? {viewId:entry.item.viewId} : {}),rect,enabled});
    };
    for (const entry of entries) add("tab",entry.leaf.tabHeaderEl,entry);
    if (active?.item.type === "markdown") {
      if (active.leaf.view.getMode?.() !== "preview") add("editor",active.body.querySelector(".cm-content"),active);
      for (const summary of active.body.querySelectorAll("details > summary")) add("details",summary,active);
      for (const fold of active.body.querySelectorAll(".callout-fold,.heading-collapse-indicator")) add("fold",fold,active);
    }
    add("jump_latest",view.rootEl.querySelector(".mais-jump-latest:not([hidden])"));
    add("model_menu",view.modelPillBtnEl);
    add("chat_scroll",view.messagesEl);
    add("session_library",view.libraryBtnEl,null,false);
    const note = active?.item.type === "markdown" ? {...notePosition(active),...noteLayout(active)} : {};
    const state = {window:host.meta,active:active?.item || null,tabs:entries.map(e=>e.item),...note,
      plugin:{chatScrollTop:Math.round(view.messagesEl?.scrollTop || 0),menu:!!(view.activePopoverEl?.isConnected || view.rootEl.querySelector(".mais-popover,.mais-menu"))},
      dialog:blockedSurface(host.doc)};
    const fingerprint = JSON.stringify([state,controls,revision,active?.leaf.view?.file?.stat?.mtime,active?.leaf.view?.editor?.cm?.state?.doc?.length]);
    if (last !== fingerprint) { version++; last = fingerprint; }
    state.version = "r"+version;
    return {host,state,entries,active,controls,raw};
  }
  function expose(s) {
    const seq = ++serial;
    elements.clear();
    const controls = s.controls.map((c,i) => {
      const ref = "ui"+seq+"-"+(i+1);
      elements.set(ref,{...s.raw[i],version:s.state.version});
      return {...c,ref};
    });
    return {...s.state,controls};
  }
  function clear() { elements.clear(); shot = null; }
  async function screenshot(s,arg) {
    clear();
    if (!session.reserveImage()) return problem("unavailable");
    const version = s.state.version;
    const ok = () => valid() && sample()?.state.version === version;
    const result = await windowPixels(s.host,s.active,arg,session.signal,ok);
    if (result.error || !ok()) return result.error ? result : stale();
    const state = expose(s);
    const shotId = (s.active?.item.viewId || "o1")+"-s"+serial;
    shot = {id:shotId,version,at:performance.now(),area:result.region};
    return {...result,shotId,...state};
  }

  async function activate(s,which,direction) {
    if (!which || !which.leaf || !(which.item.type === "markdown" || which.item.type === "pdf" || which.item.type === "webviewer" && !session.vaultLocalOnly)) return denied();
    const leaf = which.leaf, file = leaf.view?.file;
    if (!valid() || direction && (!file || which.item.type !== "markdown")) return denied();
    const moved = await move(async setTarget => {
      const dest = direction ? w.createLeafBySplit(leaf,direction) : leaf;
      if (!dest || dest.getRoot() !== w.rootSplit) return false;
      setTarget(dest);
      if (direction) await dest.openFile(file,{active:true});
      else await w.revealLeaf(dest);
      if (session.signal.aborted || !valid()) return false;
      w.setActiveLeaf(dest,{focus:false});
      return mainLeaf(view) === dest && (!direction || dest.view.file === file);
    });
    return moved ? {status:direction ? "split" : "selected"} : stale();
  }

  function resolve(s,a) {
    if (a.ref) {
      const target = elements.get(a.ref);
      if (!target || target.version !== s.state.version || !target.el.isConnected ||
          !s.raw.some(e => e.el === target.el && e.kind === target.kind && e.entry?.leaf === target.entry?.leaf)) return null;
      return target;
    }
    if (!shot || shot.id !== a.shotId || shot.version !== s.state.version || performance.now()-shot.at > 30000 ||
        !intersect(shot.area,{x:a.x,y:a.y,width:.1,height:.1})) return null;
    const node = s.host.doc.elementFromPoint(a.x,a.y);
    if (!node || node.closest("input,textarea,.modal,.menu,.mais-action-check,.mais-question-card,.mais-stop-circle,.mais-send-circle,.workspace-tab-header-inner-close-button,.cm-widgetBuffer,webview,iframe")) return null;
    const hit = s.raw.find(e => e.el === node || e.el.contains(node));
    return hit && [...elements.values()].some(e => e.el === hit.el && e.kind === hit.kind) ? hit : null;
  }

  async function apply(s,a) {
    if (a.action === "switch_view") return activate(s,s.entries.find(e => e.item.viewId === a.viewId));
    if (a.action === "split") return activate(s,s.active,a.direction);
    if (a.action === "keyboard_press" && a.key === "Escape") {
      view.closePopover?.();
      return {status:"menu_closed"};
    }
    if (a.action === "scroll" || a.action === "keyboard_press") {
      const entry = a.viewId ? s.entries.find(e => e.item.viewId === a.viewId && e.item.visible) : s.active;
      if (!entry || !["markdown","pdf"].includes(entry.item.type)) return denied();
      const node = scrollArea(entry);
      const delta = a.key ? (a.key.startsWith("Page") ? node.clientHeight*.82 : 50)*(a.key.endsWith("Up") ? -1 : 1) : a.dy || 0;
      const top = /Home$/.test(a.key) ? 0 : /End$/.test(a.key) ? node.scrollHeight : node.scrollTop + delta;
      node.scrollTo({left:node.scrollLeft+(a.dx || 0),top,behavior:"instant"});
      return {status:"scrolled",x:node.scrollLeft,y:node.scrollTop};
    }
    const target = resolve(s,a);
    if (!target) return stale();
    const {el,entry,kind,enabled} = target;
    if (!enabled || s.state.dialog) return denied();
    if (a.action === "mouse_hover") {
      el.dispatchEvent(new MouseEvent("mouseover",{bubbles:true,view:window}));
      el.dispatchEvent(new MouseEvent("mouseenter",{view:window}));
      return {status:"hovered",control:kind};
    }
    if (a.action === "keyboard_type") {
      if (kind !== "editor" || entry?.leaf !== s.active?.leaf || !vault.writable()) return denied();
      return vault.insert(entry.leaf,a.text);
    }
    if (kind === "editor" && entry?.leaf === s.active?.leaf && a.shotId) {
      const editor = entry.leaf.view.editor, cm = editor.cm;
      if (!cm?.posAtCoords || !el.contains(s.host.doc.elementFromPoint(a.x,a.y))) return stale();
      const from = cm.posAtCoords({x:a.x,y:a.y});
      let to = from;
      if (a.action === "mouse_drag") {
        if (!intersect(shot.area,{x:a.toX,y:a.toY,width:.1,height:.1}) || !el.contains(s.host.doc.elementFromPoint(a.toX,a.toY))) return stale();
        to = cm.posAtCoords({x:a.toX,y:a.toY});
      }
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return stale();
      const pos = editor.offsetToPos(from);
      const word = a.action === "mouse_double_click" ? cm.state.wordAt(from) : null;
      editor.setSelection(word ? editor.offsetToPos(word.from) : pos,editor.offsetToPos(word ? word.to : to));
      return {status:"selected"};
    }
    if (a.action === "mouse_drag" || a.action === "mouse_double_click" && kind !== "tab") return denied();
    if (kind === "tab") return activate(s,entry);
    if (["jump_latest","model_menu","details","fold"].includes(kind)) {
      if (kind === "model_menu" && el !== view.modelPillBtnEl || el.disabled) return denied();
      el.click();
      return {status:"clicked",control:kind};
    }
    return denied();
  }

  function webRoute(arg) {
    if (session.vaultLocalOnly || !valid()) return null;
    const active = mainLeaf(view);
    if (active?.view?.getViewType?.() !== "webviewer") return null;
    if (arg.viewId) return null;
    if (/^s[1-9]/.test(arg.shotId) || /^a[1-9]/.test(arg.ref)) {
      const mapped = {mouse_click:"click",mouse_hover:"hover",mouse_double_click:"double_click",mouse_drag:"drag",keyboard_type:"fill"};
      const action = mapped[arg.action];
      if (action) return {...arg,action};
    }
    if (arg.action === "screenshot" && arg.scope !== "window") {
      return {action:"capture",...(arg.width ? {x:arg.x,y:arg.y,width:arg.width,height:arg.height} : {})};
    }
    if (arg.action === "scroll" && !arg.viewId) return {...arg};
    if (arg.action === "keyboard_press" && arg.key !== "Escape") return {action:"press",key:arg.key};
    return null;
  }

  async function call(a) {
    if (!valid()) return denied();
    const s = sample();
    if (!s) return problem("unavailable");
    if (a.action === "get_active_view") return {active:s.state.active,version:s.state.version,window:s.state.window};
    if (a.action === "get_window_state") return expose(s);
    if (a.action === "wait_for_change") {
      const until = Date.now()+(a.timeout || 3500);
      let now = s;
      while (now && now.state.version === a.version && Date.now() < until && await delay(session.signal,125)) now = sample();
      return now && valid() ? {changed:now.state.version !== a.version,...expose(now)} : stale();
    }
    if (s.state.dialog) return problem("protected");
    if (a.action === "screenshot") {
      if (a.scope === "browser") return denied();
      if (a.viewId && a.viewId !== s.active?.item.viewId) {
        const item = s.entries.find(e => e.item.viewId === a.viewId);
        if (!item || item.item.type !== "markdown") return denied();
        const result = await activate(s,item);
        if (result.error || !await delay(session.signal,180)) return stale();
        const now = sample();
        if (now?.active?.item.viewId !== a.viewId) return stale();
        return screenshot(now,a);
      }
      return screenshot(s,a);
    }
    const result = await apply(s,a);
    clear();
    if (result.error || !await delay(session.signal,150)) return result;
    const next = sample();
    return next ? {...result,changed:s.state.version !== next.state.version,after:expose(next)} : stale();
  }

  return {clear,webRoute,call,
    valid:a=>validWindowAction(a,vault.writable(),session.visual) && (!session.vaultLocalOnly || a.scope !== "browser"),
    get tool() {return windowTool(vault.writable(),session.visual,!session.vaultLocalOnly);},
    record(a,result) { report(tr("Obsidian window","Obsidian 窗口")+" · "+a.action,!!result.image); }
  };
}

module.exports = { windowActions };
