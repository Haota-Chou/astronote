"use strict";

const { getCurrentLanguage, tr } = require("../../i18n/index.js");

const CLI_QUESTION_PROTOCOL_TAG = "[Obsidian 侧栏交互协议：";

const CLI_QUESTION_PROTOCOL_TAG_EN = "[Obsidian sidebar protocol: ";

function maybeAppendCliQuestionProtocol(promptText) {
  const txt = String(promptText || "");
  if (!txt.trim() || txt.includes(CLI_QUESTION_PROTOCOL_TAG) || txt.includes(CLI_QUESTION_PROTOCOL_TAG_EN)) {
    return txt;
  }
  return tr("{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]", "{0}\n\n{1}当前为非交互 CLI 通道，原生 ask_question / request_user_input 会立即返回空白而非等待用户。存在方案选型或需确认时，严禁假设默认推荐项自行修改文件——请简述分析后输出 ```mais-question JSON 块（单题 {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} 或多题 {\"questions\":[...]}）并立即结束本轮回复，等待用户点选后再续跑。]", txt, getCurrentLanguage() === "zh" ? CLI_QUESTION_PROTOCOL_TAG : CLI_QUESTION_PROTOCOL_TAG_EN);
}

function stripCliInjectedFooter(text) {
  return String(text || "")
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
  isSystemInjectedText,
  maybeAppendCliQuestionProtocol,
  stripCliInjectedFooter,
};
