"use strict";

const { previewSpace } = require("./preview-space.js");

// Only the recipient of a core hover-link may reposition its own preview.
// Don't reparent it: the core plugin owns rendering, links, and teardown.
const active = new WeakMap();

function closeNotePreview(view) {
  active.get(view)?.dismiss();
}

function followNotePreview(view, popover, target, pointerX) {
  const root = view.rootEl, el = popover.hoverEl;
  const doc = root?.ownerDocument, win = doc?.defaultView;
  if (!win?.ResizeObserver || !win.MutationObserver || el.ownerDocument !== doc ||
      !target || !root.contains(target)) return;

  closeNotePreview(view);
  const area = view.messagesEl?.contains(target) ? view.messagesEl : root;
  const abort = new win.AbortController();
  const resize = new win.ResizeObserver(fit);
  const placement = new win.MutationObserver(fit);
  const handle = { dismiss };
  let shown = false;
  active.set(view, handle);
  el.classList.add("is-mais-bound");

  function stop() {
    if (abort.signal.aborted) return;
    abort.abort();
    resize.disconnect();
    placement.disconnect();
    if (active.get(view) === handle) active.delete(view);
  }

  function dismiss() {
    // HoverPopover has no public hide method. Suppress just this surface
    // until core finishes the hover (unloading alone leaves an empty shell).
    el.classList.add("is-mais-dismissed");
    stop();
  }

  function fit() {
    if (abort.signal.aborted) return;
    if (!el.isConnected) {
      if (shown) stop();
      return;
    }
    if (view._closed || view.hoverPopover !== popover || !area.contains(target)) return dismiss();
    const rect = area.getBoundingClientRect();
    const link = target.getBoundingClientRect();
    const space = previewSpace(rect, link, { width: win.innerWidth, height: win.innerHeight }, pointerX);
    if (!space || !link.height || !link.width) return dismiss();
    const set = (key, px) => {
      const value = px + "px";
      if (el.style[key] !== value) el.style[key] = value;
    };
    // Core can write a second position after rendering its first paragraph.
    // Reconcile only changed fields, without a document-wide observer or timer.
    set("width", space.width);
    set("maxHeight", space.maxHeight);
    if (el.style.right) el.style.removeProperty("right");
    set("left", space.left);
    // A core preview above its source uses bottom instead of top. Setting
    // both constrains its height to the gap as the Markdown is inserted.
    const release = space.up ? "top" : "bottom";
    if (el.style[release]) el.style.removeProperty(release);
    if (space.up) set("bottom", win.innerHeight - space.edge);
    else set("top", space.edge);
    const side = space.up ? "above" : "below";
    if (el.dataset.maisSide !== side) el.dataset.maisSide = side;
    shown = true;
  }

  const watch = { signal: abort.signal };
  doc.addEventListener("keydown", ev => {
    if (ev.key !== "Escape" || ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
    const inside = root.contains(ev.target) || el.contains(ev.target);
    if (!inside && !target.matches(":hover") && !el.matches(":hover")) return;
    if (inside) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    dismiss();
  }, { ...watch, capture: true });
  area.addEventListener("scroll", dismiss, { ...watch, passive: true });
  win.addEventListener("resize", fit, { ...watch, passive: true });
  resize.observe(area);
  resize.observe(el);
  placement.observe(el, { attributeFilter: ["style"] });
  popover.register?.(stop);
  fit();
  return stop;
}

module.exports = { closeNotePreview, followNotePreview };
