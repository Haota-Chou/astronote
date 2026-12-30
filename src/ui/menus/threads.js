"use strict";

const { markChoice, rememberChoice } = require("./navigation.js");
const { SessionLibraryModal } = require("../modal/sessions.js");
const { hasComposerDraft, switchComposer } = require("../../application/sessions/drafts.js");
const { savePreferences, saveViewState } = require("../../infrastructure/storage/settings.js");
const { VENDORS, getVendorMeta } = require("../../core/models/vendors.js");
const { createVendorLogoEl } = require("../shared/logos.js");
const { conversationTitle, tr } = require("../../i18n/index.js");
const { Notice, setIcon } = require("obsidian");
const { NATIVE_HISTORY, historyPrefix } = require("../../application/sessions/library.js");
const { normalizePathForCompare, stripWindowsExtendedPrefix } = require("../../core/paths.js");
const fs = require("fs");
const path = require("path");
const { groupSessionsByProject } = require("../../core/sessions/identity.js");

const menusThreadsMethods = {
  openVendorMenu(anchorEl) {
    const activeId = this.plugin.settings.activeVendor;
    this.openPopover(
      anchorEl,
      {
        placement: "bottom",
        align: "left",
        minWidth: 210,
        maxWidth: 274,
        maxHeight: 390,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      for (const v of VENDORS) {
        const cfg = this.plugin.settings.vendors[v.id] || {};
        const modeLabel = v.modeType === "hybrid" ? (cfg.mode === "cli" ? "CLI" : "API") : v.badge;
        this.createPopItem(list, {
          title: v.label,
          customIconEl: createVendorLogoEl(v.id, 16),
          badge: modeLabel,
          active: v.id === activeId,
          onClick: async () => {
            this.closePopover();
            const changed = this.plugin.settings.activeVendor !== v.id;
            this.plugin.settings.activeVendor = v.id;
            switchComposer(this);
            if (changed || this.plugin._saveUnverified) await saveViewState(this.plugin);
            await this.refreshStateAndRender();
          }
        });
      }
    });
  },

  openThreadMenu(anchorEl) {
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.headerEl || anchorEl,
        placement: "bottom",
        align: "left",
        gap: 6,
        matchAnchorWidth: true,
        maxMatchWidth: 320,
        maxHeight: 370,
        boundsEl: this.rootEl || this.contentEl,
        popoverClass: "mais-thread-popover"
      },
      (pop) => {
      const initVendorId = this.plugin.settings.activeVendor;
      const vendorLabel = (getVendorMeta(initVendorId) && getVendorMeta(initVendorId).shortLabel) || initVendorId;

      const searchWrap = this.createPopElement(pop, "div", "mais-pop-search-wrap");
      setIcon(this.createPopElement(searchWrap, "span", "mais-pop-search-icon"), "search");
      const searchInput = this.createPopElement(searchWrap, "input", "mais-pop-search");
      searchInput.type = "text";
      searchInput.placeholder = tr("Search {0} chats…", "搜索 {0} 对话…", vendorLabel);

      searchInput.setAttribute("aria-label", searchInput.placeholder);
      const toolbar = this.createPopElement(pop, "div", "mais-pop-toolbar");
      const toolLeft = this.createPopElement(toolbar, "div", "mais-pop-toolbar-left");
      const newBtn = this.createPopElement(toolLeft, "button", "mais-pop-tool-btn");
      newBtn.type = "button";
      newBtn.title = tr("New chat", "新对话");
      newBtn.setAttribute("aria-label", newBtn.title);
      const newIcon = this.createPopElement(newBtn, "span");
      setIcon(newIcon, "plus");
      this.createPopElement(newBtn, "span", "mais-new-chat-text", newBtn.title);
      newBtn.addEventListener("click", async () => {
        this.closePopover();
        await this.createNewConversation();
      });

      const refreshBtn = this.createPopElement(toolLeft, "button", "mais-pop-tool-btn mais-pop-icon-only");
      refreshBtn.type = "button";
      refreshBtn.title = tr("Refresh local history", "刷新本机历史");
      refreshBtn.setAttribute("aria-label", tr("Refresh", "刷新"));
      const refIcon = this.createPopElement(refreshBtn, "span");
      setIcon(refIcon, "refresh-cw");

      const sortSeg = this.createPopElement(toolbar, "div", "mais-sort-seg");
      const sortTimeBtn = this.createPopElement(sortSeg, "button", "mais-sort-btn", tr("Time", "时间"));
      sortTimeBtn.type = "button";
      const sortProjectBtn = this.createPopElement(sortSeg, "button", "mais-sort-btn", tr("Project", "项目"));
      sortProjectBtn.type = "button";

      const syncSortUi = () => {
        const mode = this.plugin.settings.threadSortMode === "project" ? "project" : "time";
        sortTimeBtn.classList.toggle("is-active", mode === "time");
        sortProjectBtn.classList.toggle("is-active", mode === "project");
        sortTimeBtn.setAttribute("aria-pressed", String(mode === "time"));
        sortProjectBtn.setAttribute("aria-pressed", String(mode === "project"));
      };
      syncSortUi();

      let filterBtn = null;
      if (NATIVE_HISTORY[initVendorId]) {
        const subBar = this.createPopElement(pop, "div", "mais-pop-subbar");
        filterBtn = this.createPopElement(
          subBar,
          "button",
          `mais-pop-tool-btn${this.plugin.settings.codexOnlyCurrentWorkspace ? " is-active" : ""}`
        );
        filterBtn.type = "button";
        const flIcon = this.createPopElement(filterBtn, "span");
        setIcon(flIcon, "folder-check");
        this.createPopElement(filterBtn, "span", "", tr("Current workspace only", "仅当前工作空间"));
      }

      const list = this.createPopElement(pop, "div", "mais-pop-list");

      const removal = c => ({
        chat: "local:" + c.id,
        warning: this.isConvBusy(c.id) || this.getQueueForConv(c.id).length || hasComposerDraft(this, c)
          ? tr("Stops any running task and discards drafts and queued messages.", "将停止未完成的任务，并丢弃草稿和排队消息。") : "",
        onDelete: async () => {
          if (this._closed || initVendorId !== this.plugin.settings.activeVendor ||
              this.plugin.settings.conversationsByVendor[initVendorId]?.find(entry => entry.id === c.id) !== c) return;
          await this.deleteConversationById(c.id);
          if (list.isConnected && this.activePopoverEl?.contains(list)) renderList();
        }
      });

      const libraryResult = Symbol("library");
      const renderList = () => {
        const restoreFocus = rememberChoice(list, searchInput);
        list.replaceChildren();
        const q = (searchInput.value || "").trim().toLowerCase();
        const vendorId = this.plugin.settings.activeVendor;
        const sortMode = this.plugin.settings.threadSortMode === "project" ? "project" : "time";
        const localConvs = this.plugin.settings.conversationsByVendor[vendorId] || [];
        const current = this.getCurrentConversation();
        const activeWsPath = this.getActiveWorkspacePath();
        const wsNorm = normalizePathForCompare(activeWsPath);

        if (
          !q && (vendorId === "codex" || vendorId === "kimi" || vendorId === "claude") &&
          current &&
          current.sourceCwd &&
          fs.existsSync(current.sourceCwd) &&
          normalizePathForCompare(current.sourceCwd) !== wsNorm
        ) {
          this.createPopItem(list, {
            title: tr("Switch to this folder · {0}", "切到当前目录 · {0}", path.basename(current.sourceCwd) || current.sourceCwd),
            sub: current.sourceCwd,
            icon: "folder-sync",
            onClick: async () => {
              this.closePopover();
              await this.addAndActivateWorkspace(current.sourceCwd);
            }
          });
          this.createPopElement(list, "div", "mais-pop-divider");
        }

        const rawPool = this[NATIVE_HISTORY[vendorId]] || [];
        const prefix = historyPrefix(vendorId);
        const onlyCurrent = Boolean(this.plugin.settings.codexOnlyCurrentWorkspace);
        const seenSid = new Set(localConvs.map((c) => (c && c.sessionId ? String(c.sessionId) : "")).filter(Boolean));

        if (sortMode === "project") {
          const combined = [];

          for (const c of localConvs) {
            const cwd = c.sourceCwd || "";
            if (onlyCurrent && cwd && normalizePathForCompare(cwd) !== wsNorm) continue;
            if (q && !conversationTitle(c).toLowerCase().includes(q) && !cwd.toLowerCase().includes(q)) continue;
            combined.push({
              kind: "local",
              id: c.id,
              title: conversationTitle(c),
              cwd,
              mtimeMs: Number(c.updatedAt || (c.id.match(/(\d{13})$/) ? c.id.match(/(\d{13})$/)[1] : 0)),
              subRight: tr("Messages: {0}", "{0} 条消息", (c.messages || []).length),
              active: Boolean(current && c.id === current.id),
              localConv: c
            });
          }

          for (const s of rawPool || []) {
            if (seenSid.has(s.id)) continue;
            if (onlyCurrent && s.cwd && normalizePathForCompare(s.cwd) !== wsNorm) continue;
            if (
              q &&
              !(s.title || "").toLowerCase().includes(q) &&
              !(s.cwd || "").toLowerCase().includes(q) &&
              !(s.dateLabel || "").toLowerCase().includes(q)
            ) {
              continue;
            }
            combined.push({
              kind: "hist",
              id: s.id,
              title: s.title,
              cwd: s.cwd || "",
              mtimeMs: Number(s.mtimeMs || 0),
              subRight: s.dateLabel,
              active: Boolean(current && current.sessionId === s.id)
            });
          }

          const groups = groupSessionsByProject(combined, activeWsPath);
          for (const g of groups) {
            const headEl = this.createPopElement(list, "div", "mais-pop-project-group");
            const headLeft = this.createPopElement(headEl, "span", "mais-pop-project-name");
            const hIcon = this.createPopElement(headLeft, "span", "mais-pop-project-icon");
            setIcon(hIcon, g.isGlobal ? "globe" : "folder");
            this.createPopElement(headLeft, "span", "", g.label);
            if (g.isCurrentWorkspace) {
              this.createPopElement(headEl, "span", "mais-pop-badge is-ws", tr("Current · {0}", "当前 · {0}", g.items.length));
            } else {
              this.createPopElement(headEl, "span", "mais-pop-project-count", String(g.items.length));
            }

            for (const item of g.items) {
              if (item.kind === "local") {
                const isRunning = this.isConvBusy(item.id);
                const qLen = this.getQueueForConv(item.id).length;
                const badgeText = isRunning
                  ? qLen > 0
                    ? tr("Running · Queued: {0}", "运行中 · 队列 {0}", qLen)
                    : tr("Running", "运行中")
                  : qLen > 0
                  ? tr("Queued: {0}", "队列 {0}", qLen)
                  : "";
                this.createPopItem(list, {
                  title: item.title,
                  sub: hasComposerDraft(this, item.localConv) ? [tr("Draft", "草稿"), item.subRight].filter(Boolean).join(" · ") : item.subRight,
                  badge: badgeText,
                  active: item.active,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`local:${item.id}`);
                  },
                  ...removal(item.localConv)
                });
              } else {
                this.createPopItem(list, {
                  title: item.title,
                  sub: item.subRight,
                  chat: prefix + item.id,
                  active: item.active,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`${prefix}${item.id}`);
                  }
                });
              }
            }
          }
        } else {
          const filteredLocal = localConvs.filter((c) => {
            if (onlyCurrent && c.sourceCwd && normalizePathForCompare(c.sourceCwd) !== wsNorm) return false;
            if (!q) return true;
            return conversationTitle(c).toLowerCase().includes(q) || (c.sourceCwd || "").toLowerCase().includes(q);
          });
          if (filteredLocal.length > 0) {
            this.createPopElement(list, "div", "mais-pop-group", tr("In this sidebar", "当前侧栏"));
            for (const c of filteredLocal) {
              const cwdHint = c.sourceCwd
                ? path.basename(stripWindowsExtendedPrefix(c.sourceCwd)) || stripWindowsExtendedPrefix(c.sourceCwd)
                : "";
              const subText = cwdHint ? tr("{0} · Messages: {1}", "{0} · {1} 条消息", cwdHint, (c.messages || []).length) : tr("Messages: {0}", "{0} 条消息", (c.messages || []).length);
              const isRunning = this.isConvBusy(c.id);
              const qLen = this.getQueueForConv(c.id).length;
              const badgeText = isRunning
                ? qLen > 0
                  ? tr("Running · Queued: {0}", "运行中 · 队列 {0}", qLen)
                  : tr("Running", "运行中")
                : qLen > 0
                ? tr("Queued: {0}", "队列 {0}", qLen)
                : "";
              this.createPopItem(list, {
                title: conversationTitle(c),
                sub: hasComposerDraft(this, c) ? [tr("Draft", "草稿"), subText].join(" · ") : subText,
                badge: badgeText,
                active: current && c.id === current.id,
                onClick: async () => {
                  this.closePopover();
                  await this.openThread(`local:${c.id}`);
                },
                ...removal(c)
              });
            }
          }

          if (rawPool && rawPool.length > 0) {
            const groupTitle =
              vendorId === "codex"
                ? tr("Local Codex history", "本机 Codex 历史")
                : vendorId === "antigravity"
                ? tr("Local Gemini history", "本机 Gemini 历史")
                : vendorId === "claude"
                ? tr("Local Claude Code history", "本机 Claude Code 历史")
                : tr("Local Kimi history", "本机 Kimi 历史");

            const sessions = rawPool
              .filter((s) => {
                if (seenSid.has(s.id)) return false;
                if (onlyCurrent && s.cwd && normalizePathForCompare(s.cwd) !== wsNorm) return false;
                if (!q) return true;
                return (
                  (s.title || "").toLowerCase().includes(q) ||
                  (s.cwd || "").toLowerCase().includes(q) ||
                  (s.dateLabel || "").toLowerCase().includes(q)
                );
              })
              .sort((a, b) => Number(b.mtimeMs || 0) - Number(a.mtimeMs || 0));

            if (sessions.length > 0) {
              this.createPopElement(list, "div", "mais-pop-group", `${groupTitle} (${sessions.length})`);
              for (const s of sessions) {
                const isHere = Boolean(s.cwd && normalizePathForCompare(s.cwd) === wsNorm);
                const cwdName = s.cwd ? path.basename(s.cwd) || s.cwd : "";
                this.createPopItem(list, {
                  title: s.title,
                  chat: prefix + s.id,
                  sub: `${s.dateLabel}${cwdName ? ` · ${cwdName}` : ""}`,
                  badge: isHere ? tr("Current folder", "当前目录") : "",
                  active: current && current.sessionId === s.id,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`${prefix}${s.id}`);
                  }
                });
              }
            }
          }
        }

        if (q) list.querySelector(".mais-pop-item.is-chat")?.classList.add("is-suggested");
        if (list.childElementCount === 0) {
          this.createPopElement(list, "div", "mais-pop-empty", tr("No matching chats", "没有匹配的对话"));
          if (q) {
            // The quick filter stays cheap. Open the wider search only when
            // selected explicitly, never on Enter in the empty search box.
            const query = searchInput.value.trim();
            const more = this.createPopItem(list, {
              title: tr("Search saved messages in the library", "在会话库中搜索正文"),
              icon: "library",
              onClick: () => {
                if (this._closed || !this.activePopoverEl?.contains(more) || !anchorEl.isConnected ||
                    query !== searchInput.value.trim() || initVendorId !== this.plugin.settings.activeVendor) return;
                this.closePopover({ immediate: true });
                new SessionLibraryModal(this, { query }).open(anchorEl);
              }
            });
            more.classList.add("mais-search-library");
            markChoice(more, libraryResult);
          }
        }
        restoreFocus();
      };

      searchInput.addEventListener("input", renderList);
      const chooseSort = async threadSortMode => {
        const saved = savePreferences(this.plugin, this.plugin.settings, { threadSortMode });
        syncSortUi();
        await saved;
        renderList();
      };
      sortTimeBtn.addEventListener("click", () => chooseSort("time"));
      sortProjectBtn.addEventListener("click", () => chooseSort("project"));
      const reloadSessions = async (force) => {
        refreshBtn.disabled = true;
        try {
          if (force && initVendorId === "codex") this.reloadCodexProfile();
          await this.loadSessionList(initVendorId, force);
          if (this._closed || !searchInput.isConnected || initVendorId !== this.plugin.settings.activeVendor) return;
          this.updateControlsDisplay();
          renderList();
        } catch (_) {
          new Notice(tr("Could not refresh local sessions. The previous list is still available.", "本地会话刷新失败，已保留原有列表。"));
        } finally {
          refreshBtn.disabled = false;
        }
      };
      refreshBtn.addEventListener("click", () => void reloadSessions(true));
      if (filterBtn) {
        filterBtn.addEventListener("click", async () => {
          this.plugin.settings.codexOnlyCurrentWorkspace = !this.plugin.settings.codexOnlyCurrentWorkspace;
          filterBtn.classList.toggle("is-active", this.plugin.settings.codexOnlyCurrentWorkspace);
          await saveViewState(this.plugin);
          renderList();
        });
      }

      renderList();
      void reloadSessions(false);
      window.setTimeout(() => {
        const outerPop = pop._outerPopover || pop;
        if (searchInput.isConnected && outerPop.isConnected && !outerPop.classList.contains("is-closing")) {
          searchInput.focus({ preventScroll: true });
        }
      }, 20);
    });
  }
};

module.exports = { menusThreadsMethods };
