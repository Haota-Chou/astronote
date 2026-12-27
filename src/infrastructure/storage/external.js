"use strict";

const fs = require("fs");
const path = require("path");
const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { changedFileError } = require("../../core/review/changes.js");

function retained(dir) {
  return tr("File changed. Check the recovered copy in {0}.", "文件发生冲突。请检查 {0} 中保留的原件。", path.basename(dir));
}

async function clean(name, directory = false) {
  try {
    if (directory) await fs.promises.rmdir(name);
    else await fs.promises.unlink(name);
  } catch (error) {
    // Cleanup cannot turn a committed edit into a failed write.
    if (error.code !== "ENOENT") console.warn("Astronote: temporary file retained", error.code);
  }
}

// Never silently fill a gap left by a crashed writer. A manifest is only a hint:
// it must never authorize automatic recovery or a write to a different path.
async function checkPendingRecovery(file) {
  const io = fs.promises;
  const parent = path.dirname(file);
  for (const entry of await io.readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\.astronote-edit-[\w-]{6}$/.test(entry.name)) continue;
    const dir = path.join(parent, entry.name);
    let record;
    try {
      const meta = path.join(dir, "target.json");
      const stat = await io.lstat(meta);
      if (!stat.isFile() || stat.size > 4096) continue;
      record = JSON.parse(await io.readFile(meta, "utf8"));
      if (!(await io.lstat(path.join(dir, "original"))).isFile()) continue;
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw new Error(retained(dir));
    }
    if (record?.version === 1 && typeof record.target === "string" &&
        record.target.toLowerCase() === path.basename(file).toLowerCase()) throw new Error(retained(dir));
  }
}

async function recordTarget(dir, file, operation) {
  const record = { version: 1, target: path.basename(file), operation };
  await fs.promises.writeFile(path.join(dir, "target.json"), JSON.stringify(record),
    { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
}

async function createExternal(file, text, allowed) {
  const io = fs.promises;
  await checkPendingRecovery(file);
  const dir = await io.mkdtemp(path.join(path.dirname(file), ".astronote-edit-"));
  const staged = path.join(dir, "replacement");
  try {
    await recordTarget(dir, file, "create");
    await io.writeFile(staged, text, { encoding: "utf8", flag: "wx", flush: true });
    if (!allowed()) throw changedFileError();
    await io.link(staged, file);
  } finally {
    await clean(staged);
    await clean(path.join(dir, "target.json"));
    await clean(dir, true);
  }
}

// Move only the captured file to the system trash. An editor may still have
// its inode open after the final comparison, so never unlink a displaced original.
async function archive(dir) {
  const electron = require("electron");
  // On Windows the renderer may expose trashItem without being able to
  // create IFileOperation. Select the service before making a single call.
  const host = process.platform === "win32"
    ? electron.remote?.shell || (typeof window !== "undefined" && window.electron?.remote?.shell)
    : null;
  const shell = typeof host?.trashItem === "function" ? host : electron.shell;
  if (typeof shell?.trashItem !== "function") throw new Error(tr("Source unavailable", "来源不可用"));
  // On Windows an open child can make a directory move fail. Test the
  // directory with a same-name rename first, without changing its path.
  // Avoid asking Explorer to elevate for a busy backup.
  if (process.platform === "win32") await fs.promises.rename(dir, dir);
  await shell.trashItem(dir);
  // A resolved no-op must not consume the undo record.
  try {
    await fs.promises.lstat(dir);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error("Astronote: trash operation left the backup in place");
}

// A null replacement means undo of a newly created file. In both cases the
// reviewed bytes must match the file actually captured, not just a prior read.
async function replaceExternal(file, expected, next, allowed) {
  const io = fs.promises;
  const removing = next === null;
  const check = async name => {
    const text = await io.readFile(name, "utf8");
    if (!allowed() || text !== expected) throw changedFileError();
  };
  const original = await io.lstat(file);
  if (!original.isFile() || original.nlink !== 1) throw changedFileError();
  await io.access(file, fs.constants.W_OK);
  await check(file);
  const dir = await io.mkdtemp(path.join(path.dirname(file), ".astronote-edit-"));
  const prior = path.join(dir, "original");
  const staged = path.join(dir, "replacement");
  const probe = path.join(dir, "probe");
  const meta = path.join(dir, "target.json");
  let claimed = false;
  let published = false;
  let keep = false;
  try {
    try {
      await recordTarget(dir, file, removing ? "remove" : "replace");
      await io.writeFile(staged, next ?? "", { encoding: "utf8", flag: "wx", mode: original.mode & 0o777, flush: true });
      // Check hard-link support before moving the original. Rollback needs it too.
      await io.link(staged, probe);
      await io.unlink(probe);
      if (removing) await io.unlink(staged);
    } catch (error) {
      throw new Error(tr("Cannot safely replace this file. The original is unchanged.", "此处无法安全替换文件，原件未改动。"), { cause: error });
    }
    await check(file);
    await io.rename(file, prior);
    claimed = true;
    const captured = await io.lstat(prior);
    if (!captured.isFile() || captured.nlink !== 1 ||
        captured.dev !== original.dev || captured.ino !== original.ino) throw changedFileError();
    await check(prior);
    if (removing) {
      try {
        await archive(dir);
      } catch (cause) {
        throw new Error(tr("Could not move the file to the system trash. The file was restored. Retry Undo.", "无法移入系统回收站。文件已放回原处，请重试撤销。"), { cause });
      }
      keep = true;
      return;
    }

    // Publish without replacing a concurrent writer. After this commits, a
    // failed archive means a retained backup, never a reason to repeat the write.
    await io.link(staged, file);
    published = true;
    keep = true;
    try {
      await io.unlink(staged);
      if (await io.readFile(prior, "utf8") !== expected) throw changedFileError();
    } catch (error) {
      new Notice(retained(dir), 15000);
      return;
    }
    try {
      await archive(dir);
    } catch (error) {
      new Notice(tr("File updated. The backup could not be moved to the system trash. Check {0}.", "文件已更新。备份未能移入系统回收站，请检查 {0}。", path.basename(dir)), 15000);
    }
  } catch (error) {
    if (claimed && !published) {
      try {
        await io.link(prior, file);
      } catch (restoreError) {
        keep = true;
        throw new Error(retained(dir), { cause: restoreError });
      }
      // The restored pathname now points to the very same inode.
      await clean(prior);
    }
    throw error;
  } finally {
    if (!keep) {
      await clean(probe);
      await clean(staged);
      await clean(meta);
      await clean(dir, true);
    }
  }
}

module.exports = { createExternal, replaceExternal };
