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

const NOTICE_MS = 10000;

// Queue recovery and retrying a save require different actions. Keep at
// most one visible notice of each kind per plugin, including across views.
function showSaveNotice(plugin, message, draft = false) {
  const key = draft ? "_draftNotice" : "_saveNotice";
  const previous = plugin[key];
  if (previous && previous.noticeEl?.isConnected !== false && Date.now() < plugin[key + "Until"]) return;
  plugin[key] = new Notice(message, NOTICE_MS);
  plugin[key + "Until"] = Date.now() + NOTICE_MS;
}

function clearSaveNotice(plugin, draft = false) {
  const key = draft ? "_draftNotice" : "_saveNotice";
  const previous = plugin[key];
  if (!previous) return;
  plugin[key] = null;
  try { previous.hide?.(); } catch (_) { /* The host may have detached the notice. */ }
}

function setSaveStatus(plugin, unverified) {
  if (Boolean(plugin._saveUnverified) === unverified) return;
  plugin._saveUnverified = unverified;
  if (!unverified) clearSaveNotice(plugin);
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
    const saved = await plugin.loadData();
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
    showSaveNotice(plugin, tr("Changes not saved. Copy important text before closing.", "更改未保存，关闭前请先复制重要内容。"));
    return false;
  }
}

function reportSaveFailure(plugin, beforeSend) {
  const message = beforeSend
    ? tr("Could not save. Nothing sent. Your draft is in the paused queue.", "保存失败，消息未发送。草稿已留在暂停的队列中。")
    : tr("Could not save this conversation. Copy it before closing. No request was repeated.", "会话保存失败，请在关闭前复制内容。没有重复发送请求。");
  showSaveNotice(plugin, message, beforeSend);
}

module.exports = { clearSaveNotice, saveViewState, reportSaveFailure, mergeSettings, deduplicateLocalConversations, loadSettings, saveSettings };
