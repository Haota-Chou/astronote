"use strict";

const { bookmarkLookup, webStartHint, autoArguments, autoTool, validAutoAction, webGuidance, webListHint } = require("../core/web-intent.js");
const { searchAddress } = require("../core/web-entry.js");
const { currentPage, mainLeaf, samePage } = require("../infrastructure/web-viewer.js");
const { bookmarkEntries, localEntries, openTabs, pageLinks, searchResults, showEntry, viewerReady } = require("../infrastructure/web-open.js");
const { connectTab } = require("./web-link.js");
const { getCurrentLanguage, tr } = require("../i18n/index.js");
const { usesCli } = require("../core/permissions.js");

const ended = () => ({ error: "The user changed tabs, stopped, or disabled web access. Do not retry." });

function webSession(view, ticket, prompt, hooks, makeBrowser) {
  const controller = new AbortController();
  const budget = { calls: 0, chars: 0, sequence: 0, trace: [] };
  let source = mainLeaf(view), active = currentPage(view), reader, link, busy = false;
  let file = source?.view?.file, counter = 0, operations = 0, blocked = false;
  const results = new Map();
  const { vendorId, context } = hooks.runCtx;
  const textOnly = vendorId !== "codex" && usesCli(vendorId, context.cfg || {});
  const personalBookmarks = bookmarkLookup(prompt);
  let attempted = false;
  const session = {
    auto: true, tool: autoTool, signal: controller.signal, trace: budget.trace,
    rules: webGuidance(prompt, getCurrentLanguage(), textOnly),
    // A lookup, an empty page or a failed call never counts as a body read.
    get noPageText() { return (attempted || budget.trace.length > 0) && budget.chars === 0; },
    packet: "", engaged: false, moving: null, owned: null,
    get anchor() { return active; },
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
      detach();
      if (view._webSession === session) {
        view._webSession = null;
        if (!view._closed) view.renderContextRow();
      }
    },
    async call(input) {
      if (!session.current()) return ended();
      attempted = true;
      const arg = autoArguments(input);
      if (!validAutoAction(arg, prompt)) return { error: "Invalid action or unsafe destination. Use public pages and the listed arguments." };
      if (busy) return { error: "Wait for the current browser operation." };
      if (++operations > 24 || budget.calls >= 16 || budget.chars >= 48000) return { error: "Reading limit reached. Summarize the evidence received." };
      if (!viewerReady(view)) return { error: "Enable the Web viewer core plugin in Obsidian and use the main window." };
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

  function detach() {
    if (link) link.disconnect();
    reader?.close();
    reader = link = null;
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
        ...(row.active ? { active:true } : {}), ...(row.snippet ? { snippet:row.snippet } : {}) };
    });
    return { results:items, contentType: "links_only", hint:items.length ? webListHint(getCurrentLanguage()) :
      type === "find" && personalBookmarks ? "No matching link in Obsidian. Try shorter local keywords with find. Keep personal searches local." :
      type === "search" ? "Try different terms or visit the known public site." : "Try search for public results or visit a known URL." };
  }

  async function go(entry, query = "") {
    if (!session.current()) return ended();
    active = currentPage(view);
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
      return choices(await searchResults(view, page, session.signal, query), "search");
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
    if (arg.action === "tabs") return choices(openTabs(view, arg.query), "tabs");
    if (arg.action === "links") {
      const page = currentPage(view);
      if (!page || blocked) return { error: "Open a page before listing its links." };
      const rows = await pageLinks(view, page, session.signal, arg.query);
      if (!session.current() || !samePage(page, currentPage(view))) return ended();
      return choices(rows, "links");
    }
    // Some models put the entire personal bookmark request in a public
    // search. Resolve that request against saved URLs without fetching pages.
    if (arg.action === "search" && personalBookmarks && bookmarkLookup(arg.query)) {
      hooks.setStatus(tr("Find in Obsidian", "在 Obsidian 中查找"));
      return choices(bookmarkEntries(view, arg.query), "find");
    }
    if (arg.action === "find") {
      hooks.setStatus(tr("Find in Obsidian", "在 Obsidian 中查找"));
      const allowed = () => hooks.runCtx.context.permissionMode !== "chat-only" &&
        view.plugin.settings.permissionMode !== "chat-only" && hooks.runCtx.context.useObsidianVault;
      const rows = await localEntries(view, arg.query, blocked ? null : currentPage(view), session.signal, allowed());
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
    if (arg.action === "open" && arg.ref.startsWith("w")) {
      const entry = results.get(arg.ref);
      if (!entry) return { error: "Stale result. Use the latest refs." };
      if (entry.source === "note" && (hooks.runCtx.context.permissionMode === "chat-only" ||
          view.plugin.settings.permissionMode === "chat-only" || !hooks.runCtx.context.useObsidianVault)) {
        return { error: "Note access ended." };
      }
      if (entry.source === "link") {
        if (!samePage(entry.page, currentPage(view))) return { error: "Stale link. List page links again." };
        const fresh = await pageLinks(view, entry.page, session.signal, entry.title);
        if (!fresh.some(row => row.url === entry.url && row.title === entry.title)) {
          return { error: "Stale link. List page links again." };
        }
      }
      return go(entry);
    }
    return read(arg);
  }
  return session;
}

module.exports = { webSession };
