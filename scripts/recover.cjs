"use strict";

// Inspect by default. Restore a copy only to a missing sibling. Never consume
// the recovery folder or infer a destination from arbitrary absolute paths.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { protectedFolder } = require("../src/core/paths.js");

function main([folder, flag, ...extra]) {
  assert(folder && (!flag || flag === "--restore" || flag === "--finish") && !extra.length,
    "Usage: node scripts/recover.cjs <.astronote-edit-XXXXXX> [--restore|--finish]");
  const dir = path.resolve(folder);
  assert(/^\.astronote-edit-[\w-]{6}$/.test(path.basename(dir)) && fs.lstatSync(dir).isDirectory(), "Invalid recovery directory");
  const meta = path.join(dir, "target.json"), prior = path.join(dir, "original");
  const info = fs.lstatSync(meta);
  assert(info.isFile() && info.size <= 4096, "Missing recovery information");
  const { version, target, operation } = JSON.parse(fs.readFileSync(meta, "utf8"));
  assert(version === 1 && ["remove", "replace", "create"].includes(operation), "Unsupported recovery record");
  assert(typeof target === "string" && target && !/[\\/:\x00-\x1f]/.test(target) &&
    !/[. ]$/.test(target) && !protectedFolder(target), "Invalid target name");
  const file = path.join(path.dirname(dir), target);
  const link = path.join(dir, "replacement");
  const hasOriginal = fs.existsSync(prior) && fs.lstatSync(prior).isFile();
  const exists = fs.existsSync(file);
  const sameFile = link => {
    if (!fs.existsSync(link) || !fs.existsSync(file)) return false;
    const a = fs.lstatSync(file, { bigint: true }), b = fs.lstatSync(link, { bigint: true });
    return a.isFile() && b.isFile() && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.nlink === 2n && b.nlink === 2n;
  };
  const redundant = operation !== "remove" && sameFile(link) ? link
    : operation !== "create" && sameFile(prior) ? prior : null;
  console.log(JSON.stringify({ target, operation, exists, hasOriginal, canFinish: Boolean(redundant) }));
  if (!flag) return;
  if (flag === "--finish") {
    assert(redundant && sameFile(redundant), "No redundant link. Nothing changed.");
    fs.unlinkSync(redundant);
    console.log("Removed only the redundant link.");
    return;
  }
  assert(hasOriginal && operation !== "create", "No displaced original to restore.");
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
