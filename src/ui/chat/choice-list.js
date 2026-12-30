"use strict";

// One position per rendered list. A draft holds numbers only. Reparenting a
// live question must not lose the last option or move the outer transcript.
const positions = new WeakMap();

function bindChoiceList(pane, buttons, saved) {
  const position = { top: saved?.top || 0, end: !!saved?.end };
  positions.set(pane, position);
  pane.addEventListener("scroll", () => {
    if (!pane.isConnected || !pane.clientHeight) return;
    const last = pane.scrollHeight - pane.clientHeight;
    // The event from our previous resize can arrive after the next width
    // change. Measuring that unchanged offset would lose the end anchor.
    if (last <= 1 || position.top === pane.scrollTop) return;
    position.top = pane.scrollTop;
    position.end = last - position.top <= 2;
  }, { passive: true });

  pane.addEventListener("keydown", ev => {
    if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 ||
        ev.altKey || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    const index = buttons.indexOf(ev.target);
    if (index < 0) return;
    let next;
    switch (ev.key) {
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      case "ArrowUp": next = Math.max(0, index - 1); break;
      case "ArrowDown": next = Math.min(buttons.length - 1, index + 1); break;
      default: return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    buttons[next].focus();
  });
  return position;
}

function restoreChoiceList(list) {
  const panes = list.querySelectorAll?.(".mais-q-list") || [list.querySelector?.(".mais-q-list")];
  for (const pane of panes) restorePane(pane);
}

function restorePane(pane) {
  const saved = positions.get(pane);
  if (!saved || !pane.clientHeight) return;
  pane.classList?.toggle("is-scrollable", pane.scrollHeight > pane.clientHeight + 1);
  if (saved.end) {
    pane.scrollTop = pane.scrollHeight;
    saved.top = pane.scrollTop;
  } else if (saved.top) {
    pane.scrollTop = saved.top;
  }
}

module.exports = { bindChoiceList, restoreChoiceList };
