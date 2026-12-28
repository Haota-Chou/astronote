"use strict";

// Save only positions and message identity, never detached DOM nodes or a
// second copy of a conversation. Non-message rows include paging controls.
const rows = new WeakMap();

function trackMessage(node, message, index) {
  rows.set(node, { message, index });
  node.dataset.maisRow = String(index);
}

function firstBelow(items, top) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// A tall paragraph may itself be several screens long. Capture a character
// near the reading edge when leaving the transcript, never on every scroll.
function textPosition(block, top) {
  const rect = block.getBoundingClientRect();
  if (rect.top >= top - 20 || rect.bottom < top + 14) return null;
  const doc = block.ownerDocument;
  const range = doc.caretRangeFromPoint?.(rect.left + 12, top + 9);
  if (range?.startContainer.nodeType !== 3 || !block.contains(range.startContainer)) return null;
  const y = range.getBoundingClientRect().top - top;
  if (y < -35 || y > 22) return null;
  const path = [];
  for (let node = range.startContainer; node !== block; node = node.parentNode) {
    path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes, node));
  }
  return { path, offset: range.startOffset, y };
}

function textTop(block, saved) {
  let node = block;
  for (const i of saved.path) node = node?.childNodes[i];
  if (node?.nodeType !== 3 || node.length < saved.offset) return null;
  const range = block.ownerDocument.createRange();
  range.setStart(node, saved.offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  return rect.height ? rect.top - saved.y : null;
}

function visibleAnchor(list, detailed = false) {
  if (!list?.clientHeight || !list.children) return null;
  const top = list.getBoundingClientRect().top;
  const items = list.children;
  let i = firstBelow(items, top + 1);
  while (i < items.length && !rows.has(items[i])) ++i;
  const row = items[i];
  if (!row) return null;
  const offset = row.getBoundingClientRect().top - top;
  const result = { ...rows.get(row), offset };
  if (offset >= -8) return result;
  const body = row.querySelector(".mais-msg-body, .mais-msg-user-text");
  if (!body) return result;
  const index = body.children.length ? firstBelow(body.children, top + 1) : -1;
  const block = index === -1 ? body : body.children[index];
  if (!block) return result;
  const y = block.getBoundingClientRect().top - top;
  if (y > 40) return result;
  result.block = { index, y, text: detailed ? textPosition(block, top) : null };
  return result;
}

function anchorPosition(list, index, anchor) {
  const row = list.querySelector(':scope > [data-mais-row="' + index + '"]');
  if (!row) return null;
  const origin = list.scrollTop - list.getBoundingClientRect().top;
  const saved = anchor.block;
  if (saved) {
    const body = row.querySelector(".mais-msg-body, .mais-msg-user-text");
    const block = saved.index === -1 ? body : body?.children[saved.index];
    if (block) {
      const y = saved.text && textTop(block, saved.text);
      if (y != null) return origin + y;
      const rect = block.getBoundingClientRect();
      if (rect.height) return origin + rect.top - Math.max(-rect.height + 5, saved.y);
    }
  }
  const rect = row.getBoundingClientRect();
  const dy = Math.max(-Math.max(0, rect.height - 8), Math.min(anchor.offset, list.clientHeight * 0.7));
  return origin + rect.top - dy;
}

module.exports = { trackMessage, visibleAnchor, anchorPosition };
