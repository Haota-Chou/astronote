"use strict";


function normalizeSingleQuestionItem(item) {
  if (!item || typeof item !== "object" || item.blocking === false) return null;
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
  if (!q || !options.length || new Set(options.map(o => o.label)).size !== options.length) return null;
  return {
    question: q,
    options,
    multi_select: Boolean(item.multi_select ?? item.is_multi_select)
  };
}

function normalizeQuestionSpec(raw) {
  if (!raw || typeof raw !== "object" || raw.blocking === false) return null;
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
  // A quoted example or an intermediate progress message is not a decision.
  // Keep the legacy fence name for existing native transcripts.
  const unchanged = { cleanText: raw, questionSpec: null };
  const tail = raw.trimEnd();
  if (!tail.endsWith("```")) return unchanged;
  const start = tail.lastIndexOf("```", tail.length - 6);
  if (start < 0 || !/(?:^|\n)[ \t]{0,3}$/.test(tail.slice(0, start))) return unchanged;
  const m = tail.slice(start, -3).match(/^```(?:mais-question|question)[ \t]*\r?\n([\s\S]*)$/i);
  if (!m) return unchanged;
  try {
    const data = JSON.parse(m[1].trim());
    const questionSpec = normalizeQuestionSpec(data);
    if (questionSpec || data?.blocking === false) return { cleanText: tail.slice(0, start).trim(), questionSpec };
  } catch (_) { /* Preserve the original message when the block is malformed. */ }
  return unchanged;
}

function decisionKey(spec) {
  return JSON.stringify((spec.questions || [spec]).map(q =>
    [q.question, q.multi_select, q.options.map(o => o.label).sort()]));
}

function repeatedDecision(spec, run) {
  return !!(spec && run.askedDecisions?.has(decisionKey(spec)));
}

// A provider can suggest its own implementation choice. Never select an
// option for the user, invent consent, or convert a card into host approval.
function decisionRequest(raw, run) {
  const spec = normalizeQuestionSpec(raw);
  const choices = spec?.questions || [spec];
  if (!spec || choices.some(q => q.options.length < 2 || q.options.length > 6)) return { result: {
    skipped: true, approved: false,
    message: "No decision recorded. Handle routine details yourself. Ask only for a blocking decision with distinct options."
  } };
  const prior = run.askedDecisions ||= new Set();
  const key = decisionKey(spec);
  if (prior.has(key)) return { result: {
    skipped: true, approved: false,
    message: "This question was already asked this turn. No new authorization."
  } };
  prior.add(key);
  return { spec };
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

module.exports = { decisionRequest, extractQuestionFromToolCall, normalizeQuestionSpec, parseQuestionBlocksFromText, repeatedDecision };
