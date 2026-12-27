"use strict";

const { Modal, Notice } = require("obsidian");
const { applyEditorPlan, changedFileError, editorPlan } = require("../../core/review/changes.js");
const { astralButton, styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");
const { mountDiff } = require("../review/diff.js");
const { openMarkdown } = require("../../infrastructure/editor.js");
const { rememberEdit } = require("../../core/review/history.js");

class InsertReviewModal extends Modal {
  constructor(plugin, view, content) {
    super(plugin.app);
    this.plugin = plugin;
    this.view = view;
    this.content = content;
  }
  onOpen() {
    const { contentEl: root, view, plugin } = this;
    const { editor, file } = view;
    const target = file.path;
    const keep = editorPlan(editor, "after", this.content);
    const replace = editorPlan(editor, "replace", this.content);
    let selected = keep;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Review changes", "预览修改") });
    root.createDiv({ cls: "mais-modal-path", text: target });
    const diff = root.createDiv();
    if (keep.start !== replace.start) {
      const choice = root.createEl("select", { cls: "dropdown mais-modal-input", attr: { "aria-label": tr("Insert into note", "插入笔记") } });
      choice.createEl("option", { text: tr("Keep selection and insert below", "保留选区并在下方插入"), attr: { value: "after" } });
      choice.createEl("option", { text: tr("Replace selection", "替换选区"), attr: { value: "replace" } });
      root.insertBefore(choice, diff);
      choice.onchange = () => {
        selected = choice.value === "replace" ? replace : keep;
        mountDiff(diff, selected.before, selected.after);
      };
    }
    mountDiff(diff, keep.before, keep.after);
    const actions = root.createDiv({ cls: "mais-modal-actions" });
    const cancel = astralButton(actions, tr("Cancel", "取消"), "", () => this.close());
    astralButton(actions, tr("Apply changes", "应用修改"), "check", () => {
      if (view.file !== file || file.path !== target || view.editor !== editor || openMarkdown(this.app, file) !== view) throw changedFileError();
      applyEditorPlan(editor, selected);
      rememberEdit(plugin, { file, target, before: selected.before, after: editor.getValue() });
      this.close();
      new Notice(tr("Inserted at the cursor", "已插入到当前笔记光标处"));
    }, "mais-btn mais-btn-primary");
    cancel.focus();
  }
  onClose() { this.contentEl.empty(); }
}

module.exports = { InsertReviewModal };
