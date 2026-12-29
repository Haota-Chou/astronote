"use strict";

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

// Keep the real Markdown in flow. Very tall notes or tables need no large
// composited layer, and controls must be reachable even on the first frame.
function replySurfaces(list, body, controls) {
  const bounds = list.getBoundingClientRect();
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > bounds.top && r.top < bounds.bottom;
  };
  const items = [];
  if (visible(body) && body.offsetHeight <= list.clientHeight * 1.5) {
    const blocks = collectMarkdownRevealUnits(body);
    if (blocks.length > 1 && blocks.length <= 6) items.push(...blocks.filter(visible));
    else items.push(body);
  }
  return items.concat(controls.filter(visible));
}

module.exports = { collectMarkdownRevealUnits, replySurfaces };
