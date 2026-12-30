"use strict";

const { accessName, accessScope, changeWebAccess } = require("../../application/web-access.js");
const { resetWebAccess } = require("../../application/web-link.js");
const { savePreferences, saveViewState } = require("../../infrastructure/storage/settings.js");
const { normalizePathForCompare } = require("../../core/paths.js");
const path = require("path");
const { tr } = require("../../i18n/index.js");
const fs = require("fs");
const { PERMISSION_MODES, getVendorMeta } = require("../../core/models/vendors.js");
const { permissionForUi } = require("../../core/permissions.js");
const { pickFolderViaElectron } = require("../../infrastructure/folders.js");
const { WorkspacePickerModal } = require("../modal/workspace.js");
const { TextInputModal } = require("../modal/input.js");
const { Notice } = require("obsidian");

const menusWorkspaceMethods = {
  openWorkspaceMenu(anchorEl) {
    const vaultPath = this.getVaultBasePath();
    const activeWs = this.getActiveWorkspacePath();
    const activeNorm = normalizePathForCompare(activeWs);
    const conv = this.getCurrentConversation();

    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "left",
        minWidth: 220,
        maxWidth: 292,
        maxHeight: 340,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      const seen = new Set();

      const addWsItem = (dirPath, title, badge) => {
        const norm = normalizePathForCompare(dirPath);
        if (!dirPath || seen.has(norm)) return;
        seen.add(norm);
        this.createPopItem(list, {
          title,
          sub: dirPath,
          icon: "folder",
          badge,
          active: norm === activeNorm,
          onClick: async () => {
            this.closePopover();
            if ((this.plugin.settings.enhancedActions || this.plugin.settings.windowActions) && this.plugin.settings.activeWorkspace !== dirPath) resetWebAccess(this);
            await savePreferences(this.plugin, this.plugin.settings, { activeWorkspace: dirPath });
            await this.refreshStateAndRender();
          }
        });
      };

      addWsItem(vaultPath, path.basename(vaultPath) || tr("Obsidian vault", "Obsidian 仓库"), tr("Vault", "仓库"));

      if (
        this.plugin.settings.activeVendor === "codex" &&
        conv &&
        conv.sourceCwd &&
        fs.existsSync(conv.sourceCwd) &&
        normalizePathForCompare(conv.sourceCwd) !== activeNorm
      ) {
        addWsItem(conv.sourceCwd, path.basename(conv.sourceCwd) || conv.sourceCwd, tr("Current chat", "当前会话"));
      }

      for (const p of this.plugin.settings.savedWorkspaces || []) {
        if (fs.existsSync(p)) {
          addWsItem(p, path.basename(p) || p, "");
        }
      }

      const discovered = [];
      for (const s of this.codexSessions) {
        if (s.cwd && fs.existsSync(s.cwd)) {
          const norm = normalizePathForCompare(s.cwd);
          if (!seen.has(norm)) discovered.push(s.cwd);
        }
      }
      if (discovered.length > 0) {
        this.createPopElement(list, "div", "mais-pop-group", tr("Recent Codex folders", "Codex 最近目录"));
        for (const d of discovered.slice(0, 8)) {
          addWsItem(d, path.basename(d) || d, "");
        }
      }

      this.createPopElement(pop, "div", "mais-pop-divider");
      this.createPopItem(pop, {
        title: tr("Choose another folder…", "选择其他本地目录…"),
        icon: "folder-open",
        onClick: () => {
          this.closePopover();
          this.openPickWorkspaceModal();
        }
      });
    });
  },

  openPermissionMenu(anchorEl) {
    const current = this.plugin.settings.permissionMode || "read-only";
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "right",
        minWidth: 252,
        maxWidth: 288,
        popoverClass: "mais-access-panel",
        maxHeight: 346,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      const vendor = this.plugin.settings.activeVendor;
      for (const mode of PERMISSION_MODES) {
        const pm = permissionForUi(mode, vendor, this.plugin.settings.vendors[vendor] || {});
        this.createPopItem(list, {
          title: pm.label,
          sub: pm.desc,
          icon: pm.icon,
          danger: pm.value === "full-access",
          active: current === pm.value,
          onClick: async () => {
            this.closePopover();
            if ((this.plugin.settings.enhancedActions || this.plugin.settings.windowActions) && current !== pm.value) resetWebAccess(this);
            this.plugin.settings.permissionMode = pm.value;
            await saveViewState(this.plugin);
            this.updateControlsDisplay();
          }
        });
      }
      this.createPopElement(list,"div","mais-pop-divider");
      const active = this.plugin.settings.enhancedActions === true;
      this.createPopItem(list,{
        title:accessName(), icon:"globe", badge:active ? tr("On","已开启") : tr("Off","未开启"),
        sub:active ? tr("Turn off extra tools","关闭增强工具") : tr("Read documents, use controls and work with notes","读文档、操作控件与笔记"),
        onClick: async () => {
          this.closePopover();
          const owner = this.getCurrentConversation();
          const valid = () => !this._closed && owner === this.getCurrentConversation() &&
            active === this.plugin.settings.enhancedActions && !this.plugin._changingWebAccess;
          if (!valid()) return;
          if (!active && !await this.confirmAction({
            title:tr("Enable web and vault actions?","开启网页与笔记操作？"),
            target:tr("Until you turn it off","开启后持续有效"),detail:accessScope(),approve:tr("Enable","开启")
          },new AbortController().signal,valid)) return;
          if (valid()) await changeWebAccess(this.plugin,"enhancedActions",!active);
        }
      });
    });
  },

  async openPickWorkspaceModal() {
    const currentWs = this.getActiveWorkspacePath();
    const res = await pickFolderViaElectron(currentWs);
    if (res && res.supported) {
      if (res.path && fs.existsSync(res.path)) {
        await this.addAndActivateWorkspace(res.path);
      }
      return;
    }
    new WorkspacePickerModal(this.app, {
      defaultPath: currentWs,
      vaultPath: this.getVaultBasePath(),
      onSelect: async (dirPath) => {
        if (!dirPath) return;
        await this.addAndActivateWorkspace(dirPath);
      }
    }).open(this.wsBtnEl);
  },

  openCustomModelModal(vendorId) {
    const current = (this.plugin.settings.vendors[vendorId] && this.plugin.settings.vendors[vendorId].model) || "";
    new TextInputModal(this.app, {
      title: tr("Custom {0} model", "自定义 {0} 模型", getVendorMeta(vendorId).label),
      hint: tr("Enter a model ID to add it to this provider's list.", "输入模型 ID，保存后将加入当前厂家模型列表。"),
      placeholder: tr("e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7", "例如 gpt-6.2-astra / deepseek-reasoner / glm-4.7"),
      defaultValue: current,
      confirmText: tr("Use model", "使用此模型"),
      onSubmit: async (modelId) => {
        if (!modelId) {
          this.updateControlsDisplay();
          return;
        }
        const customList = this.plugin.settings.customModelsByVendor[vendorId] || [];
        if (!customList.includes(modelId)) {
          customList.push(modelId);
          this.plugin.settings.customModelsByVendor[vendorId] = customList;
        }
        this.plugin.settings.vendors[vendorId].model = modelId;
        await saveViewState(this.plugin);
        this.updateControlsDisplay();
      }
    }).open(this.modelPillBtnEl);
  },

  async addAndActivateWorkspace(dirPath) {
    const clean = path.resolve(dirPath);
    const norm = normalizePathForCompare(clean);
    const saved = this.plugin.settings.savedWorkspaces || [];
    if (
      norm !== normalizePathForCompare(this.getVaultBasePath()) &&
      !saved.some((p) => normalizePathForCompare(p) === norm)
    ) {
      saved.unshift(clean);
      this.plugin.settings.savedWorkspaces = saved.slice(0, 15);
    }
    if ((this.plugin.settings.enhancedActions || this.plugin.settings.windowActions) && this.plugin.settings.activeWorkspace !== clean) resetWebAccess(this);
    this.plugin.settings.activeWorkspace = clean;
    await saveViewState(this.plugin);
    await this.refreshStateAndRender();
    new Notice(tr("Switched workspace to {0}", "已切换工作空间：{0}", clean));
  }
};

module.exports = { menusWorkspaceMethods };
