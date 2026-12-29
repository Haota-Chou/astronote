"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { WriteApprovalModal } = require("../modal/approval.js");
const { normalizePathForCompare } = require("../../core/paths.js");
const { forgetEdit } = require("../../core/review/history.js");
const { approvalText } = require("../../core/review/vault.js");
const { commitVault, rollbackPlan } = require("../../infrastructure/storage/vault-transaction.js");
const { changedFileError } = require("../../core/review/changes.js");
const { replaceReviewedText, verifyDiskTarget } = require("../../infrastructure/storage/workspace.js");
const { openMarkdown } = require("../../infrastructure/editor.js");

const reviewing = new WeakSet();

async function undoAstralEdit(plugin) {
  if (reviewing.has(plugin)) return;
  const edit = plugin.recentEdits?.at(-1);
  if (!edit) return new Notice(tr("Nothing to undo", "没有可撤销的修改"));
  reviewing.add(plugin);
  try { await reviewUndo(plugin,edit); }
  finally { reviewing.delete(plugin); }
}

async function reviewUndo(plugin,edit) {
  const { app } = plugin;
  const vault = app.vault;
  const permission = plugin.settings?.permissionMode;
  const allowed = () => plugin.recentEdits?.at(-1) === edit && (!edit.transaction ||
    (app.vault === vault && plugin.settings?.permissionMode === permission &&
      normalizePathForCompare(vault.adapter?.getBasePath?.() || vault.adapter?.basePath) === normalizePathForCompare(edit.root)));
  const env = {app,root:edit.root,allowed};
  let plan;
  if (edit.transaction && !edit.external) {
    try { plan = await rollbackPlan(env,edit.transaction); }
    catch (_) { throw changedFileError(); }
    for (const row of plan.rows) {
      if (row.before !== null && row.file !== (edit.files ? edit.files.get(row.path) : edit.file)) throw changedFileError();
    }
  }
  const ok = await new Promise(resolve => new WriteApprovalModal(plugin.app, {
    workspacePath: edit.root || plugin.app.vault.getName(), relPath: edit.target,
    before: edit.after, contentPreview: edit.before, undo: true, remove: edit.created, onResolve: resolve,
    overview: edit.files && plan ? approvalText(plan.rows) : undefined
  }).open());
  if (!ok) return;
  if (!allowed()) throw changedFileError();
  if (edit.external) await verifyDiskTarget(edit.root, { absPath: edit.external });
  if (plan) {
    const result = await commitVault(env,plan);
    if (result.error || result.status !== "rolled_back") throw changedFileError();
  } else if (!edit.created) {
    await replaceReviewedText(app, edit, edit.after, edit.before, allowed);
  } else if (edit.external) {
    await replaceReviewedText(app, edit, edit.after, null, allowed);
  } else {
    const file = app.vault.getAbstractFileByPath(edit.target);
    if (!file || file !== edit.file || file.path !== edit.target) throw changedFileError();
    const view = openMarkdown(app, file);
    if ((view && view.editor.getValue() !== edit.after) || await app.vault.read(file) !== edit.after || !allowed()) throw changedFileError();
    await app.vault.trash(file, false);
  }
  forgetEdit(plugin, edit);
  new Notice(tr("Change undone", "已撤销修改"));
}

module.exports = { undoAstralEdit };
