"use strict";

const { moveSurface, stopMotion } = require("../shared/motion.js");
const { restoreChoiceList } = require("./choice-list.js");
const { visibleAnchor, anchorPosition } = require("./anchors.js");
const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

// Reading intent is separate from distance. A newly inserted paragraph can
// make the bottom very far away even if the user never scrolled.
function bindMessageScroll(view, bar, controls = bar) {
  const list = view.messagesEl;
  const title = tr("Jump to latest message", "回到最新消息");
  const button = controls.createEl("button", {
    cls: "mais-jump-latest",
    attr: { type: "button", title, "aria-label": title }
  });
  setIcon(button, "arrow-down");
  button.hidden = true;
  let pinned = true;
  let rebuilding = false;
  let top = 0;
  let anchor = null;
  const partial = () => !!view._readingPage?.partial;

  const gap = () => list.scrollHeight - list.clientHeight - list.scrollTop;
  const indicator = () => {
    const hide = !list.clientHeight || (!partial() && (pinned || gap() < Math.min(44, list.clientHeight / 3)));
    if (button.hidden === hide) return;
    button.hidden = hide;
    bar.classList.toggle("is-reading", !hide);
    if (hide) stopMotion(button);
    else moveSurface(button, { x: 0, y: 5, scale: 0.8, open: 155 }, 1, 0);
  };
  const read = () => {
    if (rebuilding || !list.clientHeight) return;
    if (partial()) pinned = false;
    else if (gap() <= 2) pinned = true;
    else if (list.scrollTop + 1 < top) pinned = false;
    if (pinned) anchor = null;
    else if (list.scrollTop !== top) anchor = visibleAnchor(list);
    top = list.scrollTop;
    indicator();
  };
  const restore = (position = null) => {
    if (rebuilding) restoreChoiceList(list);
    rebuilding = false;
    pinned = position === null && !partial();
    top = position ?? 0;
    if (list.clientHeight) {
      list.scrollTop = pinned ? list.scrollHeight : top;
      top = list.scrollTop;
      if (!partial() && gap() <= 2) pinned = true;
    }
    anchor = pinned ? null : visibleAnchor(list);
    indicator();
  };
  const refresh = () => {
    if (rebuilding || view._closed || !list.isConnected || !list.clientHeight) return;
    // Catch a wheel or scrollbar move even before its scroll event is delivered.
    read();
    if (pinned) restore();
  };
  button.addEventListener("mousedown", ev => ev.preventDefault());
  const settle = () => stopMotion(list);
  const arrive = (jump = false) => {
    // Land immediately even across many pages. The short settling motion
    // never animates scrollTop or races a wheel event or new streamed text.
    if (!list.isConnected || view._closed) return;
    moveSurface(list, { x: 0, y: jump ? 8 : 3, scale: 1, opacity: jump ? 0.72 : 0.63, open: 158 }, 1, 0);
  };
  const latest = () => {
    const focused = button.ownerDocument.activeElement === button;
    let render;
    if (partial() || view._readingPage?.find) render = view.renderMessages({ latest: true });
    else {
      const moved = gap() > 2;
      restore();
      if (moved) arrive(true);
    }
    if (focused) view.inputEl?.focus({ preventScroll: true });
    return render;
  };
  button.addEventListener("click", latest);
  list.addEventListener("scroll", read, { passive: true });
  list.addEventListener("load", refresh, true);
  list.addEventListener("wheel", settle, { passive: true });
  list.addEventListener("pointerdown", settle);

  const observer = new ResizeObserver(() => {
    if (rebuilding || view._closed || !list.clientHeight) return;
    restoreChoiceList(list);
    const pos = anchor && anchorPosition(list, anchor.index, anchor);
    restore(pinned && !partial() ? null : pos ?? top);
  });
  observer.observe(list);
  view.register(() => {
    list.removeEventListener("scroll", read);
    list.removeEventListener("load", refresh, true);
    list.removeEventListener("wheel", settle);
    list.removeEventListener("pointerdown", settle);
    settle();
    stopMotion(button);
    observer.disconnect();
  });

  return {
    begin() {
      settle();
      read();
      rebuilding = true;
      return pinned && !partial() ? null : top;
    },
    restore,
    arrive,
    latest,
    refresh
  };
}

module.exports = { bindMessageScroll };
