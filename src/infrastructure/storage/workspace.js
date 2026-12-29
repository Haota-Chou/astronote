"use strict";

const { onWrite } = require("../../core/study/trace.js");
const { tr } = require("../../i18n/index.js");
const { changedFileError } = require("../../core/review/changes.js");
const { openMarkdown } = require("../editor.js");
const fs = require("fs");
const { createExternal, replaceExternal } = require("./external.js");
const path = require("path");
const { invalidNote, privateText } = require("../../core/vault-operations.js");
const { highRisk, validateRows } = require("../../core/review/vault.js");
const { inspect } = require("./vault-files.js");
const { commitVault } = require("./vault-transaction.js");
const { rememberEdit } = require("../../core/review/history.js");

async function loadWriteTarget(app, context, check) {
  const requireText = (value) => {
    if (value.includes("\0") || value.includes("\ufffd")) throw new Error(tr("Only UTF-8 text can be edited.", "仅可编辑 UTF-8 文本。"));
    return value;
  };
  if (context.useObsidianVault) {
    const file = app.vault.getAbstractFileByPath(check.relPath);
    if (file?.children) throw changedFileError();
    const view = file && openMarkdown(app, file);
    const before = !file ? "" : view ? view.editor.getValue() : await app.vault.read(file);
    return { file, before: requireText(before), created: !file };
  }
  const exists = fs.existsSync(check.absPath);
  const before = exists ? await fs.promises.readFile(check.absPath, "utf8") : "";
  return { external: check.absPath, before: requireText(before), created: !exists };
}

async function replaceReviewedText(app, edit, expected, next, allowed, onPublished) {
  const guard = (value) => {
    if (!allowed() || expected !== value) throw changedFileError();
    return next;
  };
  if (edit.external) {
    return replaceExternal(edit.external, expected, next, allowed, onPublished);
  }
  const file = edit.file;
  if (!file || file.path !== edit.target || app.vault.getAbstractFileByPath(edit.target) !== file) throw changedFileError();
  const view = openMarkdown(app, file);
  if (view) {
    const editor = view.editor;
    guard(editor.getValue());
    editor.replaceRange(next, { line: 0, ch: 0 }, editor.offsetToPos(expected.length));
  } else {
    await app.vault.process(file, guard);
  }
}

// Defend disk operations against linked directories, including Windows junctions.
async function verifyDiskTarget(root, check, knownRoot) {
  const physicalRoot = knownRoot || await fs.promises.realpath(root);
  let target = check.absPath;
  while (!fs.existsSync(target)) {
    const parent = path.dirname(target);
    if (parent === target) throw changedFileError();
    target = parent;
  }
  const real = await fs.promises.realpath(target);
  const rel = path.relative(physicalRoot, real);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) ||
      path.relative(physicalRoot, real) !== path.relative(path.resolve(root), target)) throw changedFileError();
}

async function writeWorkspaceChange(view, check, content, runCtx, mode, stillAllowed, expected = null) {
  const context = runCtx.context;
  const { workspacePath: root, useObsidianVault } = context;
  const { app, plugin } = view;
  const target = check.relPath;
  const stopped = () => ({ error: tr("Permissions changed or task stopped. Write canceled.", "权限已更改或任务已停止，已取消写入") });
  const session = runCtx.browser?.enhanced ? runCtx.browser : expected?.session;
  const enhanced = useObsidianVault && !!session;
  const allowed = () => stillAllowed() && !runCtx.vaultWriteDenied && (!session || !session.refused && session.current());
  const verifyPath = !useObsidianVault || enhanced || !!app.vault.adapter?.getBasePath;
  if (verifyPath) await verifyDiskTarget(root, check);
  if (!allowed()) return stopped();
  const env = {app,root,allowed};
  const row = enhanced && await inspect(env,target,false);
  const snapshot = row ? {file:row.file,before:row.before ?? "",created:!row.file} : await loadWriteTarget(app, context, check);
  if (!allowed()) return stopped();
  if (invalidNote(snapshot.before) || privateText(snapshot.before) || invalidNote(content) || privateText(content))
    return {code:"protected",error:"Sensitive or non-text file. No change was made."};
  if (expected && (expected.file !== snapshot.file || snapshot.before !== expected.before)) throw changedFileError();
  if (!snapshot.created && content === snapshot.before) return { status: "unchanged", path: target };
  if (enhanced) validateRows([{...row,after:content}],app.vault.configDir);
  const replace = !snapshot.created && highRisk({before:snapshot.before,after:content});
  if (mode !== "workspace-ask" && session && replace) {
    const ok = await session.confirm({
      title:tr("Replace most of this file?","覆盖文件中的大部分内容？"),target,
      detail:tr("{0} characters will become {1}.","原文 {0} 字，修改后 {1} 字。",snapshot.before.length,content.length),
      approve:tr("Replace","替换"),danger:true
    });
    if (!ok) runCtx.vaultWriteDenied = true;
    if (!ok || !session.current()) return stopped();
  }
  if (mode === "workspace-ask" || !session && replace) {
    const ok = await view.requestWriteConfirmation(root, target, content, runCtx, false, snapshot.before);
    if (!ok) runCtx.vaultWriteDenied = true;
    if (!ok) return { error: tr("User denied write to {0}", "用户拒绝写入文件：{0}", target) };
  }
  if (!allowed()) return stopped();
  const edit = { ...snapshot, root, target, after: content };
  if (enhanced) {
    const result = await commitVault(env,{rows:[{...row,after:content}]});
    if (result.error) return result;
    edit.file = app.vault.getAbstractFileByPath(target);
    edit.transaction = result.transaction;
    rememberEdit(plugin,edit);
    const report = await onWrite(runCtx,[{path:target,before:snapshot.before,after:content}]);
    return {...result,...report,status:snapshot.created ? "created" : "updated",path:target};
  }
  if (verifyPath) await verifyDiskTarget(root, check);
  if (!stillAllowed()) return stopped();
  // Record disk edits at publication. Trash operations may finish out of order.
  const onPublished = () => rememberEdit(plugin, edit);
  if (!snapshot.created) {
    await replaceReviewedText(app, edit, snapshot.before, content, stillAllowed, onPublished);
  } else if (useObsidianVault) {
    const parts = target.split("/").slice(0, -1);
    let curr = "";
    for (const part of parts) {
      curr = curr ? curr + "/" + part : part;
      if (!app.vault.getAbstractFileByPath(curr)) await app.vault.createFolder(curr);
      if (!stillAllowed()) return stopped();
    }
    if (verifyPath && parts.length) await verifyDiskTarget(root, check);
    if (!stillAllowed()) return stopped();
    if (app.vault.getAbstractFileByPath(target)) throw changedFileError();
    edit.file = await app.vault.create(target, content);
  } else {
    await fs.promises.mkdir(path.dirname(check.absPath), { recursive: true });
    await verifyDiskTarget(root, check);
    if (!stillAllowed()) return stopped();
    await createExternal(check.absPath, content, stillAllowed, onPublished);
  }
  if (useObsidianVault) onPublished();
  const report = await onWrite(runCtx,[{path:target,before:snapshot.before,after:content}]);
  return { ...report, status: snapshot.created ? "created" : "updated", path: target };
}

module.exports = { replaceReviewedText, verifyDiskTarget, writeWorkspaceChange };
