"use strict";

const { tr } = require("../../i18n/index.js");
const { formatAgyToolLabel } = require("../../core/tools/format.js");

const chatExternalMethods = {
  renderExternalLiveRow() {
    if (!this.messagesEl) return;
    if (this._externalLiveRowEl && !this._externalLiveRowEl.isConnected) {
      this._externalLiveRowEl = null;
    }

    const curConv = this.getCurrentConversation();
    const curBusy = curConv ? this.isConvBusy(curConv.id) : false;
    const active = Boolean(this.externalLiveState && this.externalLiveState.active && !curBusy);
    if (!active) {
      if (this._externalLiveRowEl) {
        this._externalLiveRowEl.remove();
        this._externalLiveRowEl = null;
      }
      return;
    }

    const wasNearBottom =
      this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 90;

    if (!this._externalLiveRowEl) {
      const wrap = this.messagesEl.createDiv({ cls: "mais-live-row is-external-live" });
      const head = wrap.createDiv({ cls: "mais-ext-live-head" });
      head.createSpan({ cls: "mais-live-dot is-emerald" });
      head.createSpan({ cls: "mais-live-text" });
      head.createSpan({ cls: "mais-ext-live-pill", text: tr("Desktop sync", "桌面端实时同步") });
      wrap.createDiv({ cls: "mais-ext-live-think" });
      wrap.createDiv({ cls: "mais-ext-live-tools" });
      this._externalLiveRowEl = wrap;
    }

    const statusEl = this._externalLiveRowEl.querySelector(".mais-live-text");
    if (statusEl) {
      statusEl.textContent = this.externalLiveState.statusText || tr("Agent is writing…", "Agent 正在实时写入…");
    }
    const thinkEl = this._externalLiveRowEl.querySelector(".mais-ext-live-think");
    if (thinkEl) {
      const th = (this.externalLiveState.thinking || "").trim();
      thinkEl.style.display = th ? "block" : "none";
      thinkEl.textContent = th ? tr("Thinking: {0}", "思考中：{0}", th) : "";
    }
    const toolsEl = this._externalLiveRowEl.querySelector(".mais-ext-live-tools");
    if (toolsEl) {
      while (toolsEl.firstChild) toolsEl.removeChild(toolsEl.firstChild);
      const tList = Array.isArray(this.externalLiveState.tools) ? this.externalLiveState.tools : [];
      toolsEl.style.display = tList.length > 0 ? "flex" : "none";
      for (const toolName of tList) {
        const chip = activeDocument.createElement("span");
        chip.className = "mais-ext-tool-chip";
        chip.textContent = formatAgyToolLabel(toolName);
        toolsEl.appendChild(chip);
      }
    }

    if (wasNearBottom) {
      this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    }
  }
};

module.exports = { chatExternalMethods };
