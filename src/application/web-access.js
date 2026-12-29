"use strict";

const { saveViewState } = require("../infrastructure/storage/settings.js");
const { VIEW_TYPE_MULTI_AI } = require("../constants.js");
const { resetWebAccess } = require("./web-link.js");
const { tr } = require("../i18n/index.js");

function accessName() { return tr("Web and vault actions","网页与笔记操作"); }
function accessScope() {
  return tr("Enables automatic browsing too. Bing receives searches. Your model can read documents, see the web tab and operate controls. Vault actions follow file permissions. Submissions, sharing, trash and commands require confirmation. CLI permissions are separate.",
    "同时开启自动浏览。搜索词发给必应，当前模型可读取文档、查看网页画面和操作控件。库内操作遵循文件权限。提交、外发、移到回收站和执行命令前会确认。CLI 权限独立。");
}

async function changeWebAccess(plugin,key,value,sync) {
  if (plugin._changingWebAccess) return false;
  plugin._changingWebAccess = true;
  const views = () => plugin.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI).map(leaf => leaf.view);
  const {settings} = plugin, previous = settings.autoBrowseWeb === true;
  const wasWindow = settings.windowActions === true, wasEnhanced = settings.enhancedActions === true;
  try {
    sync?.(true);
    for (const view of views()) {
      resetWebAccess(view);
      // A separate grant must not silently resume a paused chat.
      if (!wasWindow && (key === "autoBrowseWeb" || !previous)) view._webPaused = null;
    }
    settings[key] = value === true;
    if (key === "enhancedActions" && value) settings.autoBrowseWeb = true;
    if (!settings.autoBrowseWeb) settings.enhancedActions = false;
    if (await saveViewState(plugin)) return true;
    // A failed readback might follow a successful write. Revoke the new
    // capability in both places and preserve an unrelated prior grant.
    settings.windowActions = key !== "windowActions" && wasWindow;
    settings.enhancedActions = key === "windowActions" && previous && wasEnhanced;
    settings.autoBrowseWeb = key !== "autoBrowseWeb" && previous;
    await saveViewState(plugin);
    return false;
  } finally {
    try { sync?.(false); } finally { plugin._changingWebAccess = false; }
    for (const view of views()) view.renderContextRow?.();
  }
}

module.exports = { accessName, accessScope, changeWebAccess };
