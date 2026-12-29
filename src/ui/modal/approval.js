"use strict";

const { Modal } = require("obsidian");
const { styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");
const { mountDiff } = require("../review/diff.js");

class WriteApprovalModal extends Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts;
    this.resolved = false;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this, "mais-review");
    const title = this.opts.undo
      ? this.opts.remove ? tr("Undo file creation?", "撤销新建文件？") : tr("Undo last Astronote change", "撤销上次 Astronote 修改")
      : this.opts.cli ? tr("Allow this CLI turn?", "允许本轮 CLI 运行？") : tr("Confirm file write", "确认写入文件");
    contentEl.createEl("h3", { text: title });
    contentEl.createDiv({
      cls: "mais-modal-hint",
      text: tr("Workspace: {0}", "工作空间：{0}", this.opts.workspacePath)
    });
    contentEl.createDiv({
      cls: "mais-modal-path",
      text: this.opts.overview ? this.opts.relPath : this.opts.cli ? tr("Local CLI: {0}", "本机 CLI：{0}", this.opts.relPath) : tr("Target file: {0}", "目标文件：{0}", this.opts.relPath)
    });
    if (this.opts.cli || this.opts.overview) {
      contentEl.createEl("pre", { cls: "mais-modal-preview" }).setText(this.opts.overview || this.opts.contentPreview);
    } else {
      if (this.opts.remove) contentEl.createDiv({ cls: "mais-modal-hint", text: tr("Move the unchanged file to trash.", "将未改变的文件移入回收站。") });
      mountDiff(contentEl.createDiv(), this.opts.before || "", this.opts.contentPreview);
    }

    const actions = contentEl.createDiv({ cls: "mais-modal-actions" });
    const denyBtn = actions.createEl("button", { cls: "mais-btn", text: this.opts.cli ? tr("Cancel run", "取消运行") : tr("Deny write", "拒绝写入") });
    denyBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.opts.onResolve(false);
    });
    const allowBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      text: this.opts.cli ? tr("Allow this turn", "仅允许本轮") : tr("Allow write", "允许写入")
    });
    if (this.opts.undo) {
      denyBtn.setText(tr("Cancel", "取消"));
      allowBtn.setText(tr("Undo", "撤销"));
    }
    denyBtn.focus();
    allowBtn.addEventListener("click", event => {
      if (!event.isTrusted || this.resolved || !allowBtn.isConnected || !allowBtn.getClientRects().length || allowBtn.disabled) return;
      this.resolved = true;
      this.close();
      this.opts.onResolve(true);
    });
  }

  onClose() {
    this.contentEl.empty();
    if (!this.resolved && this.opts.onResolve) {
      this.opts.onResolve(false);
    }
  }
}

module.exports = { WriteApprovalModal };
