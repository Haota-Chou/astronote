"use strict";

const { noBrowser, separateTurn } = require("./turn-options.js");
const { currentPage, mainLeaf, samePage } = require("../infrastructure/web-viewer.js");
const { tabPage } = require("../infrastructure/viewer-tabs.js");

// Active captures follow the UI. A grant already bound to a guest can keep
// reading that exact guest in the main window, even if its tab is now hidden.
function grantedPage(view,leaf,guest) {
  if (!guest?.isConnected) return null;
  const page = mainLeaf(view) === leaf ? currentPage(view) : tabPage(view,leaf);
  if (page?.guest === guest) return page;
  if (!leaf?.getRoot) {
    const active = currentPage(view);
    if (active?.guest === guest) return active;
  }
  return null;
}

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

function connectTab(view, expected, auto = false, leaf = mainLeaf(view)) {
  const page = grantedPage(view,leaf,expected?.guest);
  if (!page || !samePage(page, expected)) return null;
  const { guest } = page, origin = new URL(page.url).origin;
  const settings = view.plugin.settings;
  const vendor = settings.activeVendor, owner = view.getCurrentConversation();
  const cfg = settings.vendors[vendor] || {};
  const endpoint = cfg.baseUrl, mode = cfg.mode, cli = cfg.cliPath;
  if (!owner) return null;
  view._browseLink?.disconnect();

  const link = {
    auto, leaf, key: Symbol("web-viewer"), guest, origin, host: new URL(page.url).host, run: null, revision: 0,
    current() {
      if (view._browseLink !== link || view._closed || owner !== view.getCurrentConversation() ||
          view.plugin.settings.activeVendor !== vendor) return null;
      const now = view.plugin.settings.vendors[vendor] || {};
      if (now.mode !== mode || now.baseUrl !== endpoint || now.cliPath !== cli) return null;
      const active = grantedPage(view,leaf,guest);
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
function automaticTicket(view, localOnly = false) {
  const { settings } = view.plugin;
  const vendor = settings.activeVendor, owner = view.getCurrentConversation();
  const { mode, baseUrl, cliPath } = settings.vendors[vendor] || {};
  const epoch = view._webAccessEpoch, enhanced = settings.enhancedActions === true;
  const workspace = settings.activeWorkspace, permission = settings.permissionMode;
  const windowActions = settings.windowActions === true;
  const online = settings.autoBrowseWeb === true;
  const localWindow = !enhanced && windowEnabled(view);
  const leaf = mainLeaf(view), before = currentPage(view), file = leaf?.view?.file;
  const target = Object.freeze({leaf, page:before, file, path:file?.path});
  const scope = Object.freeze({enhanced,localOnly,...(localWindow ? {localWindow:true} : {})});
  return {
    auto: true,
    target: () => target,
    scope: () => scope,
    valid() {
      const now = view.plugin.settings, cfg = now.vendors[vendor] || {};
      if (view._closed || !owner || owner !== view.getCurrentConversation() ||
          online !== (now.autoBrowseWeb === true) || (online ? !autoEnabled(view) : !localWindow || !windowEnabled(view)) ||
          epoch !== view._webAccessEpoch || now.activeVendor !== vendor || cfg.mode !== mode ||
          cfg.baseUrl !== baseUrl || cfg.cliPath !== cliPath) return false;
      if (enhanced !== (now.enhancedActions === true) || windowActions !== (now.windowActions === true)) return false;
      if (now.activeWorkspace !== workspace || now.permissionMode !== permission) return false;
      return true;
    }
  };
}

// UI grants are the only selector. A message, filename, quotation or browser
// response may guide the agent, but cannot add or remove tools for a turn.
function browserTicket(view) {
  const owner = view.getCurrentConversation();
  if (!owner || separateTurn(owner)) return;
  const online = autoEnabled(view) && !noBrowser(owner);
  if (online) return automaticTicket(view);
  const link = !noBrowser(owner) && connectedTab(view);
  if (link && !link.auto) return {key:link.key,revision:link.revision};
  if (windowEnabled(view) || (autoEnabled(view) && view.plugin.settings.enhancedActions &&
      view.plugin.settings.permissionMode !== "chat-only")) return automaticTicket(view,true);
}

module.exports = { grantedPage, autoEnabled, browserTicket, connectTab, connectedTab, resetWebAccess, windowEnabled };
