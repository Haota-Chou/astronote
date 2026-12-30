"use strict";

const { buildTurnTelemetry, estimateTokensFromText } = require("../../core/telemetry.js");
const { parseQuestionBlocksFromText } = require("../../core/questions.js");

// One writer and one timer per turn. Keep the last text after teardown so
// interrupt and question handoffs can retain a partial answer.
function turnStream(run, display, started, prompt, current) {
  const { conv, vendorId, context } = run;
  const previous = conv.telemetry;
  const profile = context.profile;
  let firstTokenMs = 0;
  let text = "";
  let input = estimateTokensFromText(prompt);
  let output = 0;
  let timer = null;

  function flush() {
    timer = null;
    if (!current() || !text) return;
    // A streaming example can still contain a question fence. Only the
    // completed reply or a native request may turn it into a blocking card.
    const parsed = parseQuestionBlocksFromText(text);
    display.render(parsed.cleanText, parsed.questionSpec);
  }

  function delta(value) {
    if (!current() || !value) return;
    if (!firstTokenMs) firstTokenMs = Date.now();
    text = String(value);
    output = null;
    if (!timer) timer = window.setTimeout(flush, 75);
  }

  function estimate(endMs, finalText) {
    const live = finalText === undefined;
    const resumed = run.sessionAction && run.sessionAction !== "start";
    const prior = resumed ? (previous?.ctxUsed || 0) + (previous?.outputTokens || 0) : 0;
    const inputTokens = live
      ? run.reportedContext ?? (prior + (run.inputEstimate ?? (previous?.ctxUsed || input)))
      : prior + (run.inputEstimate ?? input);
    if (live && output === null) output = estimateTokensFromText(text);
    return buildTurnTelemetry({
      vendorId, modelId: profile.modelId, codexCatalog: display.catalog(),
      inputTokens, cacheReadTokens: 0, cacheIncludedInInput: false,
      outputTokens: live ? output : estimateTokensFromText(finalText),
      startMs: started, firstTokenMs, endMs, estimated: true
    });
  }

  return {
    delta, estimate, text: () => text,
    include(value) { if (value) input += estimateTokensFromText(value); },
    tick(now) { if (display.visible()) display.telemetry(estimate(now)); },
    stop() {
      if (timer) window.clearTimeout(timer);
      timer = null;
    }
  };
}

function turnHooks(runCtx, isCurrent, present) {
  const forward = name => (...args) => {
    if (isCurrent()) runCtx.liveController[name](...args);
  };
  return {
    runCtx, isCurrent,
    setStatus: forward("setStatus"),
    setPlan: forward("setPlan"),
    startStep: forward("startStep"),
    updateStep: forward("updateStep"),
    finishStep: forward("finishStep"),
    finishAllRunning: forward("finishAllRunning"),
    addStep: forward("addStep"),
    appendReasoning: forward("appendReasoning"),
    onQuestion(spec, opts) { if (isCurrent()) present(spec, opts); }
  };
}

module.exports = { turnStream, turnHooks };
