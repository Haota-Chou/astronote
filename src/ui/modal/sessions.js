"use strict";

const { hasComposerDraft } = require("../../application/sessions/drafts.js");
const { Modal, Notice, setIcon } = require("obsidian");
const { WindowModal } = require("./window.js");
const { markChoice, navigateChoices, rememberChoice } = require("../menus/navigation.js");
const { astralButton, styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");
const { matchingMessages } = require("../../core/sessions/find.js");
const { NATIVE_HISTORY, historyIsFresh, historyPrefix, nativeSnapshot, searchSessions, sessionLibrary, toggleFavorite } = require("../../application/sessions/library.js");
const { getVendorMeta } = require("../../core/models/vendors.js");
const path = require("path");
const { groupSessionsByProject } = require("../../core/sessions/identity.js");
const fs = require("fs");
const { usesCli } = require("../../core/permissions.js");
const { normalizePathForCompare } = require("../../core/paths.js");

class SessionLibraryModal extends WindowModal {
  constructor(view, filters = {}) {
    super(view.app);
    this.filters = filters;
    this.view = view;
  }
  onOpen() {
    const root = this.contentEl, view = this.view;
    styleModal(this, "mais-review");
    this.modalEl.addClass("mais-library-panel");
    root.createEl("h3", { text: tr("Session library", "会话库") });
    const tools = root.createDiv({ cls: "mais-library-tools" });
    const label = tr("Search projects, titles and saved messages", "搜索项目、标题和已保存的消息");
    const filter = tools.createDiv({ cls: "mais-library-search" });
    setIcon(filter.createSpan({ cls: "mais-pop-search-icon", attr: { "aria-hidden": "true" } }), "search");
    const input = filter.createEl("input", { cls: "mais-modal-input", attr: {
      type: "search", placeholder: tr("Search chats", "搜索会话和消息"), "aria-label": label, title: label
    } });
    input.value = this.filters.query || "";
    let { favorites = false, grouped = false } = this.filters;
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
    star.setAttribute("aria-pressed", String(favorites));
    group.setAttribute("aria-pressed", String(grouped));
    const refresh = astralButton(tools, tr("Refresh local history", "刷新本机历史"), "refresh-cw", () => load(true), "mais-btn", true);
    const status = root.createDiv({ cls: "mais-modal-hint", attr: { "aria-live": "polite" } });
    const list = root.createDiv({ cls: "mais-library-list" });
    let records = sessionLibrary(view);
    const choices = [], pins = new Map();
    const current = view.getCurrentConversation();
    const previous = this.filters.selected;
    let preferred;
    const row = (entry) => {
      const wrap = list.createDiv({ cls: "mais-library-row" });
      const caption = [hasComposerDraft(view, entry.local) ? tr("Draft", "草稿") : "",
        getVendorMeta(entry.vendor).shortLabel || entry.vendor,
        entry.cwd ? path.basename(entry.cwd) || entry.cwd : "", entry.mtimeMs ? new Date(entry.mtimeMs).toLocaleDateString() : ""].filter(Boolean).join(" · ");
      const open = astralButton(wrap, entry.title, "", () => this.resume(entry), "mais-library-open");
      open.title = [entry.title, entry.cwd, caption].join("\n");
      open.createSpan({ text: caption, cls: "mais-library-meta" });
      if (entry.hit) {
        const excerpts = [entry.hit, entry.hit.other].filter(Boolean);
        for (const { before, text, after } of excerpts) {
          const excerpt = open.createSpan({ cls: "mais-library-excerpt" });
          excerpt.append(before);
          excerpt.createEl("mark", { text });
          excerpt.append(after);
        }
        open.setAttribute("aria-description", excerpts.map(e => e.before + e.text + e.after).join("\n"));
      }
      if (entry.key === previous) preferred = open;
      choices.push(open);
      markChoice(open, entry.key);
      if (entry.local === current) open.setAttribute("aria-current", "true");
      const pin = astralButton(wrap, entry.favoriteKey ? tr("Remove favorite", "取消收藏") : tr("Add favorite", "收藏会话"),
        "star", async () => {
          const top = list.scrollTop;
          await toggleFavorite(view.plugin, entry);
          if (this.closed || view._closed) return;
          records = sessionLibrary(view);
          draw();
          list.scrollTop = top;
          if (list.ownerDocument.activeElement === list.ownerDocument.body) {
            (pins.get(entry.key) || input).focus();
          }
        }, "mais-btn mais-pin", true);
      pins.set(entry.key, pin);
      markChoice(pin, "star:" + entry.key);
      pin.setAttribute("aria-pressed", String(!!entry.favoriteKey));
    };
    const draw = () => {
      window.clearTimeout(this.timer);
      this.timer = null;
      const restoreFocus = rememberChoice(list, input);
      choices.length = 0;
      preferred = null;
      pins.clear();
      list.empty();
      this.filters = { query: input.value, favorites, grouped };
      const matches = searchSessions(records, input.value, favorites);
      list.classList.toggle("is-long", matches.length >= 80 && !input.value.trim());
      status.setText(tr("Chats · {0}", "会话 · {0}", matches.length));
      if (!matches.length) list.createDiv({ cls: "mais-modal-hint", text: tr("No matching chats", "没有匹配的对话") });
      if (grouped) {
        for (const g of groupSessionsByProject(matches, view.getActiveWorkspacePath())) {
          list.createDiv({ cls: "mais-library-group", text: g.label, attr: { title: g.cwd } });
          g.items.forEach(row);
        }
      } else matches.forEach(row);
      if (input.value.trim()) choices[0]?.classList.add("is-suggested");
      restoreFocus();
    };
    const load = async (force) => {
      const vendors = Object.keys(NATIVE_HISTORY);
      const now = Date.now();
      if (!force && vendors.every(k => historyIsFresh(view, k, now))) return;
      refresh.disabled = true;
      const results = await Promise.allSettled(vendors.map(k => view.loadSessionList(k, force)));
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
      if (ev.isComposing || ev.keyCode === 229) {
        ev.stopPropagation();
        return;
      }
      if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
      if (!["Enter", "ArrowDown", "ArrowUp"].includes(ev.key)) return;
      if (this.timer != null) draw();
      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) choices[0]?.click();
      } else navigateChoices(ev, choices, input);
    };
    list.addEventListener("keydown", ev => {
      if (ev.repeat && (ev.key === "Enter" || ev.key === " ")) ev.preventDefault();
      if (ev.target.classList?.contains("mais-library-open")) navigateChoices(ev, choices, input);
    });
    draw();
    void load(false);
    input.focus();
    if (preferred && preferred !== choices[0]) {
      // Restore the chosen row after layout unless the user has taken over.
      const query = input.value;
      const doc = input.ownerDocument;
      doc.defaultView.requestAnimationFrame(() => {
        if (this.closed || view._closed || !preferred?.isConnected ||
            input.value !== query || doc.activeElement !== input) return;
        preferred.focus({ preventScroll: true });
        preferred.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
    }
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
    if (!item.local && (item.vendor === "codex" || item.vendor === "claude")) {
      const seq = view._refreshSeq = (view._refreshSeq || 0) + 1;
      const { activeVendor, activeWorkspace } = settings;
      const current = () => !library?.closed && !view._closed && view._refreshSeq === seq &&
        settings === plugin.settings && settings.activeVendor === activeVendor && settings.activeWorkspace === activeWorkspace;
      snapshot = await nativeSnapshot(view, item.vendor, item.meta.filePath, item.sid, current);
      if (!current()) return;
      if (!snapshot || item.vendor === "claude" && !snapshot.messages.length) {
        throw new Error(tr("Source unavailable", "来源不可用"));
      }
    }
    if (!item.local && !view[field].some(m => m.id === item.sid)) view[field].push(item.meta);
    const contextChanged = useCli || changeFolder || settings.activeVendor !== item.vendor;
    if (useCli) settings.vendors[item.vendor].mode = "cli";
    if (changeFolder) settings.activeWorkspace = item.cwd;
    settings.activeVendor = item.vendor;
    const filters = library?.filters;
    const find = item.hit && filters ? {
      ...item.hit, conversation: item.local, matches: matchingMessages(item.local.messages, item.hit.words),
      back: reopenLibrary(view, { ...filters, selected: item.key })
    } : null;
    library?.close();
    const target = item.local ? "local:" + item.local.id : historyPrefix(item.vendor) + item.sid;
    await view.selectConversation(target, snapshot, find, contextChanged);
  }
  onClose() { this.closed = true; window.clearTimeout(this.timer); super.onClose(); }
}

// Retain just the search filters, not an entire closed dialog and its rows.
function reopenLibrary(view, filters) {
  return () => {
    if (!view._closed) new SessionLibraryModal(view, filters).open(view.libraryBtnEl);
  };
}

module.exports = { SessionLibraryModal };
