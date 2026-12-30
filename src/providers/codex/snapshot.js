"use strict";

const fs = require("fs");
const { CHAT_PAGE_SIZE } = require("../../constants.js");
const { readLines, readLinesSync, logBoundary } = require("../../infrastructure/log-lines.js");
const { isSystemInjectedText, stripCliInjectedFooter } = require("../../core/sessions/protocol.js");
const { tr } = require("../../i18n/index.js");
const { questionLog } = require("./history-choices.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");

function extractTextFromCodexContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (item && typeof item.text === "string") parts.push(item.text);
  }
  return parts.join("\n").trim();
}

function rolloutParser(prior) {
  const msgs = prior.messages ? prior.messages.slice() : [];
  let { modelId = "", latestTokenInfo = null, lastTurnStartMs = 0, lastTokenMs = 0,
    lastEventKind = "" } = prior;
  const questions=questionLog(prior.questions);
  let complete = true;

  const pushDedup = (role, content) => {
    const txt = String(content || "").trim();
    if (!txt) return;
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === role && prev.content === txt) return;
    const next = { role, content: txt };
    msgs.push(role === "assistant" && questions.items.length ? questions.attach(next) : next);
  };

  const onUser=(text,evMs)=>{
    if (isSystemInjectedText(text) || (questions.items.length && questions.reply(text))) return;
    if (questions.items.length) {
      const last=msgs.at(-1);
      if (last?.role==="assistant") msgs[msgs.length-1]=questions.attach(last,true);
      else msgs.push(questions.attach({role:"assistant",content:""},true));
    }
    pushDedup("user",stripCliInjectedFooter(text));
    lastTurnStartMs = evMs || lastTurnStartMs;
    lastEventKind = "user";
  };

  const consume = (obj) => {
    const p = obj.payload || {};
    const evMs = () => obj.timestamp ? Date.parse(obj.timestamp) || 0 : 0;

    questions.observe(obj.type,p);
    if (obj.type === "turn_context" && p.model) {
      modelId = String(p.model);
    }
    if (obj.type === "response_item" && (p.role === "user" || p.role === "assistant")) {
      const txt = extractTextFromCodexContent(p.content);
      if (p.role === "user") {
        onUser(txt,evMs());
      } else if (txt) {
        pushDedup("assistant", txt);
        lastEventKind = "assistant";
      }
    } else if (obj.type === "event_msg" && p.type === "user_message" && p.message) {
      onUser(p.message,evMs());
    } else if (obj.type === "event_msg" && p.type === "agent_message" && p.message) {
      if (questions.items.length && questions.isEcho(p.message)) return;
      pushDedup("assistant", String(p.message));
      lastEventKind = "assistant";
    } else if (obj.type === "event_msg" && p.type === "token_count" && p.info) {
      latestTokenInfo = p.info;
      const time = evMs();
      if (time > 0) lastTokenMs = time;
    } else if (obj.type === "event_msg" && (p.type === "task_started" || p.type === "turn.started")) {
      lastTurnStartMs = evMs() || lastTurnStartMs;
      lastEventKind = "working";
    } else if (obj.type === "event_msg" && (p.type === "task_complete" || p.type === "turn.completed")) {
      lastEventKind = "done";
    }
  };

  function accept(line) {
    if (!line.trim()) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      // Leave a partial line uncommitted so it can be read on the next poll.
      complete = false;
      return;
    }
    if (obj) consume(obj);
  }

  function finish(stat, maxMessages, codexCatalog, cache, filePath, boundary) {
    const messages = msgs.slice(-maxMessages);
    // On-disk items have no outstanding UI callback. They can be edited and
    // sent as a new message but must never revive a native tool request.
    if (questions.items.length && messages.length) {
      const tail=questionLog(questions.items);
      if (messages.at(-1).role==="assistant") messages[messages.length-1]=tail.attach(messages.at(-1),true);
      else messages.push(tail.attach({role:"assistant",content:""},true));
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

    if (cache && complete) {
      Object.assign(cache, {
        filePath, ino: stat.ino, dev: stat.dev, birthtimeMs: stat.birthtimeMs, boundary,
        size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, messages: msgs,
        modelId, latestTokenInfo, lastTurnStartMs, lastTokenMs, lastEventKind, questions: questions.items
      });
    }
    return {
      messages,
      telemetry,
      liveActivity,
      mtimeMs: stat.mtimeMs || 0,
      size: stat.size || 0
    };
  }

  return { accept, finish };
}

const latestRead = new WeakMap();

function sameFile(a, b) {
  return a.ino === b.ino && a.dev === b.dev && a.birthtimeMs === b.birthtimeMs;
}

function sameVersion(cache, stat) {
  return cache.size === stat.size && cache.mtimeMs === stat.mtimeMs && cache.ctimeMs === stat.ctimeMs;
}

// Kept for synchronous consumers of the existing snapshot API. All desktop
// call sites use the cancellable reader below and share its event parser.
function readCodexSessionSnapshot(filePath, maxMessages = CHAT_PAGE_SIZE, codexCatalog = [], cache = {}) {
  latestRead.delete(cache);
  try {
    const stat = fs.statSync(filePath);
    const reuse = cache.filePath === filePath && sameFile(cache, stat) && (stat.size > cache.size || sameVersion(cache, stat));
    const parser = rolloutParser(reuse ? cache : {});
    readLinesSync(filePath, reuse ? cache.size : 0, stat.size, parser.accept);
    return parser.finish(stat, maxMessages, codexCatalog, cache, filePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
}

async function readCodexSessionSnapshotAsync(filePath, maxMessages = CHAT_PAGE_SIZE, codexCatalog = [],
    cache = {}, current = () => true) {
  if (!filePath || !current()) return null;
  const token = {};
  latestRead.set(cache, token);
  let handle;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!current() || !stat.isFile()) return null;
    const previous = cache.filePath === filePath && sameFile(cache, stat);
    if (previous && sameVersion(cache, stat)) {
      return rolloutParser(cache).finish(stat, maxMessages, codexCatalog);
    }
    const prior = previous && cache.boundary && stat.size > cache.size ? { ...cache } : null;
    handle = await fs.promises.open(filePath, "r");
    if (!current()) return null;
    const opened = await handle.stat();
    if (!sameFile(stat, opened) || opened.size < stat.size) return null;
    const size = stat.size;
    const [prefix, boundary] = await Promise.all([
      prior ? logBoundary(handle, prior.size) : null, logBoundary(handle, size)
    ]);
    if (!current()) return null;
    const extend = prior && prior.boundary === prefix;
    const parser = rolloutParser(extend ? prior : {});
    if (!await readLines(handle, extend ? prior.size : 0, size, parser.accept, current)) return null;
    const after = await fs.promises.stat(filePath);
    if (!sameFile(stat, after) || after.size < size) return null;
    if (after.size === size) {
      if (!sameVersion(stat, after)) return null;
    } else if (boundary !== await logBoundary(handle, size)) return null;
    await handle.close();
    handle = null;
    if (!current()) return null;
    const publish = latestRead.get(cache) === token ? cache : null;
    return parser.finish(stat, maxMessages, codexCatalog, publish, filePath, boundary);
  } catch (_) {
    // The file may have rotated or become inaccessible between awaits. A
    // failed read is not a successful empty sync and never advances the cache.
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
    if (latestRead.get(cache) === token) latestRead.delete(cache);
  }
}

module.exports = { extractTextFromCodexContent, readCodexSessionSnapshot, readCodexSessionSnapshotAsync };
