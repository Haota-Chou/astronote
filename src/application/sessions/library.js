"use strict";

const { saveViewState } = require("../../infrastructure/storage/settings.js");
const { readCodexSessionSnapshot } = require("../../providers/codex/history.js");
const { readAgySessionSnapshot } = require("../../providers/antigravity/history.js");
const { CHAT_PAGE_SIZE } = require("../../constants.js");
const { readKimiSessionSnapshot } = require("../../providers/kimi/history.js");
const { readClaudeSessionSnapshot } = require("../../providers/claude/history.js");
const { VENDORS, getVendorMeta } = require("../../core/models/vendors.js");
const { conversationTitle } = require("../../i18n/index.js");

const NATIVE_HISTORY = { codex: "codexSessions", antigravity: "agySessions", kimi: "kimiSessions", claude: "claudeSessions" };

function historyPrefix(vendor) {
  return (vendor === "antigravity" ? "agy" : vendor) + "_hist:";
}

function nativeSnapshot(view, vendor, filePath, sid) {
  if (vendor === "codex") return readCodexSessionSnapshot(filePath, Infinity, view.codexModels, view._codexLog);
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
  return records.filter(item => {
    if (favorites && !item.favoriteKey) return false;
    const fields = [getVendorMeta(item.vendor).label, item.vendor, item.title, item.cwd, item.date].join(" ").toLowerCase();
    return words.every(q => fields.includes(q) || item.local?.messages?.some(m => String(m.content || "").toLowerCase().includes(q)));
  });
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
  historyPrefix,
  nativeSnapshot,
  searchSessions,
  sessionLibrary,
  toggleFavorite,
};
