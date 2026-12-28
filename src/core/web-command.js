"use strict";

// Text-only CLIs have no dynamic tool list. Only a whole, turn-tagged
// assistant reply is a request. Quoted examples and historic tags are inert.
function webCommand(text) {
  if (typeof text !== "string" || text.length > 3100) return null;
  const match = text.trim().match(/^\[web-([a-f0-9]{12})\]\s+(\{[\s\S]*\})$/);
  if (!match) return null;
  try {
    const input = JSON.parse(match[2]);
    return typeof input?.action === "string" ? { tag: match[1], input } : null;
  } catch (_) { return null; }
}

module.exports = { webCommand };
