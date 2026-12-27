"use strict";

const { Notice, setIcon } = require("obsidian");

function styleModal(modal, variant) {
  modal.modalEl.addClass("mais-dialog");
  modal.contentEl.addClass("mais-modal");
  if (variant) {
    modal.modalEl.addClass(variant + "-dialog");
    modal.contentEl.addClass(variant);
  }
}

// Review operations are tied to a fixed target and a snapshot, never the active leaf at apply time.
function astralButton(parent, label, icon, action, cls = "mais-btn", iconOnly = false) {
  const button = parent.createEl("button", { cls, attr: { type: "button", title: label, "aria-label": label } });
  if (icon) setIcon(button.createSpan({ cls: "mais-tool-icon" }), icon);
  if (!iconOnly) button.createSpan({ text: label });
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try { await action(button); }
    catch (error) { new Notice(error.message || String(error)); }
    finally { button.disabled = false; }
  });
  return button;
}

module.exports = { astralButton, styleModal };
