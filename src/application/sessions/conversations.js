"use strict";

const { removeDrafts } = require("./recovery.js");
const { switchComposer } = require("./drafts.js");
const { releaseDraftNotice, saveViewState } = require("../../infrastructure/storage/settings.js");
const { UNTITLED_SESSION, tr } = require("../../i18n/index.js");
const { readCodexConfigDefaults, readCodexModelsCatalog } = require("../../providers/codex/catalog.js");
const { scanCodexSessions } = require("../../providers/codex/history.js");
const { scanAgySessions } = require("../../providers/antigravity/history.js");
const { scanKimiSessions } = require("../../providers/kimi/history.js");
const { scanClaudeSessions } = require("../../providers/claude/history.js");
const { MAX_CODEX_SESSIONS } = require("../../constants.js");
const { NATIVE_HISTORY, historyIsFresh, historyPrefix, nativeSnapshot, sessionLibrary } = require("./library.js");
const { Notice } = require("obsidian");

function upgradeCachedCodexTitles(view) {
  const list = view.plugin.settings.conversationsByVendor.codex || [];
  let changed = false;
  for (const c of list) {
    if (!c || !c.sessionId) continue;
    if (!/^(?:Codex 会话|Codex)\s*\(/i.test(c.title || "") && !UNTITLED_SESSION.test(c.title || "")) continue;
    const meta = view.codexSessions.find((s) => s.id === c.sessionId);
    if (meta && meta.title && !UNTITLED_SESSION.test(meta.title)) {
      c.title = meta.title;
      changed = true;
    }
  }
  return changed;
}

function reloadCodexProfile(view) {
  view.codexDefaults = readCodexConfigDefaults();
  view.codexModels = readCodexModelsCatalog();
  view._codexProfileAt = Date.now();
}

async function loadSessionList(view, vendorId, force = false) {
  const source = {
    codex: ["codexSessions", scanCodexSessions],
    antigravity: ["agySessions", scanAgySessions],
    kimi: ["kimiSessions", scanKimiSessions],
    claude: ["claudeSessions", scanClaudeSessions]
  }[vendorId];
  if (!Array.isArray(source)) return;
  if (view._sessionLoads.has(vendorId)) return view._sessionLoads.get(vendorId);
  if (!force && historyIsFresh(view, vendorId)) return;
  const [field, scan] = source;
  const load = scan(MAX_CODEX_SESSIONS).then(async (items) => {
    if (view._closed) return;
    view[field] = items;
    view._sessionCache.set(vendorId, Date.now());
    if (vendorId === "codex" && view.upgradeCachedCodexTitles()) await saveViewState(view.plugin);
  }).finally(() => view._sessionLoads.delete(vendorId));
  view._sessionLoads.set(vendorId, load);
  return load;
}

async function refreshStateAndRender(view) {
  const vendorId = view.plugin.settings.activeVendor;
  const seq = view._refreshSeq = (view._refreshSeq || 0) + 1;
  if (vendorId === "codex" && (!view._codexProfileAt || Date.now() - view._codexProfileAt >= 30000)) {
    view.reloadCodexProfile();
  }
  view.ensureDefaultConversation(vendorId);
  switchComposer(view);
  view._lastDiskMtimeMs = 0;
  view._lastDiskSize = 0;
  view.externalLiveState = null;
  view.updateControlsDisplay();
  await view.renderMessages();
  if (view._closed || seq !== view._refreshSeq) return;
  const current = view.getCurrentConversation();
  if (vendorId === "codex" || (vendorId === "kimi" && current.sessionId && !current.sourceFile)) {
    const loading = view.loadSessionList(vendorId).catch(() => {});
    if (vendorId === "kimi") await loading;
    else void loading;
  }
  if (view._closed || seq !== view._refreshSeq) return;
  await view.syncActiveConversationFromDisk({ force: true, animateNew: false });
  if (!view._closed && seq === view._refreshSeq) view.startLiveSessionSync();
}

function ensureDefaultConversation(view, vendorId) {
  const list = view.plugin.settings.conversationsByVendor[vendorId] || [];
  const activeId = view.plugin.settings.activeConversationByVendor[vendorId];
  if (list.length === 0) {
    const conv = {
      id: `${vendorId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      title: tr("New chat", "新对话"),
      sessionId: "",
      sourceFile: "",
      sourceCwd: "",
      messages: []
    };
    (view.plugin.unsavedSessions ||= new WeakSet()).add(conv);
    view.plugin.settings.conversationsByVendor[vendorId] = [conv];
    view.plugin.settings.activeConversationByVendor[vendorId] = conv.id;
  } else if (!activeId || !list.some((c) => c.id === activeId)) {
    view.plugin.settings.activeConversationByVendor[vendorId] = list[0].id;
  }
}

function getCurrentConversation(view) {
  const vendorId = view.plugin.settings.activeVendor;
  view.ensureDefaultConversation(vendorId);
  const list = view.plugin.settings.conversationsByVendor[vendorId];
  const activeId = view.plugin.settings.activeConversationByVendor[vendorId];
  return list.find((c) => c.id === activeId) || list[0];
}

async function openThread(view, rawVal, resumeSession) {
  // The provider menu and the library must prompt for the same Claude Code context switch.
  if (view.plugin.settings.activeVendor === "claude") {
    const item = sessionLibrary(view).find(row => row.vendor === "claude" &&
      (row.local ? "local:" + row.local.id : historyPrefix("claude") + row.sid) === rawVal);
    if (item?.sid) {
      try { await resumeSession(view, item); }
      catch (err) { new Notice(err.message); }
      return;
    }
  }
  return view.selectConversation(rawVal);
}

// A native import can span many frames. Do not switch the composer or stop
// the current watcher until the selected history is ready and still wanted.
async function selectConversation(view, rawVal, snapshot = null, find = null, contextChanged = false) {
  if (!view._composerOwner) switchComposer(view);
  const { settings } = view.plugin;
  const vendorId = settings.activeVendor;
  const list = settings.conversationsByVendor[vendorId];
  const previous = settings.activeConversationByVendor[vendorId];
  const seq = view._refreshSeq = (view._refreshSeq || 0) + 1;
  const current = id => !view._closed && view._refreshSeq === seq &&
    view.plugin.settings === settings && settings.activeVendor === vendorId &&
    settings.activeConversationByVendor[vendorId] === id;
  let id, imported;
  if (rawVal.startsWith("local:")) {
    id = rawVal.slice("local:".length);
  } else {
    const prefix = historyPrefix(vendorId);
    if (!NATIVE_HISTORY[vendorId] || !rawVal.startsWith(prefix)) return;
    const sid = rawVal.slice(prefix.length);
    let existing = list.find(c => c.sessionId === sid);
    if (!existing) {
      const meta = view[NATIVE_HISTORY[vendorId]].find(s => s.id === sid);
      if (!meta) throw new Error(tr("Source unavailable", "来源不可用"));
      const available = () => current(previous) && settings.conversationsByVendor[vendorId] === list;
      imported = snapshot || await nativeSnapshot(view, vendorId, meta.filePath, sid, available);
      if (!available()) return;
      if (!imported || vendorId === "claude" && !imported.messages.length) {
        throw new Error(tr("Source unavailable", "来源不可用"));
      }
      existing = {
        id: (vendorId === "antigravity" ? "agy" : vendorId) + "-hist-" + sid,
        title: meta.title,
        sessionId: sid,
        sourceFile: meta.filePath,
        sourceCwd: meta.cwd,
        telemetry: imported.telemetry || null,
        messages: imported.messages || []
      };
      list.unshift(existing);
    }
    id = existing.id;
  }
  view.stopLiveSessionSync();
  view.externalLiveState = imported?.liveActivity || null;
  view._lastDiskMtimeMs = imported?.mtimeMs || 0;
  view._lastDiskSize = imported?.size || 0;
  settings.activeConversationByVendor[vendorId] = id;
  switchComposer(view);
  const active = view.getCurrentConversation();
  const placeholders = view.plugin.unsavedSessions;
  if (contextChanged || imported || id !== previous || placeholders?.has(active) || view.plugin._saveUnverified) {
    if (await saveViewState(view.plugin)) placeholders?.delete(active);
  }
  if (!current(id)) return;
  view.updateControlsDisplay();
  await view.renderMessages(find ? { find } : {});
  if (!current(id)) return;
  // The watcher will pick up new bytes after an import. A second full merge
  // of the exact same snapshot wastes time and risks replacing draft owners.
  if (!imported) await view.syncActiveConversationFromDisk({ force: true, animateNew: false });
  if (current(id)) view.startLiveSessionSync();
}

async function createNewConversation(view,options={}) {
  const seq = view._refreshSeq = (view._refreshSeq || 0) + 1;
  if (!view._composerOwner) switchComposer(view);
  view.stopLiveSessionSync();
  view.externalLiveState = null;
  view._lastDiskMtimeMs = 0;
  view._lastDiskSize = 0;
  const vendorId = view.plugin.settings.activeVendor;
  const list = view.plugin.settings.conversationsByVendor[vendorId];
  const conv = {
    id: `${vendorId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    title: tr("New chat {0}", "新对话 {0}", list.length + 1),
    sessionId: "",
    sourceFile: "",
    sourceCwd: "",
    messages: []
  };
  if(typeof options?.init==="function" && !options.init(conv))return;
  list.unshift(conv);
  view.plugin.settings.activeConversationByVendor[vendorId] = conv.id;
  switchComposer(view);
  await saveViewState(view.plugin);
  if (view._closed || seq !== view._refreshSeq) return;
  view.updateControlsDisplay();
  await view.renderMessages();
  if (!view._closed && seq === view._refreshSeq) view.startLiveSessionSync();
}

async function deleteConversationById(view, targetId) {
  if (!view._composerOwner) switchComposer(view);
  const vendorId = view.plugin.settings.activeVendor;
  const list = view.plugin.settings.conversationsByVendor[vendorId];
  const removed = list.find(c => c.id === targetId);
  if (targetId && view.isConvBusy(targetId)) {
    await view.abortConvRun(targetId, { fromClose: true, pauseQueue: false });
  }
  view.clearQueueDrainTimer(targetId);
  const idx = list.indexOf(removed);
  if (removed && idx >= 0) {
    list.splice(idx, 1);
    view.plugin.settings.favoriteSessions = view.plugin.settings.favoriteSessions.filter(f =>
      f.vendor !== vendorId || (f.localId !== targetId && (!removed.sessionId || f.sid !== removed.sessionId)));
  }
  if (targetId && view.messageQueuesByConv) {
    for (const item of view.messageQueuesByConv.get(targetId) || []) releaseDraftNotice(view.plugin, item.draftToken);
    view.messageQueuesByConv.delete(targetId);
  }
  if (targetId && view.queuePausedByConv) view.queuePausedByConv.delete(targetId);
  view.ensureDefaultConversation(vendorId);
  switchComposer(view);
  if (removed) {
    view._composerDrafts?.delete(removed);
    removeDrafts(view.plugin,vendorId,removed);
    view.plugin.journal?.forget(vendorId,removed);
  }
  await saveViewState(view.plugin);
  view.updateControlsDisplay();
  await view.renderMessages();
}

async function deleteCurrentConversation(view) {
  const activeId = view.plugin.settings.activeConversationByVendor[view.plugin.settings.activeVendor];
  await view.deleteConversationById(activeId);
}

module.exports = {
  createNewConversation,
  deleteConversationById,
  deleteCurrentConversation,
  ensureDefaultConversation,
  getCurrentConversation,
  loadSessionList,
  openThread,
  refreshStateAndRender,
  reloadCodexProfile,
  selectConversation,
  upgradeCachedCodexTitles,
};
