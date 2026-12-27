"use strict";

const { collectMarkdownRevealUnits, splitTextIntoRevealLines } = require("../chat/reveal.js");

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

  startProgressiveReveal(wrap, bodyEl, cleanText, deferredEls, container, followScroll) {
    this.cancelProgressiveReveal();
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion || !wrap || !bodyEl) return;

    const units = collectMarkdownRevealUnits(bodyEl);
    const plainText = String(cleanText || "").trim();
    const useStructured = units.length >= 3;
    const lines = useStructured ? [] : splitTextIntoRevealLines(plainText);
    if (!useStructured && (lines.length < 2 || plainText.length <= 48)) {
      return;
    }

    let timer = null;
    let finished = false;

    if (useStructured) {
      for (const u of units) u.classList.add("mais-reveal-hidden");
      for (const d of deferredEls) d.classList.add("mais-reveal-hidden");

      const cursorEl = bodyEl.createSpan({ cls: "mais-reveal-cursor", attr: { "aria-hidden": "true" } });
      let idx = 0;
      const batchSize = units.length > 48 ? 2 : 1;
      const stepMs = units.length <= 10 ? 55 : units.length <= 24 ? 42 : 30;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (timer) window.clearTimeout(timer);
        timer = null;
        if (cursorEl && cursorEl.isConnected) cursorEl.remove();
        for (const u of units) u.classList.remove("mais-reveal-hidden");
        for (const d of deferredEls) {
          d.classList.remove("mais-reveal-hidden");
          d.classList.add("mais-line-enter");
        }
        this._revealCleanup = null;
        if (followScroll && container && container.isConnected) {
          container.scrollTop = container.scrollHeight;
        }
      };

      this._revealCleanup = finish;

      const step = () => {
        if (finished || !bodyEl.isConnected) {
          finish();
          return;
        }
        const nearBottom =
          container && container.isConnected
            ? container.scrollHeight - container.scrollTop - container.clientHeight < 120
            : false;

        for (let k = 0; k < batchSize && idx < units.length; k++) {
          const u = units[idx++];
          u.classList.remove("mais-reveal-hidden");
          u.classList.add("mais-line-enter");
        }
        if (cursorEl.isConnected) {
          bodyEl.appendChild(cursorEl);
        }
        if ((followScroll || nearBottom) && container && container.isConnected) {
          container.scrollTop = container.scrollHeight;
        }
        if (idx >= units.length) {
          finish();
        } else {
          timer = window.setTimeout(step, stepMs);
        }
      };

      timer = window.setTimeout(step, 16);
      return;
    }

    bodyEl.classList.add("mais-reveal-hidden");
    for (const d of deferredEls) d.classList.add("mais-reveal-hidden");
    const box = activeDocument.createElement("div");
    box.className = "mais-typewriter-box";
    wrap.insertBefore(box, bodyEl);
    const cursorEl = activeDocument.createElement("span");
    cursorEl.className = "mais-reveal-cursor";
    cursorEl.setAttribute("aria-hidden", "true");
    box.appendChild(cursorEl);

    let lineIdx = 0;
    const stepMs = lines.length <= 8 ? 50 : 36;

    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (box && box.isConnected) box.remove();
      bodyEl.classList.remove("mais-reveal-hidden");
      bodyEl.classList.add("mais-line-enter");
      for (const d of deferredEls) {
        d.classList.remove("mais-reveal-hidden");
        d.classList.add("mais-line-enter");
      }
      this._revealCleanup = null;
      if (followScroll && container && container.isConnected) {
        container.scrollTop = container.scrollHeight;
      }
    };

    this._revealCleanup = finish;

    const step = () => {
      if (finished || !wrap.isConnected) {
        finish();
        return;
      }
      const nearBottom =
        container && container.isConnected
          ? container.scrollHeight - container.scrollTop - container.clientHeight < 120
          : false;

      const lineEl = activeDocument.createElement("div");
      lineEl.className = "mais-typewriter-line mais-line-enter";
      lineEl.textContent = lines[lineIdx++];
      box.insertBefore(lineEl, cursorEl);

      if ((followScroll || nearBottom) && container && container.isConnected) {
        container.scrollTop = container.scrollHeight;
      }
      if (lineIdx >= lines.length) {
        timer = window.setTimeout(finish, 90);
      } else {
        timer = window.setTimeout(step, stepMs);
      }
    };

    timer = window.setTimeout(step, 16);
  }
};

module.exports = { sidebarAnimationsMethods };
