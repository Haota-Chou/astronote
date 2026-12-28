"use strict";

const { Modal } = require("obsidian");
const { firstBelow } = require("../shared/geometry.js");
const { motionEnabled, moveSurface, stopMotion, windowPath } = require("../shared/motion.js");

const leaving = new WeakMap();
const active = new Set();

function closeWindows(app) {
  for (const modal of Array.from(active).reverse()) {
    if (modal.app === app) {
      modal.windowPath = null;
      modal.close();
    }
  }
}

function sourceRect(anchor, doc) {
  if (!anchor?.isConnected || anchor.ownerDocument !== doc) return null;
  const r = anchor.getBoundingClientRect();
  if (r.right <= 0 || r.bottom <= 0 || r.left >= doc.defaultView.innerWidth ||
      r.top >= doc.defaultView.innerHeight) return null;
  return r;
}

// Measure before the host detaches the list. Reattaching a thousand rows
// just to show the last few frames can block the next input for tens of ms.
// Only trim the retired list, keeping both partially visible ends and gutters.
function exitSlice(list) {
  const items = list?.children;
  if (!items || items.length < 24 || !list.offsetHeight) return null;
  const bounds = list.getBoundingClientRect();
  const scale = bounds.height / list.offsetHeight;
  if (!scale) return null;
  const start = Math.max(0, firstBelow(items, bounds.top) - 1);
  const end = Math.min(items.length, firstBelow(items, bounds.bottom) + 2);
  const bottom = i => list.scrollTop + (items[i].getBoundingClientRect().bottom - bounds.top) / scale;
  const kept = [];
  const gap = size => {
    if (size <= 0) return;
    const spacer = list.ownerDocument.createElement("div");
    spacer.style.height = size + "px";
    kept.push(spacer);
  };
  if (start) gap(bottom(start - 1));
  for (let i = start; i < end; i++) kept.push(items[i]);
  if (end < items.length) gap(list.scrollHeight - bottom(end - 1));
  return () => list.replaceChildren(...kept);
}

// Only for single-use browsing/editing windows. Permission and write decisions
// retain the host's ordinary Modal lifecycle with no retained presentation.
class WindowModal extends Modal {
  open(anchor) {
    const el = this.modalEl, doc = el.ownerDocument;
    const old = leaving.get(doc);
    let fold = 1;
    if (old) {
      const current = stopMotion(old.el, 1);
      if (old.anchor === anchor && old.kind === this.constructor) fold = current;
    }
    el.addClass("mais-window");
    super.open();
    if (!el.isConnected) return;
    active.add(this);
    if (!motionEnabled(el)) return;
    this.windowShade = this.containerEl.querySelector(".modal-bg");
    this.windowAnchor = anchor;
    this.windowPath = windowPath(el.getBoundingClientRect(), sourceRect(anchor, doc));
    moveSurface(el, this.windowPath, fold, 0, null, this.windowShade);
  }

  close() {
    const el = this.modalEl;
    if (this.windowPath && motionEnabled(el)) {
      // Detaching a scroll container resets its offsets in Electron. Read them
      // together while mounted, before the host removes the modal.
      const panes = [el, this.contentEl, ...el.querySelectorAll(
        ".mais-library-list, .mais-folder-list, .mais-turn-list, .mais-web-text, textarea, input"
      )];
      this.exitSnapshot = {
        trim: exitSlice(el.querySelector(".mais-library-list")),
        offsets: panes.map(node => [node, node.scrollLeft, node.scrollTop]).filter(([, x, y]) => x || y)
      };
    }
    super.close();
  }

  onClose() {
    active.delete(this);
    const snapshot = this.exitSnapshot;
    this.exitSnapshot = null;
    const el = this.modalEl, doc = el.ownerDocument;
    const fold = stopMotion(el);
    const anchor = this.windowAnchor;
    const clear = () => this.contentEl.empty();
    // The host has already released the key scope, focus trap and native
    // container. Never defer close(), duplicate rows or keep a live overlay.
    if (!snapshot || el.isConnected || !doc?.body?.isConnected ||
        this.view?._closed || this.view?.plugin?._unloading || this.plugin?._unloading ||
        (anchor && !anchor.isConnected)) {
      clear();
      return;
    }
    stopMotion(leaving.get(doc)?.el);
    snapshot.trim?.();
    const layer = doc.createElement("div");
    layer.className = "mais-window-exit";
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    if (this.windowShade) layer.appendChild(this.windowShade);
    layer.appendChild(el);
    doc.body.appendChild(layer);
    for (const [node, x, y] of snapshot.offsets) {
      node.scrollLeft = x;
      node.scrollTop = y;
    }
    const path = fold ? this.windowPath : windowPath(el.getBoundingClientRect(), sourceRect(anchor, doc));
    leaving.set(doc, { el, anchor, kind: this.constructor });
    moveSurface(el, path, fold, 1, () => {
      leaving.delete(doc);
      layer.remove();
      clear();
    }, this.windowShade);
  }
}

module.exports = { WindowModal, closeWindows };
