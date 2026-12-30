"use strict";

const { privateText } = require("../core/private-text.js");
const { entryUrl } = require("../core/web-entry.js");
const { labelText } = require("../core/web-browse.js");
const { publicLocation, problem } = require("../core/viewer.js");
const { mainLeaf, samePage } = require("./web-viewer.js");
const { contentsFor, runGuest } = require("./viewer-guest.js");
const { delay, within } = require("./viewer-time.js");

const handles = new WeakMap();
let issued = 0;

function tabId(leaf) {
  if (!leaf) return "";
  const guest = leaf.view?.containerEl?.querySelector?.("webview");
  const old = handles.get(leaf);
  // A reused leaf can host a different guest. Never recycle an old handle.
  if (!old || guest !== old.guest) handles.set(leaf,{id:"t" + ++issued,guest});
  return handles.get(leaf).id;
}
function tabPage(view,leaf) {
  try {
    if (!leaf || leaf.getRoot() !== view.app.workspace.rootSplit || leaf.view?.getViewType?.() !== "webviewer") return null;
    if (view.app.workspace.getLeavesOfType && !view.app.workspace.getLeavesOfType("webviewer").includes(leaf)) return null;
    const guest = leaf.view.containerEl.querySelector("webview");
    if (!guest?.isConnected || guest.ownerDocument !== view.rootEl.ownerDocument || !guest.executeJavaScript) return null;
    const url = guest.getURL(), u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
    return {guest,url,host:u.hostname};
  } catch (_) { return null; }
}
function tabSummary(view,leaf,page) {
  const raw = page.guest.getTitle?.() || "";
  const title = privateText(raw) ? "" : labelText(raw).slice(0,140);
  return {tabId:tabId(leaf),url:publicLocation(page.url),host:page.host,
    title:/https?:\/\/|[?&#]\w+=/i.test(title) ? "" : title,background:mainLeaf(view) !== leaf,
    loading:!!page.guest.isLoadingMainFrame?.()};
}

function examineTab(tree,a) {
  if (tree.error) return {code:tree.error};
  const f = tree.frame(a.frameId);
  if (!f) return {code:"restricted"};
  const state = {version:tree.version,ready:f.doc.readyState,frameId:f.id,viewport:tree.viewport};
  const query = a.query?.trim().toLowerCase();
  if (a.action === "wait" && a.until === "control") {
    state.found = tree.entries.some(({el,f:where}) => f === where && el.matches("button,[role=button],a,input,summary,[role=tab],select") &&
      tree.visible(el) && !tree.sensitiveField(el) && !tree.privateNode(el.parentElement) && !tree.aggregatesPrivate(el) && tree.clean(el.getAttribute("aria-label") || el.placeholder || el.innerText).toLowerCase().includes(query));
    return state;
  }
  if (a.action !== "read" && a.action !== "frame_read" && !(a.action === "wait" && query)) return state;
  const start = a.offset || 0;
  let text = "", cut = false, offset = 0, match = !query;
  const ignore = "script,style,noscript,template,input,textarea,select,button,svg,canvas,video,object,iframe,[hidden],[role=textbox],[aria-hidden=true],[contenteditable],[inert]";
  const roots = f.roots,code=tree.sourceView(f.doc);
  for (const root of roots) {
    const walker = f.doc.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const p = walker.currentNode.parentElement;
      if (!p || p!==code && (p.closest(ignore) || tree.blockedForm(p) || tree.privateNode(p) || !tree.visible(p))) continue;
      const value = p===code ? walker.currentNode.data : walker.currentNode.data.replace(/\s+/g," ").trim();
      if (!value || tree.confidential(value)) continue;
      const s = value + "\n";
      if (query && !match && s.toLowerCase().includes(query)) match = true;
      if (match && offset+s.length > start) text += s.slice(Math.max(0,start-offset));
      offset += s.length;
      if (text.length > 12000) { cut = true; break; }
    }
    if (cut) break;
  }
  if (a.action === "wait") return {...state,found:match};
  if (tree.confidential(text)) return {code:"protected"};
  const chunk = text.slice(0,12000).replace(/[\uD800-\uDBFF]$/,"");
  return {...state,found:match,text:chunk,partial:cut || tree.partial,...(cut ? {next:{action:a.action,frameId:f.id,offset:offset-text.length+chunk.length}} : {})};
}

function viewerTabs(view,session) {
  const w = view.app.workspace;
  const mine = new WeakSet(), stamps = new WeakMap();
  let binding = null;
  function find(key) {
    return w.getLeavesOfType("webviewer").find(l => l.getRoot() === w.rootSplit && handles.get(l)?.id === key && tabId(l) === key);
  }
  function select(leaf,page) {
    if (!page || !leaf) return;
    if (!binding || binding.leaf !== leaf || !samePage(binding.page,page)) binding = {leaf,page};
    tabId(leaf);
  }
  const target = id => id ? find(id) : binding?.leaf || session.targetLeaf;
  const valid = () => !!binding && samePage(binding.page,tabPage(view,binding.leaf));
  const background = () => !!binding && mainLeaf(view) !== binding.leaf;
  async function state(a) {
    const leaf = target(a.tabId);
    if (!leaf) return problem("disconnected");
    const start = Date.now(), wait = a.action === "wait", until = a.until || (a.query ? "text" : "load");
    const before = stamps.get(leaf);
    do {
      const page = tabPage(view,leaf);
      if (page && !session.signal.aborted) {
        if (!a.tabId && !samePage(binding?.page,page)) return problem("disconnected");
        if (a.tabId && tabId(leaf) !== a.tabId) return problem("stale_element");
        const summary = tabSummary(view,leaf,page);
        if (!summary.loading) {
          const data = await runGuest(page,session.signal,examineTab,a);
          if (!session.current() || !samePage(page,tabPage(view,leaf))) return problem("stale_element");
          if (data?.code && data.code !== "loading") return {...problem(data.code),tabId:summary.tabId};
          if (data && !data.code) {
            const value = {...summary,...data};
            if (value.next) value.next.tabId = summary.tabId;
            const fresh = !before || before.url !== page.url || before.epoch !== data.version.split("/")[0];
            if (!wait || (until === "navigation" ? fresh : until === "load" ? data.ready === "complete" : data.found)) {
              stamps.set(leaf,{url:page.url,epoch:data.version.split("/")[0]});
              return value;
            }
          }
        } else if (!wait) return {...summary,...problem("loading")};
      }
      if (!wait || !await delay(session.signal,210)) break;
    } while (session.current() && Date.now()-start < (a.timeout || 7000));
    return problem(session.signal.aborted ? "stopped" : wait ? "network_timeout" : "disconnected");
  }

  function clear() { binding = null; }
  async function travel(action,dest,leaf,page) {
    if (!samePage(page,tabPage(view,leaf))) return problem("disconnected");
    if (!page || !session.current() || !entryUrl(page.url,true,true) || page.guest.isLoadingMainFrame?.()) return problem("restricted");
    const {guest} = page;
    const wc = contentsFor(guest);
    const history = wc?.navigationHistory;
    let url = dest || page.url;
    if (action === "back" || action === "forward") {
      if (!history) return problem("unavailable");
      const i = history.getActiveIndex() + (action === "back" ? -1 : 1);
      if (i < 0 || i >= history.length()) return problem("unavailable");
      const entry = history.getEntryAtIndex(i);
      if (!entry?.url || !entryUrl(entry.url,true,true)) return problem("restricted");
      url = entry.url;
    }
    if (!dest && (session.unsafeHistory?.has(leaf) || !entryUrl(url,true))) return problem("submitted");
    const refusal = await session.navigation.authorize(url);
    if (refusal) return refusal;
    if (session.signal.aborted || !session.current()) return problem("stopped");
    if (!samePage(page,tabPage(view,leaf))) return problem("stale_element");
    let started = false;
    const start = () => { started = true; };
    guest.addEventListener("did-start-loading",start);
    try {
      if (action === "navigate") {
        const ok = await within(session.signal,14000,async () => { await guest.loadURL(dest); return true; });
        if (!ok) return problem("network_timeout");
      } else if (action === "reload") guest.reload();
      else if (action === "back") guest.goBack();
      else guest.goForward();
      const until = Date.now()+12000;
      while (await delay(session.signal,135) && Date.now() < until) {
        if (!session.current()) return problem("stopped");
        const current = tabPage(view,leaf);
        if (current && current.guest !== guest || !guest.isConnected) return problem("disconnected");
        if (current?.guest === guest && !guest.isLoadingMainFrame?.() && (started || current.url !== page.url || action === "navigate")) {
          if (new URL(current.url).origin !== new URL(url).origin || !entryUrl(current.url,true)) return problem("restricted");
          select(leaf,current);
          return {status:"loaded",...tabSummary(view,leaf,current)};
        }
      }
      return problem("network_timeout");
    } finally { guest.removeEventListener("did-start-loading",start); }
  }

  return {select,clear,target,valid,background,find,state,travel,mine,get bound() {return binding;}};
}

module.exports = { tabId, tabPage, tabSummary, viewerTabs };
