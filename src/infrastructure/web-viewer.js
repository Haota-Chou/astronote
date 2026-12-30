"use strict";

const { privateText } = require("../core/private-text.js");
const { isolated, viewerSource } = require("./viewer-runtime.js");

// Only the most recent tab in this window's main workspace is eligible. A
// background web tab must never stand in for the file the user is looking at.
function mainLeaf(view) {
  const w = view.app?.workspace;
  if (!w || view._closed) return null;
  const doc = view.rootEl?.ownerDocument;
  const root = doc === w.rootSplit?.containerEl?.ownerDocument ? w.rootSplit : undefined;
  let leaf;
  try { leaf = w.getMostRecentLeaf?.(root) ?? w.activeLeaf; }
  catch (_) { return null; }
  return leaf || null;
}

function foregroundWebView(view) {
  const doc = view.rootEl?.ownerDocument;
  const page = mainLeaf(view)?.view;
  if (page?.getViewType?.() !== "webviewer" || !doc || page.containerEl?.ownerDocument !== doc) return null;
  const container = page.contentEl || page.containerEl;
  return container?.isConnected && container.getClientRects().length ? container : null;
}

function currentPage(view) {
  const container = foregroundWebView(view);
  if (!container) return null;
  try {
    const guest = container.querySelector("webview");
    if (!guest?.isConnected || !guest.getClientRects().length || !guest.executeJavaScript) return null;
    const url = guest.getURL();
    const address = new URL(url);
    if (!["http:", "https:"].includes(address.protocol) || address.username || address.password) return null;
    // The full address is only a short-lived navigation guard. No query
    // string, fragment or path is put into the quote, log or model prompt.
    return { guest, url, host: address.hostname };
  } catch (_) {
    return null; // Web viewer is still mounting or the tab has just closed.
  }
}

function samePage(a, b) {
  return !!a && !!b && a.guest === b.guest && a.url === b.url;
}

// Runs verbatim in the visible guest on explicit user action. No page data,
// prompts, URLs or selectors from the caller are interpolated into the script.
function extractVisibleText(part) {
  if (!document.body || document.readyState === "loading") return null;
  if (privacy.challenge(document)) return null;
  if (part) {
    if (part === "title") return privacy.text(document.title,140);
  }
  const ignore = "script, style, noscript, template, iframe, object, embed, canvas, svg, audio, video, " +
    "input, textarea, select, button, [role=textbox], [contenteditable]:not([contenteditable=false]), " +
    "[data-private],[data-sensitive],[data-redact],[data-confidential],[hidden], [inert], [aria-hidden=true]";
  const selection = window.getSelection();
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
  if (part === "selection" && !range) return null;
  if (document.activeElement?.closest("input, textarea, [contenteditable=true], [role=textbox], iframe")) return null;
  const main = document.querySelector("main, [role=main]");
  const scope = range?.commonAncestorContainer;
  // A selection far down a long course page need not walk the entire page.
  const root = scope ? (scope.nodeType === Node.TEXT_NODE ? scope.parentElement : scope)
    : main?.getClientRects().length ? main : document.body;
  if (!root?.closest || root.closest(ignore) || privacy.blockedForm(root)) return null;
  const hidden = el => {
    const s = getComputedStyle(el);
    return s.display === "none" || s.visibility !== "visible" || s.opacity === "0" || s.contentVisibility === "hidden";
  };
  for (let el = root; el; el = el.parentElement) if (hidden(el)) return null;
  const skip = range ? ignore : ignore + ", nav, footer, aside, [role=navigation], [role=banner], [role=button]";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
    if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
    if (node.localName === "form" && privacy.blockedForm(node) || node.matches(skip) || hidden(node)) return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT;
  });
  let text = "", block, line = false, count = 0;
  const probe = document.createRange();
  for (let node = walker.nextNode(); node && text.length <= 6000; node = walker.nextNode()) {
    if (++count > 24000) return null;
    if (node.nodeType !== Node.TEXT_NODE) {
      if (node.tagName === "BR") line = true;
      continue;
    }
    if (range && !range.intersectsNode(node)) continue;
    if (privacy.protectedBlock(node.parentElement) || privacy.unsafe(node.data)) {
      if (range) return null;
      continue;
    }
    const start = range?.startContainer === node ? range.startOffset : 0;
    const end = range?.endContainer === node ? range.endOffset : node.length;
    if (end <= start) continue;
    probe.setStart(node, start);
    probe.setEnd(node, end);
    if (!probe.getClientRects().length) continue;
    const row = node.parentElement.closest("p, li, div, tr, h1, h2, h3, h4, h5, h6, pre, section, article, blockquote, dt, dd");
    const fragment = node.data.slice(start, end).replace(/\s+/g, " ");
    if (text && (line || row !== block)) text = text.trimEnd() + "\n";
    text += !text || line || row !== block ? fragment.trimStart() : fragment;
    line = false;
    block = row;
  }
  const body = text.trim();
  if (!body || privacy.unsafe(body)) return null;
  if (part === "selection") return body.slice(0, 6001);
  return { title: privacy.text(document.title,140), text: body.slice(0, 6001), selection: !!range };
}

const script = viewerSource(extractVisibleText) + "()";
const checkScript = viewerSource(extractVisibleText) + '("check")';

async function guardedRead(view, page, signal, read, timeout = 3500, resolvePage = () => currentPage(view)) {
  if (!samePage(page, resolvePage())) return { error: "changed" };
  const { guest } = page;
  const win = guest.ownerDocument.defaultView;
  let timer, changed = false, cancel;
  const stopped = new Promise(resolve => { cancel = () => resolve(null); });
  const invalidate = ev => {
    if (ev.isMainFrame === false) return;
    changed = true;
    cancel();
  };
  const events = ["did-start-navigation", "did-navigate-in-page", "destroyed"];
  try {
    if (signal?.aborted || guest.isLoadingMainFrame?.()) return { error: "changed" };
    for (const event of events) guest.addEventListener(event, invalidate);
    signal?.addEventListener("abort", invalidate);
    timer = win.setTimeout(cancel, timeout);
    const result = await Promise.race([read(guest), stopped]);
    if (changed || !samePage(page, resolvePage()) || guest.isLoadingMainFrame?.()) return { error: "changed" };
    return result == null ? { error: "unavailable" } : { result };
  } catch (_) {
    return { error: changed ? "changed" : "unavailable" };
  } finally {
    win.clearTimeout(timer);
    signal?.removeEventListener("abort", invalidate);
    for (const event of events) guest.removeEventListener(event, invalidate);
  }
}

// Keep fragment reads separate from full-page extraction. Only one fixed
// field can leave the guest. In particular a selection never includes title,
// URL, surrounding text, control labels or a fallback document.
const titleScript = viewerSource(extractVisibleText) + '("title")';
const selectedScript = viewerSource(extractVisibleText) + '("selection")';

async function readWebFragment(view,page,signal,part,resolvePage,mark=null) {
  const failure = {error:"Requested title or selection unavailable. Do not read other content."};
  if (!page || part !== "title" && part !== "selection") return failure;
  let source = part === "title" ? titleScript : selectedScript;
  if (mark) {
    if (part !== "selection" || !/^[a-f0-9-]{36}$/.test(mark.id) || !Number.isSafeInteger(mark.rev) || mark.rev<1) return failure;
    // Check the original range and read it in one invocation. A new selection
    // or an expired watcher must never become a whole-page quote.
    source='(()=>{const s=window[Symbol.for("astronote.selection")];return s?.id==='+
      JSON.stringify(mark.id)+' && s.matches('+mark.rev+') ? '+selectedScript+': null;})()';
  }
  const {result} = await guardedRead(view,page,signal,guest => isolated(guest,source),3500,resolvePage);
  if (typeof result !== "string" || privateText(result) || result.length > (part === "title" ? 140 : 6001)) return failure;
  if (part === "title") {
    const title = result.replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g," ").trim();
    return !title || /https?:\/\/|[?&#]\S+=/i.test(title) ? failure : {contentType:"title_only",title};
  }
  const text = result.slice(0,6000).replace(/[\uD800-\uDBFF]$/,"").replace(/\u0000/g,"").trim();
  return text ? {contentType:"selection_only",text,...(result.length > 6000 ? {truncated:true} : {})} : failure;
}

async function readCurrentPage(view, page, signal, check=false) {
  const { result, error } = await guardedRead(view, page, signal, guest => isolated(guest,check ? checkScript:script));
  if (privateText(result?.text)) return {error:"protected"};
  if (error) return { error };
  const { host } = page;
  if (typeof result?.text !== "string" || result.text.length > 6001) return { error: "unavailable" };
  const text = result.text.replace(/\u0000/g, "").trim();
  if (!text) return { error: "unavailable" };
  const title = typeof result.title === "string" && !privateText(result.title) ? result.title.slice(0, 120).replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim() : "";
  return {
    web: { host, title: /https?:\/\/|[?&#]\S+=/i.test(title) ? "" : title, selection: result.selection === true },
    text
  };
}

module.exports = { currentPage, foregroundWebView, guardedRead, mainLeaf, readCurrentPage, readWebFragment, samePage };
