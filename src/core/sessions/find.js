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
  const [start, end] = sourceRange(content, lower, first, length);
  const text = content.slice(start, safeEnd(content, Math.min(end, start + 80)));
  return { message, index, found, offset: start, text };
}

// Some capital letters expand during lowercasing. Use the same original
// UTF-16 offsets for the library text and the rendered message highlight.
function sourceRange(content, lower, first, length) {
  const stop = first + length;
  if (content.length === lower.length) return [first, stop];
  let src = 0, dst = 0, start = 0;
  for (const c of content) {
    const next = dst + c.toLowerCase().length;
    if (dst <= first && next > first) start = src;
    src += c.length;
    if (next >= stop) return [start, src];
    dst = next;
  }
  return [start, content.length];
}

function safeEnd(content, end) {
  const last = content.charCodeAt(end - 1);
  return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

// Shorten only complete, simple Markdown forms near a reply hit. Never
// re-render Markdown in the library or resolve a note to build this preview.
// A query for a path, delimiter or other hidden text keeps its literal form.
function readableContext(raw, start, end, words) {
  const syntax = /(?<![\\`])(?:`([^`\n]+)`|\[\[(?:[^\[\]|\n]+\|)?([^\[\]|\n]+)\]\]|\[([^\[\]\n]+)\]\([^()\n]+\)|\*\*([^*\n]+)\*\*)/gd;
  let value = "", at = 0, offset = start;
  for (const token of raw.matchAll(syntax)) {
    const [a, b] = token.indices[0];
    const [left, right] = token.indices.slice(1).find(Boolean);
    const inside = start >= left && end <= right;
    if (end > a && start < b && !inside) continue;
    if (words.length > 1) {
      const removed = (raw.slice(a, left) + raw.slice(right, b)).toLowerCase();
      if (words.some(word => removed.includes(word))) continue;
    }
    value += raw.slice(at, a) + raw.slice(left, right);
    if (b <= start) offset -= (b - a) - (right - left);
    else if (inside) offset -= left - a;
    at = b;
  }
  return { value: value + raw.slice(at), offset };
}

function excerpt(hit, words) {
  const content = String(hit.message.content);
  const left = safeEnd(content, Math.max(0, hit.offset - 180));
  const right = safeEnd(content, hit.offset + hit.text.length + 260);
  const raw = content.slice(left, right);
  const local = hit.offset - left;
  const { value, offset } = hit.message.role === "assistant" && /[`\[*]/.test(raw)
    ? readableContext(raw, local, local + hit.text.length, words)
    : { value: raw, offset: local };
  const end = offset + hit.text.length;
  const from = safeEnd(value, Math.max(0, offset - 18));
  const to = safeEnd(value, Math.min(value.length, end + 58));
  return {
    ...hit,
    before: (left || from ? "…" : "") + value.slice(from, offset).replace(/\s+/g, " "),
    after: value.slice(end, to).replace(/\s+/g, " ") + (to < value.length || right < content.length ? "…" : "")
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
  const result = { ...excerpt(hit, words), words };
  if (hit.found < words.length) {
    const lower = String(hit.message.content).toLowerCase();
    const rest = words.filter(w => !lower.includes(w));
    for (let i = 0; i < messages.length; i++) {
      const other = occurrence(messages[i], i, rest);
      if (other) { result.other = excerpt(other, words); break; }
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

module.exports = { sourceRange, bodyMatch, matchingMessages, matchIndex, aroundMessage };
