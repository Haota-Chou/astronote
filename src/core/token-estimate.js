"use strict";

function estimateTokensFromText(text) {
  const s = String(text || "");
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e80) cjk++;
  }
  const nonCjk = s.length - cjk;
  return Math.max(1, Math.round(cjk / 1.5 + nonCjk / 4));
}

module.exports = { estimateTokensFromText };
