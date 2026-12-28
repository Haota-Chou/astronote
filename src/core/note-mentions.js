"use strict";

const { protectedFolder } = require("./paths.js");
const { validSource } = require("./sources.js");

// A mention is an editing gesture. It never expands persisted text or what a
// model wrote. Only a picker that is already open can extend a matching
// file name across a normal space. New lines, code and email still end it.
function noteAtCursor(text, start, end, live = false) {
  if (start !== end || start < 1 || start > text.length) return null;
  const trigger = text.lastIndexOf("@", start - 1);
  if (trigger < 0 || start - trigger > 128) return null;
  if (trigger && !/[\s\p{Script=Han}，、。；：!?！？(（\[【“「『]/u.test(text[trigger - 1])) return null;
  const query = text.slice(trigger + 1, start);
  if (query.startsWith(" ") || query.indexOf("#") !== query.lastIndexOf("#")) return null;
  if (/[\s@`\[\]<>|:，、。；：!?！？()（）【】]/u.test(live ? query.replace(/ /g, "") : query)) return null;
  const prefix = text.slice(0, trigger);
  if ((prefix.match(/^(?: {0,3})(?:`{3,}|~{3,})/gm) || []).length % 2) return null;
  if ((prefix.slice(prefix.lastIndexOf("\n") + 1).match(/`+/g) || []).length % 2) return null;
  return { start: trigger, end: start, query };
}

function allowedNote(file, configDir) {
  return Boolean(file && !file.children && file.extension?.toLowerCase() === "md" &&
    validSource(file) && /\.md$/i.test(file.path) &&
    !file.path.split(/[\\/]/).some(segment => protectedFolder(segment, configDir)));
}

function fold(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\\/g, "/");
}

function noteCandidate(file, aliases, recent = Infinity) {
  const path = file.path;
  const slash = path.lastIndexOf("/");
  const title = path.slice(slash + 1, -3);
  const names = (Array.isArray(aliases) ? aliases : []).filter(a => typeof a === "string" && a.trim());
  return {
    file, path, title, folder: path.slice(0, Math.max(0, slash)), recent,
    name: fold(title), full: fold(path.slice(0, -3)), aliases: names, labels: names.map(fold)
  };
}

function relevance(note, query, parts) {
  if (!query || note.name === query || note.full === query) return 0;
  if (note.labels.includes(query)) return 1;
  if (note.name.startsWith(query)) return 2;
  if (note.name.includes(query)) return 3;
  if (note.labels.some(s => s.includes(query))) return 4;
  if (note.full.includes(query)) return 5;
  if (parts.length > 1 && parts.every(part => note.full.includes(part) ||
      note.labels.some(s => s.includes(part)))) return note.name.startsWith(parts[0]) ? 6 : 7;
  return -1;
}

function noteMatches(notes, raw, limit = 32, live = false) {
  const query = fold(raw.trim()).replace(/\.md$/, "");
  const parts = query.split(/\s+/);
  const phrase = live && raw.includes(" ") ? fold(raw).replace(/\.md$/, "") : "";
  const matches = [], counts = [];
  for (const note of notes) {
    if (phrase && !note.full.includes(phrase) && !note.labels.some(s => s.includes(phrase))) continue;
    const rank = relevance(note, query, parts);
    // Keep bounded buckets for common queries. A later recent note can still
    // outrank an earlier match. Ordinary ties preserve the original order.
    if (rank < 0 || (counts[rank] >= limit && !Number.isFinite(note.recent))) continue;
    counts[rank] = (counts[rank] || 0) + 1;
    matches.push({ note, rank });
  }
  // The host order is stable for equal scores. Put the current and recent
  // notes first within each group, keeping distinct paths visible.
  matches.sort((a, b) => a.rank - b.rank || a.note.recent - b.note.recent);
  return matches.slice(0, limit).map(({ note }) => note);
}

// Resolve only unambiguous names. Similar titles, repeated basenames and
// shared aliases must leave a choice of files before showing any headings.
function exactNote(matches, raw) {
  const query = fold(raw.trim()).replace(/\.md$/, "");
  if (!query) return null;
  const exact = matches.filter(n => n.name === query || n.full === query || n.labels.includes(query));
  return exact.length === 1 ? exact[0] : null;
}

module.exports = { allowedNote, noteAtCursor, noteCandidate, noteMatches, exactNote };
