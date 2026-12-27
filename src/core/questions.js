"use strict";


function normalizeSingleQuestionItem(item) {
  if (!item || typeof item !== "object") return null;
  const q = String(item.question || item.title || item.prompt || "").trim();
  const rawOpts = Array.isArray(item.options) ? item.options : [];
  const options = rawOpts
    .map((o) => {
      let lbl = "";
      let desc = "";
      if (typeof o === "string") {
        lbl = o.trim();
      } else if (o && typeof o === "object") {
        lbl = String(o.label || o.title || o.text || "").trim();
        desc = o.description ? String(o.description).trim() : "";
      }
      if (!lbl) return "";
      let recommended = Boolean(o && typeof o === "object" && o.recommended);
      const recPrefix = lbl.match(/^\s*(?:\(Recommended\)|（推荐）|\[推荐\])\s*/i);
      if (recPrefix) {
        recommended = true;
        lbl = lbl.slice(recPrefix[0].length).trim();
      }
      return { label: lbl, ...(desc ? { description: desc } : {}), ...(recommended ? { recommended: true } : {}) };
    })
    .filter(Boolean);
  if (!q || options.length === 0) return null;
  return {
    question: q,
    options,
    multi_select: Boolean(item.multi_select ?? item.is_multi_select)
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
  const re = /```(?:mais-question|question)\s*\r?\n([\s\S]*?)```/i;
  const m = raw.match(re);
  if (!m) return { cleanText: raw, questionSpec: null };
  try {
    const parsed = normalizeQuestionSpec(JSON.parse(m[1].trim()));
    if (parsed) {
      const cleanText = raw.replace(m[0], "").trim();
      return { cleanText, questionSpec: parsed };
    }
  } catch (_) { /* Preserve the original message when the block is malformed. */ }
  return { cleanText: raw, questionSpec: null };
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

module.exports = { extractQuestionFromToolCall, normalizeQuestionSpec, parseQuestionBlocksFromText };
