"use strict";

const { webCommand } = require("../../core/web-command.js");

const path = require("path");
const os = require("os");
const fs = require("fs");
const { forEachSessionFile, readSessionLines, readTailTextUtf8 } = require("../../infrastructure/history.js");
const { tr } = require("../../i18n/index.js");
const { extractQuestionFromToolCall, normalizeQuestionSpec } = require("../../core/questions.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");
const { formatAgyToolLabel } = require("../../core/tools/format.js");
const { StringDecoder } = require("string_decoder");
const { cleanSessionTitle, stripCliInjectedFooter } = require("../../core/sessions/protocol.js");

function findAgyTranscriptPathBySessionId(sessionId) {
  const sid = String(sessionId || "").trim();
  if (!sid) return "";
  const roots = [
    path.join(os.homedir(), ".gemini", "antigravity", "brain"),
    path.join(os.homedir(), ".gemini", "antigravity-cli", "brain")
  ];
  for (const rootDir of roots) {
    const candidate = path.join(rootDir, sid, ".system_generated", "logs", "transcript.jsonl");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function readAgySessionSnapshot(filePath, maxMessages = 28, codexCatalog = []) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const raw = readTailTextUtf8(filePath, 1048576);
  if (!raw) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: stat.mtimeMs || 0, size: stat.size || 0 };
  }

  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  const msgs = [];
  let curTurn = null;
  let lastPlanner = null;
  let lastPlannerPrevMs = 0;
  let prevTimestampMs = 0;
  let activeFocusText = "";

  const flushTurn = () => {
    if (!curTurn) return;
    if ((curTurn.content && !webCommand(curTurn.content)) || curTurn.questionSpec) {
      msgs.push({
        role: "assistant",
        content: curTurn.content || tr("Choose an option below.", "请在下方选项卡片中确认："),
        ...(curTurn.reasoning ? { reasoning: curTurn.reasoning } : {}),
        ...(curTurn.toolTrace.length > 0 ? { toolTrace: curTurn.toolTrace } : {}),
        ...(curTurn.questionSpec ? { questionSpec: curTurn.questionSpec } : {}),
        ...(curTurn.telemetry ? { telemetry: curTurn.telemetry } : {})
      });
    }
    curTurn = null;
  };

  for (let i = 0; i < events.length; i++) {
    const obj = events[i];
    if (!obj || typeof obj !== "object") continue;
    const evMs = obj.created_at ? Date.parse(obj.created_at) || 0 : 0;

    if (obj.type === "USER_INPUT" && obj.content) {
      flushTurn();
      const txt = stripAgyUserWrapper(obj.content);
      if (txt) {
        msgs.push({ role: "user", content: txt });
        curTurn = {
          startMs: evMs,
          reasoning: "",
          toolTrace: [],
          content: "",
          questionSpec: null,
          telemetry: null,
          pendingAskQuestion: false,
          pendingToolNames: []
        };
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (obj.type === "PLANNER_RESPONSE") {
      if (!curTurn) {
        curTurn = {
          startMs: evMs,
          reasoning: "",
          toolTrace: [],
          content: "",
          questionSpec: null,
          telemetry: null,
          pendingAskQuestion: false,
          pendingToolNames: []
        };
      }
      if (obj.thinking && String(obj.thinking).trim()) {
        curTurn.reasoning = String(obj.thinking).trim();
      }
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      const callNames = [];
      let askedInThisStep = false;
      for (const tc of calls) {
        if (!tc || !tc.name) continue;
        const tName = String(tc.name);
        if (tName === "update_focus" && tc.args && tc.args.focus) {
          activeFocusText = String(tc.args.focus).trim().replace(/^["']|["']$/g, "");
          continue;
        }
        if (tName === "update_steps") continue;
        if (tName === "ask_question" && tc.args) {
          const spec = normalizeQuestionSpec(tc.args);
          if (spec) {
            curTurn.questionSpec = spec;
            curTurn.pendingAskQuestion = true;
            askedInThisStep = true;
          }
          continue;
        }
        callNames.push(tName);
        curTurn.toolTrace.push(tr("Using tool: {0}", "调用工具: {0}", tName));
      }
      curTurn.pendingToolNames = callNames;

      const stepPrevMs = prevTimestampMs || curTurn.startMs || (evMs > 2000 ? evMs - 2000 : 0);
      const stepTelemetry =
        Number(obj.input_tokens || 0) > 0 || Number(obj.output_tokens || 0) > 0
          ? buildTurnTelemetry({
              vendorId: "antigravity",
              modelId: obj.model || "",
              codexCatalog,
              inputTokens: Number(obj.input_tokens || 0),
              cacheReadTokens: Number(obj.cache_read_tokens || 0),
              cacheIncludedInInput: false,
              outputTokens: Number(obj.output_tokens || 0),
              startMs: stepPrevMs,
              endMs: evMs,
              estimated: false
            })
          : null;
      if (stepTelemetry) {
        curTurn.telemetry = stepTelemetry;
        lastPlanner = obj;
        lastPlannerPrevMs = stepPrevMs;
      }

      if (obj.content && String(obj.content).trim()) {
        curTurn.content = String(obj.content).trim();
        if (!askedInThisStep) {
          curTurn.pendingAskQuestion = false;
        }
        curTurn.pendingToolNames = [];
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (obj.type === "GENERIC" && curTurn) {
      const gTxt = typeof obj.content === "string" ? obj.content : "";
      const isBlankAskResult = /^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:A\d+:\s*(?:\n|$))+$/i.test(gTxt.trim());
      if (!isBlankAskResult) {
        curTurn.pendingAskQuestion = false;
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (evMs > 0) prevTimestampMs = evMs;
  }

  let liveActivity = null;
  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const lastEvent = events.length > 0 ? events[events.length - 1] : null;
  if (curTurn && curTurn.pendingAskQuestion && curTurn.questionSpec) {
    msgs.push({
      role: "assistant",
      content: curTurn.content || tr("Select an option below.", "请在下方交互卡片中选择："),
      ...(curTurn.reasoning ? { reasoning: curTurn.reasoning } : {}),
      ...(curTurn.toolTrace.length > 0 ? { toolTrace: curTurn.toolTrace } : {}),
      questionSpec: curTurn.questionSpec,
      ...(curTurn.telemetry ? { telemetry: curTurn.telemetry } : {})
    });
    curTurn = null;
    if (ageMs < 120000) {
      liveActivity = {
        active: true,
        statusText: tr("Waiting for your choice…", "等待你在交互卡片中确认…"),
        thinking: "",
        tools: []
      };
    }
  } else {
    const isMidTurn =
      Boolean(curTurn) &&
      !curTurn.content &&
      ageMs < 45000 &&
      lastEvent &&
      (lastEvent.type === "USER_INPUT" ||
        lastEvent.type === "GENERIC" ||
        lastEvent.type === "PLANNER_RESPONSE");
    if (isMidTurn) {
      const lastTools = curTurn.pendingToolNames.length > 0 ? curTurn.pendingToolNames : curTurn.toolTrace.slice(-3);
      const primaryTool = curTurn.pendingToolNames[curTurn.pendingToolNames.length - 1] || "";
      const statusText = activeFocusText
        ? `Gemini · ${activeFocusText}`
        : primaryTool
        ? tr("Gemini · {0}…", "Gemini 正在{0}…", formatAgyToolLabel(primaryTool))
        : tr("Gemini is thinking…", "Gemini 正在思考并处理…");
      liveActivity = {
        active: true,
        statusText,
        thinking: curTurn.reasoning ? curTurn.reasoning.slice(-260) : "",
        tools: lastTools.slice(-4)
      };
    } else if (curTurn && ageMs >= 45000 && curTurn.toolTrace.length > 0 && !curTurn.content) {
      // Completed tool turn with partial trace but no final text yet — surface trace quietly if present
    }
    flushTurn();
  }

  let latestTelemetry = null;
  if (lastPlanner) {
    const endMs = lastPlanner.created_at ? Date.parse(lastPlanner.created_at) || 0 : 0;
    latestTelemetry = buildTurnTelemetry({
      vendorId: "antigravity",
      modelId: lastPlanner.model || "",
      codexCatalog,
      inputTokens: Number(lastPlanner.input_tokens || 0),
      cacheReadTokens: Number(lastPlanner.cache_read_tokens || 0),
      cacheIncludedInInput: false,
      outputTokens: Number(lastPlanner.output_tokens || 0),
      startMs: lastPlannerPrevMs,
      endMs,
      estimated: false
    });
  }

  return {
    messages: msgs.slice(-maxMessages),
    telemetry: latestTelemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

function* readCodexLines(filePath, start, end) {
  if (start >= end) return;
  const buffer = Buffer.allocUnsafe(Math.min(end - start, 256 * 1024));
  const decoder = new StringDecoder("utf8");
  const fd = fs.openSync(filePath, "r");
  try {
    let rest = "";
    let offset = start;
    while (offset < end) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset);
      if (!count) throw new Error(tr("The session file changed while it was being read", "会话文件在读取期间已发生变化"));
      offset += count;
      const lines = (rest + decoder.write(buffer.subarray(0, count))).split("\n");
      rest = lines.pop();
      yield* lines;
    }
    if (rest) yield rest + decoder.end();
  } finally {
    fs.closeSync(fd);
  }
}

function readAgySessionMessages(filePath, maxMessages = 16) {
  return readAgySessionSnapshot(filePath, maxMessages).messages;
}

function extractLatestAgyPendingQuestion(sessionId, afterMs = 0) {
  const filePath = findAgyTranscriptPathBySessionId(sessionId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = readTailTextUtf8(filePath, 131072);
  if (!raw) return null;

  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  let lastUserIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const obj = events[i];
    if (obj && obj.type === "USER_INPUT" && obj.content && stripAgyUserWrapper(obj.content)) {
      lastUserIdx = i;
      break;
    }
  }

  let pendingEntry = null;
  for (let i = Math.max(0, lastUserIdx + 1); i < events.length; i++) {
    const obj = events[i];
    if (!obj || typeof obj !== "object") continue;
    const evMs = obj.created_at ? Date.parse(obj.created_at) || 0 : 0;
    if (afterMs > 0 && evMs > 0 && evMs < afterMs - 2000) continue;

    if (obj.type === "PLANNER_RESPONSE") {
      let askedInThisStep = false;
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      for (const tc of calls) {
        if (!tc || !tc.name) continue;
        const spec = extractQuestionFromToolCall(tc.name, tc.args);
        if (spec) {
          askedInThisStep = true;
          pendingEntry = {
            spec,
            content: obj.content ? String(obj.content).trim() : ""
          };
        }
      }
      if (!askedInThisStep && obj.content && String(obj.content).trim()) {
        pendingEntry = null;
      }
    } else if (obj.type === "GENERIC") {
      const gTxt = typeof obj.content === "string" ? obj.content : "";
      const isBlankAskResult = /^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:A\d+:\s*(?:\n|$))+$/i.test(gTxt.trim());
      if (!isBlankAskResult) {
        pendingEntry = null;
      }
    } else if (obj.type === "USER_INPUT") {
      pendingEntry = null;
    }
  }
  return pendingEntry;
}

function stripAgyUserWrapper(raw) {
  let s = String(raw || "");
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (m && m[1]) s = m[1];
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/i, "");
  return stripCliInjectedFooter(s);
}

async function scanAgySessions(limit = 30) {
  const roots = [
    path.join(os.homedir(), ".gemini", "antigravity-cli", "brain"),
    path.join(os.homedir(), ".gemini", "antigravity", "brain")
  ];
  const candidates = [];
  const seen = new Set();

  for (const rootDir of roots) {
    let ents = [];
    try {
      ents = await fs.promises.readdir(rootDir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    await forEachSessionFile(ents, async (ent) => {
      if (!ent.isDirectory() || ent.name.startsWith(".") || seen.has(ent.name)) return;
      const transcriptPath = path.join(rootDir, ent.name, ".system_generated", "logs", "transcript.jsonl");
      try {
        const { mtimeMs } = await fs.promises.stat(transcriptPath);
        seen.add(ent.name);
        candidates.push({ id: ent.name, transcriptPath, mtimeMs });
      } catch (_) { /* No transcript yet. */ }
    });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const results = [];
  for (const c of candidates.slice(0, limit)) {
    let title = "";
    let cwd = "";
    let isSubagentTranscript = false;
    const lines = await readSessionLines(c.transcriptPath, 131072);
    for (const line of lines) {
      if (!line || !line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (
          obj &&
          Number(obj.step_index) === 0 &&
          (obj.source === "SYSTEM" || obj.type === "SYSTEM_MESSAGE")
        ) {
          isSubagentTranscript = true;
          break;
        }
        if (!cwd && obj && typeof obj.content === "string") {
          const uriMatch = obj.content.match(/file:\/\/\/([a-zA-Z]%3A\/[^\s"'\]<>]+|[a-zA-Z]:\/[^\s"'\]<>]+)/i);
          if (uriMatch && uriMatch[1]) {
            const decoded = decodeURIComponent(uriMatch[1]).replace(/\//g, "\\");
            if (
              !/\.gemini[\\/]/i.test(decoded) &&
              (await fs.promises.stat(decoded).catch(() => null))?.isDirectory()
            ) {
              cwd = decoded;
            }
          }
        }
        if (!title && obj && obj.type === "USER_INPUT" && obj.content) {
          const clean = stripAgyUserWrapper(obj.content);
          if (clean) {
            title = cleanSessionTitle(clean);
          }
        }
        if (title && cwd) break;
      } catch (_) { /* Continue scanning for a title and workspace. */ }
    }
    if (isSubagentTranscript) continue;
    const dateLabel = c.mtimeMs
      ? new Date(c.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        })
      : "";
    results.push({
      id: c.id,
      cwd,
      mtimeMs: c.mtimeMs,
      dateLabel,
      title: title || `Gemini (${dateLabel || c.id.slice(0, 8)})`,
      filePath: c.transcriptPath
    });
  }
  return results;
}

module.exports = {
  extractLatestAgyPendingQuestion,
  findAgyTranscriptPathBySessionId,
  readAgySessionMessages,
  readAgySessionSnapshot,
  readCodexLines,
  scanAgySessions,
};
