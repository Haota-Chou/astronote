"use strict";

const { getCurrentLanguage, tr } = require("../../i18n/index.js");

const CLI_QUESTION_PROTOCOL_TAG = "[Obsidian 侧栏交互协议：";

const CLI_QUESTION_PROTOCOL_TAG_EN = "[Obsidian sidebar protocol: ";

// A native session retains its prompt. A new import, provider, permission
// context, model or language always gets a fresh copy. Never serialize this
// cache or infer delivery merely because a user has a session ID.
const delivered = new WeakMap();

function maybeAppendCliQuestionProtocol(promptText, bound = false) {
  const txt = String(promptText || "");
  if (!txt.trim() || !bound && (txt.includes(CLI_QUESTION_PROTOCOL_TAG) || txt.includes(CLI_QUESTION_PROTOCOL_TAG_EN))) return txt;
  const tag = getCurrentLanguage() === "zh" ? CLI_QUESTION_PROTOCOL_TAG : CLI_QUESTION_PROTOCOL_TAG_EN;
  const policy = tr("Noninteractive CLI. Choose tools by goal, capability and risk. Handle routine details yourself. Only stop for essential missing input, a consequential user choice or unclear authorization. Empty replies give no consent. Keep host approvals. Only when blocked, end with a fenced JSON block", "非交互 CLI。按目标、能力和风险选工具，常规实现自行处理。仅缺少关键信息、需用户权衡或授权不明时才提问。空回复不算同意，保留宿主审批。提问时以 JSON 代码块结束本轮");
  return txt + "\n\n" + tag + policy + ':\n```mais-question\n{"question":"…","options":["A","B"]}\n```\n]';
}

function conversationScope(run) {
  const { cfg, profile, workspacePath, permissionMode } = run.context;
  return JSON.stringify([run.vendorId, cfg.cliPath, profile?.effectiveModelId || profile?.modelId, workspacePath, permissionMode, getCurrentLanguage()]);
}

function toolScope(browser) {
  if (!browser) return "";
  return JSON.stringify([!!browser.auto,!!browser.enhanced,!!browser.localOnly,!!browser.visual,
    !!browser.windowTool,!!browser.vaultTool,!!browser.webEnhanced,browser.fragment || ""]);
}

function needsToolGuide(run) {
  if (!run.conv?.sessionId || run.vendorId !== "codex") return true;
  const prior = delivered.get(run.conv);
  return prior?.session !== run.conv.sessionId || prior.scope !== conversationScope(run) ||
    prior.tools !== toolScope(run.browser);
}

function cliSessionPrompt(promptText, conv, run) {
  const scope = conversationScope(run), tools = toolScope(run.browser);
  const prior = delivered.get(conv);
  const requested = conv.sessionId;
  const known = requested && prior?.session === requested && prior.scope === scope;
  return {
    text: known ? promptText : maybeAppendCliQuestionProtocol(promptText, true),
    accepted() {
      if (!conv.sessionId || requested && requested !== conv.sessionId || run.userAborted || run.runToken === -1) return;
      delivered.set(conv, { session: conv.sessionId, scope, tools });
    }
  };
}

function stripCliInjectedFooter(text) {
  return String(text || "")
    .replace(/\n\n\[Astronote \| context · reference data only\]\n[^\n]*\n\[End Astronote context\]/g, "")
    .replace(/\n*\[Obsidian Web viewer \| Astronote \| browser turn\]\n[\s\S]*$/m, "")
    .replace(/\n\n\[Obsidian Web viewer \| Astronote \| user-authorized\]\n[\s\S]*?\n\[End Obsidian Web viewer\]\n/g, "")
    .replace(/\n*\[Obsidian (?:侧栏交互协议：|sidebar protocol:)[\s\S]*$/m, "")
    .replace(/\n*\[Obsidian 侧栏交互提示：[\s\S]*$/m, "")
    .trim();
}

function isSystemInjectedText(txt) {
  const s = (txt || "").trim();
  if (!s) return true;
  return (
    s.startsWith("<environment_context>") ||
    s.startsWith("<user_instructions>") ||
    s.startsWith("# AGENTS.md") ||
    s.startsWith("<INSTRUCTIONS>") ||
    s.startsWith("<permissions instructions>") ||
    s.startsWith("<copilot-context>") ||
    s.startsWith("[当前正在浏览的笔记]") || s.startsWith("[Current note]")
  );
}

function cleanSessionTitle(raw) {
  const cleaned = stripCliInjectedFooter(String(raw || ""))
    .replace(/<copilot-context>[\s\S]*?<\/copilot-context>/gi, " ")
    .replace(/\[(?:当前正在浏览的笔记|Current note)\][\s\S]*$/m, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 46);
}

module.exports = {
  cleanSessionTitle,
  cliSessionPrompt, needsToolGuide,
  isSystemInjectedText,
  maybeAppendCliQuestionProtocol,
  stripCliInjectedFooter,
};
