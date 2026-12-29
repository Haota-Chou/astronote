"use strict";

const { privateText } = require("../core/private-text.js");
const { isolated, viewerSource } = require("./viewer-runtime.js");

const { entryUrl, isSearch, listEntries, localMatches, noteEntries, searchEntry } = require("../core/web-entry.js");
const { readNoteReference } = require("./note-reference.js");
const { sensitive } = require("../core/web-browse.js");
const { currentPage, guardedRead, mainLeaf, samePage } = require("./web-viewer.js");
const { tabPage } = require("./viewer-tabs.js");
const { delay, within } = require("./web-navigation.js");

function viewerReady(view) {
  const { app } = view, workspace = app.workspace;
  return workspace?.rootSplit?.containerEl?.ownerDocument === view.rootEl?.ownerDocument &&
    app.internalPlugins?.getPluginById?.("webviewer")?.enabled !== false;
}

function tabs(view, documents = false) {
  const w = view.app.workspace;
  const rows = [];
  for (const leaf of w.getLeavesOfType("webviewer")) {
    if (leaf.getRoot() !== w.rootSplit) continue;
    const state = leaf.getViewState().state;
    const actual = tabPage(view,leaf);
    const url = entryUrl(actual?.url || state?.url, true, documents);
    if (url) rows.push({ source: "tab", leaf, title: actual?.guest.getTitle?.() || state?.title || leaf.getDisplayText?.() || new URL(url).hostname, url });
  }
  return rows;
}

function bookmarkEntries(view, query, documents = false) {
  return localMatches(query, bookmarks(view, documents));
}

function bookmarks(view, documents = false) {
  const items = view.app.internalPlugins?.getPluginById?.("bookmarks")?.instance?.items;
  if (!Array.isArray(items)) return [];
  const queue = items.slice(0, 600), rows = [];
  for (let i = 0; i < queue.length && i < 600; i++) {
    const item = queue[i];
    if (Array.isArray(item?.items)) queue.push(...item.items.slice(0, 600 - queue.length));
    if (item?.type !== "url") continue;
    const url = entryUrl(item.url, false, documents);
    if (url) rows.push({ source: "bookmark", title: item.title || new URL(url).hostname, url });
  }
  return rows;
}

// Fixed guest code. It returns link labels, not the source document, input
// values, surrounding notes, cookies or account information.
function linksInView(search, documents) {
  if (!document.body || document.readyState === "loading" ||
      /\/(?:login|signin|payment|checkout|oauth2?|captcha|sso)(?:[/.]|$)/i.test(location.pathname) ||
      !documents && [...document.querySelectorAll("input[type=password]")].some(el => el.getClientRects().length)) return [];
  const results = [];
  const selector = search ? "#b_results .b_algo h2 a[href], #b_results .b_algo .b_title a[href]" : "a[href]";
  let visited = 0;
  for (const a of document.querySelectorAll(selector)) {
    if (++visited > 1200 || results.length >= (search ? 14 : 200)) break;
    if (a.hasAttribute("download") && (!documents || !/\.(?:pdf|docx|xlsx|pptx|csv)$/i.test(a.pathname))) continue;
    if (!a.getClientRects().length || a.closest("[hidden],[inert],[aria-hidden=true],[aria-disabled=true],form,[role=textbox],[contenteditable],dialog,[aria-modal=true],details:not([open]) > :not(summary),.b_ad,.b_adTop,.b_adBottom,[ping]")) continue;
    let visible = true;
    for (let p = a; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (css.visibility !== "visible" || css.opacity === "0" || css.display === "none") { visible = false; break; }
    }
    const title = a.innerText?.trim() || a.getAttribute("aria-label") || a.title;
    if (!visible || privacy.aggregatesPrivate(a) || !title || privacy.unsafe(title) || title.length > 180 || a.href.length > 4096) continue;
    const snippet = search ? a.closest(".b_algo")?.querySelector(".b_caption p, .b_lineclamp2, .b_lineclamp3") : null;
    results.push({ title, url: a.href, snippet: snippet?.getClientRects().length && !privacy.aggregatesPrivate(snippet) ? privacy.text(snippet.innerText,260) : "" });
  }
  return results;
}

async function anchors(view, page, signal, search, documents) {
  const script = viewerSource(linksInView) + "(" + JSON.stringify(!!search) + "," + JSON.stringify(!!documents) + ")";
  const { result } = await guardedRead(view, page, signal, guest => isolated(guest,script));
  return Array.isArray(result) ? result.slice(0, 200) : [];
}

function openTabs(view, query, documents = false) {
  const current = mainLeaf(view);
  const rows = tabs(view, documents).map(row => ({ ...row, active: current === row.leaf }));
  rows.sort((a, b) => Number(b.active) - Number(a.active));
  return listEntries(rows, query, documents);
}

async function pageLinks(view, active, signal, query, documents = false) {
  if (!active) return [];
  const origin = new URL(active.url).origin;
  const rows = [];
  for (const item of await anchors(view, active, signal, false, documents)) {
    const url = entryUrl(item?.url, true, documents);
    if (!url || url === active.url || (new URL(url).origin !== origin && !entryUrl(url, false, documents))) continue;
    rows.push({ title: item.title, source: "link", url, page: active });
  }
  return listEntries(rows, query, documents);
}

async function localEntries(view, query, active, signal, canReadNotes, documents = false) {
  const rows = [...tabs(view, documents), ...bookmarks(view, documents)];
  if (active) {
    rows.push(...await pageLinks(view, active, signal, query, documents));
  } else if (canReadNotes) {
    const leaf = mainLeaf(view);
    const file = leaf?.view?.getViewType?.() === "markdown" ? leaf.view.file : null;
    if (file?.extension === "md" && file.stat?.size < 2e6) {
      const source = await within(signal, 2000, () => readNoteReference(view,file,() => !signal?.aborted && leaf.view.file === file && mainLeaf(view) === leaf));
      if (typeof source === "string" && leaf.view.file === file && mainLeaf(view) === leaf) {
        for (const item of noteEntries(source, documents)) rows.push({ ...item, source: "note" });
      }
    }
  }
  return localMatches(query, rows.filter(row => !privateText(row.title) && !privateText(row.snippet)));
}

async function searchResults(view, page, signal, query, documents = false) {
  if (!isSearch(page.url, query)) return [];
  const until = Date.now() + 2100;
  do {
    const entries = new Map();
    for (const row of await anchors(view, page, signal, true, documents)) {
      const item = searchEntry(row, documents);
      if (item) entries.set(item.url, { ...item, source: "search" });
    }
    if (entries.size) return [...entries.values()].slice(0, 10);
  } while (Date.now() < until && samePage(page, currentPage(view)) && await delay(signal, 200));
  return [];
}

function destinationMatches(raw, target, search) {
  if (search) return isSearch(raw, search);
  if (!entryUrl(raw, true)) return false;
  const from = new URL(target), to = new URL(raw);
  if (to.origin === from.origin) return true;
  return to.protocol === "https:" && !from.port && !to.port &&
    to.hostname.replace(/^www\./,"") === from.hostname.replace(/^www\./,"");
}

// Never overwrite a user's tab. Only a tab created by *this turn* may be
// reused as the model goes from search to a result or tries a new query.
async function showEntry(view, entry, session, query = "") {
  const w = view.app.workspace, { signal } = session;
  if (!viewerReady(view) || !session.current()) return null;
  const before = mainLeaf(view);
  const existing = !entry.newTab && tabs(view).find(row => row.url === entry.url && (!entry.leaf || row.leaf === entry.leaf));
  if (entry.leaf && !existing) return null;
  const reuse = !entry.newTab && before && before === session.owned && before.view?.getViewType?.() === "webviewer";
  const leaf = existing?.leaf || (reuse ? before : w.getLeaf("tab"));
  if (!leaf || leaf.getRoot() !== w.rootSplit) return null;
  if (!existing) { session.owned = leaf; session.tabs?.mine.add(leaf); }
  session.moving = leaf;
  const visible = () => session.current() && mainLeaf(view) === leaf;
  try {
    const opened = await within(signal, 4200, async () => {
      if (!existing) await leaf.setViewState({ type:"webviewer", state:{url:entry.url}, active:true });
      else if (leaf !== before || leaf.isDeferred) await w.revealLeaf(leaf);
      if (!session.current() || (mainLeaf(view) !== before && mainLeaf(view) !== leaf)) return false;
      if (mainLeaf(view) !== leaf) w.setActiveLeaf(leaf, { focus: false });
      return true;
    });
    if (!opened || !visible()) return null;
    const until = Date.now() + 9500;
    let candidate = null;
    while (visible() && Date.now() < until) {
      const page = currentPage(view);
      if (page && !page.guest.isLoadingMainFrame?.() && destinationMatches(page.url, entry.url, query) &&
          (!reuse || existing || page.url === entry.url || !samePage(page, session.anchor))) {
        if (samePage(page, candidate)) return page;
        candidate = page;
      } else candidate = null;
      if (!await delay(signal, 110)) break;
    }
    return null;
  } finally {
    session.moving = null;
  }
}

module.exports = { bookmarkEntries, localEntries, openTabs, pageLinks, searchResults, showEntry, viewerReady };
