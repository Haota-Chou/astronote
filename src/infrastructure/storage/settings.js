"use strict";

const { mergeSettings: merge } = require("../../core/settings.js");
const { deduplicateLocalConversations: deduplicate } = require("../../core/sessions/identity.js");
const { setLanguage } = require("../../i18n/index.js");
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

module.exports = { mergeSettings, deduplicateLocalConversations, loadSettings, saveSettings };
