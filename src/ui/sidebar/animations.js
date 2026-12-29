"use strict";

const { watchStatusInset } = require("./status-inset.js");
const { watchDock } = require("./dock.js");
const { replySurfaces } = require("../chat/reveal.js");
const { motionEnabled, moveSurface, stopMotion } = require("../shared/motion.js");

const sidebarAnimationsMethods = {
  syncAnimationPauseState() {
    const hidden = typeof activeDocument !== "undefined" && Boolean(activeDocument.hidden);
    const paused = hidden || !this._isViewVisible;
    if (this.rootEl) {
      this.rootEl.classList.toggle("mais-anim-paused", paused);
    }
    if (this.activePopoverEl) {
      this.activePopoverEl.classList.toggle("mais-anim-paused", paused);
    }
    if (!hidden && this._isViewVisible && !this.isConvBusy(this.getCurrentConversation().id)) {
      this.syncActiveConversationFromDisk({ force: false });
    }
  },

  setupAnimationLifecycle() {
    if (this._animLifecycleCleanup) {
      try {
        this._animLifecycleCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._animLifecycleCleanup = null;
    }
    const hostDoc = this.rootEl?.ownerDocument || activeDocument;
    const detachDock = watchDock(this);
    const detachInset = watchStatusInset(this);
    const onStateChange = () => this.syncAnimationPauseState();
    const onFocusRefresh = () => {
      const hidden = typeof hostDoc !== "undefined" && Boolean(hostDoc.hidden);
      if (!hidden && this._isViewVisible && !this.isConvBusy(this.getCurrentConversation().id)) {
        this.syncActiveConversationFromDisk({ force: false });
      }
    };
    hostDoc.addEventListener("visibilitychange", onStateChange);
    window.addEventListener("focus", onFocusRefresh);

    let observer = null;
    if (typeof IntersectionObserver !== "undefined" && this.rootEl) {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries && entries[0];
          this._isViewVisible = entry ? entry.isIntersecting : true;
          this.syncAnimationPauseState();
        },
        { threshold: 0.01 }
      );
      observer.observe(this.rootEl);
    }

    this._animLifecycleCleanup = () => {
      detachInset();
      detachDock();
      hostDoc.removeEventListener("visibilitychange", onStateChange);
      window.removeEventListener("focus", onFocusRefresh);
      if (observer) {
        try {
          observer.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
    };
    this.syncAnimationPauseState();
  },

  cancelProgressiveReveal() {
    if (this._revealCleanup) {
      try {
        this._revealCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._revealCleanup = null;
    }
  },

  startProgressiveReveal(body, controls) {
    this.cancelProgressiveReveal();
    if (!motionEnabled(body) || !this._isViewVisible) return;
    const elements = replySurfaces(this.messagesEl, body, controls);
    if (!elements.length) return;
    const pending = new Set(elements);
    const stop = () => {
      for (const el of pending) stopMotion(el);
    };
    this._revealCleanup = stop;
    elements.forEach((el, index) => {
      const action = controls.includes(el);
      const path = {
        x: 0, y: action ? 0 : 4, scale: 1, opacity: action ? 0.82 : 0.56,
        open: 145, delay: Math.min(70, index * 14)
      };
      moveSurface(el, path, 1, 0, () => {
        pending.delete(el);
        if (!pending.size && this._revealCleanup === stop) this._revealCleanup = null;
      });
    });
  }
};

module.exports = { sidebarAnimationsMethods };
