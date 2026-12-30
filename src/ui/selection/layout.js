"use strict";

const { tr } = require("../../i18n/index.js");
const { selectionDocument } = require("./windows.js");
const { regionSource } = require("../sources/selection.js");

// offsetWidth and offsetHeight are independent of the opening transition.
// Never let a label in a long locale expand into the neighboring pane.
function fitSelectionPopup(el, bounds) {
  el.style.maxWidth = Math.max(0, bounds.right - bounds.left) + "px";
  const input = el.querySelector(".mais-sel-ask-input");
  if (input) {
    input.placeholder = bounds.right - bounds.left < 260 ? tr("Ask…", "提问…") : tr("Ask about this selection…", "针对选文提问…");
  }
  if (el.classList.contains("mais-sel-bar")) {
    el.classList.remove("is-compact");
    if (el.scrollWidth > el.clientWidth) el.classList.add("is-compact");
  }
  return { width: el.offsetWidth, height: el.offsetHeight };
}

const selectionLayoutMethods = {
  isAstralSelectableNode(el) {
    if (!el || typeof el.closest !== "function") return false;
    if (!el.closest(".mais-root")) return false;
    if (
      el.closest(
        "button, input, textarea, select, summary, .mais-header, .mais-composer, .mais-composer-card, .mais-msg-actions, .mais-popover, .mais-question-card"
      )
    ) {
      return false;
    }
    return Boolean(el.closest(".mais-msg-body, .mais-reasoning-body, .mais-trace-content"));
  },

  captureCurrentSelectionContext(doc = activeDocument) {
    const sel = doc.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const text = sel.toString().trim();
    if (!text) return null;

    const anchorNode = sel.anchorNode;
    const anchorEl =
      anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE
        ? anchorNode
        : anchorNode && anchorNode.parentElement;
    if (!anchorEl || anchorEl.ownerDocument !== doc) return null;

    const focusNode = sel.focusNode;
    const focusEl =
      focusNode && focusNode.nodeType === Node.ELEMENT_NODE
        ? focusNode
        : focusNode && focusNode.parentElement;

    if (
      !focusEl || focusEl.ownerDocument !== doc ||
      anchorEl.closest("input, textarea, select, [data-private], [data-sensitive], [data-redact]") ||
      focusEl.closest("input, textarea, select, [data-private], [data-sensitive], [data-redact]") ||
      anchorEl.closest(".mais-popover") ||
      anchorEl.closest(".mais-sel-bar") ||
      anchorEl.closest(".mais-sel-ask-box") ||
      anchorEl.closest(".pdf-ollama-translator-popup") ||
      anchorEl.closest(".pdf-ollama-translator-note-modal") ||
      anchorEl.closest(".pdf-ollama-translator-highlight-note-editor") ||
      anchorEl.closest(".modal")
    ) {
      return null;
    }

    const astralRoot = anchorEl.closest(".mais-root");
    if (astralRoot) {
      if (!astralRoot.contains(focusEl)) return null;
      if (
        anchorEl.closest(
          "button, input, textarea, select, summary, .mais-header, .mais-composer, .mais-composer-card, .mais-msg-actions, .mais-question-card"
        )
      ) {
        return null;
      }
      if (!this.isAstralSelectableNode(anchorEl) && !this.isAstralSelectableNode(focusEl)) {
        return null;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      return {
        text,
        sourcePath: tr("Astronote chat", "Astronote 对话"),
        inAstral: true,
        containerEl: astralRoot,
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom
        }
      };
    }

    const pane = anchorEl.closest(".workspace-leaf-content");
    if (!pane || !pane.contains(focusEl) || !anchorEl.closest(".workspace-split.mod-root, .workspace-window.mod-root")) return null;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;

    const source = regionSource(this.app, anchorEl, rect, text);
    return {
      text,
      source,
      sourcePath: source?.path || "",
      inAstral: false,
      containerEl: pane,
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      }
    };
  },

  getMainPaneBounds() {
    const doc = selectionDocument(this), win = doc?.defaultView || window;
    const vw = win.innerWidth;
    const root = doc.querySelector(".workspace-split.mod-root");
    if (root) {
      const rect = root.getBoundingClientRect();
      if (rect && rect.width > 120) {
        return {
          left: Math.max(12, Math.round(rect.left) + 12),
          right: Math.min(vw - 12, Math.round(rect.right) - 12)
        };
      }
    }
    return { left: 12, right: vw - 12 };
  },

  rectsOverlap(a, b, pad = 6) {
    return (
      a.left < b.right + pad &&
      a.right + pad > b.left &&
      a.top < b.bottom + pad &&
      a.bottom + pad > b.top
    );
  },

  getActiveSelectionRect() {
    const doc = selectionDocument(this), win = doc?.defaultView || window;
    if (typeof win.getSelection === "function") {
      const sel = win.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().trim()) {
        const anchorNode = sel.anchorNode;
        const anchorEl =
          anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE
            ? anchorNode
            : anchorNode && anchorNode.parentElement;
        const focusNode = sel.focusNode;
        const focusEl =
          focusNode && focusNode.nodeType === Node.ELEMENT_NODE
            ? focusNode
            : focusNode && focusNode.parentElement;
        if (
          anchorEl &&
          anchorEl.closest &&
          (anchorEl.closest(".workspace-split.mod-root") ||
            this.isAstralSelectableNode(anchorEl) ||
            (anchorEl.closest(".mais-root") && this.isAstralSelectableNode(focusEl)))
        ) {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect && (rect.width > 0 || rect.height > 0)) {
            return {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom
            };
          }
        }
      }
    }
    return this.selPayload && this.selPayload.rect ? this.selPayload.rect : null;
  },

  getContentColumnBounds(paneBounds, selRect) {
    const doc = selectionDocument(this), win = doc?.defaultView || window;
    const scope =
      (this.selPayload?.containerEl?.isConnected && this.selPayload.containerEl) ||
      doc.querySelector(".workspace-leaf.mod-active") ||
      doc.querySelector(".workspace-split.mod-root");
    if (!scope) return null;

    let colRect = null;
    const pdfPages = scope.querySelectorAll ? scope.querySelectorAll(".pdf-viewer .page") : [];
    if (pdfPages && pdfPages.length > 0) {
      const targetY = selRect ? (selRect.top + selRect.bottom) / 2 : win.innerHeight / 2;
      let bestDist = Infinity;
      for (const page of pdfPages) {
        if (!page || !page.isConnected) continue;
        const pcs = win.getComputedStyle(page);
        if (pcs.display === "none" || pcs.visibility === "hidden") continue;
        const pr = page.getBoundingClientRect();
        if (!pr || pr.width <= 120 || pr.height <= 0) continue;
        const dist =
          targetY >= pr.top && targetY <= pr.bottom
            ? 0
            : Math.min(Math.abs(targetY - pr.top), Math.abs(targetY - pr.bottom));
        if (dist < bestDist) {
          bestDist = dist;
          colRect = pr;
        }
      }
    }

    if (!colRect) {
      const selectors = [
        ".markdown-source-view.mod-cm6 .cm-sizer",
        ".markdown-source-view.mod-cm6 .cm-content",
        ".markdown-reading-view .markdown-preview-sizer"
      ];
      for (const s of selectors) {
        const node = scope.querySelector ? scope.querySelector(s) : null;
        if (!node || !node.isConnected) continue;
        const parentView = node.closest
          ? node.closest(".markdown-source-view, .markdown-reading-view")
          : null;
        if (parentView) {
          const pvStyle = win.getComputedStyle(parentView);
          if (pvStyle.display === "none" || pvStyle.visibility === "hidden") continue;
        }
        const cs = win.getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = node.getBoundingClientRect();
        if (r && r.width > 120) {
          colRect = r;
          break;
        }
      }
    }

    if (!colRect || colRect.width <= 120) return null;

    let left = colRect.left;
    let right = colRect.right;
    if (selRect) {
      left = Math.min(left, selRect.left);
      right = Math.max(right, selRect.right);
    }
    left = Math.max(paneBounds.left, Math.round(left));
    right = Math.min(paneBounds.right, Math.round(right));
    if (left <= paneBounds.left && right >= paneBounds.right) {
      return null;
    }
    return { left, right };
  },

  reconcileEditingToolbar() {
    const doc = selectionDocument(this), win = doc?.defaultView || window;
    if (this._reconcilingEditingToolbar) return;
    const selRect = this.getActiveSelectionRect();
    if (!selRect) return;

    const nodes = doc.querySelectorAll(
      '.editingToolbarModalBar[data-toolbar-style="following"], #editingToolbarModalBar[data-toolbar-style="following"]'
    );
    if (!nodes || nodes.length === 0) return;

    this._reconcilingEditingToolbar = true;
    try {
      for (const tb of nodes) {
        if (!tb || !tb.isConnected) continue;
        const cs = win.getComputedStyle(tb);
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) <= 0.05) {
          continue;
        }
        const tbRect = tb.getBoundingClientRect();
        if (!tbRect || tbRect.width <= 0 || tbRect.height <= 0) continue;

        const overlapsVert = tbRect.bottom > selRect.top - 8 && tbRect.top < selRect.bottom + 8;
        const overlapsHoriz = tbRect.left < selRect.right + 6 && tbRect.right > selRect.left - 6;
        if (!overlapsVert || !overlapsHoriz) continue;

        const styleTop = parseFloat(tb.style.top) || 0;
        const delta = tbRect.bottom - (selRect.top - 10);
        if (tbRect.top - delta >= 12) {
          tb.style.top = `${Math.round(styleTop - delta)}px`;
        } else {
          const shiftDown = selRect.bottom + 10 - tbRect.top;
          tb.style.top = `${Math.round(styleTop + shiftDown)}px`;
        }
      }
    } finally {
      if (this.editingToolbarObserver) this.editingToolbarObserver.takeRecords();
      this._reconcilingEditingToolbar = false;
    }
  },

  getVisibleEditingToolbars(excludeEl) {
    const doc = selectionDocument(this), win = doc?.defaultView || window;
    const rects = [];
    const nodes = doc.querySelectorAll(
      "#editingToolbarModalBar, .editingToolbarModalBar, #editingToolbarPopoverBar, .editingToolbarPopoverBar"
    );
    for (const node of nodes) {
      if (!node || !node.isConnected || node === excludeEl) continue;
      const cs = win.getComputedStyle(node);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) <= 0.05) {
        continue;
      }
      const r = node.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        rects.push(r);
      }
    }
    return rects;
  },

  positionFloatingNode(el, rect) {
    const doc = el.ownerDocument || selectionDocument(this), win = doc?.defaultView || window;
    const isAstral = Boolean(this.selPayload && this.selPayload.inAstral);
    if (isAstral) {
      const container =
        this.selPayload && this.selPayload.containerEl && this.selPayload.containerEl.isConnected
          ? this.selPayload.containerEl
          : doc.querySelector(".mais-root");
      const rootRect =
        container && typeof container.getBoundingClientRect === "function"
          ? container.getBoundingClientRect()
          : null;
      const bounds =
        rootRect && rootRect.width > 120
          ? {
              left: Math.max(8, Math.round(rootRect.left) + 8),
              right: Math.min(win.innerWidth - 8, Math.round(rootRect.right) - 8)
            }
          : { left: 12, right: win.innerWidth - 12 };

      const elRect = fitSelectionPopup(el, bounds);
      const vh = win.innerHeight;
      const elW = elRect.width || 180;
      const elH = elRect.height || 36;
      const selCenterX = (rect.left + rect.right) / 2;

      let placement = "top";
      const left = Math.max(
        bounds.left,
        Math.min(selCenterX - elW / 2, Math.max(bounds.left, bounds.right - elW))
      );
      let top = rect.top - elH - 10;
      const minTop = rootRect ? Math.max(12, Math.round(rootRect.top) + 52) : 12;
      const maxTop = Math.min(vh - 12, (rootRect?.bottom ?? vh) - 8) - elH;
      if (top < minTop) {
        placement = "bottom";
        top = rect.bottom + 10;
      }
      top = Math.max(minTop, Math.min(maxTop, top));

      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      const originX = Math.round(Math.max(12, Math.min(elW - 12, selCenterX - left)));
      el.style.transformOrigin = `${originX}px ${placement === "top" ? `${Math.round(elH)}px` : "0px"}`;
      el._placement = placement;
      return;
    }

    this.reconcileEditingToolbar();

    const bounds = this.getMainPaneBounds();
    const pane = this.selPayload?.containerEl;
    let minTop = 12, maxBottom = win.innerHeight - 12;
    if (pane?.isConnected) {
      const r = pane.getBoundingClientRect();
      if (r.height > 100) {
        minTop = Math.max(minTop, Math.ceil(r.top) + 8);
        maxBottom = Math.min(maxBottom, Math.floor(r.bottom) - 8);
      }
      if (r.width > 100) {
        bounds.left = Math.max(bounds.left, Math.round(r.left) + 8);
        bounds.right = Math.min(bounds.right, Math.round(r.right) - 8);
      }
    }
    const elRect = fitSelectionPopup(el, bounds);
    const elW = elRect.width || 180;
    const elH = elRect.height || 36;
    const fitTop = y => Math.max(minTop, Math.min(y, maxBottom - elH));
    const col = this.getContentColumnBounds(bounds, rect);
    const rightSpace = col ? bounds.right - col.right - 14 : 0;
    const leftSpace = col ? col.left - bounds.left - 14 : 0;
    const selCenterX = (rect.left + rect.right) / 2;

    let placement = "top";
    let left = selCenterX - elW / 2;
    let top = rect.top - elH - 10;

    if (col && rightSpace >= Math.min(elW, 200) && rightSpace >= elW) {
      placement = "side-right";
      left = col.right + 14;
      top = fitTop(rect.top);
    } else if (col && leftSpace >= Math.min(elW, 200) && leftSpace >= elW) {
      placement = "side-left";
      left = col.left - elW - 14;
      top = fitTop(rect.top);
    } else {
      left = Math.max(bounds.left, Math.min(left, Math.max(bounds.left, bounds.right - elW)));
    }

    const toolbars = this.getVisibleEditingToolbars(el);
    for (const tb of toolbars) {
      const cand = { left, top, right: left + elW, bottom: top + elH };
      if (!this.rectsOverlap(cand, tb, 8)) continue;
      if (placement === "side-right" || placement === "side-left") {
        const belowTb = tb.bottom + 8;
        const aboveTb = tb.top - elH - 8;
        if (belowTb + elH <= maxBottom) {
          top = belowTb;
        } else if (aboveTb >= minTop) {
          top = aboveTb;
        }
      } else if (tb.top - elH - 8 >= minTop) {
        top = tb.top - elH - 8;
      } else if (tb.right + 8 + elW <= bounds.right) {
        left = tb.right + 8;
        top = fitTop(tb.top);
      } else if (tb.left - 8 - elW >= bounds.left) {
        left = tb.left - 8 - elW;
        top = fitTop(tb.top);
      } else {
        placement = "bottom";
        top = rect.bottom + 10;
      }
    }

    if (placement === "top" && top < minTop) {
      placement = "bottom";
      top = rect.bottom + 10;
    }
    top = fitTop(top);

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    const originX =
      placement === "side-right"
        ? 0
        : placement === "side-left"
          ? Math.round(elW)
          : Math.round(Math.max(12, Math.min(elW - 12, selCenterX - left)));
    el.style.transformOrigin = `${originX}px ${
      placement === "top" ? `${Math.round(elH)}px` : placement === "bottom" ? "0px" : "18px"
    }`;
    el._placement = placement;
    this.reconcileTranslatorPopup();
  },

  repositionActiveSelectionUi() {
    if (!this.selPayload || !this.selPayload.rect) return;
    const activeEl =
      this.selAskBoxEl && this.selAskBoxEl.isConnected && !this.selAskBoxEl.classList.contains("is-closing")
        ? this.selAskBoxEl
        : this.selBarEl && this.selBarEl.isConnected && !this.selBarEl.classList.contains("is-closing")
          ? this.selBarEl
          : null;
    if (!activeEl) return;
    this.positionFloatingNode(activeEl, this.selPayload.rect);
  },

  scheduleSelectionReposition() {
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    if (typeof requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => this.repositionActiveSelectionUi());
    }
    this.selRepositionTimer = window.setTimeout(() => {
      this.selRepositionTimer = null;
      this.repositionActiveSelectionUi();
    }, 180);
  }
};

module.exports = { selectionLayoutMethods };
