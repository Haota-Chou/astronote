"use strict";


function normalizeSingleQuestionItem(item) {
  if (!item || typeof item !== "object") return null;
  const field = value => typeof value === "string" ? value.trim() : "";
  const q = field(item.question || item.title || item.prompt);
  const rawOpts = Array.isArray(item.options) ? item.options : [];
  const options = rawOpts
    .map((o) => {
      let lbl = "";
      let desc = "";
      if (typeof o === "string") {
        lbl = o.trim();
      } else if (o && typeof o === "object") {
        lbl = field(o.label || o.title || o.text);
        desc = field(o.description);
      }
      if (!lbl) return "";
      let recommended = Boolean(o && typeof o === "object" && o.recommended);
      const recPrefix = lbl.match(/^\s*(?:\(Recommended\)|（推荐）|\[推荐\])\s*/i);
      if (recPrefix) {
        recommended = true;
        lbl = lbl.slice(recPrefix[0].length).trim();
        if (!lbl) return "";
      }
      return { label: lbl, ...(desc ? { description: desc } : {}), ...(recommended ? { recommended: true } : {}) };
    })
    .filter(Boolean);
  if (!q) return null;
  return {
    question: q,
    options,
    multi_select: Boolean(item.multi_select ?? item.multiSelect ?? item.is_multi_select)
  };
}

function normalizeQuestionSpec(raw) {
  if (!raw || typeof raw !== "object") return null;
  let items = [];
  if (typeof raw.questions === "string") {
    try {
      const parsedQuestions = JSON.parse(raw.questions);
      if (Array.isArray(parsedQuestions)) items = parsedQuestions;
    } catch (_) { /* Leave the question list empty for validation. */ }
  } else if (Array.isArray(raw.questions)) {
    items = raw.questions;
  } else {
    items = [raw];
  }
  const normalizedList = items.map(normalizeSingleQuestionItem).filter(Boolean);
  if (normalizedList.length === 0) return null;
  const first = normalizedList[0];
  return {
    question: first.question,
    options: first.options,
    multi_select: first.multi_select,
    ...(normalizedList.length > 1 ? { questions: normalizedList } : {})
  };
}

function parseQuestionBlocksFromText(text) {
  const raw = String(text || "");
  const lines = raw.split("\n");
  const remaining = [];
  const questions = [];
  // Recognize complete, top-level Markdown fences only. Skip other fenced
  // blocks as units, including examples containing nested question fences.
  for (let i = 0; i < lines.length;) {
    const open = lines[i].match(/^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)\r?$/);
    if (!open) { remaining.push(lines[i++]); continue; }
    const marker = open[1];
    let end = i + 1;
    for (; end < lines.length; end++) {
      const close = lines[end].match(/^ {0,3}(\x60{3,}|~{3,})[ \t]*\r?$/);
      if (close && close[1].startsWith(marker)) break;
    }
    if (end === lines.length) {
      for (; i < end; i++) remaining.push(lines[i]);
      break;
    }
    let spec;
    if (/^(?:mais-question|question)$/i.test(open[2].trim())) {
      try { spec = normalizeQuestionSpec(JSON.parse(lines.slice(i+1,end).join("\n"))); }
      catch (_) { /* Incomplete or invalid JSON remains ordinary Markdown. */ }
    }
    if (spec) {
      for (const q of spec.questions || [spec]) questions.push(q);
      i = end+1;
    } else {
      for (; i <= end; i++) remaining.push(lines[i]);
    }
  }
  if (!questions.length) return {cleanText:raw,questionSpec:null};
  return {cleanText:remaining.join("\n").trim(),questionSpec:normalizeQuestionSpec({questions})};
}

// Report malformed tool arguments as such. Only the card callback can
// produce a user response. Identical requests remain separate interactions.
function decisionRequest(raw) {
  const spec = normalizeQuestionSpec(raw);
  return spec ? {spec} : {result:{error:"invalid_question",message:"Provide a non-empty question."}};
}

function extractQuestionFromToolCall(name, rawArgs) {
  const n = String(name || "").toLowerCase();
  if (!n) return null;
  if (n !== "ask_question" && n !== "ask_user_question" && n !== "request_user_input" && n !== "request_user_input_async") {
    return null;
  }
  let argObj = rawArgs;
  if (typeof argObj === "string") {
    try {
      argObj = JSON.parse(argObj);
    } catch (_) {
      return null;
    }
  }
  return normalizeQuestionSpec(argObj);
}

module.exports = { decisionRequest, extractQuestionFromToolCall, normalizeQuestionSpec, parseQuestionBlocksFromText };
