"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { CHAT_PAGE_SIZE } = require("../../constants.js");
const { sourceRange, matchIndex, aroundMessage } = require("../../core/sessions/find.js");
const { visibleAnchor, anchorPosition } = require("./anchors.js");

function clearSearch(page) {
  page?.bar?.remove();
  page?.clearMark?.();
  if (page) {
    page.find = null;
    page.bar = null;
    page.focusTarget = null;
    page.clearMark = null;
  }
}

function resetTranscript(view) {
  clearSearch(view._readingPage);
  view._readingPage = null;
  view._readingPositions = null;
  view._transcriptRows = null;
}

// A search and a saved location take priority over the default tail page.
// Keep records by conversation object: two providers can use the same local ID.
function planTranscript(view, conversation, opts, reading) {
  const list = view.messagesEl;
  const previous = view._readingPage;
  const same = !!previous && previous.conversation === conversation;
  const messages = conversation?.messages || [];
  const total = messages.length;
  if (opts.earlier) {
    const end = previous.start;
    previous.start = Math.max(0, end - CHAT_PAGE_SIZE);
    return { start: previous.start, end };
  }
  const memory = view._readingPositions || (view._readingPositions = new WeakMap());
  const visible = reading !== null ? visibleAnchor(list, true) : null;
  if (!same && previous?.conversation) {
    if (visible) memory.set(previous.conversation, visible);
    else if (reading === null) memory.delete(previous.conversation);
  }
  const request = opts.find?.conversation === conversation ? opts.find : null;
  const continuing = same && opts.preserveScroll && !opts.latest;
  const find = request || (continuing ? previous.find : null);
  const hit = matchIndex(messages, find);
  const anchor = !same ? memory.get(conversation) : continuing && !request ? visible : null;
  const saved = matchIndex(messages, anchor);
  const jump = request && hit >= 0;
  let start = Math.max(0, total - CHAT_PAGE_SIZE), end = total;
  if (jump || (!same && saved >= 0)) {
    ({ start, end } = aroundMessage(total, jump ? hit : saved));
  } else if (continuing && (reading !== null || previous.partial)) {
    start = Math.min(start, previous.start);
    if (previous.partial) end = Math.min(total, previous.end + (opts.later ? CHAT_PAGE_SIZE : 0));
  } else if (same && !request && !opts.latest && !previous.partial) {
    start = Math.max(0, total - Math.max(CHAT_PAGE_SIZE, previous.end - previous.start));
  }
  clearSearch(previous);
  const page = { start, end, conversation, partial: end < total, find: hit >= 0 ? find : null };
  view._readingPage = page;
  if (page.find) mountSearchBar(view, page, hit, total);
  return {
    start, end, page, hit, jump,
    position: saved >= start && saved < end ? () => anchorPosition(list, saved, anchor) : null
  };
}

function mountSearchBar(view, page, index, total) {
  const list = view.messagesEl;
  const bar = list.ownerDocument.createElement("div");
  bar.className = "mais-search-location";
  list.before(bar);
  page.bar = bar;
  const label = tr("Back to results", "返回搜索结果");
  const back = bar.createEl("button", { attr: { type: "button", title: label, "aria-label": label } });
  setIcon(back.createSpan(), "arrow-left");
  back.createSpan({ text: tr("Results", "搜索结果") });
  back.addEventListener("click", page.find.back);
  const location = tr("Message {0} of {1}", "第 {0} 条 / 共 {1} 条", index + 1, total);
  const { matches } = page.find;
  const at = matches?.findIndex(m => m.message === page.find.message);
  if (matches?.length > 1 && at >= 0) {
    const nav = bar.createSpan({ cls: "mais-match-nav" });
    const step = (delta, icon, label) => {
      const button = nav.createEl("button", { attr: { type: "button", title: label, "aria-label": label } });
      setIcon(button, icon);
      if (page.find.step === delta) page.focusTarget = button;
      button.addEventListener("click", () => {
        if (view._readingPage !== page || !page.find || view.getCurrentConversation() !== page.conversation) return;
        const next = matches[(at + delta + matches.length) % matches.length];
        void view.renderMessages({ find: { ...page.find, ...next, step: delta } });
      });
    };
    step(-1, "chevron-up", tr("Previous matching message", "上一条匹配消息"));
    nav.createSpan({ cls: "mais-match-count", text: (at + 1) + " / " + matches.length,
      attr: { title: location, "aria-live": "polite" } });
    step(1, "chevron-down", tr("Next matching message", "下一条匹配消息"));
  } else bar.createSpan({ cls: "mais-match-count", text: location });
  const close = bar.createEl("button", { attr: { type: "button", "aria-label": tr("Close", "关闭") } });
  setIcon(close, "x");
  close.addEventListener("click", () => {
    clearSearch(page);
    view.inputEl?.focus({ preventScroll: true });
  });
  bar.addEventListener("keydown", ev => {
    if (ev.key !== "Escape" || ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    ev.stopPropagation();
    page.find?.back();
  });
}

// CSS ranges leave Obsidian's links, math and copy handlers intact. A
// message-level accent still locates matches rendered differently by Markdown.
function markMatch(view, plan) {
  const { page, hit } = plan;
  if (!page?.find || view._readingPage !== page) return null;
  const list = view.messagesEl;
  const row = list.querySelector(':scope > [data-mais-row="' + hit + '"]');
  if (!row) return null;
  row.classList.add("is-mais-match");
  const body = row.querySelector(".mais-msg-body, .mais-msg-user-text");
  const doc = list.ownerDocument;
  const win = doc.defaultView;
  const text = page.find.text.toLowerCase();
  let range = null, registry;
  if (body && text && win?.CSS?.highlights && win.Highlight) {
    const walker = doc.createTreeWalker(body, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const lower = node.data.toLowerCase();
      const at = lower.indexOf(text);
      if (at < 0 || !node.parentElement?.getClientRects().length) continue;
      const [start, end] = sourceRange(node.data, lower, at, text.length);
      range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      registry = win.CSS.highlights;
      if (!registry.has("astronote-match")) registry.set("astronote-match", new win.Highlight());
      registry.get("astronote-match").add(range);
      break;
    }
  }
  page.clearMark = () => {
    row.classList.remove("is-mais-match");
    if (range) {
      const set = registry.get("astronote-match");
      set?.delete(range);
      if (set?.size === 0) registry.delete("astronote-match");
    }
  };
  if (!plan.jump) return null;
  (page.focusTarget || page.bar.querySelector("button")).focus({ preventScroll: true });
  const target = range?.getBoundingClientRect();
  const top = target?.height ? target.top : row.getBoundingClientRect().top;
  return list.scrollTop + top - list.getBoundingClientRect().top - list.clientHeight * 0.34;
}

module.exports = { resetTranscript, planTranscript, markMatch };
