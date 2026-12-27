"use strict";

const { finishRenderMath, loadMathJax, renderMath } = require("obsidian");

const CHAT_TOKENS = new RegExp([
  /^[ \t]*(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\k<fence>[ \t]*\r?$|(?![\s\S]))/.source,
  /(?<ticks>`+)[^\n]*?\k<ticks>|\\\\|\\\$/.source,
  /\\\((?<inline>.+?)\\\)|\\\[(?<block>[\s\S]+?)\\\]/.source,
  /\$\$(?<display>[\s\S]+?)\$\$|\$(?![\s$])(?<single>[^\n$]*?[^\s$])\$(?!\d)/.source
].join("|"), "gm");

function normalizeChatMath(text) {
  return text.replace(CHAT_TOKENS, (raw, ...args) => {
    const { inline, block } = args.at(-1);
    if (inline?.trim()) return "$" + inline.trim() + "$";
    if (block?.trim()) return "$$" + block.trim() + "$$";
    return raw;
  });
}

async function renderPlainChatText(el, text) {
  el.setText(text);
  if (!/[\\$]/.test(text)) return;
  const fragment = el.ownerDocument.createDocumentFragment();
  let start = 0;
  try {
    for (const match of text.matchAll(CHAT_TOKENS)) {
      const { inline, block, display, single } = match.groups;
      const formula = (inline ?? block ?? display ?? single)?.trim();
      if (!formula) continue;
      if (start === 0) await loadMathJax();
      if (el.textContent !== text) return;
      fragment.append(text.slice(start, match.index), renderMath(formula, !!(block || display)));
      start = match.index + match[0].length;
    }
    if (!start) return;
    fragment.append(text.slice(start));
    el.replaceChildren(fragment);
    await finishRenderMath();
  } catch (_) {
    return;
  }
}

module.exports = { normalizeChatMath, renderPlainChatText };
