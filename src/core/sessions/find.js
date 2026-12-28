"use strict";

const { CHAT_PAGE_SIZE } = require("../../constants.js");

function occurrence(message, index, words, missing) {
  const content = String(message?.content || "");
  const lower = content.toLowerCase();
  let found = 0, first = -1, length = 0;
  for (const word of words) {
    const pos = lower.indexOf(word);
    if (pos < 0) continue;
    missing?.delete(word);
    if (first < 0 || pos < first) { first = pos; length = word.length; }
    found++;
  }
  if (!found) return null;
  // Some capital letters expand during lowercasing. Keep the excerpt's
  // offsets in the original text, including astral code points.
  if (lower.length !== content.length) {
    let src = 0, dst = 0;
    const stop = first + length;
    for (const c of content) {
      const next = dst + c.toLowerCase().length;
      if (dst <= first && next > first) first = src;
      src += c.length;
      if (next >= stop) { length = src - first; break; }
      dst = next;
    }
  }
  const text = content.slice(first, first + Math.min(length, 80));
  return { message, index, found, offset: first, text };
}

function excerpt(hit) {
  const content = String(hit.message.content);
  const fragment = (a, b) => content.slice(a, b).replace(/\s+/g, " ");
  const start = hit.offset, end = start + hit.text.length;
  return {
    ...hit,
    before: (start > 18 ? "…" : "") + fragment(Math.max(0, start - 18), start),
    after: fragment(end, end + 58) + (end + 58 < content.length ? "…" : "")
  };
}

// Search only already loaded message text. Prefer one message containing
// all terms. Never splice text from unrelated messages into one quotation.
function bodyMatch(messages, words) {
  if (!words.length || !Array.isArray(messages)) return null;
  const missing = new Set(words);
  let hit = null;
  for (let i = 0; i < messages.length; i++) {
    const candidate = occurrence(messages[i], i, words, missing);
    if (!candidate || (hit && candidate.found <= hit.found)) continue;
    hit = candidate;
    if (hit.found === words.length) break;
  }
  if (!hit || missing.size) return null;
  const result = { ...excerpt(hit), words };
  if (hit.found < words.length) {
    const lower = String(hit.message.content).toLowerCase();
    const rest = words.filter(w => !lower.includes(w));
    for (let i = 0; i < messages.length; i++) {
      const other = occurrence(messages[i], i, rest);
      if (other) { result.other = excerpt(other); break; }
    }
  }
  return result;
}

// Enumerate destinations only for the conversation the user actually opens.
// A complete multi-word match takes precedence over unrelated partial ones.
function matchingMessages(messages, words) {
  const matches = [], partial = [];
  for (let i = 0; i < messages.length; i++) {
    const item = occurrence(messages[i], i, words);
    if (!item) continue;
    if (item.found === words.length) matches.push(item);
    else if (!matches.length) partial.push(item);
  }
  return matches.length ? matches : partial;
}

// Native log synchronization may replace equivalent messages with fresh
// objects. Never find a repeated phrase in another turn by text alone.
function matchIndex(messages, target) {
  if (!target?.message) return -1;
  const current = messages[target.index];
  if (current === target.message) return target.index;
  const moved = messages.indexOf(target.message);
  if (moved >= 0) return moved;
  return current && current.role === target.message.role && current.content === target.message.content ? target.index : -1;
}

function aroundMessage(total, index) {
  const start = Math.max(0, Math.min(total - CHAT_PAGE_SIZE, index - Math.floor(CHAT_PAGE_SIZE / 2)));
  return { start, end: Math.min(total, start + CHAT_PAGE_SIZE) };
}

module.exports = { bodyMatch, matchingMessages, matchIndex, aroundMessage };
