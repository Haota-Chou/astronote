"use strict";

const { NEW_CHAT, tr } = require("../../i18n/index.js");
const { normalizePathForCompare, stripWindowsExtendedPrefix } = require("../paths.js");
const path = require("path");

function computeConversationFingerprint(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return "0";
  const tail = messages.slice(-4).map((m) => {
    const q = m.questionSpec || m.choices ? JSON.stringify([m.questionSpec,m.choices]) : "";
    const qa = m.questionAnswered ? "1" : "0";
    const c = typeof m.content === "string" ? m.content : "";
    return `${m.role}:${c.length}:${c.slice(-48)}:${q}:${qa}`;
  });
  return `${messages.length}|${tail.join("|")}`;
}

function deduplicateLocalConversations(list, exists, retain) {
  if (!Array.isArray(list)) return [];
  const bySid = new Map();
  const res = [];
  let keptEmptyIdx = -1;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const sid = (item.sessionId || "").trim();
    const msgs = Array.isArray(item.messages) ? item.messages : [];
    const title = (item.title || "").trim();

    if (sid) {
      if (bySid.has(sid)) {
        const prev = bySid.get(sid);
        const prevMsgs = Array.isArray(prev.messages) ? prev.messages : [];
        if (msgs.length > prevMsgs.length) {
          prev.messages = msgs;
        }
        if ((!prev.sourceCwd || !exists(prev.sourceCwd)) && item.sourceCwd) {
          prev.sourceCwd = item.sourceCwd;
        }
        if ((!prev.title || NEW_CHAT.test(prev.title)) && title && !NEW_CHAT.test(title)) {
          prev.title = title;
        }
        if (Number(item.updatedAt || 0) > Number(prev.updatedAt || 0)) {
          prev.updatedAt = item.updatedAt;
        }
        continue;
      }
      const copy = { ...item, messages: msgs };
      bySid.set(sid, copy);
      res.push(copy);
      continue;
    }

    const isBlankPlaceholder = msgs.length === 0 && (!title || NEW_CHAT.test(title)) && !retain?.(item);
    if (isBlankPlaceholder) {
      if (keptEmptyIdx !== -1) continue;
      keptEmptyIdx = res.length;
    }
    res.push({ ...item, messages: msgs });
  }
  return res;
}

function groupSessionsByProject(items, activeWorkspacePath) {
  const activeNorm = activeWorkspacePath ? normalizePathForCompare(activeWorkspacePath) : "";
  const map = new Map();

  for (const item of items || []) {
    if (!item) continue;
    const rawCwd = stripWindowsExtendedPrefix(item.cwd || item.sourceCwd || "").trim();
    const norm = rawCwd ? normalizePathForCompare(rawCwd) : "__global__";
    if (!map.has(norm)) {
      const isGlobal = norm === "__global__";
      const label = isGlobal ? tr("Global / no folder", "全局 / 未绑定目录") : path.basename(rawCwd) || rawCwd;
      map.set(norm, {
        key: norm,
        cwd: rawCwd,
        label,
        isGlobal,
        isCurrentWorkspace: !isGlobal && Boolean(activeNorm) && norm === activeNorm,
        latestMtime: 0,
        items: []
      });
    }
    const g = map.get(norm);
    g.items.push(item);
    const ts = Number(item.mtimeMs || 0);
    if (ts > g.latestMtime) g.latestMtime = ts;
  }

  const groups = Array.from(map.values());
  for (const g of groups) {
    g.items.sort((a, b) => Number(b.mtimeMs || 0) - Number(a.mtimeMs || 0));
  }
  groups.sort((a, b) => {
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    if (a.isGlobal !== b.isGlobal) return a.isGlobal ? 1 : -1;
    if (b.latestMtime !== a.latestMtime) return b.latestMtime - a.latestMtime;
    return a.label.localeCompare(b.label, tr("en-US", "zh-CN"));
  });
  return groups;
}

module.exports = {
  computeConversationFingerprint,
  deduplicateLocalConversations,
  groupSessionsByProject,
};
