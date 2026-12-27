"use strict";

const path = require("path");

function stripWindowsExtendedPrefix(p) {
  return String(p || "").replace(/^\\\\\?\\/, "");
}

function normalizePathForCompare(p) {
  return stripWindowsExtendedPrefix(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

// Stop walking as soon as the caller has enough matches. Skip protected
// folders before inspecting their children.
function* markdownInFolder(folder, configDir, stopped) {
  for (const child of folder.children) {
    if (stopped()) return;
    if (protectedFolder(child.name || path.basename(child.path), configDir)) continue;
    if (Array.isArray(child.children)) {
      yield* markdownInFolder(child, configDir, stopped);
    } else if (child.extension?.toLowerCase() === "md") {
      yield child;
    }
  }
}

function protectedFolder(name, configDir) {
  // Also protect the stock config directory when exploring another vault as a folder.
  return /^(?:\.git|\.obsidian|\.astronote-edit-[\w-]{6})$/i.test(name) ||
    Boolean(configDir && String(name).toLowerCase() === configDir.toLowerCase());
}

module.exports = {
  markdownInFolder,
  normalizePathForCompare,
  protectedFolder,
  stripWindowsExtendedPrefix,
};
