"use strict";

// A theme may already place the view above Obsidian's floating status bar.
// Reserve only the overlap, without changing the bar or any host padding.
function statusInset(pane, bar, padding) {
  if (!bar || pane.left >= bar.right || pane.right <= bar.left || pane.top >= bar.bottom) return 0;
  return Math.max(0, Math.ceil(Math.min(bar.bottom, pane.bottom - padding) - bar.top));
}

function visibleBar(status, win) {
  if (!status?.isConnected) return null;
  const style = win.getComputedStyle(status);
  if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) return null;
  const rect = status.getBoundingClientRect();
  return rect.width && rect.height ? rect : null;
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
    const height = statusInset(rect, visibleBar(status, win), 0);
    // A theme can force bottom padding even when the bar is hidden.
    // Compensate on the dock only. Overlays use the full, actual overlap.
    for (const [key, px] of [
      ["--mais-status-inset", Math.max(0, height - padding)],
      ["--mais-unused-padding", Math.max(0, padding - height)],
      ["--mais-status-height", height]
    ]) {
      if (root.style.getPropertyValue(key) !== px + "px") root.style.setProperty(key, px + "px");
    }
  };
  const resize = new win.ResizeObserver(update);
  resize.observe(root);
  const changes = win.MutationObserver && new win.MutationObserver(update);
  const release = () => {
    changes?.disconnect();
    if (status) {
      resize.unobserve(status);
      status.removeEventListener("transitionend", update);
    }
  };
  const rebind = () => {
    const next = doc.querySelector(".status-bar");
    if (status !== next) {
      release();
      if (next) {
        resize.observe(next);
        changes?.observe(next, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
        next.addEventListener("transitionend", update);
      }
      status = next;
    }
    update();
  };
  rebind();
  const workspace = view.app.workspace;
  const ref = workspace.on("layout-change", rebind);
  return () => {
    workspace.offref(ref);
    release();
    resize.disconnect();
    root.style.removeProperty("--mais-status-inset");
    root.style.removeProperty("--mais-unused-padding");
    root.style.removeProperty("--mais-status-height");
  };
}

module.exports = { statusInset, visibleBar, watchStatusInset };
