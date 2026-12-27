"use strict";

const { hasComposerDraft } = require("../../application/sessions/drafts.js");
const { Modal, Notice } = require("obsidian");
const { astralButton, styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");
const { NATIVE_HISTORY, historyPrefix, searchSessions, sessionLibrary, toggleFavorite } = require("../../application/sessions/library.js");
const { getVendorMeta } = require("../../core/models/vendors.js");
const path = require("path");
const { groupSessionsByProject } = require("../../core/sessions/identity.js");
const fs = require("fs");
const { usesCli } = require("../../core/permissions.js");
const { normalizePathForCompare } = require("../../core/paths.js");
const { readClaudeSessionSnapshot } = require("../../providers/claude/history.js");

class SessionLibraryModal extends Modal {
  constructor(view) {
    super(view.app);
    this.view = view;
  }
  onOpen() {
    const root = this.contentEl, view = this.view;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Session library", "会话库") });
    const tools = root.createDiv({ cls: "mais-library-tools" });
    const label = tr("Search projects, titles and saved messages", "搜索项目、标题和已保存的消息");
    const input = tools.createEl("input", { cls: "mais-modal-input", attr: { type: "search", placeholder: label, "aria-label": label } });
    let favorites = false, grouped = false;
    const star = astralButton(tools, tr("Favorites", "收藏"), "star", () => {
      favorites = !favorites;
      star.setAttribute("aria-pressed", String(favorites));
      draw();
    }, "mais-btn", true);
    const group = astralButton(tools, tr("Project", "项目"), "folder", () => {
      grouped = !grouped;
      group.setAttribute("aria-pressed", String(grouped));
      draw();
    }, "mais-btn", true);
    star.setAttribute("aria-pressed", "false");
    group.setAttribute("aria-pressed", "false");
    const refresh = astralButton(tools, tr("Refresh local history", "刷新本机历史"), "refresh-cw", () => load(true), "mais-btn", true);
    const status = root.createDiv({ cls: "mais-modal-hint", attr: { "aria-live": "polite" } });
    const list = root.createDiv({ cls: "mais-library-list" });
    let records = sessionLibrary(view);
    const row = (entry) => {
      const wrap = list.createDiv({ cls: "mais-library-row" });
      const caption = [hasComposerDraft(view, entry.local) ? tr("Draft", "草稿") : "",
        getVendorMeta(entry.vendor).shortLabel || entry.vendor,
        entry.cwd ? path.basename(entry.cwd) || entry.cwd : "", entry.mtimeMs ? new Date(entry.mtimeMs).toLocaleDateString() : ""].filter(Boolean).join(" · ");
      const open = astralButton(wrap, entry.title, "", () => this.resume(entry), "mais-library-open");
      open.title = [entry.title, entry.cwd, caption].join("\n");
      open.createSpan({ text: caption, cls: "mais-library-meta" });
      const pin = astralButton(wrap, entry.favoriteKey ? tr("Remove favorite", "取消收藏") : tr("Add favorite", "收藏会话"),
        "star", async () => {
          const top = list.scrollTop;
          await toggleFavorite(view.plugin, entry);
          records = sessionLibrary(view);
          draw();
          list.scrollTop = top;
          const index = records.findIndex(r => r.key === entry.key);
          (list.querySelector('[data-index="' + index + '"]') || input).focus();
        }, "mais-btn mais-pin", true);
      pin.dataset.index = String(records.indexOf(entry));
      pin.setAttribute("aria-pressed", String(!!entry.favoriteKey));
    };
    const draw = () => {
      list.empty();
      const matches = searchSessions(records, input.value, favorites);
      status.setText(tr("Chats · {0}", "会话 · {0}", matches.length));
      if (!matches.length) list.createDiv({ cls: "mais-modal-hint", text: tr("No matching chats", "没有匹配的对话") });
      if (grouped) {
        for (const g of groupSessionsByProject(matches, view.getActiveWorkspacePath())) {
          list.createDiv({ cls: "mais-library-group", text: g.label, attr: { title: g.cwd } });
          g.items.forEach(row);
        }
      } else matches.forEach(row);
    };
    const load = async (force) => {
      refresh.disabled = true;
      const results = await Promise.allSettled(Object.keys(NATIVE_HISTORY).map(k => view.loadSessionList(k, force)));
      if (this.closed || view._closed) return;
      refresh.disabled = false;
      records = sessionLibrary(view);
      draw();
      if (results.some(r => r.status === "rejected")) new Notice(tr("Could not refresh local sessions. The previous list is still available.", "本地会话刷新失败，已保留原有列表。"));
    };
    input.oninput = () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(draw, 100);
    };
    input.onkeydown = ev => {
      if (ev.key === "Enter" && !ev.isComposing) {
        window.clearTimeout(this.timer);
        draw();
        list.querySelector("button.mais-library-open")?.click();
      }
    };
    draw();
    void load(false);
    input.focus();
  }
  async resume(item) {
    return SessionLibraryModal.resumeSession(this.view, item, this);
  }
  static async resumeSession(view, item, library = null) {
    const { plugin } = view;
    const settings = plugin.settings;
    const field = NATIVE_HISTORY[item.vendor];
    if (!item.local && (!item.meta?.filePath || !fs.existsSync(item.meta.filePath))) throw new Error(tr("Source unavailable", "来源不可用"));
    const useCli = !!(item.sid && field && !usesCli(item.vendor, settings.vendors[item.vendor]));
    const changeFolder = !!(item.cwd && (item.vendor === "claude"
      ? path.relative(view.getActiveWorkspacePath(), item.cwd) !== ""
      : normalizePathForCompare(item.cwd) !== normalizePathForCompare(view.getActiveWorkspacePath())));
    if (changeFolder || useCli) {
      const ok = await new Promise(resolve => {
        const prompt = new Modal(view.app);
        styleModal(prompt);
        prompt.contentEl.createEl("h3", { text: tr("Resume session", "继续会话") });
        prompt.contentEl.createDiv({ cls: "mais-modal-path", text: item.title });
        if (changeFolder) prompt.contentEl.createDiv({ cls: "mais-modal-path", text: tr("Workspace: {0}", "工作空间：{0}", item.cwd) });
        if (useCli) prompt.contentEl.createDiv({ cls: "mais-modal-hint", text: tr("Switch {0} to CLI mode", "将 {0} 切换为 CLI 模式", getVendorMeta(item.vendor).label) });
        const actions = prompt.contentEl.createDiv({ cls: "mais-modal-actions" });
        astralButton(actions, tr("Cancel", "取消"), "", () => prompt.close());
        astralButton(actions, tr("Resume session", "继续会话"), "", () => { resolve(true); prompt.close(); }, "mais-btn mais-btn-primary");
        prompt.onClose = () => resolve(false);
        prompt.open();
      });
      if (!ok || library?.closed || view._closed) return;
      if (changeFolder && (!fs.existsSync(item.cwd) || !fs.statSync(item.cwd).isDirectory())) throw new Error(tr("Source unavailable", "来源不可用"));
    }
    if (library?.closed || view._closed) return;
    let snapshot;
    if (item.vendor === "claude" && !item.local) {
      snapshot = readClaudeSessionSnapshot(item.meta.filePath, item.sid);
      if (!snapshot.messages.length) throw new Error(tr("Source unavailable", "来源不可用"));
    }
    if (!item.local && !view[field].some(m => m.id === item.sid)) view[field].push(item.meta);
    if (useCli) settings.vendors[item.vendor].mode = "cli";
    if (changeFolder) settings.activeWorkspace = item.cwd;
    settings.activeVendor = item.vendor;
    library?.close();
    await view.selectConversation(item.local ? "local:" + item.local.id : historyPrefix(item.vendor) + item.sid, snapshot);
  }
  onClose() { this.closed = true; window.clearTimeout(this.timer); this.contentEl.empty(); }
}

module.exports = { SessionLibraryModal };
