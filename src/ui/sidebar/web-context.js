"use strict";

const { Notice, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { composerReady, startFileBatch } = require("../../application/sessions/drafts.js");
const { currentPage, foregroundWebView, readCurrentPage, samePage } = require("../../infrastructure/web-viewer.js");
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

function offerPage(view) {
  if (view.pendingAttachments?.length || !view.inputEl) return false;
  const text = view.inputEl.value.trim();
  if (!text || (!asksForPage(text) && text !== tr("Summarize this page", "总结当前网页要点")) || !foregroundWebView(view)) return false;
  const page = currentPage(view);
  if (stillAsking(view, view._webChoice) && samePage(view._webChoice.page, page)) return true;
  view._webChoice = {
    owner: view.getCurrentConversation(), prompt: view.inputEl.value,
    vendor: view.plugin.settings.activeVendor, page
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

function addPageMenuItem(view, list) {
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
  const previous = view._webRead?.page || view._webChoice?.page;
  if (previous && !samePage(previous, currentPage(view))) {
    view._webChoice = null;
    view._webRead?.abort();
  }
}

function renderPageOffer(view) {
  if (!foregroundWebView(view)) {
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
  if (!stillAsking(view, choice)) {
    view._webChoice = null;
    const button = action(quoteLabel(), "mais-web-quote", () => quotePage(view));
    button.title = scopeHint();
    setIcon(button.createSpan(), "globe");
    button.createSpan({ text: quoteLabel() });
    setIcon(button.createSpan(), "plus");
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
