"use strict";

const fs = require("fs");
const path = require("path");

async function missing(name) {
  try { return await fs.promises.lstat(name); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

// Callers validate the relative name first. Inspect each component, including
// dangling links. The caller decides how a changed target is reported.
async function inspectPath(root,relative,folder,assertTarget) {
  let full = root, stat;
  const parts = relative.split("/");
  for (const [index,part] of parts.entries()) {
    full = path.join(full,part);
    stat = await missing(full);
    if (!stat) break;
    assertTarget(!stat.isSymbolicLink() && (folder || index < parts.length-1 ? stat.isDirectory() : stat.isFile() && stat.nlink === 1));
  }
  return stat;
}

module.exports = { missing, inspectPath };
