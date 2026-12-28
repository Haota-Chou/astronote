"use strict";

// Build a table of ranges from Obsidian's index, never a Markdown regex over
// the vault. An incomplete index must not turn a section into a longer quote.
function headingSections(headings, stat) {
  if (!Array.isArray(headings) || !Number.isFinite(stat?.mtime) || !Number.isFinite(stat?.size)) return [];
  const sections = [], stack = [];
  for (const h of headings) {
    const pos = h?.position?.start;
    if (!Number.isSafeInteger(pos?.offset) || pos.offset < 0 || !Number.isSafeInteger(pos.line) || pos.line < 0 ||
        (sections.length && (pos.offset <= sections.at(-1).start || pos.line < sections.at(-1).line)) ||
        !Number.isInteger(h.level) || h.level < 1 || h.level > 6 || typeof h.heading !== "string") return [];
    while (stack.length && stack.at(-1).level >= h.level) {
      const closing = stack.pop();
      closing.end = pos.offset;
      closing.next = h.heading;
      closing.nextLevel = h.level;
    }
    const item = {
      title: h.heading, level: h.level, line: pos.line + 1, start: pos.offset, end: null, next: "", nextLevel: null,
      parent: stack.map(s => s.title).filter(Boolean).join(" › "), mtime: stat.mtime, size: stat.size
    };
    sections.push(item);
    stack.push(item);
  }
  return sections;
}

function matchingSections(sections, query, limit = 32) {
  const fold = s => s.normalize("NFKC").trim().toLowerCase();
  const parts = fold(query).split(/\s+/);
  const matches = [];
  for (const section of sections) {
    if (section.title.trim() && parts.every(part => fold(section.title).includes(part))) matches.push(section);
    if (matches.length === limit) break;
  }
  return matches;
}

function sameSection(a, b) {
  return !!a && !!b && ["title", "level", "start", "end", "next", "nextLevel", "line", "parent", "mtime", "size"]
    .every(key => a[key] === b[key]);
}

function sectionText(text, section) {
  const { start, end, title, next } = section;
  const check = (offset, expected, level) => {
    if (offset < 0 || offset >= text.length || (offset && text[offset - 1] !== "\n")) return false;
    const newline = text.indexOf("\n", offset);
    const raw = text.slice(offset, newline < 0 ? undefined : newline).trim();
    const atx = /^(#{1,6})(?:\s+|$)(.*)$/.exec(raw);
    if (atx) {
      const name = atx[2].replace(/\s+#+$/, "").trim();
      return atx[1].length === level && (name === expected.trim() ||
        name.replace(/\s+\^[a-zA-Z0-9-]+$/, "") === expected.trim());
    }
    // Setext headings have an underline on their second line.
    if (level > 2 || raw !== expected.trim() || newline < 0) return false;
    const nextBreak = text.indexOf("\n", newline + 1);
    const line = text.slice(newline + 1, nextBreak < 0 ? undefined : nextBreak).trim();
    return level === 1 ? /^=+$/.test(line) : /^-+$/.test(line);
  };
  if (!title.trim() || !check(start, title, section.level) ||
      (end !== null && (end <= start || !check(end, next, section.nextLevel)))) return null;
  return text.slice(start, end ?? text.length).trimEnd();
}

// An explicit section replaces automatic inclusion of this file for this turn
// only, including a queued turn. No preference or other attachment is changed.
function sectionAttached(attachments, path) {
  return !!path && Array.isArray(attachments) && attachments.some(att =>
    att?.kind === "quote" && att.vaultNote && att.sectionTitle && att.sourcePath === path);
}

module.exports = { headingSections, matchingSections, sameSection, sectionText, sectionAttached };
