"use strict";

const { test, assert, ctx, noop } = require("../fixture.cjs");
const { apiTurnTools } = ctx.bundledModules["providers/api-tools.js"];
const { applyReasoning } = require("../../src/providers/openai/reasoning.js");

test("compatible APIs preserve distinct effort and thinking switches", () => {
  function options(vendor, mode, effort, levels, toggle) {
    const body = {};
    applyReasoning(body, vendor, { reasoningMode: mode, effectiveEffort: effort, levels, thinkingEnabled: toggle });
    return body;
  }
  for (const vendor of ["deepseek", "glm", "kimi", "minimax", "doubao"]) {
    assert.deepEqual(options(vendor, "toggle", "", [], true), { thinking: { type: "enabled" } });
    assert.deepEqual(options(vendor, "toggle", "", [], false), { thinking: { type: "disabled" } });
  }
  assert.deepEqual(options("glm", "slider", "none"), { thinking: { type: "enabled" }, reasoning_effort: "none" });
  assert.deepEqual(options("minimax", "slider", "adaptive", ["adaptive"]), { thinking: { type: "adaptive" } });
  assert.deepEqual(options("minimax", "slider", "high", []), { thinking: { type: "enabled" }, reasoning_effort: "high" });
  assert.deepEqual(options("deepseek", "slider", "none"), { thinking: { type: "disabled" } });
  assert.deepEqual(options("openrouter", "slider", "none"), { reasoning: { excluded: true } });
  assert.deepEqual(options("openrouter", "slider", "high"), { reasoning: { effort: "high" } });
  for (const vendor of ["antigravity", "grok"]) {
    assert.deepEqual(options(vendor, "slider", "high"), { reasoning_effort: "high" });
  }
  assert.deepEqual(options("qwen", "toggle", "", [], false), { enable_thinking: false });
  assert.deepEqual(options("ollama", "toggle", "", [], false), { reasoning_effort: "none" });
  assert.deepEqual(options("unknown", "slider", "none"), {});
});

test("API progress reports an invalid question without prompting and records a real decision once", async () => {
  const started = [], finished = [], prompts = [];
  const hooks = { runCtx: {}, startStep: s => started.push(s.id), finishStep: id => finished.push(id) };
  const ask = async spec => { prompts.push(spec.question); return { answer: "second" }; };
  const { execute, trace } = apiTurnTools({ promptUserQuestionCard: ask }, [], hooks, noop);
  assert.equal((await execute("q1", "ask_user_question", {})).error, "invalid_question");
  assert.equal(trace.length, 0);
  assert.deepEqual(await execute("q2", "ask_user_question", { question: "Destination?", options: ["first", "second"] }), { answer: "second" });
  assert.deepEqual(prompts, ["Destination?"]);
  assert.deepEqual(started, ["q2"]);
  assert.deepEqual(finished, ["q2"]);
  assert.equal(trace.length, 1);
});

test("a cancelled decision cannot produce a successful step or trigger another API tool", async () => {
  const finished = [], writes = [];
  const hooks = { runCtx: {}, startStep: noop, finishStep: id => finished.push(id) };
  let answer;
  const { execute, trace, controller } = apiTurnTools({
    promptUserQuestionCard: () => new Promise(resolve => { answer = resolve; }),
    executeWorkspaceTool: () => writes.push("write")
  }, [], hooks, noop);
  const request = execute("q", "ask_user_question", { question: "Where?" });
  controller.abort();
  answer("there");
  await assert.rejects(request);
  await assert.rejects(() => execute("w", "write_file", {}));
  assert.equal(trace.length, 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(finished, []);
});
