"use strict";

const fs = require("fs");
const path = require("path");
const { tr } = require("../../i18n/index.js");
const { changedFileError } = require("../../core/review/changes.js");

// Never truncate a live pathname. Claim its contents in a private sibling
// directory, check the captured file, then publish with no-replace semantics.
// If another writer creates the pathname first, its file wins.
async function replaceExternal(file, expected, next, allowed) {
  const io = fs.promises;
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
  let claimed = false;
  let published = false;
  let keepOriginal = false;
  const clean = async name => {
    try {
      await io.unlink(name);
    } catch (error) {
      // Failure after publication cannot turn a committed edit into a failed write.
      if (error.code !== "ENOENT") console.warn("Astronote: temporary file retained", error.code);
    }
  };
  const retained = () => tr("File changed. Check the recovered copy in {0}.", "文件发生冲突。请检查 {0} 中保留的原件。", path.basename(dir));
  try {
    try {
      await io.writeFile(staged, next, { encoding: "utf8", flag: "wx", mode: original.mode & 0o777 });
      // Check hard-link support before the original pathname is ever moved.
      await io.link(staged, probe);
      await io.unlink(probe);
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
    await io.link(staged, file);
    published = true;
    // An editor with an open handle may still have modified the captured inode.
    // Preserve both versions if the old one changed during publication.
    try {
      keepOriginal = await io.readFile(prior, "utf8") !== expected;
    } catch (error) {
      keepOriginal = true;
    }
    if (keepOriginal) throw new Error(retained());
  } catch (error) {
    if (claimed && !published) {
      try {
        await io.link(prior, file);
      } catch (restoreError) {
        keepOriginal = true;
        throw new Error(retained(), { cause: restoreError });
      }
    }
    throw error;
  } finally {
    await clean(probe);
    await clean(staged);
    if (claimed && !keepOriginal) await clean(prior);
    if (!keepOriginal) {
      try {
        await io.rmdir(dir);
      } catch (error) {
        console.warn("Astronote: temporary directory retained", error.code);
      }
    }
  }
}

module.exports = { replaceExternal };
