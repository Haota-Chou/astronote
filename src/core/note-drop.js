"use strict";

// The URI only corroborates a file already identified at a trusted dragstart.
// Never use arbitrary dropped text or the URI itself to look up a note.
function matchesNoteDrop(uri, vaultName, path) {
  if (!vaultName || !path || !/^obsidian:\/\/open\?[^#\r\n]+$/i.test(uri)) return false;
  try {
    const params = new URL(uri).searchParams;
    if (Array.from(params).length !== 2 || params.get("vault") !== vaultName) return false;
    const file = params.get("file");
    return file === path || file === path.replace(/\.md$/i, "");
  } catch (_) {
    return false;
  }
}

module.exports = { matchesNoteDrop };
