"use strict";

// A theme may already place the view above Obsidian's floating status bar.
// Reserve only the overlap, without changing the bar or any host padding.
function statusInset(pane, bar, padding) {
  if (!bar || pane.left >= bar.right || pane.right <= bar.left || pane.top >= bar.bottom) return 0;
  return Math.max(0, Math.ceil(Math.min(bar.bottom, pane.bottom - padding) - bar.top));
}

function watchStatusInset(view) {
  const root = view.rootEl;
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win?.ResizeObserver) return () => {};
  let status = null;
  const update = () => {
    if (!root.isConnected || view._closed) return;
    const rect = root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const padding = parseFloat(win.getComputedStyle(root).paddingBottom) || 0;
    const inset = statusInset(rect, status?.getBoundingClientRect(), padding) + "px";
    if (root.style.getPropertyValue("--mais-status-inset") !== inset) {
      root.style.setProperty("--mais-status-inset", inset);
    }
  };
  const resize = new win.ResizeObserver(update);
  resize.observe(root);
  const rebind = () => {
    const next = doc.querySelector(".status-bar");
    if (status !== next) {
      if (status) resize.unobserve(status);
      if (next) resize.observe(next);
      status = next;
    }
    update();
  };
  rebind();
  const workspace = view.app.workspace;
  const ref = workspace.on("layout-change", rebind);
  return () => {
    workspace.offref(ref);
    resize.disconnect();
    root.style.removeProperty("--mais-status-inset");
  };
}

module.exports = { statusInset, watchStatusInset };
