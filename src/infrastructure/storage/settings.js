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

function setSaveStatus(plugin, unverified) {
  if (Boolean(plugin._saveUnverified) === unverified) return;
  plugin._saveUnverified = unverified;
  if (!unverified && plugin._saveNotice) {
    plugin._saveNotice.hide?.();
    plugin._saveNotice = null;
  }
  for (const update of plugin._saveStatusListeners || []) {
    try {
      update(unverified);
    } catch (error) {
      // A closed or detached sidebar must not change the result of a write.
      console.warn("Astronote: save status display unavailable");
    }
  }
}

async function writeSnapshot(plugin, draftOnly) {
  // A host can resolve saveData even when Windows denies the write. Keep
  // readback in the same serial slot and compare against its own JSON payload.
  try {
    const snapshot = JSON.stringify(plugin.settings);
    await plugin.saveData(JSON.parse(snapshot));
    let saved;
    try {
      saved = await plugin.loadData();
      if (!saved) throw new Error("No saved settings");
    } catch (cause) {
      // The host may already have written a provisional question. The sender
      // must remove it from storage as well as from the in-memory history.
      const failure = new Error("Astronote: cannot read saved settings", { cause });
      failure.unreadableAfterWrite = true;
      throw failure;
    }
    if (JSON.stringify(saved) !== snapshot) throw new Error("Astronote: save verification failed");
    setSaveStatus(plugin, false);
  } catch (error) {
    // A rolled-back draft lives only in its queue. Retry save cannot send or store it.
    if (!draftOnly) setSaveStatus(plugin, true);
    throw error;
  }
}

function saveSettings(plugin, { draft = false } = {}) {
  // Serialize writes and coalesce bursts without dropping changes made mid-save.
  if (!plugin._pendingSave) {
    const previous = plugin._saveTail || Promise.resolve();
    plugin._pendingDraftOnly = draft;
    plugin._pendingSave = previous.then(async () => {
      plugin._pendingSave = null;
      await writeSnapshot(plugin, plugin._pendingDraftOnly);
    });
    plugin._saveTail = plugin._pendingSave.catch(() => {});
  } else if (!draft) {
    // A coalesced reply or settings write also needs the persistent warning.
    plugin._pendingDraftOnly = false;
  }
  return plugin._pendingSave;
}

// For state already changed in memory, keep the UI in sync even on failure.
// Sending a request and retrying a save always await the strict saveSettings.
async function saveViewState(plugin) {
  try {
    await plugin.saveSettings();
    return true;
  } catch (error) {
    if (!plugin._saveNotice) {
      plugin._saveNotice = new Notice(tr("Changes not saved. Copy important text before closing.", "更改未保存，关闭前请先复制重要内容。"), 10000);
    }
    return false;
  }
}

function reportSaveFailure(beforeSend) {
  const message = beforeSend
    ? tr("Could not save. Nothing sent. Your draft is in the paused queue.", "保存失败，消息未发送。草稿已留在暂停的队列中。")
    : tr("Could not save this conversation. Copy it before closing. No request was repeated.", "会话保存失败，请在关闭前复制内容。没有重复发送请求。");
  new Notice(message, 10000);
}

module.exports = { saveViewState, reportSaveFailure, mergeSettings, deduplicateLocalConversations, loadSettings, saveSettings };
