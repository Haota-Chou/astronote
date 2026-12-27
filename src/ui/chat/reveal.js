"use strict";


function splitTextIntoRevealLines(text) {
  const raw = String(text || "").replace(/\r\n/g, "\n");
  if (!raw.trim()) return [];
  const rawLines = raw.split("\n");
  const out = [];
  for (const line of rawLines) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    if (trimmed.length <= 32) {
      out.push(trimmed);
      continue;
    }
    const clauses = trimmed.match(/[^。！？；.!?\n]+[。！？；.!?\s]*/g) || [trimmed];
    let buf = "";
    for (const clause of clauses) {
      if ((buf + clause).length > 28 && buf) {
        out.push(buf.trimEnd());
        buf = clause;
      } else {
        buf += clause;
      }
      while (buf.length > 36) {
        out.push(buf.slice(0, 28));
        buf = buf.slice(28);
      }
    }
    if (buf.trim()) out.push(buf.trimEnd());
  }
  return out;
}

function collectMarkdownRevealUnits(bodyEl) {
  if (!bodyEl) return [];
  const units = [];
  for (const child of Array.from(bodyEl.children || [])) {
    const tag = (child.tagName || "").toUpperCase();
    if (tag === "UL" || tag === "OL") {
      const items = Array.from(child.children || []).filter((li) => (li.tagName || "").toUpperCase() === "LI");
      if (items.length > 0) units.push(...items);
      else units.push(child);
    } else if (tag === "TABLE" || child.classList?.contains("mais-reading-table")) {
      const rows = Array.from(child.querySelectorAll("thead > tr, tbody > tr, tr"));
      if (rows.length > 0) units.push(...rows);
      else units.push(child);
    } else {
      units.push(child);
    }
  }
  return units;
}

module.exports = { collectMarkdownRevealUnits, splitTextIntoRevealLines };
