"use strict";

const { dismissSurface, menuPath, moveSurface, stopMotion } = require("../shared/motion.js");
const { computePopoverRect } = require("../shared/geometry.js");
const { setIcon } = require("obsidian");
const { addRemoveAction, bindMenuKeys, markChoice } = require("./navigation.js");

const menusPopoverMethods = {
  closePopover(opts = {}) {
    const anchor = this.activePopoverAnchor;
    const pop = this.activePopoverEl;
    const focused = pop?.ownerDocument.activeElement;
    if (!opts.immediate && !opts.outside && !this._closed && (anchor?.tagName === "BUTTON" || anchor?.getAttribute?.("role")==="button") &&
        anchor.isConnected && pop?.contains(focused) && focused.matches(":focus-visible")) {
      anchor.focus({ preventScroll: true });
    }
    if (this.popoverCleanup) {
      try {
        this.popoverCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.popoverCleanup = null;
    }
    if (this.activePopoverAnchor) {
      this.activePopoverAnchor.classList.remove("is-open");
      this.activePopoverAnchor = null;
    }
    this.activePopoverEl = null;
    if (opts.immediate) stopMotion(this._closingPopover?.el);
    if (!pop) return;

    this._closingPopover = { el: pop, anchor };
    dismissSurface(pop, menuPath(pop.dataset.placement === "top"), opts.immediate, () => {
      if (this._closingPopover?.el === pop) this._closingPopover = null;
    });
  },

  openPopover(anchorEl, opts, renderFn) {
    if (!anchorEl?.isConnected || this._closed) {
      this.closePopover({ immediate: true });
      return;
    }
    if (this.activePopoverAnchor === anchorEl && this.activePopoverEl) {
      this.closePopover();
      return;
    }
    stopMotion(this.rootEl);
    const previous = this._closingPopover;
    const fold = previous?.anchor === anchorEl ? stopMotion(previous.el, 1) : 1;
    this.closePopover({ immediate: true });

    const hostDoc = anchorEl?.ownerDocument || activeDocument;
    const hostWindow = hostDoc.defaultView || window;
    const pop = hostDoc.createElement("div");
    pop.className = "mais-popover";
    if (opts && opts.popoverClass) pop.classList.add(opts.popoverClass);

    const viewportEl = hostDoc.createElement("div");
    viewportEl.className = "mais-popover-viewport";
    viewportEl._outerPopover = pop;
    pop._viewportEl = viewportEl;
    pop.appendChild(viewportEl);
    hostDoc.body.appendChild(pop);

    const reposition = () => {
      if (!pop.isConnected || pop.classList.contains("is-closing")) return;
      if (!anchorEl.isConnected) {
        this.closePopover({ immediate: true });
        return;
      }
      const anchorRect = anchorEl.getBoundingClientRect();
      if (anchorRect.width === 0 && anchorRect.height === 0) {
        this.closePopover({ immediate: true });
        return;
      }
      const vEl = (opts && opts.verticalAnchorEl && opts.verticalAnchorEl.isConnected) ? opts.verticalAnchorEl : anchorEl;
      const vRect = vEl.getBoundingClientRect();
      const boundsEl = (opts && opts.boundsEl) || this.rootEl || this.contentEl;
      const bRect = boundsEl && boundsEl.getBoundingClientRect ? boundsEl.getBoundingClientRect() : null;

      // Measure natural dimensions inside initial bounds before clamping
      const prelim = computePopoverRect({
        anchorRect,
        verticalAnchorRect: vRect,
        boundsRect: bRect,
        viewport: { width: hostWindow.innerWidth, height: hostWindow.innerHeight },
        naturalWidth: pop.offsetWidth || 240,
        naturalHeight: pop.offsetHeight || 220,
        opts
      });

      if (prelim.width !== null) {
        pop.style.width = `${prelim.width}px`;
        pop.style.minWidth = "";
      } else {
        pop.style.width = "";
        pop.style.minWidth = `${prelim.minWidth}px`;
      }
      pop.style.maxWidth = `${prelim.maxWidth}px`;
      pop.style.maxHeight = `${prelim.maxHeight}px`;

      const measuredW = pop.offsetWidth || pop.getBoundingClientRect().width;
      const measuredH = pop.offsetHeight || pop.getBoundingClientRect().height;
      const finalRect = computePopoverRect({
        anchorRect,
        verticalAnchorRect: vRect,
        boundsRect: bRect,
        viewport: { width: hostWindow.innerWidth, height: hostWindow.innerHeight },
        naturalWidth: measuredW,
        naturalHeight: measuredH,
        opts
      });

      pop.style.left = `${finalRect.left}px`;
      pop.style.top = `${finalRect.top}px`;
      pop.style.transformOrigin = `${finalRect.originX}px ${finalRect.originY}px`;
      pop.setAttribute("data-placement", finalRect.actualPlacement);
    };

    renderFn(viewportEl, reposition, pop);
    reposition();
    pop.classList.add("is-open");
    moveSurface(pop, menuPath(pop.dataset.placement === "top"), fold, 0);

    anchorEl.classList.add("is-open");
    this.activePopoverEl = pop;
    this.activePopoverAnchor = anchorEl;
    const unbindMenuKeys = bindMenuKeys(this, pop, anchorEl);
    this.syncAnimationPauseState();

    const onMouseDown = (ev) => {
      if (!pop.contains(ev.target) && !anchorEl.contains(ev.target)) {
        this.closePopover({ outside: true });
      }
    };
    const onKeyDown = (ev) => {
      if (ev.key === "Escape" && !ev.isComposing && ev.keyCode !== 229) {
        this.closePopover();
      }
    };

    let rafId = 0;
    const scheduleReposition = () => {
      if (rafId) hostWindow.cancelAnimationFrame(rafId);
      rafId = hostWindow.requestAnimationFrame(() => {
        rafId = 0;
        reposition();
      });
    };

    let resizeObserver = null;
    if (typeof ResizeObserver !== "undefined" && (this.rootEl || this.contentEl)) {
      resizeObserver = new ResizeObserver(scheduleReposition);
      resizeObserver.observe(this.rootEl || this.contentEl);
    }

    const timer = hostWindow.setTimeout(() => {
      hostDoc.addEventListener("mousedown", onMouseDown);
      hostDoc.addEventListener("keydown", onKeyDown);
      hostWindow.addEventListener("resize", scheduleReposition);
    }, 0);

    this.popoverCleanup = () => {
      unbindMenuKeys();
      hostWindow.clearTimeout(timer);
      if (rafId) hostWindow.cancelAnimationFrame(rafId);
      hostDoc.removeEventListener("mousedown", onMouseDown);
      hostDoc.removeEventListener("keydown", onKeyDown);
      hostWindow.removeEventListener("resize", scheduleReposition);
      opts?.onClose?.();
      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
    };
  },

  createPopElement(parent, tag, cls, text) {
    const el = (parent?.ownerDocument || activeDocument).createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  },

  createPopItem(listEl, { title, sub, icon, customIconEl, badge, active, danger, disabled, onClick, onDelete, warning, chat }) {
    const group = onDelete ? this.createPopElement(listEl, "div", "mais-pop-entry") : listEl;
    const row = this.createPopElement(
      group,
      "div",
      `mais-pop-item${active ? " is-active" : ""}${danger ? " is-danger" : ""}`
    );
    row.setAttribute("role", "button");
    if (active) row.setAttribute("aria-current", "true");
    if (chat) {
      row.classList.add("is-chat");
      markChoice(row, chat);
    }
    row.tabIndex = disabled ? -1 : 0;
    if (disabled) row.setAttribute("aria-disabled", "true");

    if (customIconEl) {
      const iconEl = this.createPopElement(row, "span", "mais-pop-item-icon mais-pop-brand-icon");
      iconEl.appendChild(customIconEl);
    } else if (icon) {
      const iconEl = this.createPopElement(row, "span", "mais-pop-item-icon");
      setIcon(iconEl, icon);
    }

    const main = this.createPopElement(row, "span", "mais-pop-item-main");
    this.createPopElement(main, "span", "mais-pop-item-title", title);
    if (sub) {
      this.createPopElement(main, "span", "mais-pop-item-sub", sub);
    }

    if (badge) {
      this.createPopElement(row, "span", "mais-pop-badge", badge);
    }

    if (onDelete) addRemoveAction(this, group, title, onDelete, warning);
    row.addEventListener("pointerenter", () => {
      if (Array.from(main.children).some(el => el.scrollWidth > el.clientWidth + 1)) {
        row.title = [title, sub].filter(Boolean).join("\n");
      } else row.removeAttribute("title");
    });

    if (active) {
      const chk = this.createPopElement(row, "span", "mais-pop-check");
      setIcon(chk, "check");
    }

    row.addEventListener("click", () => {
      if (!disabled && onClick) onClick();
    });
    row.addEventListener("keydown", (ev) => {
      if (ev.target !== row || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat && !disabled && onClick) onClick();
      }
    });
    return row;
  }
};

module.exports = { menusPopoverMethods };
