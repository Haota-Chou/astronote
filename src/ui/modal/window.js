"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { firstBelow } = require("../shared/geometry.js");
const { motionEnabled, moveSurface, stopMotion, windowPath } = require("../shared/motion.js");

const leaving = new WeakMap();
const active = new Set();

function closeWindows(app, root) {
  for (const panel of active) {
    if (panel.app === app && (!root || panel.root === root)) {
      panel.disposing = true;
      panel.close();
    }
  }
  if (root) stopMotion(leaving.get(root)?.el);
}

// Only trim the retired list, keeping both partially visible ends and gutters.
function trimRetiredList(list) {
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
  list.replaceChildren(...kept);
}

// Browsing and editing panels belong to their leaf. In particular, never
// acquire Obsidian's global Modal key scope or dim other leaves. Approvals
// and write reviews continue to use the native Modal lifecycle.
class WindowModal {
  constructor(app) {
    this.app = app;
  }

  open(anchor) {
    const root = anchor?.closest(".mais-root");
    if (!root?.isConnected) return;
    for (const panel of active) {
      if (panel.root === root) {
        panel.focus();
        return;
      }
    }
    stopMotion(root);
    const old = leaving.get(root);
    let fold = 1;
    if (old) {
      const current = stopMotion(old.el, 1);
      if (old.anchor === anchor && old.kind === this.constructor) fold = current;
    }

    this.root = root;
    this.anchor = anchor;
    this.previous = root.ownerDocument.activeElement;
    const layer = this.containerEl = root.createDiv({ cls: "mais-pane-host modal-container" });
    const shade = this.shade = layer.createDiv({ cls: "modal-bg" });
    const el = this.modalEl = layer.createDiv({
      cls: "modal mais-window", attr: { role: "dialog", "aria-modal": "false", tabindex: "-1" }
    });
    const dismiss = el.createEl("button", {
      cls: "modal-header-button clickable-icon",
      attr: { type: "button", "aria-label": tr("Close", "关闭") }
    });
    setIcon(dismiss, "x");
    this.contentEl = el.createDiv({ cls: "modal-content" });
    // A pointer-down on the shade must not clear the panel's focus before
    // close() decides whether to restore the previous sidebar control.
    shade.addEventListener("mousedown", e => e.preventDefault());
    shade.addEventListener("click", () => this.close());
    dismiss.addEventListener("click", () => this.close());
    layer.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    });
    // Keep other leaves interactive and leave previously inert controls alone.
    this.covered = Array.from(root.children).filter(node => node !== layer && !node.inert);
    for (const node of this.covered) node.inert = true;
    active.add(this);
    try {
      layer.toggleClass("is-low", anchor.getBoundingClientRect().top >
        root.getBoundingClientRect().top + root.clientHeight / 2);
      this.onOpen();
      el.setAttribute("aria-label", this.contentEl.querySelector("h3")?.textContent || "Astronote");
      this.focus();
      if (!motionEnabled(el)) return;
      this.path = this.measure();
      moveSurface(el, this.path, fold, 0, null, shade);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  focus() {
    if (!this.modalEl.contains(this.root.ownerDocument.activeElement)) {
      (this.contentEl.querySelector("input:not([disabled]), textarea, [tabindex='0']") ||
        this.modalEl).focus({ preventScroll: true });
    }
  }

  measure() {
    return windowPath(this.modalEl.getBoundingClientRect(), this.anchor.getBoundingClientRect(),
      this.root.getBoundingClientRect());
  }

  close() {
    if (active.delete(this)) this.onClose();
  }

  onClose() {
    const { modalEl: el, root, anchor, containerEl: layer, previous } = this;
    const fold = stopMotion(el);
    const restore = layer.contains(root.ownerDocument.activeElement);
    const clear = () => {
      layer.remove();
      this.contentEl.empty();
    };
    for (const node of this.covered) node.inert = false;
    if (restore && !this.disposing && root.isConnected) {
      const target = root.contains(previous) && !previous.disabled ? previous : anchor;
      (target.isConnected && !target.disabled ? target : root.querySelector(".mais-textarea"))
        ?.focus({ preventScroll: true });
    }
    if (!this.path || this.disposing || !motionEnabled(el) || !root.contains(anchor)) {
      clear();
      return;
    }
    // Keep offsets intact without reparenting or cloning any conversation.
    const path = fold ? this.path : this.measure();
    trimRetiredList(el.querySelector(".mais-library-list"));
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    layer.classList.replace("modal-container", "mais-window-exit");
    leaving.set(root, { el, anchor, kind: this.constructor });
    moveSurface(el, path, fold, 1, () => {
      leaving.delete(root);
      clear();
    }, this.shade);
  }
}

module.exports = { WindowModal, closeWindows };
