"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { WriteApprovalModal } = require("../modal/approval.js");
const { changedFileError } = require("../../core/review/changes.js");
const { replaceReviewedText, verifyDiskTarget } = require("../../infrastructure/storage/workspace.js");
const { openMarkdown } = require("../../infrastructure/editor.js");

async function undoAstralEdit(plugin) {
  const edits = plugin.recentEdits;
  const edit = edits?.at(-1);
  if (!edit) return new Notice(tr("Nothing to undo", "没有可撤销的修改"));
  const allowed = () => plugin.recentEdits?.at(-1) === edit;
  const ok = await new Promise(resolve => new WriteApprovalModal(plugin.app, {
    workspacePath: edit.root || plugin.app.vault.getName(), relPath: edit.target,
    before: edit.after, contentPreview: edit.before, undo: true, remove: edit.created, onResolve: resolve
  }).open());
  if (!ok) return;
  const { app } = plugin;
  if (!allowed()) throw changedFileError();
  if (edit.external) await verifyDiskTarget(edit.root, { absPath: edit.external });
  if (!edit.created) {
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
  const index = edits.indexOf(edit);
  if (index >= 0) edits.splice(index, 1);
  plugin.updateUndo?.();
  new Notice(tr("Change undone", "已撤销修改"));
}

module.exports = { undoAstralEdit };
