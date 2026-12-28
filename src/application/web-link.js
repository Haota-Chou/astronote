"use strict";

const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { excluded } = require("../core/web-browse.js");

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

function connectTab(view, expected) {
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
    key: Symbol("web-viewer"), guest, origin, host: new URL(page.url).host, run: null, revision: 0,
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

function browserTicket(view, prompt, attachments) {
  if (!prompt || excluded(prompt) || attachments?.some(a => a.web)) return;
  const link = connectedTab(view);
  if (link) return { key: link.key, revision: link.revision };
}

module.exports = { browserTicket, connectTab, connectedTab };
