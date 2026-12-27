"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

// Reading intent is separate from distance. A newly inserted paragraph can
// make the bottom very far away even if the user never scrolled.
function bindMessageScroll(view, bar) {
  const list = view.messagesEl;
  const title = tr("Jump to latest message", "回到最新消息");
  const button = bar.createEl("button", {
    cls: "mais-jump-latest",
    attr: { type: "button", title, "aria-label": title }
  });
  setIcon(button, "arrow-down");
  button.hidden = true;
  let pinned = true;
  let rebuilding = false;
  let top = 0;

  const gap = () => list.scrollHeight - list.clientHeight - list.scrollTop;
  const indicator = () => {
    const hide = pinned || !list.clientHeight || gap() < Math.min(100, list.clientHeight / 3);
    if (button.hidden === hide) return;
    button.hidden = hide;
    bar.classList.toggle("is-reading", !hide);
  };
  const read = () => {
    if (rebuilding || !list.clientHeight) return;
    if (gap() <= 2) pinned = true;
    else if (list.scrollTop + 1 < top) pinned = false;
    top = list.scrollTop;
    indicator();
  };
  const restore = (position = null) => {
    rebuilding = false;
    pinned = position === null;
    top = position ?? 0;
    if (list.clientHeight) {
      list.scrollTop = pinned ? list.scrollHeight : top;
      top = list.scrollTop;
      if (gap() <= 2) pinned = true;
    }
    indicator();
  };
  const refresh = () => {
    if (rebuilding || view._closed || !list.isConnected || !list.clientHeight) return;
    // Catch a wheel or scrollbar move even before its scroll event is delivered.
    read();
    if (pinned) restore();
  };
  button.addEventListener("mousedown", ev => ev.preventDefault());
  button.addEventListener("click", () => {
    const focused = button.ownerDocument.activeElement === button;
    restore();
    if (focused) view.inputEl?.focus({ preventScroll: true });
  });
  list.addEventListener("scroll", read, { passive: true });
  list.addEventListener("load", refresh, true);

  const observer = new ResizeObserver(() => {
    if (!rebuilding && !view._closed && list.clientHeight) restore(pinned ? null : top);
  });
  observer.observe(list);
  view.register(() => {
    list.removeEventListener("scroll", read);
    list.removeEventListener("load", refresh, true);
    observer.disconnect();
  });

  return {
    begin() {
      read();
      rebuilding = true;
      return pinned ? null : top;
    },
    restore,
    refresh
  };
}

module.exports = { bindMessageScroll };
