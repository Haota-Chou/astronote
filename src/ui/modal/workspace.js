"use strict";

const { Notice, setIcon } = require("obsidian");
const { WindowModal } = require("./window.js");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { styleModal } = require("../shared/controls.js");
const { tr } = require("../../i18n/index.js");
const { listLocalDrives, pickFolderViaWindowsDialog } = require("../../infrastructure/folders.js");

class WorkspacePickerModal extends WindowModal {
  constructor(app, { defaultPath, vaultPath, onSelect }) {
    super(app);
    this.vaultPath = vaultPath || os.homedir();
    this.currentDir =
      defaultPath && fs.existsSync(defaultPath) && fs.statSync(defaultPath).isDirectory()
        ? path.resolve(defaultPath)
        : path.resolve(this.vaultPath);
    this.onSelect = onSelect;
    this.filterQuery = "";
    this.pathInputEl = null;
    this.upBtnEl = null;
    this.listEl = null;
    this.selectedPathEl = null;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this, "mais-folder-modal");
    contentEl.createEl("h3", { text: tr("Choose a workspace folder", "选择工作空间文件夹") });

    // Quick-jump bar + Native system dialog trigger
    const quickBar = contentEl.createDiv({ cls: "mais-folder-quick" });
    const addQuick = (label, dirPath, primary) => {
      if (!dirPath || !fs.existsSync(dirPath)) return;
      const btn = quickBar.createEl("button", {
        cls: `mais-folder-chip${primary ? " is-highlight" : ""}`,
        attr: { type: "button", title: dirPath },
        text: label
      });
      btn.addEventListener("click", () => this.navigateTo(dirPath));
    };

    addQuick(tr("Current vault", "当前仓库"), this.vaultPath, false);
    addQuick(tr("Desktop", "桌面"), path.join(os.homedir(), "Desktop"), false);
    addQuick(tr("Documents", "文档"), path.join(os.homedir(), "Documents"), false);
    addQuick(tr("Home", "主目录"), os.homedir(), false);
    for (const d of listLocalDrives()) {
      addQuick(d.replace(/\\$/, ""), d, false);
    }

    if (process.platform === "win32") {
      const sysBtn = quickBar.createEl("button", {
        cls: "mais-folder-chip is-highlight",
        attr: { type: "button", title: tr("Open the Windows folder picker", "打开 Windows 原生文件夹选择对话框") }
      });
      const sysIcon = sysBtn.createSpan({ cls: "mais-folder-chip-icon" });
      setIcon(sysIcon, "folder-open");
      sysBtn.createSpan({ text: tr("System picker", "系统选择框") });
      sysBtn.addEventListener("click", async () => {
        const chosen = await pickFolderViaWindowsDialog(this.currentDir);
        if (chosen && fs.existsSync(chosen)) {
          this.close();
          if (this.onSelect) this.onSelect(chosen);
        }
      });
    }

    // Path navigation bar
    const navRow = contentEl.createDiv({ cls: "mais-folder-nav" });
    this.upBtnEl = navRow.createEl("button", {
      cls: "mais-btn mais-folder-up-btn",
      attr: { type: "button", title: tr("Go to parent folder", "返回上一级目录"), "aria-label": tr("Up", "返回上一级") }
    });
    setIcon(this.upBtnEl, "arrow-up");
    this.upBtnEl.addEventListener("click", () => {
      const parent = path.dirname(this.currentDir);
      if (parent && parent !== this.currentDir) {
        this.navigateTo(parent);
      }
    });

    this.pathInputEl = navRow.createEl("input", {
      cls: "mais-modal-input mais-folder-path-input",
      attr: { type: "text", placeholder: tr("Path…", "路径…") }
    });
    this.pathInputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.navigateFromInput();
      }
    });

    const goBtn = navRow.createEl("button", {
      cls: "mais-btn",
      attr: { type: "button" },
      text: tr("Go", "进入")
    });
    goBtn.addEventListener("click", () => this.navigateFromInput());

    // Subfolder filter
    const filterInput = contentEl.createEl("input", {
      cls: "mais-modal-input mais-folder-filter-input",
      attr: { type: "text", placeholder: tr("Filter subfolders…", "筛选当前目录下的子文件夹…") }
    });
    filterInput.addEventListener("input", () => {
      this.filterQuery = (filterInput.value || "").trim().toLowerCase();
      this.renderFolders();
    });

    this.listEl = contentEl.createDiv({ cls: "mais-folder-list" });

    // Footer actions
    const footer = contentEl.createDiv({ cls: "mais-folder-footer" });
    this.selectedPathEl = footer.createDiv({ cls: "mais-folder-selected" });

    const actions = footer.createDiv({ cls: "mais-modal-actions" });
    const cancelBtn = actions.createEl("button", {
      cls: "mais-btn",
      attr: { type: "button" },
      text: tr("Cancel", "取消")
    });
    cancelBtn.addEventListener("click", () => this.close());
    const chooseBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      attr: { type: "button" },
      text: tr("Select folder", "选择此文件夹")
    });
    chooseBtn.addEventListener("click", () => {
      if (fs.existsSync(this.currentDir) && fs.statSync(this.currentDir).isDirectory()) {
        this.close();
        if (this.onSelect) this.onSelect(this.currentDir);
      }
    });

    this.renderFolders();
  }

  navigateFromInput() {
    const raw = (this.pathInputEl && this.pathInputEl.value ? this.pathInputEl.value : "").trim();
    if (!raw) return;
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) {
      this.navigateTo(raw);
    } else {
      new Notice(tr("Folder not found: {0}", "目录不存在：{0}", raw));
    }
  }

  navigateTo(dirPath) {
    try {
      const resolved = path.resolve(dirPath);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        this.currentDir = resolved;
        this.renderFolders();
      }
    } catch (_) { /* Keep the current directory if the target disappeared. */ }
  }

  renderFolders() {
    if (this.pathInputEl) this.pathInputEl.value = this.currentDir;
    if (this.selectedPathEl) this.selectedPathEl.setText(tr("Selected: {0}", "当前选定：{0}", this.currentDir));
    if (this.upBtnEl) {
      this.upBtnEl.disabled = path.dirname(this.currentDir) === this.currentDir;
    }
    if (!this.listEl) return;
    this.listEl.empty();

    let subDirs = [];
    try {
      subDirs = fs
        .readdirSync(this.currentDir, { withFileTypes: true })
        .filter((ent) => ent.isDirectory() && (!this.filterQuery || ent.name.toLowerCase().includes(this.filterQuery)))
        .sort((a, b) => a.name.localeCompare(b.name, tr("en-US", "zh-CN")));
    } catch (err) {
      this.listEl.createDiv({
        cls: "mais-pop-empty",
        text: tr("Cannot read folder: {0}", "无法读取该目录：{0}", err && err.message ? err.message : tr("Permission denied", "权限不足"))
      });
      return;
    }

    if (subDirs.length === 0) {
      this.listEl.createDiv({
        cls: "mais-pop-empty",
        text: this.filterQuery ? tr("No matching subfolders", "没有匹配的子文件夹") : tr("No subfolders. Click “Select folder” to use this folder.", "当前目录下没有子文件夹（可直接点击右下角“选择此文件夹”）")
      });
      return;
    }

    for (const ent of subDirs.slice(0, 200)) {
      const fullPath = path.join(this.currentDir, ent.name);
      const itemBtn = this.listEl.createEl("button", {
        cls: "mais-folder-item",
        attr: { type: "button", title: fullPath }
      });
      const fIcon = itemBtn.createSpan({ cls: "mais-pop-item-icon" });
      setIcon(fIcon, "folder");
      itemBtn.createSpan({ cls: "mais-folder-item-name", text: ent.name });
      const chev = itemBtn.createSpan({ cls: "mais-chevron" });
      setIcon(chev, "chevron-right");
      itemBtn.addEventListener("click", () => this.navigateTo(fullPath));
    }
  }
}

module.exports = { WorkspacePickerModal };
