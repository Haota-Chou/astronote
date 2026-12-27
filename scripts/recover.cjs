"use strict";

// Inspect by default. Restore a copy only to a missing sibling. Never consume
// the recovery folder or infer a destination from arbitrary absolute paths.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { protectedFolder } = require("../src/core/paths.js");

function main([folder, flag, ...extra]) {
  assert(folder && (!flag || flag === "--restore") && !extra.length,
    "Usage: node scripts/recover.cjs <.astronote-edit-XXXXXX> [--restore]");
  const dir = path.resolve(folder);
  assert(/^\.astronote-edit-[\w-]{6}$/.test(path.basename(dir)) && fs.lstatSync(dir).isDirectory(), "Invalid recovery directory");
  const meta = path.join(dir, "target.json"), prior = path.join(dir, "original");
  const info = fs.lstatSync(meta);
  assert(info.isFile() && info.size <= 4096 && fs.lstatSync(prior).isFile(), "Missing recovery information");
  const { version, target, operation } = JSON.parse(fs.readFileSync(meta, "utf8"));
  assert(version === 1 && ["remove","replace"].includes(operation), "Unsupported recovery record");
  assert(typeof target === "string" && target && !/[\\/:\x00-\x1f]/.test(target) &&
    !/[. ]$/.test(target) && !protectedFolder(target), "Invalid target name");
  const file = path.join(path.dirname(dir), target);
  console.log(JSON.stringify({ target, operation, exists: fs.existsSync(file), bytes: fs.statSync(prior).size }));
  if (!flag) return;
  assert(!fs.existsSync(file), "Target already exists. Compare both files manually.");
  const work = fs.mkdtempSync(path.join(dir, "restore-"));
  const staged = path.join(work, "copy");
  try {
    fs.copyFileSync(prior, staged, fs.constants.COPYFILE_EXCL);
    fs.linkSync(staged, file);
    console.log("Recovered a copy. The original backup remains in place.");
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
    fs.rmdirSync(work);
  }
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
