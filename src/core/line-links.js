"use strict";

// Obsidian treats #L42 as a heading. Only use it as a line number when the
// user requests a sidebar-specific link and the note has no such heading.
function lineDestination(cache, line) {
  if (!Number.isSafeInteger(line) || line < 0 || !Number.isSafeInteger(line + 1)) return null;
  const label = "L" + (line + 1);
  const headings = Array.isArray(cache?.headings) ? cache.headings : [];
  const atLine = entry => entry?.position?.start?.line === line;
  const fold = s => String(s || "").trim().normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
  const text = headings.find(atLine)?.heading;
  let anchor = "";
  if (typeof text === "string" && /^[\p{L}\p{M}\p{N} _.-]+$/u.test(text) && text.trim() === text &&
      headings.filter(h => fold(h?.heading) === fold(text)).length === 1) {
    anchor = "#" + text;
  } else {
    const block = Object.values(cache?.blocks || {}).find(b =>
      atLine(b) && typeof b.id === "string" && /^[a-z0-9-]+$/i.test(b.id));
    if (block) anchor = "#^" + block.id;
  }
  const conflict = headings.some(h => fold(h?.heading) === fold(label));
  return { anchor, label, precise: conflict ? "" : "#" + label };
}

module.exports = { lineDestination };
