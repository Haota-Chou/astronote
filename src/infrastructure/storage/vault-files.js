"use strict";

const fs = require("fs");
const path = require("path");
const { openMarkdown } = require("../editor.js");
const { resolvePathInsideRoot } = require("../paths.js");
const { plainVaultPath, extension, invalidNote, privateText } = require("../../core/vault-operations.js");
const { assertAllowed, assertTarget, assetLimit, failure, isBinary, noteLimit, same } = require("../../core/review/vault.js");
const { createExternal } = require("./external.js");
const { digest } = require("./vault-journal.js");

const io = fs.promises;
const binary = bytes => ({size:bytes.byteLength,hash:digest(bytes)});
const missing = async name => {
  try { return await io.lstat(name); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
};

function vaultPath(env,raw) {
  const dir = env.app.vault.configDir;
  assertTarget(plainVaultPath(raw,dir));
  const check = resolvePathInsideRoot(env.root,raw,dir);
  assertTarget(check.ok && check.relPath === raw.replaceAll("\\","/"));
  return check;
}

// lstat also catches a dangling symlink, which an existsSync test can miss.
async function target(env,raw,folder = false) {
  const check = vaultPath(env,raw);
  const {vault} = env.app;
  let full = env.root, stat;
  for (const part of check.relPath.split("/")) {
    full = path.join(full,part);
    stat = await missing(full);
    if (!stat) break;
    assertTarget(!stat.isSymbolicLink() && (folder || full !== check.absPath ? stat.isDirectory() : stat.isFile() && stat.nlink === 1));
  }
  const file = vault.getAbstractFileByPath(check.relPath) || null;
  const other = vault.getAbstractFileByPathInsensitive?.(check.relPath);
  assertTarget(!other || other === file);
  assertTarget(!!file === !!stat && (!file || file.path === check.relPath && !!file.children === folder));
  assertAllowed(env.allowed);
  return {check,file,stat};
}

async function inspect(env,name,binaryMode = extension(name) !== "md",keepBytes = false) {
  const {app,allowed} = env, {vault} = app;
  const {check,file,stat} = await target(env,name);
  if (!file) return {path:check.relPath,file:null,before:null};
  if (stat.size > (binaryMode ? assetLimit : noteLimit))
    throw failure("limit","File exceeds the transaction size limit.");
  const data = binaryMode ? Buffer.from(await vault.readBinary(file)) : await vault.read(file);
  assertAllowed(allowed);
  assertTarget(file.path === check.relPath && vault.getAbstractFileByPath(check.relPath) === file);
  const identity = stat.dev+"-"+stat.ino;
  if (binaryMode) return {path:file.path,file,identity,before:binary(data),...(keepBytes ? {bytes:data} : {})};
  const editor = openMarkdown(app,file)?.editor;
  const before = editor ? editor.getValue() : data;
  for (const leaf of app.workspace.getLeavesOfType?.("markdown") || []) {
    if (leaf.view?.file === file && leaf.view.editor) assertTarget(leaf.view.editor.getValue() === before);
  }
  if (invalidNote(before) || invalidNote(data) || privateText(before) || privateText(data))
    throw failure("protected","Binary, invalid or sensitive content. This file cannot be edited as plain text.");
  return {path:file.path,file,identity,before,disk:data,editor};
}

function checkSnapshot(row,snapshot) {
  assertTarget(same(row.before,snapshot.before));
  if ("file" in row) assertTarget(row.file === snapshot.file && row.identity === snapshot.identity);
  if ("disk" in row) assertTarget(row.disk === snapshot.disk || row.before === snapshot.disk);
  if (row.to || row.after === null) {
    if ("disk" in snapshot && snapshot.before !== snapshot.disk)
      throw failure("unsaved","Save the open note before moving it or sending it to trash.");
  }
}

async function checkRow(env,row) {
  if (row.to) assertTarget(!(await target(env,row.to)).file);
  const snapshot = await inspect(env,row.path,isBinary(row.before));
  checkSnapshot(row,snapshot);
  return snapshot;
}

async function parents(env,name) {
  const {vault} = env.app;
  let dir = "";
  for (const part of name.split("/").slice(0,-1)) {
    dir = dir ? dir+"/"+part : part;
    const got = await target(env,dir,true);
    if (got.file) continue;
    await vault.createFolder(dir);
    const stat = await io.lstat(got.check.absPath);
    if (stat.isDirectory()) env.folders?.push({path:dir,identity:stat.dev+"-"+stat.ino});
    assertAllowed(env.allowed);
  }
}

async function clearAddedFolders(env) {
  for (const folder of [...env.folders].reverse()) {
    try {
      const {check,stat} = await target(env,folder.path,true);
      if (stat && stat.dev+"-"+stat.ino === folder.identity) await io.rmdir(check.absPath);
    } catch (_) { /* A nonempty, replaced or linked directory must stay. */ }
  }
}

async function createFile(env,row,progress) {
  const {vault} = env.app;
  const {check,file} = await target(env,row.path);
  assertTarget(!file);
  if (isBinary(row.after)) assertTarget(row.bytes && same(binary(row.bytes),row.after));
  // Vault.create/createBinary may overwrite a file not yet in the host index.
  // Publish atomically without replacement and wait for the normal vault watcher.
  try {
    await createExternal(check.absPath,isBinary(row.after) ? row.bytes : row.after,env.allowed,() => {progress.created = true;});
  } catch (error) {
    if (error.code === "EEXIST" && !progress.created) throw failure("conflict","Another file took this name. No file was replaced.");
    throw error;
  }
  for (let i=0; i<120 && !vault.getAbstractFileByPath(row.path); i++)
    await new Promise(resolve=>setTimeout(resolve,20));
  const item = vault.getAbstractFileByPath(row.path);
  assertTarget(item && item.path === row.path && !item.children);
  progress.file = item;
}

async function editFile(env,row,snapshot,progress) {
  const {app,allowed} = env;
  const guard = text => {
    assertAllowed(allowed);
    assertTarget(text === row.before && snapshot.file.path === row.path &&
      app.vault.getAbstractFileByPath(row.path) === snapshot.file);
    progress.editing = true;
    return row.after;
  };
  const {editor,file} = snapshot;
  if (editor) {
    assertTarget(openMarkdown(app,file)?.editor === editor);
    const next = guard(editor.getValue());
    editor.replaceRange(next,{line:0,ch:0},editor.offsetToPos(row.before.length));
    assertTarget(editor.getValue() === next);
  } else {
    await app.vault.process(file,text => {
      assertTarget(!openMarkdown(app,file));
      return guard(text);
    });
  }
}

async function applyRow(env,row,progress) {
  const {app,allowed} = env;
  const {vault} = app;
  assertAllowed(allowed);
  if (row.before === null || row.to) await parents(env,row.to || row.path);
  if (row.after === null) {
    const bin = path.join(env.root,".trash");
    const stat = await missing(bin);
    assertTarget(!stat || stat.isDirectory() && !stat.isSymbolicLink());
    const existing = await missing(path.join(bin,path.basename(row.path)));
    assertTarget(!existing || existing.isFile() && existing.nlink === 1);
  }
  let snapshot = await checkRow(env,row);
  progress.file = snapshot.file;
  if (row.before === null) await createFile(env,row,progress);
  else if (row.after === null) {
    progress.trashing = true;
    await vault.trash(snapshot.file,false);
  } else {
    if (row.to) {
      const dest = await target(env,row.to);
      assertTarget(!dest.file && snapshot.file.path === row.path &&
        (!snapshot.editor || snapshot.editor.getValue() === row.before));
      progress.moving = true;
      try { await vault.rename(snapshot.file,row.to); }
      catch (e) {
        if (snapshot.file.path === row.path && vault.getAbstractFileByPath(row.path) === snapshot.file) {
          progress.moving = false;
          if (await missing(dest.check.absPath)) throw failure("conflict","A file already exists at the destination.");
        }
        throw e;
      }
      assertTarget(snapshot.file.path === row.to);
      snapshot = await inspect(env,row.to,isBinary(row.before));
      assertTarget(snapshot.file === progress.file && same(snapshot.before,row.before));
    }
    if (!same(row.before,row.after)) await editFile(env,{...row,path:row.to || row.path},snapshot,progress);
  }
  assertAllowed(allowed);
  const after = await inspect(env,row.to || row.path,isBinary(row.after));
  assertTarget(same(after.before,row.after) && (!after.file || after.file === progress.file));
  if (row.to) assertTarget(!(await target(env,row.path)).file);
  return after;
}

module.exports = { applyRow, binary, checkRow, clearAddedFolders, inspect, target, vaultPath };
