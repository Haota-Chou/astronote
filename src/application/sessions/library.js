"use strict";

const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { readCodexSessionSnapshotAsync } = require("../../providers/codex/history.js");
const { readAgySessionSnapshot } = require("../../providers/antigravity/history.js");
const { bodyMatch } = require("../../core/sessions/find.js");
const { CHAT_PAGE_SIZE } = require("../../constants.js");
const { readKimiSessionSnapshot } = require("../../providers/kimi/history.js");
const { readClaudeSessionSnapshot } = require("../../providers/claude/history.js");
const { VENDORS, getVendorMeta } = require("../../core/models/vendors.js");
const { conversationTitle } = require("../../i18n/index.js");

const NATIVE_HISTORY = { codex: "codexSessions", antigravity: "agySessions", kimi: "kimiSessions", claude: "claudeSessions" };

// A cached empty list is also a valid result. Never skip a pending refresh.
function historyIsFresh(view, vendor, now = Date.now()) {
  if (view._sessionLoads?.has(vendor)) return false;
  const saved = view._sessionCache?.get(vendor);
  return Number.isFinite(saved) && now >= saved && now - saved < 30000;
}

function historyPrefix(vendor) {
  return (vendor === "antigravity" ? "agy" : vendor) + "_hist:";
}

function nativeSnapshot(view, vendor, filePath, sid, current) {
  if (vendor === "codex") return readCodexSessionSnapshotAsync(filePath, Infinity, view.codexModels, view._codexLog, current);
  if (vendor === "antigravity") return readAgySessionSnapshot(filePath, CHAT_PAGE_SIZE, view.codexModels);
  if (vendor === "kimi") return readKimiSessionSnapshot(filePath, CHAT_PAGE_SIZE, view.codexModels);
  if (vendor === "claude") return readClaudeSessionSnapshot(filePath, sid);
  return { messages: [] };
}

function sessionLibrary(view) {
  const { settings } = view.plugin;
  const records = new Map();
  for (const { id: vendor } of VENDORS) {
    const field = NATIVE_HISTORY[vendor];
    for (const entry of (field && view[field]) || []) {
      const key = vendor + ":sid:" + entry.id;
      records.set(key, { key, vendor, sid: entry.id, title: entry.title, cwd: entry.cwd || "",
        mtimeMs: entry.mtimeMs || 0, date: entry.dateLabel, meta: entry });
    }
    for (const c of settings.conversationsByVendor[vendor] || []) {
      const sid = c.sessionId;
      const key = vendor + (sid ? ":sid:" + sid : ":local:" + c.id);
      const previous = records.get(key);
      records.set(key, { key, vendor, sid, local: c, title: conversationTitle(c),
        cwd: c.sourceCwd || previous?.cwd || "", mtimeMs: Math.max(c.updatedAt || 0, previous?.mtimeMs || 0),
        date: previous?.date || "", meta: previous?.meta });
    }
  }
  for (const favorite of settings.favoriteSessions) {
    if (!records.has(favorite.key) && favorite.meta && NATIVE_HISTORY[favorite.vendor]) {
      records.set(favorite.key, { ...favorite, missing: true });
    }
    const item = records.get(favorite.key) || [...records.values()].find(r => r.vendor === favorite.vendor && r.local && r.local.id === favorite.localId);
    if (item) item.favoriteKey = favorite.key;
  }
  return [...records.values()].sort((a, b) => Number(!!b.favoriteKey) - Number(!!a.favoriteKey) || b.mtimeMs - a.mtimeMs);
}

function searchSessions(records, query, favorites) {
  const words = String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  const result = [];
  for (const item of records) {
    if (favorites && !item.favoriteKey) continue;
    if (!words.length) { result.push(item); continue; }
    const fields = [getVendorMeta(item.vendor).label, item.vendor, item.title, item.cwd, item.date].join(" ").toLowerCase();
    const bodyWords = words.filter(word => !fields.includes(word));
    if (!bodyWords.length) { result.push(item); continue; }
    const hit = bodyMatch(item.local?.messages, bodyWords);
    if (hit) result.push({ ...item, hit });
  }
  return result;
}

async function toggleFavorite(plugin, item) {
  const list = plugin.settings.favoriteSessions;
  const index = list.findIndex(f => f.key === (item.favoriteKey || item.key));
  if (index !== -1) list.splice(index, 1);
  else {
    const { key, vendor, sid, title, cwd, mtimeMs, date } = item;
    list.push({ key, vendor, sid, title, cwd, mtimeMs, date, localId: item.local?.id,
      meta: item.meta ? { id: sid, filePath: item.meta.filePath, cwd, title, mtimeMs, dateLabel: date } : null });
  }
  await saveViewState(plugin);
}

module.exports = {
  NATIVE_HISTORY,
  historyIsFresh,
  historyPrefix,
  nativeSnapshot,
  searchSessions,
  sessionLibrary,
  toggleFavorite,
};
