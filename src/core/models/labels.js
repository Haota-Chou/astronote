"use strict";


function formatCodexDisplayName(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s
    .replace(/^gpt-/i, "GPT-")
    .replace(/(GPT-[0-9]+(?:\.[0-9]+)*)-([A-Za-z])/g, "$1 $2");
}

module.exports = { formatCodexDisplayName };
