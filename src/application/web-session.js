"use strict";

const { bookmarkLookup, webStartHint, autoArguments, autoTool, validAutoAction, webGuidance, webListHint } = require("../core/web-intent.js");
const { actionGuidance, controlActions, enhancedBrowserTool, validEnhancedAction } = require("../core/action-tools.js");
const { requestsPublicLookup, publicLookupHint, publicTitleRef, publicTitleHint } = require("../core/web-lookup.js");
const { foregroundHint } = require("../core/web-request.js");
const { documentKind } = require("../core/document.js");
const { interactivePage } = require("./web-interact.js");
const { webDocuments } = require("./web-documents.js");
const { vaultActions } = require("./vault-actions.js");
const { delay, within } = require("../infrastructure/web-navigation.js");
const { searchAddress } = require("../core/web-entry.js");
const { currentPage, mainLeaf, samePage } = require("../infrastructure/web-viewer.js");
const { bookmarkEntries, localEntries, openTabs, pageLinks, searchResults, showEntry, viewerReady } = require("../infrastructure/web-open.js");
const { connectTab } = require("./web-link.js");
const { getCurrentLanguage, tr } = require("../i18n/index.js");
const { usesCli } = require("../core/permissions.js");

const ended = () => ({ error: "The user changed tabs, stopped, or disabled web access. Do not retry." });

function webSession(view, ticket, prompt, hooks, makeBrowser) {
  const controller = new AbortController();
  const { enhanced, localOnly, fragment } = ticket.scope();
  const budget = { calls:0, chars:0, sequence:0, trace:[], maxCalls:enhanced ? 40 : 16, maxChars:enhanced ? 160000 : 48000 };
  let source = mainLeaf(view), active = currentPage(view), reader, link, busy = false;
  let file = source?.view?.file, counter = 0, operations = 0, blocked = false;
  const results = new Map();
  const { vendorId, context } = hooks.runCtx;
  let textOnly = vendorId !== "codex" && usesCli(vendorId, context.cfg || {});
  const personalBookmarks = bookmarkLookup(prompt);
  const publicLookup = enhanced && !localOnly && !hooks.runCtx.question?.attachments?.length && requestsPublicLookup(prompt);
  let attempted = false, refused = false, sawImage = false, actionCount = 0;
  let pageImages = 0, initialHint = "";
  function guidance() {
    const base = webGuidance(prompt,getCurrentLanguage(),textOnly || !!initialHint,true);
    const hint = initialHint || (publicLookup && !textOnly ? publicLookupHint(getCurrentLanguage()) : "");
    return actionGuidance(base,localOnly,!!vault,!textOnly) + (hint ? "\n" + hint : "");
  }
  const session = {
    visual:enhanced && !textOnly,
    reserveImage:() => !textOnly && ++pageImages <= 6,
    auto: true, enhanced, localOnly, fragment, tool: enhanced ? enhancedBrowserTool(!textOnly) : autoTool, signal: controller.signal, trace: budget.trace,
    rules: enhanced ? "" : webGuidance(prompt, getCurrentLanguage(), textOnly),
    // A lookup, an empty page or a failed call never counts as a body read.
    get noPageText() { return (attempted || budget.trace.length > 0) && budget.chars === 0 && !sawImage; },
    packet: "", engaged: false, moving: null, owned: null,
    get anchor() { return active; },
    recordFragment(data) {
      session.engaged = true;
      const label = data.error ? tr("Page unavailable","网页不可用") : fragment === "title"
        ? tr("Web tabs","网页标签") : tr("Read selection","读取选区");
      reportAction(label,false,data.text?.length);
    },
    receivedForeground(action,failed) {
      initialHint = foregroundHint(action,getCurrentLanguage(),failed);
      session.rules = guidance();
    },
    useTextOnly() {
      if (!enhanced || textOnly || !session.current()) return false;
      textOnly = true;
      sawImage = false;
      session.visual = false;
      session.tool = enhancedBrowserTool(false);
      if (vault) session.vaultTool = vault.tool;
      session.rules = guidance();
      return true;
    },
    current() {
      if (controller.signal.aborted || !hooks.isCurrent() || !ticket.valid() || view._webSession !== session) return false;
      if (session.moving) return mainLeaf(view) === source || mainLeaf(view) === session.moving;
      if (mainLeaf(view) !== source || file !== source?.view?.file) return false;
      if (reader) return !!reader.current();
      const now = currentPage(view);
      return active ? samePage(active, now) : !now;
    },
    observe() {
      if (session.creating) {
        const leaf = mainLeaf(view);
        if (leaf === session.moving) session.arrived = true;
        else if (session.moving && (session.arrived || leaf !== source)) session.close();
      } else if (!session.current()) session.close();
    },
    close() {
      if (controller.signal.aborted) return;
      controller.abort();
      session.transport?.close();
      results.clear();
      controls?.clear();
      documents?.clear();
      detach();
      if (view._webSession === session) {
        view._webSession = null;
        if (!view._closed) view.renderContextRow();
      }
    },
    async confirm(spec) {
      if (!enhanced || refused || !session.current() || !view.confirmAction) return false;
      hooks.setStatus?.(tr("Waiting for your choice", "等待你的选择"));
      const approved = await view.confirmAction(spec,session.signal,session.current);
      if (session.current()) hooks.setStatus?.(tr("Running","运行中"));
      if (!approved) refused = true;
      return approved && session.current();
    },
    async call(input) {
      if (!session.current() || localOnly) return ended();
      attempted = true;
      const arg = autoArguments(input);
      if (!(enhanced ? validEnhancedAction(arg,prompt,!textOnly) : validAutoAction(arg,prompt))) return { error: "Invalid action or unsafe destination. Use public pages and the listed arguments." };
      if (busy) return { error: "Wait for the current browser operation." };
      if (++operations > (enhanced ? 64 : 24) || budget.calls >= budget.maxCalls || budget.chars >= budget.maxChars) return { error: "Reading limit reached. Summarize the evidence received." };
      if (!viewerReady(view) && !(enhanced && (arg.action === "document" || documentKind(arg.url)))) return { error: "Enable the Web viewer core plugin in Obsidian and use the main window." };
      session.engaged = true;
      busy = true;
      try {
        const result = await perform(arg);
        return session.current() ? result : ended();
      } catch (_) {
        return session.current() ? { error: "Page unavailable. Try another public result or query. Stop at sign-in." } : ended();
      } finally { busy = false; }
    }
  };
  view._webSession?.close();
  view._webSession = session;
  const controls = enhanced && !localOnly ? interactivePage(view,session,prompt,reportAction,dispatchControl) : null;
  const documents = enhanced && !localOnly ? webDocuments(view,session,reportAction) : null;
  if (documents) budget.readDocument = documents.read;
  const vault = enhanced && vaultActions(view,hooks,session,openLocal);
  if (enhanced) session.rules = guidance();
  if (vault) {
    session.vaultTool = vault.tool;
    session.vaultTrace = vault.trace;
    session.callVault = async input => {
      if (!session.current()) return ended();
      if (busy) return {error:"Wait for the pending operation."};
      busy = session.engaged = true;
      try { return await vault.call(input); } finally { busy = false; }
    };
  }

  function reportAction(title,visual,chars) {
    if (chars) budget.chars += chars;
    if (visual) sawImage = true;
    budget.trace.push(title);
    hooks.addStep?.({id:"web-action-" + ++actionCount,kind:"read",title,detail:""});
  }

  function endMove() {
    session.moving = null;
    session.creating = false;
    source = mainLeaf(view);
    file = source?.view?.file;
    active = currentPage(view);
    blocked = false;
  }

  async function openLocal(target,eState) {
    const w = view.app.workspace;
    if (!session.current() || w.rootSplit?.containerEl?.ownerDocument !== view.rootEl?.ownerDocument) return ended();
    controls?.clear();
    results.clear();
    detach();
    session.creating = true;
    session.arrived = false;
    let ok = false;
    try {
      const type = target.extension.toLowerCase() === "pdf" ? "pdf" : "markdown";
      const existing = w.getLeavesOfType(type).find(l => l.view?.file === target && l.getRoot() === w.rootSplit);
      const leaf = session.moving = existing || w.getLeaf("tab");
      if (!leaf || leaf.getRoot() !== w.rootSplit) return ended();
      ok = await within(session.signal,6000,async () => {
        if (existing) {
          if (leaf !== source || leaf.isDeferred) await w.revealLeaf(leaf);
          if (!session.current()) return false;
          if (Object.keys(eState).length) leaf.setEphemeralState(eState);
        } else await leaf.openFile(target,{active:true,eState});
        if (!session.current()) return false;
        if (mainLeaf(view) !== leaf) w.setActiveLeaf(leaf,{focus:false});
        return mainLeaf(view) === leaf && leaf.view.file === target;
      });
    } finally {
      if (!ok) session.close();
      endMove();
    }
    return session.current() ? {status:"opened",path:target.path} : ended();
  }

  async function dispatchControl(page,invoke) {
    if (!session.current() || !samePage(page,currentPage(view))) return false;
    detach();
    results.clear();
    session.moving = source;
    session.creating = session.arrived = true;
    try {
      const result = await invoke();
      const deadline = Date.now() + 6000;
      do {
        if (!await delay(session.signal,200)) return false;
        if (!page.guest.isLoadingMainFrame?.()) break;
      } while (Date.now() < deadline);
      const after = currentPage(view);
      if (mainLeaf(view) !== source || !after || after.guest !== page.guest || new URL(after.url).origin !== new URL(page.url).origin) {
        session.close();
        return false;
      }
      return result === true;
    } finally { endMove(); }
  }

  function detach() {
    if (link) link.disconnect();
    reader?.close();
    reader = link = null;
  }

  function choices(rows, type, query) {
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
        ...(enhanced && documentKind(row.url) ? {kind:documentKind(row.url)} : {}),
        ...(row.active ? { active:true } : {}), ...(row.snippet ? { snippet:row.snippet } : {}) };
    });
    // Preserve the host order and every ref. A matching title is a hint, never permission to visit.
    const match = publicLookup && !textOnly && type === "search" && publicTitleRef(items,query,prompt);
    if (match) return { results:items, contentType:"links_only", hint:publicTitleHint(match,getCurrentLanguage()) };
    return { results:items, contentType: "links_only", hint:items.length ? webListHint(getCurrentLanguage()) :
      type === "find" && personalBookmarks ? "No matching link in Obsidian. Try shorter local keywords with find. Keep personal searches local." :
      type === "search" ? "Try different terms or visit the known public site." : "Try search for public results or visit a known URL." };
  }

  async function go(entry, query = "") {
    if (!session.current()) return ended();
    active = currentPage(view);
    controls?.clear();
    detach();
    // A model may compare several entries from one result set. Page links
    // remain tied to the document. New lookups replace the entire ref set.
    if (!entry.reusable) results.clear();
    session.creating = true;
    session.arrived = false;
    let page;
    try {
      page = await showEntry(view, entry, session, query);
    } finally {
      session.creating = false;
    }
    if (!ticket.valid() || controller.signal.aborted || !hooks.isCurrent()) return ended();
    const leaf = mainLeaf(view);
    if (!page && leaf !== source && leaf !== session.owned && leaf !== entry.leaf) {
      session.close();
      return ended();
    }
    source = leaf;
    file = leaf?.view?.file;
    active = currentPage(view);
    blocked = !page || !samePage(active, page) || !!query;
    if (!page || !samePage(active, page)) return { error: "Page did not load or redirected. Do not read a login screen. Try a different entry." };
    if (query) {
      view.renderContextRow();
      return choices(await searchResults(view, page, session.signal, query, enhanced), "search",query);
    }
    return read({ action: "read" });
  }

  async function read(arg) {
    if (blocked || !session.current()) return { error: "No readable page. Open a result or visit a site first." };
    if (!reader) {
      const page = currentPage(view);
      if (!page) return { error: "No visible web page.", hint: webStartHint(getCurrentLanguage(), textOnly) };
      link = connectTab(view, page, true);
      if (!link) return ended();
      reader = makeBrowser(view, link, hooks, budget);
      view.renderContextRow();
      if (!["read", "course", "full", "locate"].includes(arg.action)) {
        const initial = await reader.call({ action: "read" });
        if (initial.error) return initial;
      }
    }
    if (arg.action === "course" || arg.action === "full") return { pages: await reader.initial(arg.action, false) };
    return reader.call(arg);
  }

  async function perform(arg) {
    if (controls && controlActions.includes(arg.action)) {
      if (blocked) return {error:"Open a result first."};
      return controls.call(arg);
    }
    if (documents && (arg.action === "document" || arg.action === "visit" && documentKind(arg.url))) {
      if (arg.url) return documents.read(arg,{url:arg.url,page:blocked ? null : currentPage(view)});
      if (arg.ref.startsWith("d")) return documents.read(arg);
      if (arg.ref.startsWith("p")) return reader ? reader.readDocument(arg) : {error:"Read the page first."};
    }
    if (documents && arg.action === "read" && !blocked) {
      const page = currentPage(view);
      if (documentKind(page?.url)) return documents.read(arg,{url:page.url,page});
    }
    if (arg.action === "tabs") return choices(openTabs(view, arg.query, enhanced), "tabs");
    if (arg.action === "links") {
      const page = currentPage(view);
      if (!page || blocked) return { error: "Open a page before listing its links." };
      const rows = await pageLinks(view, page, session.signal, arg.query, enhanced);
      if (!session.current() || !samePage(page, currentPage(view))) return ended();
      return choices(rows, "links");
    }
    // Some models put the entire personal bookmark request in a public
    // search. Resolve that request against saved URLs without fetching pages.
    if (arg.action === "search" && personalBookmarks && bookmarkLookup(arg.query)) {
      hooks.setStatus(tr("Find in Obsidian", "在 Obsidian 中查找"));
      return choices(bookmarkEntries(view, arg.query, enhanced), "find");
    }
    if (arg.action === "find") {
      hooks.setStatus(tr("Find in Obsidian", "在 Obsidian 中查找"));
      const allowed = () => hooks.runCtx.context.permissionMode !== "chat-only" &&
        view.plugin.settings.permissionMode !== "chat-only" && hooks.runCtx.context.useObsidianVault;
      const rows = await localEntries(view, arg.query, blocked ? null : currentPage(view), session.signal, allowed(), enhanced);
      if (!session.current()) return ended();
      return choices(allowed() ? rows : rows.filter(r => r.source !== "note"), "find");
    }
    if (arg.action === "search") {
      hooks.setStatus(tr("Web search", "搜索网页"));
      const query = arg.query.trim();
      return go({ url: searchAddress(query) }, query);
    }
    hooks.setStatus(tr("Reading page…", "正在读取网页…"));
    if (arg.action === "visit") return go({ url: new URL(arg.url).href });
    if ((arg.action === "open" || arg.action === "document") && arg.ref.startsWith("w")) {
      const entry = results.get(arg.ref);
      if (!entry) return { error: "Stale result. Use the latest refs." };
      if (entry.source === "note" && (hooks.runCtx.context.permissionMode === "chat-only" ||
          view.plugin.settings.permissionMode === "chat-only" || !hooks.runCtx.context.useObsidianVault)) {
        return { error: "Note access ended." };
      }
      if (entry.source === "link") {
        if (!samePage(entry.page, currentPage(view))) return { error: "Stale link. List page links again." };
        const fresh = await pageLinks(view, entry.page, session.signal, entry.title, enhanced);
        if (!fresh.some(row => row.url === entry.url && row.title === entry.title)) {
          return { error: "Stale link. List page links again." };
        }
      }
      if (documents && (documentKind(entry.url) || arg.action === "document")) return documents.read(arg,entry);
      return go(entry);
    }
    return read(arg);
  }
  return session;
}

module.exports = { webSession };
