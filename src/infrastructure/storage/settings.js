"use strict";

const { mergeSettings: merge } = require("../../core/settings.js");
const { deduplicateLocalConversations: deduplicate } = require("../../core/sessions/identity.js");
const { setLanguage, tr } = require("../../i18n/index.js");
const { Notice } = require("obsidian");
const fs = require("fs");

const mergeSettings = saved => merge(saved, fs.existsSync);
const deduplicateLocalConversations = list => deduplicate(list, fs.existsSync);

async function loadSettings(plugin) {
  plugin.settings = mergeSettings(await plugin.loadData());
  setLanguage(plugin.settings.language);
}

function saveSettings(plugin) {
  // Serialize writes and coalesce bursts without dropping changes made mid-save.
  if (!plugin._pendingSave) {
    const previous = plugin._saveTail || Promise.resolve();
    plugin._pendingSave = previous.then(async () => {
      plugin._pendingSave = null;
      await plugin.saveData(plugin.settings);
    });
    plugin._saveTail = plugin._pendingSave.catch(() => {});
  }
  return plugin._pendingSave;
}

function reportSaveFailure(beforeSend) {
  const message = beforeSend
    ? tr("Could not save. Nothing sent. Your draft is in the paused queue.", "保存失败，消息未发送。草稿已留在暂停的队列中。")
    : tr("Could not save this conversation. Copy it before closing. No request was repeated.", "会话保存失败，请在关闭前复制内容。没有重复发送请求。");
  new Notice(message, 10000);
}

module.exports = { reportSaveFailure, mergeSettings, deduplicateLocalConversations, loadSettings, saveSettings };
