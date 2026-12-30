"use strict";

const { controlActions } = require("../core/action-tools.js");
const { navActions, problem } = require("../core/viewer.js");
const { assetReads, assetWrites } = require("../core/assets.js");
const { mediaActions } = require("../core/media.js");
const { documentKind } = require("../core/document.js");
const { searchAddress } = require("../core/web-entry.js");
const { viewerLinks } = require("../infrastructure/viewer-materials.js");
const { samePage } = require("../infrastructure/web-viewer.js");
const { localEntries, openTabs, pageLinks } = require("../infrastructure/web-open.js");
const { tr } = require("../i18n/index.js");

// The session is the only entry point. Routing never grants permissions,
// creates a second reader, or retries an action via another tool.
function webRoutes(view, session, target, navigation, tools) {
  const { controls, media, documents, materials, hooks, results, ended } = tools;
  const { boundPage } = target;
  const { tabAction, choices, go, read } = navigation;
  const { initial, webEnhanced: enhanced } = session;
  const allowed = () => hooks.runCtx.context.permissionMode !== "chat-only" &&
    view.plugin.settings.permissionMode !== "chat-only" && hooks.runCtx.context.useObsidianVault;

  async function openResult(arg) {
    const entry = results.get(arg.ref);
    if (!entry) return { error: "Stale result. Use the latest refs." };
    if (entry.source === "note" && !allowed()) {
      return { error: "Note access ended." };
    }
    if (entry.source === "link") {
      if (!samePage(entry.page, boundPage())) return { error: "Stale link. List page links again." };
      const fresh = entry.node ? (await viewerLinks(entry.page,session.signal,{},entry)).rows :
        await pageLinks(view, entry.page, session.signal, entry.title, enhanced, boundPage);
      if (!samePage(entry.page,boundPage()) || !fresh?.some(row => row.url === entry.url && row.title === entry.title && !!row.download === !!entry.download)) {
        return {...problem("stale_element"),error:"Stale link. List page links again."};
      }
    }
    if (!session.current()) return ended();
    if (documents && (documentKind(entry.url) || arg.action === "document")) return documents.read(arg,entry);
    return go(entry);
  }

  return async function perform(arg) {
    const { reader, blocked } = target;
    if (session.tabs && (navActions.includes(arg.action) || arg.action === "back" || arg.action === "frame_read" ||
        arg.action === "read" && arg.tabId)) return tabAction(arg);
    if (materials && (arg.action === "links" || arg.action === "video_playlist")) {
      if (blocked) return problem("restricted");
      const page = boundPage();
      if (!page) return problem("disconnected");
      const playlist=arg.action==="video_playlist" && media ? await media.call(arg) : null;
      if (playlist?.code && !["no_video","no_chapters","select_video"].includes(playlist.code)) return playlist;
      const {rows,...info} = await viewerLinks(page,session.signal,arg);
      if (playlist?.chapters) {
        info.chapters=playlist.chapters;
        info.source=playlist.source;
        if (playlist.partial) info.partialChapters=true;
        if (playlist.next) info.nextChapters=playlist.next;
      }
      if (!session.current() || !samePage(page,boundPage())) return problem("disconnected");
      return rows ? {...choices(rows,"links"),...info} : info;
    }
    if (materials && (assetReads.includes(arg.action) || assetWrites.includes(arg.action))) {
      if (blocked && arg.action !== "save_asset") return problem("restricted");
      return materials.call(arg);
    }
    if (media && mediaActions.includes(arg.action)) {
      if (blocked) return problem("restricted");
      return media.call(arg);
    }
    if (controls && controlActions.includes(arg.action)) {
      if (blocked) return {error:"Open a result first."};
      return controls.call(arg);
    }
    if (documents && (arg.action === "document" || arg.action === "visit" && documentKind(arg.url))) {
      if (arg.url) return documents.read(arg,{url:arg.url,page:blocked ? null : boundPage()});
      if (arg.ref.startsWith("d")) return documents.read(arg);
      if (arg.ref.startsWith("p")) return reader ? reader.readDocument(arg) : {error:"Read the page first."};
    }
    if (documents && arg.action === "read" && !blocked) {
      const page = boundPage();
      if (documentKind(page?.url)) return documents.read(arg,{url:page.url,page});
    }
    if (arg.action === "tabs") return choices(openTabs(view, arg.query, enhanced), "tabs");
    if (arg.action === "links") {
      const page = boundPage();
      if (!page || blocked) return { error: "Open a page before listing its links." };
      const rows = await pageLinks(view, page, session.signal, arg.query, enhanced, boundPage);
      if (!session.current() || !samePage(page, boundPage())) return problem("disconnected");
      return choices(rows, "links");
    }
    if (arg.action === "find") {
      hooks.setStatus(tr("Find in Obsidian", "在 Obsidian 中查找"));
      const rows = await localEntries(view, arg.query, blocked ? null : boundPage(), session.signal, allowed(), enhanced, initial, boundPage);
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
      return openResult(arg);
    }
    return read(arg);
  };
}

module.exports = { webRoutes };
