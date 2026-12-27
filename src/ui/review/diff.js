"use strict";

const { lineChanges } = require("../../core/review/changes.js");
const { tr } = require("../../i18n/index.js");

function mountDiff(container, before, after) {
  container.empty();
  const rows = lineChanges(before, after);
  const bar = container.createDiv({ cls: "mais-review-totals" });
  const added = rows.filter(r => r.op === "+").length, removed = rows.filter(r => r.op === "-").length;
  bar.createSpan({ text: "+" + added, cls: "mais-diff-add" });
  bar.createSpan({ text: "−" + removed, cls: "mais-diff-del" });
  const viewport = container.createDiv({ cls: "mais-diff-view", attr: { tabindex: "0" } });
  const pages = Math.max(1, Math.ceil(rows.length / 120));
  let page = 0, prev, next, status;
  const draw = () => {
    viewport.empty();
    for (const r of rows.slice(page * 120, (page + 1) * 120)) {
      const row = viewport.createDiv({ cls: "mais-diff-line" + (r.op === "+" ? " mais-diff-add" : r.op === "-" ? " mais-diff-del" : "") });
      row.createSpan({ cls: "mais-diff-location", text: String(r.oldLine || "·") + " " + String(r.newLine || "·") });
      row.createSpan({ text: r.op });
      row.createSpan({ text: r.text.replace(/\r$/, "␍") || "\u00a0" });
    }
    viewport.scrollTop = 0;
    if (status) {
      status.setText((page + 1) + " / " + pages);
      prev.disabled = page === 0;
      next.disabled = page === pages - 1;
    }
  };
  if (pages > 1) {
    const nav = (delta) => { page = Math.max(0, Math.min(pages - 1, page + delta)); draw(); };
    prev = bar.createEl("button", { text: "‹", attr: { type: "button", "aria-label": tr("Previous page", "上一页") } });
    status = bar.createSpan({ attr: { "aria-live": "polite" } });
    next = bar.createEl("button", { text: "›", attr: { type: "button", "aria-label": tr("Next page", "下一页") } });
    prev.onclick = () => nav(-1);
    next.onclick = () => nav(1);
  }
  draw();
}

module.exports = { mountDiff };
