"use strict";

const { tr } = require("../../i18n/index.js");

// Only wrap tables we render ourselves. Preserve Obsidian's original nodes,
// including the alignment, copy handlers and links inside cells.
function prepareReadingBlocks(body) {
  for (const table of body.querySelectorAll(":scope > table")) {
    if (!table.rows?.length) continue;
    const wide = table.rows[0].cells.length > 3;
    const wrap = body.ownerDocument.createElement("div");
    wrap.className = wide ? "mais-reading-table is-wide" : "mais-reading-table";
    if (wide) {
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "region");
      wrap.setAttribute("aria-label", tr("Table", "表格"));
    }
    table.before(wrap);
    wrap.appendChild(table);
  }

  for (const code of body.querySelectorAll(":scope > pre > code")) {
    const pre = code.parentElement;
    const match = (code.className + " " + pre.className).match(/\blanguage-([a-z0-9.+#_-]{1,30})\b/i);
    if (!match) continue;
    pre.dataset.language = match[1];
    pre.classList.add("mais-code-sample");
  }
}

module.exports = { prepareReadingBlocks };
