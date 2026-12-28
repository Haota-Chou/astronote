"use strict";

const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { WindowModal } = require("./window.js");
const { styleModal } = require("../shared/controls.js");

function labelForPage(web) {
  return web.selection ? tr("Web selection", "网页选区") : tr("Web page", "网页正文");
}

class PageQuoteModal extends WindowModal {
  constructor(app, quote) {
    super(app);
    this.quote = quote;
  }

  onOpen() {
    const { text, web } = this.quote;
    styleModal(this, "mais-review");
    const root = this.contentEl;
    root.addClass("mais-page-preview");
    const title = web.title || labelForPage(web);
    root.createEl("h3", { text: title, cls: "mais-web-title", attr: { title } });
    root.createDiv({ cls: "mais-modal-hint", text: labelForPage(web) + " · " + web.host });
    root.createDiv({ cls: "mais-web-text", text, attr: { tabindex: "0" } }).focus();
  }
}

// Both the draft and the saved turn preview the exact captured text offline.
function pageButton(app, parent, att, cls) {
  const { web } = att;
  const label = labelForPage(web) + " · " + (web.title || web.host);
  const button = parent.createEl("button", {
    cls, attr: { type: "button", title: web.host, "aria-label": label }
  });
  if (cls === "mais-msg-att-pill") {
    setIcon(button.createSpan({ cls: "mais-note-chip-icon" }), "globe");
    button.createSpan({ text: label });
  } else button.setText(label);
  button.addEventListener("click", () => new PageQuoteModal(app, att).open(button));
}

module.exports = { pageButton };
