"use strict";

const { settingsCompatible } = require("./build-info.js");
const { settingsSnapshot } = require("./settings-snapshot.js");
const { conversationKey } = require("../../core/study/state.js");
const { mergeSettings: merge } = require("../../core/settings.js");
const { deduplicateLocalConversations: deduplicate } = require("../../core/sessions/identity.js");
const { setLanguage, tr } = require("../../i18n/index.js");
const { Notice } = require("obsidian");
const fs = require("fs");

const mergeSettings = saved => merge(saved, fs.existsSync);
const deduplicateLocalConversations = list => deduplicate(list, fs.existsSync);

async function loadSettings(plugin) {
  const saved=await plugin.loadData(),j=plugin.journal;
  // Several unsent conversations can still have their default titles.
  // Deduplicate disposable placeholders only, never their encrypted drafts.
  const keep=new Set();
  for(const w of Object.values(j?.data?.workspaces || {}))for(const [key,c] of Object.entries(w.chats)) {
    if(c.draft || c.memory.length || c.tasks.length || c.parent || c.branches.length || c.project!=="default")keep.add(key);
  }
  plugin.incompatibleSettings=!settingsCompatible(saved);
  if(plugin.incompatibleSettings){
    setLanguage(saved?.language);
    new Notice(tr("Settings format not recognized. This file will not be overwritten.","设置或会话格式不兼容，原文件不会被覆盖。"),12000);
    throw Error("Incompatible Astronote settings");
  }
  plugin.settings = merge(saved,fs.existsSync,(vendor,c)=>!!j?.error || keep.has(conversationKey(vendor,c)));
  setLanguage(plugin.settings.language);
}

const NOTICE_MS = 10000;

// Queue recovery and retrying a save require different actions. Keep at
// most one visible notice of each kind per plugin, including across views.
function showSaveNotice(plugin, message, draftToken = null) {
  const key = draftToken ? "_draftNotice" : "_saveNotice";
  const previous = plugin[key];
  if (!previous || previous.noticeEl?.isConnected === false || Date.now() >= plugin[key + "Until"]) {
    plugin[key] = new Notice(message, NOTICE_MS);
    plugin[key + "Until"] = Date.now() + NOTICE_MS;
    if (draftToken) plugin._draftNoticeTokens = new Set();
  }
  // Track only opaque identities, never hold a view, prompt or attachment.
  if (draftToken) plugin._draftNoticeTokens.add(draftToken);
}

function clearSaveNotice(plugin, draft = false) {
  const key = draft ? "_draftNotice" : "_saveNotice";
  const previous = plugin[key];
  if (!previous) return;
  plugin[key] = null;
  try { previous.hide?.(); } catch (_) { /* The host may have detached the notice. */ }
}

function releaseDraftNotice(plugin, token) {
  const tokens = plugin._draftNoticeTokens;
  if (token && tokens?.delete(token) && tokens.size === 0) clearSaveNotice(plugin, true);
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

// A readable prior snapshot without provisional questions lets the queue
// handle a rejected draft on its own. Otherwise keep Retry save available.
function mayContainPendingQuestion(saved) {
  const groups = saved?.conversationsByVendor;
  if (!groups || typeof groups !== "object" || Array.isArray(groups)) return true;
  return Object.values(groups).some(list => !Array.isArray(list) ||
    list.some(c => !Array.isArray(c?.messages) || c.messages.some(m => m?._pendingDispatch)));
}

async function writeSnapshot(plugin, draftOnly) {
  // A host can resolve saveData even when Windows denies the write. Keep
  // readback in the same serial slot and compare against its own JSON payload.
  let saved;
  try {
    if(plugin.incompatibleSettings)throw Error("Incompatible Astronote settings");
    const snapshot = settingsSnapshot(plugin.settings);
    await plugin.saveData(snapshot.payload);
    saved = await plugin.loadData();
    if (!snapshot.matches(saved)) throw new Error("Astronote: save verification failed");
    setSaveStatus(plugin, false);
  } catch (error) {
    // A failed read may leave a provisional question on disk. Keep the
    // status until a verified write, even if the corrective write fails.
    if (!draftOnly || mayContainPendingQuestion(saved)) setSaveStatus(plugin, true);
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

// Only pure UI preferences use this shortcut. Dispatch, drafts, permissions,
// recovery and explicit retries always keep the verified write barrier.
async function savePreferences(plugin, target, fields) {
  if (!plugin._saveUnverified && Object.keys(fields).every(key => Object.is(target[key], fields[key]))) return true;
  Object.assign(target, fields);
  return saveViewState(plugin);
}

function reportSaveFailure(plugin, draftToken = null) {
  const message = draftToken
    ? tr("Could not save. Nothing sent. Your draft is in the paused queue.", "保存失败，消息未发送。草稿已留在暂停的队列中。")
    : tr("Could not save this conversation. Copy it before closing. No request was repeated.", "会话保存失败，请在关闭前复制内容。没有重复发送请求。");
  showSaveNotice(plugin, message, draftToken);
}

module.exports = { releaseDraftNotice, savePreferences, saveViewState, reportSaveFailure, mergeSettings, deduplicateLocalConversations, loadSettings, saveSettings };
