"use strict";

// Compatible endpoints use different switches and different meanings of
// "none". Keep this conversion independent of transport and permission logic.
function applyReasoning(body, vendor, profile) {
  const { reasoningMode: mode, effectiveEffort: effort, thinkingEnabled, levels } = profile;
  if (mode === "toggle") {
    if (["deepseek", "glm", "kimi", "minimax", "doubao"].includes(vendor)) {
      body.thinking = { type: thinkingEnabled ? "enabled" : "disabled" };
    } else if (vendor === "qwen") {
      body.enable_thinking = Boolean(thinkingEnabled);
    } else if (vendor === "ollama" && !thinkingEnabled) {
      body.reasoning_effort = "none";
    }
    return;
  }
  if (mode !== "slider") return;
  if (vendor === "minimax" && levels?.includes("adaptive")) {
    body.thinking = { type: effort === "none" ? "disabled" : effort };
  } else if (vendor === "glm" || vendor === "minimax" || vendor === "deepseek") {
    if (effort === "none" && vendor !== "glm") {
      body.thinking = { type: "disabled" };
    } else {
      body.thinking = { type: "enabled" };
      body.reasoning_effort = effort;
    }
  } else if (effort && (vendor === "antigravity" || vendor === "grok")) {
    body.reasoning_effort = effort;
  } else if (vendor === "openrouter" && effort) {
    body.reasoning = effort === "none" ? { excluded: true } : { effort };
  }
}

module.exports = { applyReasoning };
