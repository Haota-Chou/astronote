"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

// Owned by this sidebar and turn only. No default submit, outside modal,
// renderer for page markup or mechanism for the model to press a button.
const actionConfirmMethods = {
  confirmAction(spec,signal,current,onExpiry) {
    const composer = this.composerCardEl;
    if (!composer?.isConnected || this._actionPending || signal.aborted || !current()) return Promise.resolve(false);
    const doc = composer.ownerDocument, win = doc.defaultView;
    const card = composer.createDiv({cls:"mais-action-check",attr:{role:"group","aria-label":spec.title}});
    composer.prepend(card);
    const headline = card.createDiv({cls:"mais-action-head",attr:{role:"status"}});
    setIcon(headline.createSpan({cls:"mais-action-icon"}),spec.danger ? "trash-2" : "shield-question");
    headline.createSpan({text:spec.title});
    const details = card.createDiv({cls:"mais-action-summary",attr:{tabindex:"0"}});
    const target = details.createDiv({cls:"mais-action-target",text:spec.target,attr:{dir:"auto"}});
    const dock = composer.parentElement;
    dock?.classList.add("mais-confirming");
    const fit = () => {
      const height = this.rootEl.clientHeight;
      card.classList.toggle("is-short",height < 565);
      dock?.classList.toggle("mais-approval-short",height < 565);
      target.classList.toggle("is-pinned",target.offsetHeight * 2.1 <= details.clientHeight);
      dock?.style.setProperty("--mais-approval-height",Math.max(104,height - 118) + "px");
    };
    if (spec.detail) details.createDiv({text:spec.detail,attr:{dir:"auto"}});
    const buttons = card.createDiv({cls:"mais-action-buttons"});
    const cancel = buttons.createEl("button",{text:tr("Cancel","取消"),attr:{type:"button"}});
    const accept = buttons.createEl("button",{text:spec.approve,cls:spec.danger ? "is-destructive" : "is-confirm",attr:{type:"button"}});
    fit();
    const resize = new win.ResizeObserver(fit);
    resize.observe(this.rootEl);
    return new Promise(resolve => {
      let done = false;
      const valid = () => card.isConnected && !signal.aborted && this._actionPending === stop && current();
      const finish = yes => {
        if (done) return;
        done = true;
        const approved = yes && valid();
        const returnFocus = card.contains(doc.activeElement);
        win.clearTimeout(timer);
        win.clearInterval(watch);
        signal.removeEventListener("abort",stop);
        doc.removeEventListener("keydown",escape,true);
        resize.disconnect();
        dock?.classList.remove("mais-approval-short","mais-confirming");
        dock?.style.removeProperty("--mais-approval-height");
        card.remove();
        if (this._actionPending === stop) this._actionPending = null;
        if (returnFocus && !this._closed) this.inputEl?.focus({preventScroll:true});
        resolve(approved);
      };
      const stop = () => finish(false);
      const escape = ev => {
        if (ev.key !== "Escape" || ev.isComposing || !this.rootEl.contains(ev.target)) return;
        ev.preventDefault();
        ev.stopPropagation();
        stop();
      };
      const timer = win.setTimeout(() => {
        if (done) return;
        try { onExpiry?.(); } finally { stop(); }
      },90000);
      const watch = win.setInterval(() => { if (!valid()) stop(); },250);
      this._actionPending = stop;
      doc.addEventListener("keydown",escape,true);
      signal.addEventListener("abort",stop,{once:true});
      cancel.addEventListener("click",stop);
      accept.addEventListener("click",event => {
        if (event.isTrusted && accept.getClientRects().length) finish(true);
      });
    });
  }
};

module.exports = { actionConfirmMethods };
