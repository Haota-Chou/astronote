"use strict";

// Display compatibility for older transcripts and agents that send an ordinary
// question with a trailing list. This never grants authority, stops a turn,
// modifies the transcript, or treats arbitrary Markdown as a native request.
function listedQuestion(source) {
  if (typeof source !== "string" || !source.includes("\n") || source.length > 16384) return null;
  const lines = source.trimEnd().split(/\r?\n/);
  const options = [];
  let marker = "";
  while (lines.length) {
    const m = lines.at(-1).match(/^ {0,2}([-*+•](?=\s)|\d{1,2}[.)](?=\s)|\d{1,2}、)\s*(.+)$/u);
    if (!m) break;
    const family = m[1].length > 1 ? m[1].slice(-1) : m[1];
    const label = m[2].trim();
    // Preserve rich formatting and actual links as rendered Markdown.
    if (!label || options.length === 12 || label.length > 500 || marker && marker !== family ||
        /[\u0000-\u001f\u0060<>\[\]]|\*\*|:\/\//u.test(label)) return null;
    marker = family;
    options.push({ label });
    lines.pop();
  }
  if (options.length < 2 || new Set(options.map(o => o.label)).size !== options.length) return null;
  const prefix = lines.join("\n").trimEnd();
  const cut = prefix.lastIndexOf("\n");
  const question = prefix.slice(cut + 1).trim();
  if (/\x60{3}|~{3}|(?:^|\n)(?: {4}|\t| {0,3}>)/.test(prefix) ||
      !/[?？]|(?:请选择|供你选择|請選擇|choose one|pick one)[:：]$/iu.test(question) ||
      /[\u0060<>\[\]]|:\/\//.test(question) || question.length > 600) return null;
  return { introduction: cut < 0 ? "" : prefix.slice(0,cut).trimEnd(), spec:{question, options:options.reverse()} };
}

function answerSummary(spec, answer) {
  const multiple = spec.questions?.length > 1;
  return [answer.selected.join(multiple ? "；" : "、"),answer.note].filter(Boolean).join(multiple ? "；" : " · ");
}

// Replace only the suffix that this exact question wrote and the user has
// not touched. A newly typed draft must survive every click.
function mergeChoice(text, previous, next, same) {
  const base = same && previous && previous.value === text ? previous.base : text;
  return { base, value: base + (base && !base.endsWith("\n") ? "\n" : "") + next };
}

module.exports = { listedQuestion, answerSummary, mergeChoice };
