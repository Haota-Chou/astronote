"use strict";

const { motionEnabled, moveSurface, stopMotion } = require("../shared/motion.js");

// Keep Obsidian in sole control of the split width and its toggle. Only
// accompany a real sidedock transition, never tab switches or width drags.
function watchDock(view) {
  const root = view.rootEl, Observer = root.ownerDocument.defaultView?.MutationObserver;
  if (!Observer) return () => {};
  let dock, folded;
  const collapsed = () => dock?.classList.contains("is-sidedock-collapsed");
  const observer = new Observer(() => {
    if (!dock || folded === collapsed()) return;
    folded = collapsed();
    const from = stopMotion(root, folded ? 0 : 1);
    if (!motionEnabled(root) || !dock.contains(root) || !root.offsetWidth ||
        !dock.getAnimations?.().some(a => a.playState === "running")) return;
    const path = { x: 0, y: -12, scale: 0.91, opacity: 0.58, open: 205, close: 105 };
    moveSurface(root, path, from, folded ? 1 : 0);
  });
  const bind = () => {
    const next = root.closest(".workspace-split.mod-sidedock");
    if (next === dock) return;
    observer.disconnect();
    stopMotion(root);
    dock = next;
    folded = collapsed();
    if (dock) observer.observe(dock, { attributeFilter: ["class"] });
  };
  bind();
  const workspace = view.app.workspace;
  const ref = workspace.on("layout-change", bind);
  return () => {
    workspace.offref(ref);
    observer.disconnect();
    stopMotion(root);
  };
}

module.exports = { watchDock };
