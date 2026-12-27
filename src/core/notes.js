"use strict";

const { attachmentSource, sourceLabel, uniqueSources, validBox } = require("./sources.js");
const { RUN_FAILED, tr } = require("../i18n/index.js");
const { parseQuestionBlocksFromText } = require("./questions.js");

function markdownSource(s) {
  const loc = s.page ? "#page=" + s.page : "";
  const label = sourceLabel(s).replace(/[[\]|]/g, " ");
  const link = s.external || /[#|[\]^]/.test(s.path)
    ? label : "[[" + s.path + loc + "|" + label + "]]";
  const excerpt = (s.excerpt || "").replace(/\s+/g, " ").slice(0, 240);
  const region = s.page && validBox(s.box)
    ? " · (" + s.box.slice(0, 2).map(n => n / 100 + "%").join(", ") + ")–(" + s.box.slice(2).map(n => n / 100 + "%").join(", ") + ")" : "";
  return "- " + link + region + (excerpt ? " — " + excerpt.replace(/([\\*_[\]<>!])/g, "\\$1") : "");
}

function researchTurns(conv) {
  const turns = [];
  let turn;
  for (const msg of conv.messages || []) {
    if (!msg || !["user", "assistant"].includes(msg.role)) continue;
    if (msg.role === "user" || !turn) {
      turn = { question: "", answers: [], sources: [] };
      turns.push(turn);
    }
    const text = String(msg.content || "").trim();
    if (msg.role === "user") {
      turn.question = text;
      turn.sources.push(...(msg.attachments || []).map(attachmentSource));
    } else if (!RUN_FAILED.test(text)) {
      const clean = parseQuestionBlocksFromText(text).cleanText.trim();
      if (clean) turn.answers.push(clean);
      turn.sources.push(...(msg.sources || []));
    }
  }
  return turns.filter(t => t.answers.length > 0).map(t => ({ ...t, sources: uniqueSources(t.sources) }));
}

function turnSummary(t, index) {
  const label = (t.question || t.answers[0]).replace(/\s+/g, " ").replace(/[#[\]|<>*^~]/g, "").trim().slice(0, 62);
  return String(index + 1) + ". " + label;
}

// Local conversion only. Never serialize API keys, CLI paths, traces, hidden reasoning or image bytes.
function researchMarkdown(title, turns) {
  const lines = ["# " + title, ""];
  const links = uniqueSources(turns.flatMap(t => t.sources));
  if (links.length) lines.push("## " + tr("Related sources", "相关来源"), "", ...links.map(markdownSource), "");
  if (turns.length > 1) {
    lines.push("## " + tr("Questions", "问题索引"), "");
    turns.forEach((t, i) => lines.push("- [[#" + turnSummary(t, i) + "]]"));
    lines.push("");
  }
  turns.forEach((t, i) => {
    lines.push("## " + turnSummary(t, i), "");
    if (t.question) lines.push(...t.question.split(/\r?\n/).map(s => "> " + s), "");
    lines.push(...t.answers, "");
    if (t.sources.length && turns.length > 1) lines.push(...t.sources.map(markdownSource), "");
  });
  return lines.join("\n");
}

function safeNoteTitle(value) {
  const title = String(value || "").replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, " ").replace(/\s+/g, " ")
    .trim().slice(0, 88).replace(/\.md$/i, "").replace(/^\.+|[. ]+$/g, "").trim();
  return title && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(title) ? title : "Astronote";
}

module.exports = { markdownSource, researchMarkdown, researchTurns, safeNoteTitle, turnSummary };
