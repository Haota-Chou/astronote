"use strict";

const { setIcon } = require("obsidian");
const { followNotePreview } = require("./preview-position.js");

function decorateNotePreview(el, path) {
  // Only decorate an Obsidian Markdown preview owned by this request. Other
  // renderers can implement hover-link with a different kind of surface.
  if (!el?.classList?.contains("hover-popover") || el.classList.contains("mais-peek") ||
      !el.querySelector?.(":scope > .markdown-embed") || !el.createDiv) return;
  const parts = path.replace(/\.md$/i, "").split("/");
  const name = parts.pop();
  const bar = el.createDiv({ cls: "mais-peek-path", attr: { title: path } });
  setIcon(bar.createSpan({ cls: "mais-peek-mark" }), "file-text");
  if (parts.length) {
    bar.createSpan({ cls: "mais-peek-folder", text: parts.join(" / ") });
    setIcon(bar.createSpan({ cls: "mais-peek-separator" }), "chevron-right");
  }
  bar.createSpan({ cls: "mais-peek-doc", text: name });
  el.prepend(bar);
  el.classList.add("mais-peek");
  return true;
}

// Page preview owns the modifier, delay, rendering and lifecycle. Each event
// keeps its own path so reordering or canceling hover events cannot relabel a
// different preview. A late close must not clear the next one.
function previewNote(view, event, targetEl, file, subpath, sourcePath) {
  const path = file.path;
  let owned, stop;
  const hoverParent = {
    get hoverPopover() { return view.hoverPopover ?? null; },
    set hoverPopover(next) {
      if (!next) {
        stop?.();
        stop = null;
        if (view.hoverPopover === owned) view.hoverPopover = null;
        owned = null;
        return;
      }
      owned = next;
      view.hoverPopover = next;
      if (decorateNotePreview(next.hoverEl, path)) {
        stop = followNotePreview(view, next, targetEl, event.clientX);
      }
    }
  };
  view.app.workspace.trigger("hover-link", {
    event, source: view.plugin.manifest.id, hoverParent, targetEl, linktext: path + (subpath || ""), sourcePath
  });
}

module.exports = { previewNote };
