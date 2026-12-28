"use strict";

const { webCommand } = require("../../core/web-command.js");

const path = require("path");
const os = require("os");
const fs = require("fs");
const { cleanSessionTitle, stripCliInjectedFooter } = require("../../core/sessions/protocol.js");
const { CHAT_PAGE_SIZE, MAX_CODEX_SESSIONS } = require("../../constants.js");
const { forEachSessionFile, readSessionLines, readTailTextUtf8 } = require("../../infrastructure/history.js");
const { stripWindowsExtendedPrefix } = require("../../core/paths.js");
const { tr } = require("../../i18n/index.js");

const CLAUDE_SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function claudeProjectsDir() {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return path.join(dir && path.isAbsolute(dir) ? dir : path.join(os.homedir(), ".claude"), "projects");
}

// Only the main transcript, never nested subagent logs or a path from saved settings outside projects.
function isClaudeTranscript(file, id) {
  if (!file || !CLAUDE_SESSION_ID.test(id) || path.basename(file) !== id + ".jsonl") return false;
  const folder = path.dirname(file);
  if (path.dirname(folder) !== claudeProjectsDir()) return false;
  try {
    return fs.lstatSync(folder).isDirectory() && fs.lstatSync(file).isFile();
  } catch (_) { return false; }
}

function claudeText(event) {
  if (!event || event.isSidechain || event.isMeta || event.isCompactSummary || event.toolUseResult ||
      !["user", "assistant"].includes(event.type) || event.message?.role !== event.type) return "";
  const parts = event.message.content;
  if (Array.isArray(parts) && parts.some(p => p?.type === "tool_result")) return "";
  const text = typeof parts === "string" ? parts : Array.isArray(parts)
    ? parts.filter(p => p?.type === "text" && typeof p.text === "string").map(p => p.text).join("\n") : "";
  if (event.type === "assistant") return text.trim();
  if (/^\s*<(?:local-command-|command-name>|command-message>|system-reminder>|task-notification>|teammate-message)/.test(text)) return "";
  return stripCliInjectedFooter(text).split(/\n\n\[(?:Attached note|随消息附带的笔记)\]\r?\n/)[0].trim();
}

function* claudeEvents(lines, id) {
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; } // A running CLI may have a partial last line.
    if (event?.sessionId === id && !event.isSidechain) yield event;
  }
}

async function scanClaudeSessions(limit = MAX_CODEX_SESSIONS) {
  const root = claudeProjectsDir();
  let projects;
  try { projects = await fs.promises.readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === "ENOENT") return []; throw err; }
  const files = [];
  await forEachSessionFile(projects.filter(p => p.isDirectory()), async project => {
    const dir = path.join(root, project.name);
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (_) { return; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const id = entry.name.slice(0, -6);
      if (CLAUDE_SESSION_ID.test(id)) files.push({ id, filePath: path.join(dir, entry.name) });
    }
  });
  await forEachSessionFile(files, async file => {
    try {
      const { size, mtimeMs } = await fs.promises.stat(file.filePath);
      file.size = size;
      file.mtimeMs = mtimeMs;
    }
    catch (_) { file.mtimeMs = 0; }
  });
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sessions = new Map();
  for (const file of files) {
    if (sessions.size >= limit) break;
    if (!file.mtimeMs || sessions.has(file.id)) continue;
    const chunk = 131072;
    const head = await readSessionLines(file.filePath, chunk);
    // Renames are appended, often well after the first turn.
    const lines = file.size > chunk ? head.concat(await readSessionLines(file.filePath, chunk, file.size - chunk)) : head;
    let title = "", cwd = "";
    for (const event of claudeEvents(lines, file.id)) {
      if (!cwd && typeof event.cwd === "string" && path.isAbsolute(event.cwd)) cwd = stripWindowsExtendedPrefix(event.cwd);
      if (event.type === "custom-title" && typeof event.customTitle === "string") title = cleanSessionTitle(event.customTitle);
      if (!title && event.type === "user") title = cleanSessionTitle(claudeText(event));
    }
    if (!cwd) continue;
    const dateLabel = new Date(file.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
    sessions.set(file.id, { id: file.id, filePath: file.filePath, mtimeMs: file.mtimeMs,
      cwd, dateLabel, title: title || "Claude Code (" + dateLabel + ")" });
  }
  return [...sessions.values()];
}

function readClaudeSessionSnapshot(filePath, id) {
  const messages = [];
  if (!isClaudeTranscript(filePath, id)) return { messages };
  const lines = readTailTextUtf8(filePath, 4 * 1024 * 1024).split(/\r?\n/);
  for (const event of claudeEvents(lines, id)) {
    const content = claudeText(event);
    if (content && !(event.type === "assistant" && webCommand(content))) messages.push({ role: event.type, content });
  }
  return { messages: messages.slice(-CHAT_PAGE_SIZE) };
}

module.exports = {
  CLAUDE_SESSION_ID,
  claudeText,
  isClaudeTranscript,
  readClaudeSessionSnapshot,
  scanClaudeSessions,
};
