"use strict";

const path = require("path");
const os = require("os");
const fs = require("fs");
const { CHAT_PAGE_SIZE, MAX_CODEX_SESSIONS } = require("../../constants.js");
const { forEachSessionFile, readSessionLines } = require("../../infrastructure/history.js");
const { stripWindowsExtendedPrefix } = require("../../core/paths.js");
const { cleanSessionTitle, isSystemInjectedText, stripCliInjectedFooter } = require("../../core/sessions/protocol.js");
const { tr } = require("../../i18n/index.js");
const { normalizeQuestionSpec } = require("../../core/questions.js");
const { readCodexLines } = require("../antigravity/history.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");

async function readCodexSessionIndex() {
  const idxPath = path.join(os.homedir(), ".codex", "session_index.jsonl");
  const map = new Map();
  try {
    const raw = await fs.promises.readFile(idxPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (obj && obj.id && obj.thread_name) {
          map.set(String(obj.id), {
            threadName: String(obj.thread_name).trim(),
            updatedAt: obj.updated_at || ""
          });
        }
      } catch (_) { /* Skip incomplete index entries. */ }
    }
  } catch (_) { /* An absent index still permits scanning session files. */ }
  return map;
}

function extractTextFromCodexContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (item && typeof item.text === "string") parts.push(item.text);
  }
  return parts.join("\n").trim();
}

const rolloutCache = new Map();

function rememberRollout(id, filePath) {
  if (!id) return;
  rolloutCache.delete(id);
  if (rolloutCache.size >= 128) rolloutCache.delete(rolloutCache.keys().next().value);
  rolloutCache.set(id, { filePath, checkedAt: Date.now() });
}

function isCodexInternalChildSession(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.source && typeof payload.source === "object" && Boolean(payload.source.subagent)) return true;
  if (payload.thread_source === "subagent" || payload.thread_source === "guardian_review") return true;
  if (payload.parent_thread_id) return true;
  if (payload.agent_path && payload.agent_path !== "/root") return true;
  return false;
}

async function scanCodexSessions(limit = MAX_CODEX_SESSIONS) {
  const sessionsRoot = path.join(os.homedir(), ".codex", "sessions");
  const sessionIndex = await readCodexSessionIndex();
  const foundFiles = [];
  async function walk(dir, depth) {
    if (depth > 5) return;
    let entries = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    const files = [];
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full, depth + 1);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) files.push({ full, name: ent.name });
    }
    await forEachSessionFile(files, async (file) => {
      try {
        const { mtimeMs } = await fs.promises.stat(file.full);
        foundFiles.push({ ...file, mtimeMs });
      } catch (_) { /* The CLI may have rotated the file. */ }
    });
  }
  await walk(sessionsRoot, 0);
  foundFiles.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  const results = [];
  const seenIds = new Set();
  for (const f of foundFiles) {
    if (results.length >= limit) break;

    const headLines = await readSessionLines(f.full, 131072);
    let sessionId = "";
    let cwd = "";
    let timestamp = "";
    let isSubagent = false;

    for (const line of headLines) {
      if (!line || !line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        continue;
      }
      if (!timestamp && obj.timestamp) timestamp = obj.timestamp;
      if (obj.type === "session_meta") {
        const p = obj.payload || {};
        if (!sessionId && (p.id || p.session_id)) sessionId = String(p.id || p.session_id);
        if (!cwd && p.cwd) cwd = stripWindowsExtendedPrefix(p.cwd);
        if (isCodexInternalChildSession(p)) {
          isSubagent = true;
        }
        break;
      }
    }

    if (isSubagent) continue;

    if (!sessionId) {
      const m = f.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
      if (m) sessionId = m[1];
    }
    if (!sessionId || seenIds.has(sessionId)) continue;

    const indexed = sessionIndex.get(sessionId);
    let title = indexed && indexed.threadName ? cleanSessionTitle(indexed.threadName) : "";

    if (!title || !cwd || !timestamp) {
      const lines = await readSessionLines(f.full, 524288);
      for (const line of lines) {
        if (!line || !line.trim()) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch (_) {
          continue;
        }
        const p = obj.payload || {};
        if (obj.type === "session_meta") {
          if (isCodexInternalChildSession(p)) {
            isSubagent = true;
            break;
          }
          if (!cwd && p.cwd) cwd = stripWindowsExtendedPrefix(p.cwd);
          if (!timestamp && obj.timestamp) timestamp = obj.timestamp;
        } else if (!title && obj.type === "response_item" && p.role === "user") {
          const txt = extractTextFromCodexContent(p.content);
          if (!isSystemInjectedText(txt)) {
            title = cleanSessionTitle(txt);
          }
        } else if (!title && obj.type === "event_msg" && p.type === "user_message" && p.message) {
          const txt = String(p.message);
          if (!isSystemInjectedText(txt)) {
            title = cleanSessionTitle(txt);
          }
        }
        if (title && cwd) break;
      }
    }
    if (isSubagent) continue;
    seenIds.add(sessionId);
    rememberRollout(sessionId, f.full);

    const dateLabel = new Date(f.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    results.push({
      id: sessionId,
      cwd,
      timestamp,
      mtimeMs: f.mtimeMs,
      dateLabel,
      title: title || tr("Untitled session ({0})", "未命名会话 ({0})", dateLabel),
      filePath: f.full
    });
  }
  return results;
}

function readCodexSessionSnapshot(filePath, maxMessages = CHAT_PAGE_SIZE, codexCatalog = [], cache = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const reuse = cache.filePath === filePath && cache.ino === stat.ino &&
    (stat.size > cache.size || (stat.size === cache.size && stat.mtimeMs === cache.mtimeMs));
  const prior = reuse ? cache : {};
  const msgs = prior.messages ? prior.messages.slice() : [];
  let { modelId = "", latestTokenInfo = null, lastTurnStartMs = 0, lastTokenMs = 0,
    lastEventKind = "", pendingQuestion = null } = prior;
  let complete = true;

  const pushDedup = (role, content, extra) => {
    const txt = String(content || "").trim();
    if (!txt) return;
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === role && prev.content === txt) return;
    msgs.push({ role, content: txt, ...(extra || {}) });
  };

  const consume = (obj) => {
    const p = obj.payload || {};
    const evMs = obj.timestamp ? Date.parse(obj.timestamp) || 0 : 0;

    if (obj.type === "turn_context" && p.model) {
      modelId = String(p.model);
    }
    if (obj.type === "response_item" && (p.role === "user" || p.role === "assistant")) {
      const txt = extractTextFromCodexContent(p.content);
      if (p.role === "user") {
        if (!isSystemInjectedText(txt)) {
          pushDedup("user", stripCliInjectedFooter(txt));
          pendingQuestion = null;
          lastTurnStartMs = evMs || lastTurnStartMs;
          lastEventKind = "user";
        }
      } else if (txt) {
        pushDedup("assistant", txt);
        lastEventKind = "assistant";
      }
    } else if (
      obj.type === "response_item" &&
      p.type === "function_call" &&
      (p.name === "request_user_input_async" || p.name === "request_user_input" || p.name === "ask_user_question") &&
      p.arguments
    ) {
      try {
        const argObj = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
        const spec = normalizeQuestionSpec(argObj);
        if (spec) pendingQuestion = spec;
      } catch (_) { /* Ignore an incomplete question payload. */ }
    } else if (obj.type === "event_msg" && p.type === "user_message" && p.message) {
      if (!isSystemInjectedText(p.message)) {
        pushDedup("user", stripCliInjectedFooter(p.message));
        pendingQuestion = null;
        lastTurnStartMs = evMs || lastTurnStartMs;
        lastEventKind = "user";
      }
    } else if (obj.type === "event_msg" && p.type === "agent_message" && p.message) {
      pushDedup("assistant", String(p.message));
      lastEventKind = "assistant";
    } else if (obj.type === "event_msg" && p.type === "token_count" && p.info) {
      latestTokenInfo = p.info;
      if (evMs > 0) lastTokenMs = evMs;
    } else if (obj.type === "event_msg" && (p.type === "task_started" || p.type === "turn.started")) {
      lastTurnStartMs = evMs || lastTurnStartMs;
      lastEventKind = "working";
    } else if (obj.type === "event_msg" && (p.type === "task_complete" || p.type === "turn.completed")) {
      lastEventKind = "done";
    }
  };

  try {
    for (const line of readCodexLines(filePath, prior.size || 0, stat.size)) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        complete = false;
        continue;
      }
      if (obj) consume(obj);
    }
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }

  if (complete) {
    Object.assign(cache, {
      filePath, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, messages: msgs,
      modelId, latestTokenInfo, lastTurnStartMs, lastTokenMs, lastEventKind, pendingQuestion
    });
  }
  const messages = msgs.slice(-maxMessages);
  if (pendingQuestion && messages.length > 0) {
    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role === "assistant") {
      messages[messages.length - 1] = { ...lastMsg, questionSpec: pendingQuestion };
    } else {
      messages.push({ role: "assistant", content: tr("Choose an option below.", "请在下方选项卡片中确认："), questionSpec: pendingQuestion });
    }
  }

  let telemetry = null;
  if (latestTokenInfo) {
    const lastUsage = latestTokenInfo.last_token_usage || latestTokenInfo.total_token_usage || {};
    telemetry = buildTurnTelemetry({
      vendorId: "codex",
      modelId,
      codexCatalog,
      inputTokens: Number(lastUsage.input_tokens || 0),
      cacheReadTokens: Number(lastUsage.cached_input_tokens || 0),
      cacheIncludedInInput: true,
      outputTokens: Number(lastUsage.output_tokens || 0),
      reasoningTokens: Number(lastUsage.reasoning_output_tokens || 0),
      contextWindow: Number(latestTokenInfo.model_context_window || 0),
      startMs: lastTurnStartMs,
      endMs: lastTokenMs || stat.mtimeMs || 0,
      estimated: false
    });
  }

  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const liveActivity =
    ageMs < 25000 && (lastEventKind === "user" || lastEventKind === "working")
      ? { active: true, statusText: tr("Codex is working…", "Codex 正在处理中…"), thinking: "", tools: [] }
      : null;

  return {
    messages,
    telemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

function readCodexSessionMessages(filePath, maxMessages = 16) {
  return readCodexSessionSnapshot(filePath, maxMessages).messages;
}

function findCodexRolloutPathBySessionId(sessionId) {
  if (!sessionId) return "";
  const sessionsRoot = path.join(os.homedir(), ".codex", "sessions");
  if (!fs.existsSync(sessionsRoot)) return "";
  const targetId = String(sessionId).trim();
  if (!targetId) return "";
  const cached = rolloutCache.get(targetId);
  if (cached?.filePath && fs.existsSync(cached.filePath)) return cached.filePath;
  if (cached && !cached.filePath && Date.now() - cached.checkedAt < 1500) return "";
  let found = "";
  function walk(dir, depth) {
    if (depth > 5 || found) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (found) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl") && ent.name.includes(targetId)) {
        found = full;
        return;
      }
    }
  }
  walk(sessionsRoot, 0);
  rememberRollout(targetId, found);
  return found;
}

function extractLatestCodexTurnQuestion(sessionId, since = 0) {
  const filePath = findCodexRolloutPathBySessionId(sessionId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  let raw = "";
  try {
    const stat = fs.statSync(filePath);
    const tailLen = Math.min(stat.size, 131072);
    if (tailLen <= 0) return null;
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(tailLen);
      fs.readSync(fd, buf, 0, tailLen, stat.size - tailLen);
      raw = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return null;
  }

  const parsedEvents = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      parsedEvents.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  let lastUserIdx = -1;
  for (let i = parsedEvents.length - 1; i >= 0; i--) {
    const obj = parsedEvents[i];
    const p = obj && obj.payload ? obj.payload : {};
    if (
      (obj.type === "event_msg" && p.type === "user_message") ||
      (obj.type === "event_msg" && p.type === "item_completed" && p.item && p.item.type === "UserMessage") ||
      (obj.type === "response_item" && p.role === "user" && !isSystemInjectedText(extractTextFromCodexContent(p.content)))
    ) {
      lastUserIdx = i;
      break;
    }
  }

  // A resumed CLI can expose the previous turn while its new request is
  // still flushing. Only current, time-stamped requests may stop a live run.
  if (since && !(Date.parse(parsedEvents[lastUserIdx]?.timestamp) >= since)) return null;
  let latestSpec = null;
  for (let i = Math.max(0, lastUserIdx + 1); i < parsedEvents.length; i++) {
    const obj = parsedEvents[i];
    const p = obj && obj.payload ? obj.payload : {};
    if (
      obj.type === "response_item" &&
      p.type === "function_call" &&
      (p.name === "request_user_input_async" || p.name === "request_user_input" || p.name === "ask_user_question") &&
      p.arguments
    ) {
      try {
        const argObj = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
        const spec = normalizeQuestionSpec(argObj);
        if (spec) latestSpec = spec;
      } catch (_) { /* Keep the last complete question. */ }
    } else if (
      obj.type === "event_msg" &&
      p.type === "item_completed" &&
      p.item &&
      Array.isArray(p.item.questions) &&
      p.item.questions.length > 0
    ) {
      const spec = normalizeQuestionSpec({ questions: p.item.questions });
      if (spec) latestSpec = spec;
    }
  }
  return latestSpec;
}

module.exports = {
  extractLatestCodexTurnQuestion,
  findCodexRolloutPathBySessionId,
  isCodexInternalChildSession,
  readCodexSessionIndex,
  readCodexSessionMessages,
  readCodexSessionSnapshot,
  scanCodexSessions,
};
