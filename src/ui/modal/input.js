"use strict";

const { WindowModal } = require("./window.js");
const { styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");

class TextInputModal extends WindowModal {
  constructor(app, { title, placeholder, defaultValue, hint, confirmText, onSubmit }) {
    super(app);
    this.opts = { title, placeholder, defaultValue, hint, confirmText, onSubmit };
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this);
    contentEl.createEl("h3", { text: this.opts.title });
    if (this.opts.hint) {
      contentEl.createDiv({ cls: "mais-modal-hint", text: this.opts.hint });
    }
    const input = contentEl.createEl("input", {
      cls: "mais-modal-input",
      attr: { type: "text", placeholder: this.opts.placeholder || "" }
    });
    input.value = this.opts.defaultValue || "";

    const actions = contentEl.createDiv({ cls: "mais-modal-actions" });
    const cancelBtn = actions.createEl("button", { cls: "mais-btn", text: tr("Cancel", "取消") });
    cancelBtn.addEventListener("click", () => this.close());
    const okBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      text: this.opts.confirmText || tr("OK", "确定")
    });
    const submit = () => {
      const val = (input.value || "").trim();
      this.close();
      if (this.opts.onSubmit) this.opts.onSubmit(val);
    };
    okBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submit();
      }
    });
    window.setTimeout(() => {
      if (input.isConnected && !input.closest("[inert]")) input.focus();
    }, 30);
  }
}

module.exports = { TextInputModal };
