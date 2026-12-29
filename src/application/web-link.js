"use strict";

const { noBrowser, separateTurn } = require("./study/omit.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { webRequestLimit } = require("../core/web-request.js");
const { excluded } = require("../core/web-browse.js");
const { separateWebContext, webDeclined } = require("../core/web-intent.js");
const { mainLeaf } = require("../infrastructure/web-viewer.js");

// The permission lives only in this sidebar. A fresh grant has a unique
// identity. Queued turns carry no guest handle, address, text or credential.
function connectedTab(view) {
  const link = view._browseLink;
  if (!link) return null;
  if (!link.current()) {
    link.disconnect();
    return null;
  }
  return link;
}

function connectTab(view, expected, auto = false) {
  const page = currentPage(view);
  if (!page || !samePage(page, expected)) return null;
  const { guest } = page, origin = new URL(page.url).origin;
  const settings = view.plugin.settings;
  const vendor = settings.activeVendor, owner = view.getCurrentConversation();
  const cfg = settings.vendors[vendor] || {};
  const endpoint = cfg.baseUrl, mode = cfg.mode, cli = cfg.cliPath;
  if (!owner) return null;
  view._browseLink?.disconnect();

  const link = {
    auto, key: Symbol("web-viewer"), guest, origin, host: new URL(page.url).host, run: null, revision: 0,
    current() {
      if (view._browseLink !== link || view._closed || owner !== view.getCurrentConversation() ||
          view.plugin.settings.activeVendor !== vendor) return null;
      const now = view.plugin.settings.vendors[vendor] || {};
      if (now.mode !== mode || now.baseUrl !== endpoint || now.cliPath !== cli) return null;
      const active = currentPage(view);
      return active && active.guest === guest && new URL(active.url).origin === origin ? active : null;
    },
    disconnect() {
      if (view._browseLink !== link) return;
      view._browseLink = null;
      for (const event of events) guest.removeEventListener(event, changed);
      link.run?.close();
    }
  };
  const events = ["did-start-navigation", "did-navigate-in-page", "did-navigate", "destroyed", "render-process-gone"];
  function changed(event) {
    if (event.isMainFrame === false || view._browseLink !== link) return;
    let allowed = false;
    try {
      const url = new URL(event.url);
      allowed = /^https?:$/.test(url.protocol) && url.origin === origin && !url.username && !url.password;
    } catch (_) { /* A lost guest is no longer a usable grant. */ }
    link.revision++;
    if (link.run?.moving && (!allowed || link.run.expected && link.run.expected !== event.url)) {
      link.run.navigationProblem = event.type === "destroyed" || event.type === "render-process-gone"
        ? "disconnected" : "unexpected_navigation";
    }
    if (!allowed) {
      link.disconnect();
      if (!view._closed) view.renderContextRow();
    } else if (link.run) {
      // Don't mistake a user navigating elsewhere during a slow transition
      // for the completion of the tool's expected action.
      const run = link.run;
      if (!run.moving || (run.expected && run.expected !== event.url)) run.close();
      else run.expected = event.url;
    }
  }
  view._browseLink = link;
  for (const event of events) guest.addEventListener(event, changed);
  return link;
}

function unpaused(view) {
  return !view.plugin._changingWebAccess &&
    !view._webPaused?.has(view.getCurrentConversation());
}

function autoEnabled(view) {
  return view.plugin.settings.autoBrowseWeb === true && unpaused(view);
}

function windowEnabled(view) {
  const cfg = view.plugin.settings;
  return cfg.windowActions === true && cfg.permissionMode !== "chat-only" && unpaused(view);
}

function resetWebAccess(view) {
  view._webAccessEpoch = Symbol("browser scope");
  view._webSession?.close();
  view._browseLink?.disconnect();
  view._webChoice = null;
}

// A queued capability is scoped to the sender, service, window and grant.
// No browser content or URL is serialized into a message or settings.
function automaticTicket(view, prompt, localOnly = false, fragment = "") {
  const { settings } = view.plugin;
  const vendor = settings.activeVendor, owner = view.getCurrentConversation();
  const { mode, baseUrl, cliPath } = settings.vendors[vendor] || {};
  const epoch = view._webAccessEpoch, enhanced = settings.enhancedActions === true;
  const workspace = settings.activeWorkspace, permission = settings.permissionMode;
  const windowActions = settings.windowActions === true;
  const online = settings.autoBrowseWeb === true;
  const localWindow = !enhanced && windowEnabled(view);
  const leaf = mainLeaf(view), before = currentPage(view), file = leaf?.view?.file;
  // Capability details live with valid() in this turn's closure. A queued
  // request retains its scope in memory, never in a serialized snapshot.
  const scope = Object.freeze({enhanced,localOnly,...(localWindow ? {localWindow:true} : {}),...(fragment ? {fragment} : {})});
  return {
    auto: true,
    separate: !!fragment || !localOnly && separateWebContext(prompt),
    scope: () => scope,
    valid(start = false) {
      const now = view.plugin.settings, cfg = now.vendors[vendor] || {};
      if (view._closed || !owner || owner !== view.getCurrentConversation() ||
          online !== (now.autoBrowseWeb === true) || (online ? !autoEnabled(view) : !localWindow || !windowEnabled(view)) ||
          epoch !== view._webAccessEpoch || now.activeVendor !== vendor || cfg.mode !== mode ||
          cfg.baseUrl !== baseUrl || cfg.cliPath !== cliPath) return false;
      if (enhanced !== (now.enhancedActions === true) || windowActions !== (now.windowActions === true)) return false;
      if ((enhanced || localWindow) && (now.activeWorkspace !== workspace || now.permissionMode !== permission)) return false;
      return !start || (leaf === mainLeaf(view) && file === leaf?.view?.file && (before ? samePage(before, currentPage(view)) : !currentPage(view)));
    }
  };
}

function browserTicket(view, prompt, attachments) {
  if (!prompt) return;
  const owner=view.getCurrentConversation();
  if (noBrowser(owner,prompt)) {
    if (separateTurn(owner,prompt)) return;
    if (view.plugin.settings.permissionMode!=="chat-only" && (windowEnabled(view) ||
        autoEnabled(view) && view.plugin.settings.enhancedActions===true)) return automaticTicket(view,prompt,true);
    return;
  }
  const localOnly = excluded(prompt) || attachments?.some(a => a.web);
  const limit = webRequestLimit(prompt);
  if (autoEnabled(view) && view.plugin.settings.enhancedActions === true && (limit || localOnly || webDeclined(prompt))) {
    // A scoped fragment has no live browser tool, even with full file access.
    const fragment = !attachments?.length && !webDeclined(prompt) && limit !== "hold" ? limit : "";
    if (fragment || view.plugin.settings.permissionMode !== "chat-only") return automaticTicket(view,prompt,true,fragment);
    return;
  }
  // An explicit one-tab link still takes precedence over the local window.
  // A window grant alone must never attach a live guest or a page fragment.
  if (windowEnabled(view) && (localOnly || limit || webDeclined(prompt) || !autoEnabled(view) && !connectedTab(view))) {
    return automaticTicket(view,prompt,true);
  }
  if (localOnly || limit === "hold") return;
  const link = connectedTab(view);
  if (link && !link.auto) return { key: link.key, revision: link.revision };
  if (autoEnabled(view) && !webDeclined(prompt)) return automaticTicket(view, prompt);
}

module.exports = { autoEnabled, browserTicket, connectTab, connectedTab, resetWebAccess, windowEnabled };
