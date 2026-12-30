"use strict";

const { webStartHint, webListHint } = require("../core/web-intent.js");
const { problem, publicLocation } = require("../core/viewer.js");
const { documentKind } = require("../core/document.js");
const { tabId, tabPage, tabSummary } = require("../infrastructure/viewer-tabs.js");
const { delay, within } = require("../infrastructure/viewer-time.js");
const { currentPage, mainLeaf, samePage } = require("../infrastructure/web-viewer.js");
const { openTabs, searchResults, showEntry } = require("../infrastructure/web-open.js");
const { grantedPage } = require("./web-link.js");
const { getCurrentLanguage, tr } = require("../i18n/index.js");

// Moves keep the original grant, including when switching between a note,
// a PDF and the web viewer. The binding owns the cursor for the current page.
function webNavigation(view, session, target, options) {
  const { hooks, makeBrowser, budget, results, reportAction, access, clearControls, ended, textOnly } = options;
  const { boundPage, observed, detach, endMove } = target;
  const enhanced = session.webEnhanced;
  let counter = 0;

  async function moveWindow(action) {
    if (!session.current() || session.tabs?.background()) return false;
    detach(); clearControls(); results.clear(); session.tabs?.clear();
    session.creating = true; session.arrived = false;
    try {
      return await within(session.signal,6000,() => action(leaf => {session.moving = leaf;}));
    } finally { endMove(); }
  }

  async function openLocal(file,eState) {
    const w = view.app.workspace;
    if (!session.current() || w.rootSplit?.containerEl?.ownerDocument !== view.rootEl?.ownerDocument) return ended();
    clearControls();
    results.clear();
    detach();
    session.tabs?.clear();
    session.creating = true;
    session.arrived = false;
    let ok = false;
    try {
      const type = file.extension.toLowerCase() === "pdf" ? "pdf" : "markdown";
      const existing = w.getLeavesOfType(type).find(l => l.view?.file === file && l.getRoot() === w.rootSplit);
      const leaf = session.moving = existing || w.getLeaf("tab");
      if (!leaf || leaf.getRoot() !== w.rootSplit) return ended();
      ok = await within(session.signal,6000,async () => {
        if (existing) {
          if (leaf !== target.leaf || leaf.isDeferred) await w.revealLeaf(leaf);
          if (!session.current()) return false;
          if (Object.keys(eState).length) leaf.setEphemeralState(eState);
        } else await leaf.openFile(file,{active:true,eState});
        if (!session.current()) return false;
        return mainLeaf(view) === leaf && leaf.view.file === file;
      });
    } finally {
      if (!ok) session.moving = null;
      endMove();
    }
    return ok && session.current() ? {status:"opened",path:file.path} : ended();
  }

  async function dispatchControl(page,invoke) {
    if (!session.current() || !samePage(page,currentPage(view))) return false;
    detach();
    results.clear();
    session.moving = target.leaf;
    session.creating = session.arrived = true;
    try {
      const result = await invoke();
      const deadline = Date.now() + 6000;
      do {
        if (!await delay(session.signal,200)) return false;
        if (!page.guest.isLoadingMainFrame?.()) break;
      } while (Date.now() < deadline);
      const after = observed();
      if (!after || after.guest !== page.guest || new URL(after.url).origin !== new URL(page.url).origin) {
        session.moving = null;
        return false;
      }
      return result === true;
    } finally { endMove(); }
  }

  function choices(rows, type) {
    results.clear();
    const seq = ++counter;
    const heading = type === "search" ? tr("Web search", "搜索网页") :
      type === "tabs" ? tr("Web tabs", "网页标签") : type === "links" ? tr("Page links", "页面链接") :
        tr("Find in Obsidian", "在 Obsidian 中查找");
    const label = tr("{0} · {1} results", "{0} · {1} 个结果", heading, rows.length);
    budget.trace.push(label);
    hooks.addStep?.({ id: "find-" + seq, kind: "read", title: label, detail: "" });
    const items = rows.map((row,i) => {
      const ref = "w" + seq + "-" + (i + 1);
      results.set(ref, { ...row, reusable: type === "tabs" || type === "search" });
      return { ref, source: row.source, title: row.title, host: new URL(row.url).hostname,
        ...(enhanced && row.frameId ? {frameId:row.frameId} : {}),
        ...(enhanced && row.leaf ? {tabId:tabId(row.leaf)} : {}),
        ...(enhanced && (row.source === "link" || row.source === "tab") ? {url:publicLocation(row.url)} : {}),
        ...(row.download ? {download:true} : {}),
        ...(enhanced && documentKind(row.url) ? {kind:documentKind(row.url)} : {}),
        ...(row.active ? { active:true } : {}), ...(row.snippet ? { snippet:row.snippet } : {}) };
    });
    return { results:items, contentType: "links_only", hint:items.length ? webListHint(getCurrentLanguage()) :
      type === "search" ? "Try different terms or visit the known public site." : "Try search for public results or visit a known URL." };
  }

  async function go(entry, query = "") {
    if (!session.current()) return ended();
    if (entry.leaf && target.diverted(tabPage(view,entry.leaf)?.guest)) return problem("unexpected_navigation");
    if (entry.download && !documentKind(entry.url)) return problem("restricted");
    const refusal = await session.navigation.authorize(entry.url);
    if (refusal) return refusal;
    if (entry.page && !samePage(entry.page,boundPage())) return problem("stale_element");
    session.destination = null;
    clearControls();
    detach();
    // A model may compare several entries from one result set. Page links
    // remain tied to the document. New lookups replace the entire ref set.
    if (!entry.reusable) results.clear();
    session.tabs?.clear();
    session.creating = true;
    session.arrived = false;
    let page;
    try {
      page = await showEntry(view, entry, session, query);
    } finally {
      session.creating = false;
    }
    if (!session.current()) return ended();
    const leaf = session.destination;
    if (!page || !leaf || !samePage(page,grantedPage(view,leaf,page.guest))) {
      if (target.page) session.tabs?.select(target.leaf,target.page);
      return problem(!page ? "network_timeout" : "restricted");
    }
    if (!entry.leaf) target.allowArrival(page.guest);
    target.select(leaf, page, !!query);
    if (query) {
      view.renderContextRow();
      const rows = await searchResults(view, page, session.signal, query, enhanced, boundPage);
      if (!session.current() || !samePage(page,boundPage())) return problem("disconnected");
      return choices(rows, "search");
    }
    return read({ action: "read" });
  }

  async function read(arg) {
    if (target.blocked || !session.current()) return { error: "No readable page. Open a result or visit a site first." };
    let reader = target.reader;
    if (!reader) {
      // A new turn has no cursor. Do not silently read and discard page one.
      if (arg.action === "more") return { error: "no_more_text" };
      const page = boundPage();
      if (!page) return { error: "No bound web page.", hint: webStartHint(getCurrentLanguage(), textOnly()) };
      reader = target.attach(page, link => makeBrowser(view, link, hooks, budget));
      if (!reader) return ended();
      view.renderContextRow();
      if (!["read", "title", "selection", "course", "full", "locate"].includes(arg.action)) {
        const initial = await reader.call({ action: "read" });
        if (initial.error) return initial;
      }
    }
    if (arg.action === "course" || arg.action === "full") return { pages: await reader.initial(arg.action, false) };
    return reader.call(arg);
  }

  async function tabAction(arg) {
    const tabs = session.tabs, leaf = tabs.target(arg.tabId);
    if (arg.action === "new_tab") return go({url:new URL(arg.url).href,newTab:true});
    if (arg.action === "tabs") return choices(openTabs(view,arg.query,true),"tabs");
    if (!leaf) return problem("disconnected");
    const dest = tabPage(view,leaf);
    if (target.diverted(dest?.guest) && arg.action !== "close_tab") return problem("unexpected_navigation");
    if (dest && session.navigation.blocked(dest.url) && arg.action !== "close_tab") return problem("denied");
    if (["status","wait","read","frame_read"].includes(arg.action)) {
      const result = await tabs.state(arg);
      if (result.text) reportAction(tr("Read tab","读取标签页"),false,result.text.length);
      return result;
    }
    const page = tabPage(view,leaf);
    if (arg.action === "switch_tab") {
      const row = openTabs(view,null,true).find(r => r.leaf === leaf);
      if (!row) return problem("restricted");
      return go({...row,reveal:true});
    }
    if (!page) return problem("disconnected");
    if (arg.action === "bind") {
      target.select(leaf, page, target.blocked);
      clearControls(); detach();
      return {status:"bound",...tabSummary(view,leaf,page)};
    }
    if (arg.action === "close_tab") {
      if (access.blocked(page,arg)) return problem("denied");
      if (!tabs.mine.has(leaf) && !await session.confirm({
        title:tr("Close web tab","关闭网页标签"),target:page.host,
        detail:tr("This tab may have unsaved input.","此标签页可能有未保存的输入。"),approve:tr("Close tab","关闭标签")},page,"close"))
        return problem("denied");
      if (!session.current() || !samePage(page,tabPage(view,leaf))) return problem("stale_element");
      session.closingTab = true;
      try {
        if (target.leaf === leaf) { detach(); clearControls(); results.clear(); tabs.clear(); }
        leaf.detach();
        await delay(session.signal,150);
      } finally { endMove(); session.closingTab = false; }
      return tabs.find(arg.tabId) ? problem("unavailable") : {status:"closed",tabId:arg.tabId};
    }
    if (!arg.tabId && !samePage(page,boundPage())) return problem("disconnected");
    detach(); clearControls(); results.clear();
    session.moving = leaf; session.creating = session.arrived = true;
    let result;
    try { result = await tabs.travel(arg.action,arg.url,leaf,page); }
    finally {
      // Do not adopt a guest swapped into the same leaf during the wait.
      if (!result || result.error || tabPage(view,leaf)?.guest !== page.guest) session.moving = null;
      endMove();
    }
    if (result.error) return result;
    if (target.leaf !== leaf || target.page?.guest !== page.guest) return problem("disconnected");
    return {...result,...await read({action:"read"})};
  }

  return { moveWindow, openLocal, dispatchControl, choices, go, read, tabAction };
}

module.exports = { webNavigation };
