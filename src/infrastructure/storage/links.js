"use strict";

const fs = require("fs");
const path = require("path");
const { tr } = require("../../i18n/index.js");
const { changedFileError } = require("../../core/review/changes.js");

// Only a failed unlink in this process can authorize a retry. On restart
// the user must inspect the journal and explicitly finish the redundant link.
const pending = new Map();

function locked(dir) {
  return tr("Close the file and retry. A temporary link remains in {0}.", "请关闭占用文件的程序后重试。临时链接保留在 {0}。", path.basename(dir));
}

async function clean(name, directory = false) {
  try {
    if (directory) await fs.promises.rmdir(name);
    else await fs.promises.unlink(name);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    console.warn("Astronote: temporary file retained", error.code);
    return false;
  }
}

async function cleanJournal(dir) {
  await clean(path.join(dir, "target.json"));
  await clean(dir, true);
}

async function detach(file, link, keepOriginal) {
  if (await clean(link)) return true;
  const dir = path.dirname(link);
  try {
    const stat = await fs.promises.lstat(link, { bigint: true });
    const folder = await fs.promises.lstat(dir, { bigint: true });
    if (stat.isFile() && stat.nlink === 2n && stat.ino && folder.isDirectory() && folder.ino) {
      pending.set(file, { dir, link, stat, folder, keepOriginal });
    }
  } catch (_) { /* Keep the journal for explicit offline recovery. */ }
  return false;
}

async function retryDetach(file, allowed) {
  const item = pending.get(file);
  if (!item) return;
  const { dir, link, stat, folder, keepOriginal } = item;
  const io = fs.promises;
  const current = await io.lstat(file, { bigint: true });
  if (current.nlink === 1n) {
    pending.delete(file);
    return;
  }
  const same = (a, b) => a.ino === b.ino && a.dev === b.dev;
  const parent = await io.lstat(dir, { bigint: true });
  if (!current.isFile() || !parent.isDirectory() || !same(parent, folder) ||
      !same(current, stat) || current.nlink !== 2n) throw changedFileError();
  const extra = await io.lstat(link, { bigint: true });
  if (!extra.isFile() || !same(extra, current) || extra.nlink !== 2n ||
      !allowed() || pending.get(file) !== item) throw changedFileError();
  if (!await clean(link)) throw new Error(locked(dir));
  pending.delete(file);
  if (!keepOriginal) await cleanJournal(dir);
}

module.exports = { clean, cleanJournal, detach, locked, retryDetach };
