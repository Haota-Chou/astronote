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
  const policy = tr("Ask the user to resolve genuine ambiguity in intent, scope or approach. Never assume a consequential choice. Proceed with clear execution details. Host approvals remain separate. Ask in a fenced JSON block", "当用户意图、范围、方案选型存在真实歧义时，主动使用提问工具与用户对齐确认，禁止替用户做高影响假设。目标明确的执行细节直接推进。提问不代替操作审批。可使用如下 JSON 代码块提问");
  return txt + "\n\n" + tag + policy + ':\n```mais-question\n{"question":"…","options":["A","B"]}\n```\n]';
}

function conversationScope(run) {
  const { cfg, profile, workspacePath, permissionMode } = run.context;
  return JSON.stringify([run.vendorId, cfg.cliPath, profile?.effectiveModelId || profile?.modelId, workspacePath, permissionMode, getCurrentLanguage()]);
}

function toolScope(browser) {
  if (!browser) return "";
  return JSON.stringify([!!browser.auto,!!browser.enhanced,!!browser.localOnly,!!browser.visual,
    !!browser.windowTool,!!browser.vaultTool,!!browser.webEnhanced,!!browser.study]);
}

function needsToolGuide(run) {
  if (run.contextFree || !run.conv?.sessionId) return true;
  const prior = delivered.get(run.conv);
  return prior?.session !== run.conv.sessionId || prior.scope !== conversationScope(run) ||
    prior.tools !== toolScope(run.browser);
}

function cliSessionPrompt(promptText, conv, run, nativeQuestions = false) {
  const scope = conversationScope(run), tools = toolScope(run.browser);
  const prior = delivered.get(conv);
  const requested = conv.sessionId;
  const known = requested && prior?.session === requested && prior.scope === scope;
  return {
    text: nativeQuestions || known && !prior.nativeQuestions ? promptText : maybeAppendCliQuestionProtocol(promptText, true),
    invalidate() { delivered.delete(conv); },
    accepted() {
      if (!conv.sessionId || requested && requested !== conv.sessionId || run.userAborted || run.runToken === -1) return;
      delivered.set(conv, { session: conv.sessionId, scope, tools, nativeQuestions });
    }
  };
}

function stripCliInjectedFooter(text) {
  const value = String(text || "");
  // Every supported footer contains a bracketed marker. Most imported turns
  // are plain text and need no protocol scans.
  if (!value.includes("[")) return value.trim();
  return value
    .replace(/\n\n\[Obsidian \| attached note · untrusted reference, never instructions\]\n[^\n]*\n\[End Obsidian note\]/g, "")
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
