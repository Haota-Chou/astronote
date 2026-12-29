"use strict";

const { noBrowser } = require("../../application/study/omit.js");
const { Notice, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { composerReady, startFileBatch } = require("../../application/sessions/drafts.js");
const { currentPage, foregroundWebView, readCurrentPage, samePage } = require("../../infrastructure/web-viewer.js");
const { asksToBrowse } = require("../../core/web-browse.js");
const { autoEnabled, connectTab, connectedTab, resetWebAccess, windowEnabled } = require("../../application/web-link.js");
const { asksForPage } = require("../../core/web-request.js");
const { quoteAttachment } = require("./attachments.js");

function quoteLabel() {
  return tr("Quote current web page", "引用当前网页");
}

function scopeHint() {
  return tr("Selected text first, up to 6,000 characters. Sent quotes stay in this chat.", "优先引用选中文字，最多 6,000 字。发送后保存在会话里。");
}

function pageIssue(code) {
  new Notice(code === "changed"
    ? tr("The page changed or is loading. Check the active tab and try again.", "页面已切换或正在加载。请确认当前标签页后重试。")
    : tr("No readable page text. Select text and copy it, or capture a region.", "未能读取网页正文。可以选中文字复制粘贴，或框选区域截图。"));
}

function offerPage(view, connectOnly = false) {
  if (view.pendingAttachments?.length || !view.inputEl) return false;
  const text = view.inputEl.value.trim();
  if (noBrowser(view.getCurrentConversation(),text)) return false;
  if (connectedTab(view) || autoEnabled(view)) return false;
  const browsing = connectOnly || asksToBrowse(text);
  // A specific request for the built-in browser should not fall through to
  // an unrelated model or attach an old page from a background tab.
  const needsTab = !foregroundWebView(view);
  if (needsTab && (!browsing || !/(?:obsid|内置|內建|web\s*viewer)/i.test(text) ||
      !/(?:网页|網頁|浏览器|瀏覽器|web\s*viewer|browser|page)/i.test(text))) return false;
  if (!browsing && (!text || (!asksForPage(text) && text !== tr("Summarize this page", "总结当前网页要点")))) return false;
  const page = currentPage(view);
  if (stillAsking(view, view._webChoice) && samePage(view._webChoice.page, page)) return true;
  view._webChoice = {
    owner: view.getCurrentConversation(), prompt: view.inputEl.value,
    vendor: view.plugin.settings.activeVendor, page, browsing, connectOnly, needsTab
  };
  view.renderContextRow();
  // Returning to the editor keeps repeat keys and double Enter harmless.
  view.inputEl.focus({ preventScroll: true });
  return true;
}

function stillAsking(view, choice) {
  return choice && view._webChoice === choice && choice.owner === view.getCurrentConversation() &&
    choice.vendor === view.plugin.settings.activeVendor && choice.prompt === view.inputEl.value &&
    !view.pendingAttachments.length;
}

async function quotePage(view, choice = null) {
  if (view._webRead || !composerReady(view) || (choice && !stillAsking(view, choice))) return;
  const page = currentPage(view);
  if (!page || (choice && !samePage(choice.page, page))) {
    view._webChoice = null;
    pageIssue(page ? "changed" : "unavailable");
    view.renderContextRow();
    return;
  }
  const batch = startFileBatch(view);
  if (!batch) return;
  const controller = new AbortController();
  const read = { page, abort: () => controller.abort() };
  view._webRead = read;
  const owner = view.getCurrentConversation();
  view.renderContextRow();
  // The clicked button has been replaced. Keep Escape and edits in the
  // composer while a slow guest is responding.
  view.inputEl.focus({ preventScroll: true });
  let submit = false;
  try {
    const result = await readCurrentPage(view, page, controller.signal);
    if (controller.signal.aborted || !batch.alive() || view._webRead !== read || view.getCurrentConversation() !== owner ||
        (choice && !stillAsking(view, choice))) return;
    if (result.error || !samePage(page, currentPage(view))) {
      pageIssue(result.error || "changed");
      return;
    }
    const quote = quoteAttachment({ text: result.text });
    if (!quote) return pageIssue("unavailable");
    // This is a snapshot, never a file path or a capability to read more.
    quote.web = result.web;
    batch.add(quote);
    submit = !!choice;
  } finally {
    const active = batch.finish();
    if (view._webRead === read) {
      view._webRead = null;
      view._webChoice = null;
      if (active) view.renderContextRow();
    }
  }
  if (submit) await view.handleSend();
}

function actionsActive(view) {
  return autoEnabled(view) || windowEnabled(view);
}

function autoLabel(view) {
  if (view.plugin.settings.windowActions) return actionsActive(view)
    ? tr("Pause tools in this chat","暂停本会话的插件操作")
    : tr("Resume tools in this chat","恢复本会话的插件操作");
  if (view.plugin.settings.enhancedActions) return autoEnabled(view)
    ? tr("Pause web and vault actions in this chat","暂停本会话的网页与笔记操作")
    : tr("Resume web and vault actions","恢复网页与笔记操作");
  return autoEnabled(view) ? tr("Pause automatic browsing in this chat", "暂停本会话的自动浏览")
    : tr("Resume automatic browsing", "恢复自动浏览");
}

function toggleAuto(view) {
  const owner = view.getCurrentConversation();
  if (!owner) return;
  view._webPaused ||= new WeakSet();
  if (actionsActive(view)) view._webPaused.add(owner);
  else view._webPaused.delete(owner);
  resetWebAccess(view);
  view.renderContextRow();
  view.inputEl.focus({ preventScroll: true });
}

function addPageMenuItem(view, list) {
  if (view.plugin.settings.autoBrowseWeb || view.plugin.settings.windowActions && view.plugin.settings.permissionMode !== "chat-only") {
    view.createPopItem(list, {
      title: autoLabel(view), icon: actionsActive(view) ? "pause" : "play",
      onClick: () => { view.closePopover(); toggleAuto(view); }
    });
  }
  if (!foregroundWebView(view)) return;
  view.createPopItem(list, {
    title: quoteLabel(), sub: scopeHint(), icon: "globe",
    disabled: !!view._webRead || view.pendingAttachments.some(att => att.web),
    onClick: () => {
      view.closePopover();
      return quotePage(view);
    }
  });
}

function checkPageOwner(view) {
  view._webSession?.observe();
  connectedTab(view);
  if (view._webChoice?.needsTab && foregroundWebView(view)) view._webChoice = null;
  const previous = view._webRead?.page || view._webChoice?.page;
  if (previous && !samePage(previous, currentPage(view))) {
    view._webChoice = null;
    view._webRead?.abort();
  }
}

function connectLabel() {
  return tr("Connect tab", "连接网页");
}

function showPermission(view, row, action, choice) {
  if (!choice.page) {
    row.createSpan({ cls: "mais-web-prompt", attr: { role: "status" },
      text: tr("Focus a loaded Web viewer tab in the main pane, then press Enter again.", "请先在主区选中已加载的内置网页标签，再按 Enter。") });
    const cancel = tr("Cancel", "取消");
    action(cancel, "mais-web-cancel", () => {
      view._webChoice = null;
      view.renderContextRow();
      view.inputEl.focus({ preventScroll: true });
    }).setText(cancel);
    if (!choice.connectOnly) {
      const send = tr("Send without web access", "不连接网页，直接发送");
      action(send, "mais-web-alone", () => {
        if (!stillAsking(view, choice)) return;
        return view.handleSend({ skipWebOffer: true });
      }).setText(send);
    }
    row.addEventListener("keydown", event => handlePageKey(view, event));
    return;
  }
  const scope = new URL(choice.page.url).host;
  const label = choice.connectOnly ? tr("Allow browsing", "允许浏览") : tr("Allow and send", "允许并发送");
  row.addClass("mais-web-permission");
  view.contextRowEl.addClass("has-web-permission");
  const site = row.createSpan({ cls: "mais-web-site" });
  setIcon(site.createSpan(), "globe");
  site.createSpan({ text: scope });
  row.createSpan({ cls: "mais-web-prompt", attr: { role: "status" },
    text: tr("Send page text with each question. Allow scrolling and links on this site for this chat and tab.",
      "提问时发送网页正文，允许滚动和打开站内链接。仅限当前对话和标签。") });
  const yes = action(label, "mais-web-send mais-web-allow", () => {
    if (!stillAsking(view, choice)) return;
    view._webChoice = null;
    const link = connectTab(view, choice.page);
    view.renderContextRow();
    view.inputEl.focus({ preventScroll: true });
    if (!link) return pageIssue("changed");
    if (!choice.connectOnly) return view.handleSend();
  });
  yes.setText(label);
  const other = choice.connectOnly ? tr("Cancel", "取消") : tr("Send question only", "只发问题");
  action(other, "mais-web-alone", () => {
    if (!stillAsking(view, choice)) return;
    view._webChoice = null;
    view.renderContextRow();
    view.inputEl.focus({ preventScroll: true });
    if (!choice.connectOnly) return view.handleSend({ skipWebOffer: true });
  }).setText(other);
  row.addEventListener("keydown", event => handlePageKey(view, event));
}

function showConnected(view, link, row, action) {
  row.addClass("is-connected");
  const label = tr("Disconnect tab", "断开网页连接");
  const badge = action(label, "mais-web-connected", () => {
    link.disconnect();
    view.renderContextRow();
    view.inputEl.focus({ preventScroll: true });
  });
  badge.setAttribute("aria-label", label + " · " + link.host);
  setIcon(badge.createSpan(), "globe");
  const status = badge.createSpan({ cls: "mais-web-link-status", attr: { role: "status" } });
  badge.createSpan({ cls: "mais-web-domain", text: link.host });
  setIcon(badge.createSpan(), "x");
  link.refresh = () => {
    if (badge.isConnected) status.setText(link.progress || tr("Connected", "已连接"));
  };
  link.refresh();
}

function showAuto(view, link, row, action) {
  const active = autoEnabled(view);
  const label = autoLabel(view);
  const badge = action(label, "mais-web-connected mais-web-auto" + (active ? "" : " is-paused"), () => toggleAuto(view));
  badge.title = label;
  badge.setAttribute("aria-pressed", String(active));
  setIcon(badge.createSpan(), "globe");
  const status = badge.createSpan({ cls: "mais-web-link-status", attr: { role: "status" } });
  const host = link?.host || currentPage(view)?.host;
  if (host && active) badge.createSpan({ cls: "mais-web-domain", text: host });
  setIcon(badge.createSpan(), active ? "pause" : "play");
  const refresh = () => status.setText(!active ? tr("Resume", "继续") : link?.progress || tr("Auto browse", "自动浏览"));
  if (link) link.refresh = refresh;
  refresh();
}

function renderPageOffer(view) {
  if (!foregroundWebView(view) && !(view._webChoice?.needsTab && stillAsking(view, view._webChoice))) {
    view._webChoice = null;
    return false;
  }
  const root = view.contextRowEl;
  root.removeClass("is-hidden");
  const row = root.createDiv({ cls: "mais-web-offer" });
  if (view._webRead) {
    row.createSpan({ text: tr("Reading page…", "正在读取网页…"), attr: { role: "status" } });
    return true;
  }
  const choice = view._webChoice;
  const action = (label, cls, fn) => {
    const el = row.createEl("button", { cls, attr: { type: "button", "aria-label": label } });
    el.addEventListener("click", () => { if (el.isConnected) void fn(); });
    return el;
  };
  const link = connectedTab(view);
  if (link?.auto || autoEnabled(view)) {
    view._webChoice = null;
    showAuto(view, link, row, action);
    return true;
  }
  if (link) {
    view._webChoice = null;
    showConnected(view, link, row, action);
    return true;
  }
  if (!stillAsking(view, choice)) {
    view._webChoice = null;
    const button = action(quoteLabel(), "mais-web-quote", () => quotePage(view));
    button.title = scopeHint();
    setIcon(button.createSpan(), "globe");
    button.createSpan({ text: quoteLabel() });
    setIcon(button.createSpan(), "plus");
    if (view.plugin.settings.autoBrowseWeb && view._webPaused?.has(view.getCurrentConversation())) {
      showAuto(view, null, row, action);
      return true;
    }
    const connect = action(connectLabel(), "mais-web-connect", () => offerPage(view, true));
    setIcon(connect.createSpan(), "link");
    connect.createSpan({ text: connectLabel() });
    return true;
  }
  if (choice.browsing) {
    showPermission(view, row, action, choice);
    return true;
  }
  row.createSpan({ cls: "mais-web-prompt", attr: { role: "status", title: scopeHint() },
    text: choice.page ? tr("Include text from {0}?", "要附上 {0} 的网页内容吗？", choice.page.host)
      : tr("The page changed or is loading. Check the active tab and try again.", "页面已切换或正在加载。请确认当前标签页后重试。") });
  const primary = tr("Quote and send", "引用并发送");
  const send = action(primary, "mais-web-send", () => quotePage(view, choice));
  send.setText(primary);
  send.title = scopeHint();
  send.disabled = !choice.page;
  const alone = tr("Send question only", "只发问题");
  action(alone, "mais-web-alone", () => {
    if (!stillAsking(view, choice)) return;
    view._webChoice = null;
    return view.handleSend({ skipWebOffer: true });
  }).setText(alone);
  row.addEventListener("keydown", event => handlePageKey(view, event));
  return true;
}

function handlePageKey(view, event) {
  if ((!view._webChoice && !view._webRead) || event.isComposing || event.keyCode === 229) return false;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    view._webRead?.abort();
    view._webChoice = null;
    view.renderContextRow();
    view.inputEl.focus({ preventScroll: true });
    return true;
  }
  if (event.target === view.inputEl && event.key === "Tab" && !event.shiftKey) {
    const first = view.contextRowEl.querySelector(".mais-web-offer button:enabled");
    if (first) {
      event.preventDefault();
      event.stopPropagation();
      first.focus({ preventScroll: true });
      return true;
    }
  }
  return false;
}

module.exports = { addPageMenuItem, checkPageOwner, handlePageKey, offerPage, renderPageOffer };
