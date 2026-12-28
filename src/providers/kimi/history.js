"use strict";

const { webCommand } = require("../../core/web-command.js");

const fs = require("fs");
const { readTailTextUtf8 } = require("../../infrastructure/history.js");
const { cleanSessionTitle, stripCliInjectedFooter } = require("../../core/sessions/protocol.js");
const { buildTurnTelemetry, estimateTokensFromText } = require("../../core/telemetry.js");
const { tr } = require("../../i18n/index.js");
const path = require("path");
const os = require("os");
const { stripWindowsExtendedPrefix } = require("../../core/paths.js");

function readKimiSessionSnapshot(wirePath, maxMessages = 28, codexCatalog = []) {
  if (!wirePath || !fs.existsSync(wirePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(wirePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const raw = readTailTextUtf8(wirePath, 524288);
  if (!raw) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: stat.mtimeMs || 0, size: stat.size || 0 };
  }

  const msgs = [];
  let latestTokens = 0;
  let lastTimeMs = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (obj.type === "context.append_message" && obj.message) {
      const role = obj.message.role;
      if (role !== "user" && role !== "assistant") continue;
      const rawTxt = extractKimiWireText(obj.message.content).trim();
      const txt = role === "user" ? stripCliInjectedFooter(rawTxt) : rawTxt;
      if (txt && !(role === "assistant" && webCommand(txt))) msgs.push({ role, content: txt });
    } else if (obj.type === "token_counting.turn_recorded" && Number(obj.tokens) > 0) {
      latestTokens = Number(obj.tokens);
      lastTimeMs = Number(obj.time || 0);
    }
  }

  const telemetry =
    latestTokens > 0
      ? buildTurnTelemetry({
          vendorId: "kimi",
          modelId: "",
          codexCatalog,
          inputTokens: latestTokens,
          cacheReadTokens: 0,
          cacheIncludedInInput: false,
          outputTokens: msgs.length > 0 && msgs[msgs.length - 1].role === "assistant" ? estimateTokensFromText(msgs[msgs.length - 1].content) : 0,
          startMs: 0,
          endMs: lastTimeMs || stat.mtimeMs || 0,
          estimated: true
        })
      : null;

  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const lastRole = msgs.length > 0 ? msgs[msgs.length - 1].role : "";
  const liveActivity =
    ageMs < 20000 && lastRole === "user"
      ? { active: true, statusText: tr("Kimi is working…", "Kimi 正在处理中…"), thinking: "", tools: [] }
      : null;

  return {
    messages: msgs.slice(-maxMessages),
    telemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

async function scanKimiSessions(limit = 30) {
  const sessionsRoot = path.join(os.homedir(), ".kimi-code", "sessions");
  const scanJsonPath = path.join(sessionsRoot, ".index-cache", "scan.json");
  let parsed = null;
  try {
    parsed = JSON.parse(await fs.promises.readFile(scanJsonPath, "utf8"));
  } catch (_) {
    return [];
  }
  const sessionsObj = parsed && parsed.sessions ? parsed.sessions : parsed;
  if (!sessionsObj || typeof sessionsObj !== "object") return [];

  const list = [];
  for (const [sid, entry] of Object.entries(sessionsObj)) {
    if (!entry || typeof entry !== "object") continue;
    const sum = entry.summary || {};
    if (sum.archived) continue;
    const id = sum.id || sid;
    const ws = entry.ws || sum.workspaceId || "";
    const wirePath = ws ? path.join(sessionsRoot, ws, id, "agents", "main", "wire.jsonl") : "";
    const mtimeMs = Number(sum.updatedAt || entry.mtimeMs || sum.createdAt || 0);
    const cwd = stripWindowsExtendedPrefix(sum.cwd || entry.primaryDir || "");
    const rawTitle = (sum.title || "").trim() || cleanSessionTitle(sum.lastPrompt || "");
    const dateLabel = mtimeMs
      ? new Date(mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        })
      : "";
    list.push({
      id,
      cwd,
      mtimeMs,
      dateLabel,
      title: cleanSessionTitle(rawTitle) || `Kimi (${dateLabel || id.slice(0, 8)})`,
      filePath: wirePath
    });
  }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return list.slice(0, limit);
}

function extractKimiWireText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        if (!p) return "";
        if (typeof p === "string") return p;
        if (p.type === "text" && p.text) return p.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function readKimiSessionMessages(wirePath, maxMessages = 16) {
  return readKimiSessionSnapshot(wirePath, maxMessages).messages;
}

module.exports = {
  extractKimiWireText,
  readKimiSessionMessages,
  readKimiSessionSnapshot,
  scanKimiSessions,
};
