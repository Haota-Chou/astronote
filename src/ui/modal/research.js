"use strict";

const { Modal } = require("obsidian");
const { researchMarkdown, researchTurns, safeNoteTitle, turnSummary } = require("../../core/notes.js");
const { conversationTitle, tr } = require("../../i18n/index.js");
const { astralButton, styleModal } = require("../shared/controls.js");
const { rememberEdit } = require("../../core/review/history.js");

class ResearchNoteModal extends Modal {
  constructor(plugin, conv, index) {
    super(plugin.app);
    this.plugin = plugin;
    this.title = safeNoteTitle(conversationTitle(conv));
    this.turns = researchTurns(index === undefined ? conv : { messages: conv.messages.slice(
      conv.messages[index - 1]?.role === "user" ? index - 1 : index, index + 1) });
  }
  onOpen() {
    const root = this.contentEl;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Save research note", "整理为研究笔记") });
    if (!this.turns.length) {
      root.createDiv({ text: tr("No replies to save", "暂无可保存的回复") });
      return;
    }
    const name = root.createEl("input", { cls: "mais-modal-input", attr: { "aria-label": tr("Note title", "笔记标题"), maxlength: "88" } });
    name.value = this.title;
    const choices = root.createEl("details", { cls: "mais-pick-turns" });
    const summary = choices.createEl("summary");
    const items = choices.createDiv({ cls: "mais-turn-list" });
    const checks = this.turns.map((turn, i) => {
      const label = items.createEl("label");
      const check = label.createEl("input", { attr: { type: "checkbox" } });
      check.checked = true;
      label.createSpan({ text: turnSummary(turn, i) });
      return check;
    });
    const body = root.createEl("textarea", { cls: "mais-note-draft", attr: { "aria-label": tr("Markdown preview", "Markdown 预览") } });
    const actions = root.createDiv({ cls: "mais-modal-actions" });
    astralButton(actions, tr("Cancel", "取消"), "", () => this.close());
    const save = astralButton(actions, tr("Create note", "创建笔记"), "file-plus", async () => {
      const { vault, workspace } = this.app;
      const content = body.value;
      if (!content.trim()) return;
      const prefix = safeNoteTitle(name.value);
      const folder = this.app.fileManager.getNewFileParent("").path.replace(/^\/$|\/$/g, "");
      let filePath, suffix = 0;
      do {
        filePath = (folder ? folder + "/" : "") + prefix + (suffix ? " " + suffix : "") + ".md";
        suffix++;
      } while (vault.getAbstractFileByPath(filePath));
      const file = await vault.create(filePath, content);
      rememberEdit(this.plugin, { file, target: file.path, created: true, before: "", after: content });
      this.close();
      await workspace.getLeaf("tab").openFile(file);
    }, "mais-btn mais-btn-primary");
    const render = () => {
      const selected = this.turns.filter((_, i) => checks[i].checked);
      summary.setText(tr("Include replies · {0}/{1}", "选入笔记 · {0}/{1}", selected.length, checks.length));
      body.value = selected.length ? researchMarkdown(safeNoteTitle(name.value), selected) : "";
      save.disabled = !selected.length;
    };
    name.oninput = () => {
      if (body.dataset.edited) {
        body.value = body.value.replace(/^# [^\n]*/, () => "# " + safeNoteTitle(name.value));
      } else render();
    };
    choices.onchange = render;
    body.oninput = () => {
      body.dataset.edited = "1";
      save.disabled = !body.value.trim();
      // Keep hand edits intact when the user changes the file name.
      for (const c of checks) c.disabled = true;
      choices.open = false;
      summary.setText(tr("Edited draft · selection locked", "草稿已编辑，选入范围已锁定"));
    };
    render();
    name.focus();
    name.select();
  }
  onClose() { this.contentEl.empty(); }
}

module.exports = { ResearchNoteModal };
