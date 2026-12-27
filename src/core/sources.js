"use strict";

const path = require("path");
const { protectedFolder } = require("./paths.js");

// Only attach locations supplied by the editor, PDF viewer or a successful file tool.
// Model-generated paths are never promoted to source buttons.
function validSource(source) {
  const p = source?.path;
  return typeof p === "string" && !!p && !/^[\\/]|[:\0\r\n]|(?:^|[\\/])(?:\.\.?|\.obsidian|\.git)(?:[\\/]|$)/i.test(p);
}

function uniqueSources(items) {
  const seen = new Set();
  return items.filter(s => {
    if (!validSource(s)) return false;
    const key = JSON.stringify([s.external, s.path, s.line, s.ch, s.page, s.box, s.excerpt]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function recordSource(run, source) {
  if (!validSource(source)) return;
  const refs = run.sources || (run.sources = []);
  if (refs.length < 160) refs.push(source);
}

// Only open a quote that already carries a location from the host. Other
// pasted text stays text, even if its display label resembles a path.
function quoteDocument(att, configDir) {
  const s = att?.source;
  if (att?.kind !== "quote" || !validSource(s) || s.external ||
      (att.sourcePath && att.sourcePath !== s.path) ||
      s.path.split(/[\\/]/).some(part => protectedFolder(part, configDir))) return null;
  if (/\.md$/i.test(s.path)) return s;
  if (/\.pdf$/i.test(s.path) && Number.isSafeInteger(s.page) && s.page > 0 && !s.path.includes("#")) return s;
  return null;
}

function attachmentSource(att) {
  if (att.source && validSource(att.source)) return att.source;
  if (att.kind === "quote" && /\.md$/i.test(att.sourcePath || "")) {
    return { path: att.sourcePath, excerpt: String(att.text || "").slice(0, 240) };
  }
  return null;
}

function sourceLabel(s, peers) {
  // Add just enough of the parent path to disambiguate duplicate basenames.
  let name = path.basename(s.path);
  if (Array.isArray(peers) && peers.length > 1) {
    const parts = s.path.split("/");
    const others = peers.filter(p => p?.path && p.path !== s.path);
    while (parts.length > 1 && others.some(p => p.path === name || p.path.endsWith("/" + name))) {
      parts.pop();
      name = parts.at(-1) + "/" + name;
    }
  }
  const place = s.page ? " · p. " + s.page : s.line ? " · L" + s.line : "";
  return name + place;
}

function locateExcerpt(text, source) {
  const excerpt = (source.excerpt || "").trim().replace(/\r\n/g, "\n");
  const line = Math.max(0, (source.line || 1) - 1);
  if (!excerpt) return { line, ch: 0, length: 0 };
  // Match logical lines, but return a span in the original text's code units.
  const original = text;
  if (excerpt.includes("\n")) text = text.replace(/\r\n/g, "\n");
  const pos = text.indexOf(excerpt);
  if (pos < 0) return null;
  let found = pos;
  if (text.indexOf(excerpt, pos + 1) >= 0) {
    const expected = text.split("\n", line + 1);
    if (!source.line || expected.length <= line) return null;
    const offset = expected.slice(0, line).reduce((sum, t) => sum + t.length + 1, 0);
    if (Number.isInteger(source.ch) && source.ch >= 0 && source.ch <= expected[line].length &&
        text.startsWith(excerpt, offset + source.ch)) {
      found = offset + source.ch;
    } else {
      found = text.indexOf(excerpt, offset);
      const next = text.indexOf(excerpt, found + 1);
      const end = offset + expected[line].length;
      if (found < 0 || found > end || (next >= 0 && next <= end)) return null;
    }
  }
  const preceding = text.slice(0, found);
  const startLine = preceding.split("\n").length - 1;
  let length = excerpt.length;
  if (text !== original) {
    const endLine = startLine + excerpt.split("\n").length - 1;
    const lines = original.split("\n", endLine);
    for (let i = startLine; i < endLine; i++) {
      if (lines[i].endsWith("\r")) length++;
    }
  }
  return { line: startLine, ch: found - preceding.lastIndexOf("\n") - 1, length };
}

function validBox(box) {
  return Array.isArray(box) && box.length === 4 && box.every(n => Number.isInteger(n) && n >= 0 && n <= 10000) &&
    box[0] < box[2] && box[1] < box[3];
}

module.exports = {
  attachmentSource,
  locateExcerpt,
  quoteDocument,
  recordSource,
  sourceLabel,
  uniqueSources,
  validBox,
  validSource,
};
