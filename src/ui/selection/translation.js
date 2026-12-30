"use strict";

const { mainDocument, selectionDocument } = require("./windows.js");


const selectionTranslationMethods = {
  reconcileTranslatorPopup(popupEl) {
    if (this._reconcilingTranslatorPopup) return;
    const doc = selectionDocument(this);
    if (popupEl && popupEl.ownerDocument !== doc) return;
    const win = doc.defaultView || window;
    const popup = popupEl || doc.querySelector(".pdf-ollama-translator-popup");
    if (!popup || !popup.isConnected) return;
    const pStyle = win.getComputedStyle(popup);
    if (pStyle.display === "none") return;

    let pRect = popup.getBoundingClientRect();
    if (!pRect || pRect.width <= 0 || pRect.height <= 0) return;

    const bounds = this.getMainPaneBounds();
    const vh = win.innerHeight;
    const paneWidth = Math.max(210, bounds.right - bounds.left);
    const selRect = this.getActiveSelectionRect();
    const col = this.getContentColumnBounds(bounds, selRect);
    const rightMargin = col ? bounds.right - col.right - 14 : 0;
    const leftMargin = col ? col.left - bounds.left - 14 : 0;

    this._reconcilingTranslatorPopup = true;
    try {
      let targetMaxWidth = Math.min(360, paneWidth);
      let nextLeft = pRect.left;
      let nextTop = pRect.top;

      if (col && rightMargin >= 210) {
        targetMaxWidth = Math.min(360, Math.floor(rightMargin));
        nextLeft = col.right + 14;
        nextTop = selRect ? selRect.top : pRect.top;
      } else if (col && leftMargin >= 210) {
        targetMaxWidth = Math.min(360, Math.floor(leftMargin));
        nextLeft = col.left - Math.min(pRect.width, targetMaxWidth) - 14;
        nextTop = selRect ? selRect.top : pRect.top;
      } else if (selRect && bounds.right - selRect.right - 16 >= 220) {
        targetMaxWidth = Math.min(360, Math.floor(bounds.right - selRect.right - 16));
        nextLeft = selRect.right + 16;
        nextTop = selRect.top;
      } else if (selRect && selRect.left - bounds.left - 16 >= 220) {
        targetMaxWidth = Math.min(360, Math.floor(selRect.left - bounds.left - 16));
        nextLeft = selRect.left - Math.min(pRect.width, targetMaxWidth) - 16;
        nextTop = selRect.top;
      } else {
        targetMaxWidth = Math.min(360, paneWidth);
        nextLeft = Math.max(
          bounds.left,
          Math.min(selRect ? selRect.left : pRect.left, Math.max(bounds.left, bounds.right - Math.min(pRect.width, targetMaxWidth)))
        );
        nextTop = selRect ? selRect.bottom + 14 : pRect.top;
        if (selRect && nextTop + pRect.height > vh - 12 && selRect.top - pRect.height - 14 >= 12) {
          nextTop = selRect.top - pRect.height - 14;
        }
      }

      const nextMaxWidthStr = `${targetMaxWidth}px`;
      if (popup.style.maxWidth !== nextMaxWidthStr) {
        popup.style.maxWidth = nextMaxWidthStr;
        pRect = popup.getBoundingClientRect();
      }
      if (col && rightMargin < 210 && leftMargin >= 210) {
        nextLeft = col.left - pRect.width - 14;
      } else if (selRect && !(col && rightMargin >= 210) && bounds.right - selRect.right - 16 < 220 && selRect.left - bounds.left - 16 >= 220) {
        nextLeft = selRect.left - pRect.width - 16;
      }
      nextLeft = Math.max(bounds.left, Math.min(nextLeft, Math.max(bounds.left, bounds.right - pRect.width)));

      const rawObstacles = [this.selBarEl, this.selAskBoxEl, ...doc.querySelectorAll(".mais-popover")];
      const obstacleRects = [];
      for (const obs of rawObstacles) {
        if (!obs || !obs.isConnected || obs.classList.contains("is-closing")) continue;
        const ocs = win.getComputedStyle(obs);
        if (ocs.display === "none" || ocs.visibility === "hidden") continue;
        const or = obs.getBoundingClientRect();
        if (or && or.width > 0 && or.height > 0) {
          obstacleRects.push(or);
        }
      }
      for (const tbRect of this.getVisibleEditingToolbars(popup)) {
        obstacleRects.push(tbRect);
      }

      for (const oRect of obstacleRects) {
        const cand = {
          left: nextLeft,
          top: nextTop,
          right: nextLeft + pRect.width,
          bottom: nextTop + pRect.height
        };
        if (!this.rectsOverlap(cand, oRect, 6)) continue;
        const belowTop = oRect.bottom + 8;
        const aboveTop = oRect.top - pRect.height - 8;
        if (belowTop + pRect.height <= vh - 12) {
          nextTop = belowTop;
        } else if (aboveTop >= 12) {
          nextTop = aboveTop;
        } else if (oRect.right + 8 + pRect.width <= bounds.right) {
          nextLeft = oRect.right + 8;
        } else if (oRect.left - 8 - pRect.width >= bounds.left) {
          nextLeft = oRect.left - 8 - pRect.width;
        } else {
          nextTop = Math.max(12, Math.min(belowTop, Math.max(12, vh - pRect.height - 12)));
        }
      }

      nextTop = Math.max(12, Math.min(nextTop, Math.max(12, vh - pRect.height - 12)));
      if (Math.abs(nextLeft - pRect.left) > 1) {
        popup.style.left = `${Math.round(nextLeft)}px`;
      }
      if (Math.abs(nextTop - pRect.top) > 1) {
        popup.style.top = `${Math.round(nextTop)}px`;
      }
    } finally {
      if (this.translatorPopupObserver) this.translatorPopupObserver.takeRecords();
      this._reconcilingTranslatorPopup = false;
    }
  },

  setupTranslatorOverlapGuard() {
    const doc = mainDocument(this);
    const TOOLBAR_SELECTOR =
      "#editingToolbarModalBar, .editingToolbarModalBar, #editingToolbarPopoverBar, .editingToolbarPopoverBar";
    const observedToolbars = new WeakSet();

    if (this.editingToolbarObserver) {
      try {
        this.editingToolbarObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
    }
    this.editingToolbarObserver = new MutationObserver(() => {
      this.reconcileEditingToolbar();
      this.repositionActiveSelectionUi();
    });

    const observeToolbars = (root) => {
      if (!root) return;
      if (root.nodeType === Node.ELEMENT_NODE && root.matches && root.matches(TOOLBAR_SELECTOR)) {
        if (!observedToolbars.has(root)) {
          observedToolbars.add(root);
          this.editingToolbarObserver.observe(root, {
            attributes: true,
            attributeFilter: ["style", "class"]
          });
        }
      }
      if (root.querySelectorAll) {
        const list = root.querySelectorAll(TOOLBAR_SELECTOR);
        for (const el of list) {
          if (!el || observedToolbars.has(el)) continue;
          observedToolbars.add(el);
          this.editingToolbarObserver.observe(el, {
            attributes: true,
            attributeFilter: ["style", "class"]
          });
        }
      }
    };

    const attachToolbarHostObserver = () => {
      const host =
        doc.querySelector(".mod-vertical.mod-root") ||
        doc.querySelector(".workspace-split.mod-root");
      if (!host) return;
      if (this.toolbarHostObserver) {
        try {
          this.toolbarHostObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
      this.toolbarHostObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node && node.nodeType === Node.ELEMENT_NODE) {
              observeToolbars(node);
            }
          }
        }
      });
      this.toolbarHostObserver.observe(host, { childList: true });
    };

    const attachPopupObserver = (popup) => {
      if (!popup) return;
      if (this.translatorPopupObserver) {
        try {
          this.translatorPopupObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
      this.translatorPopupObserver = new MutationObserver(() => this.reconcileTranslatorPopup(popup));
      this.translatorPopupObserver.observe(popup, {
        attributes: true,
        attributeFilter: ["style", "class"]
      });
      this.reconcileTranslatorPopup(popup);
    };

    const existing = doc.querySelector(".pdf-ollama-translator-popup");
    if (existing) {
      attachPopupObserver(existing);
    }
    observeToolbars(doc);
    attachToolbarHostObserver();

    if (this.translatorBodyObserver) {
      try {
        this.translatorBodyObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
    }
    this.translatorBodyObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node && node.nodeType === Node.ELEMENT_NODE) {
            observeToolbars(node);
            if (node.classList && node.classList.contains("pdf-ollama-translator-popup")) {
              attachPopupObserver(node);
            } else {
              const nested = node.querySelector && node.querySelector(".pdf-ollama-translator-popup");
              if (nested) {
                attachPopupObserver(nested);
              }
            }
          }
        }
      }
    });
    this.translatorBodyObserver.observe(doc.body, { childList: true });

    this.app.workspace.onLayoutReady(() => {
      observeToolbars(doc);
      attachToolbarHostObserver();
      this.repositionActiveSelectionUi();
      this.reconcileTranslatorPopup();
    });

    this.registerEvent(
      this.app.workspace.on("resize", () => {
        this.repositionActiveSelectionUi();
        this.reconcileTranslatorPopup();
      })
    );
  }
};

module.exports = { selectionTranslationMethods };
