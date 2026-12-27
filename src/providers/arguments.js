"use strict";

const fs = require("fs");

function mapAgyCliModelId(modelId) {
  const m = String(modelId || "").trim();
  if (!m) return "";
  if (
    /^gemini-4-(neon|carbon|hydrogen)(?:-(low|medium|high|xhigh|max))?$/i.test(m) ||
    /^gemini-pro-orchestrator/i.test(m) ||
    /^claude-(opus|sonnet)-5-5(?:-(low|medium|high))?$/i.test(m)
  ) {
    return m;
  }
  return "";
}

function mapKimiCliModelId(modelId) {
  const m = String(modelId || "").trim();
  if (!m) return "";
  if (m.startsWith("kimi-code/")) return m;
  if (m === "kimi-k3.1-pro") return "kimi-code/k3.1-pro";
  if (m === "kimi-k3.1-pro-highspeed") return "kimi-code/k3.1-pro-highspeed";
  if (m === "kimi-k3") return "kimi-code/k3";
  if (m === "kimi-k3-256k") return "kimi-code/k3-256k";
  return m;
}

function buildAgyArgs({
  prompt,
  model,
  reasoningEffort,
  permissionMode,
  sessionId,
  outputFormat = "stream-json"
}) {
  const args = [];
  if (sessionId) {
    args.push("--conversation", sessionId);
  }
  const cliModel = mapAgyCliModelId(model);
  if (cliModel) {
    args.push("--model", cliModel);
  }
  if (reasoningEffort && reasoningEffort !== "default") {
    const mappedEffort = reasoningEffort === "minimal" ? "low" : reasoningEffort;
    if (["low", "medium", "high", "xhigh", "max"].includes(mappedEffort)) {
      args.push("--effort", mappedEffort);
    }
  }
  if (permissionMode === "workspace-write") {
    args.push("--mode", "accept-edits");
  } else if (permissionMode !== "full-access") {
    args.push("--mode", "plan");
  } else if (permissionMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  }
  args.push("-p", prompt || "", "--output-format", outputFormat || "stream-json");
  return args;
}

function buildKimiArgs({
  permissionMode = "read-only",
  prompt,
  model,
  sessionId,
  outputFormat = "stream-json"
}) {
  const args = [];
  if (permissionMode !== "workspace-write" && permissionMode !== "full-access") args.push("--plan");
  if (sessionId) {
    args.push("--session", sessionId);
  }
  const cliModel = mapKimiCliModelId(model);
  if (cliModel) {
    args.push("-m", cliModel);
  }
  args.push("-p", prompt || "", "--output-format", outputFormat || "stream-json");
  return args;
}

function permissionToCodexSandbox(permissionMode) {
  if (permissionMode === "full-access") return "danger-full-access";
  return permissionMode === "workspace-write" ? "workspace-write" : "read-only";
}

function buildCodexArgs({
  workspacePath,
  sessionId,
  model,
  reasoningEffort,
  fastMode,
  fastTierId,
  permissionMode,
  imagePaths,
  tmpOut
}) {
  const sandbox = permissionToCodexSandbox(permissionMode);
  const args = ["exec"];

  if (sessionId) {
    args.push(
      "resume",
      "--skip-git-repo-check",
      "-c",
      `sandbox_mode="${sandbox}"`,
      "--json",
      "-o",
      tmpOut
    );
    if (model && model.trim()) args.push("-m", model.trim());
    if (reasoningEffort && reasoningEffort !== "default") {
      args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
    }
    if (fastMode === true) {
      args.push("-c", `service_tier="${fastTierId || "priority"}"`);
    } else if (fastMode === false) {
      args.push("-c", 'service_tier="default"');
    }
    for (const imgPath of imagePaths || []) {
      if (imgPath && fs.existsSync(imgPath)) {
        args.push("-i", imgPath);
      }
    }
    args.push(sessionId, "-");
  } else {
    args.push(
      "-C",
      workspacePath,
      "--skip-git-repo-check",
      "-s",
      sandbox,
      "--json",
      "-o",
      tmpOut
    );
    if (model && model.trim()) args.push("-m", model.trim());
    if (reasoningEffort && reasoningEffort !== "default") {
      args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
    }
    if (fastMode === true) {
      args.push("-c", `service_tier="${fastTierId || "priority"}"`);
    } else if (fastMode === false) {
      args.push("-c", 'service_tier="default"');
    }
    for (const imgPath of imagePaths || []) {
      if (imgPath && fs.existsSync(imgPath)) {
        args.push("-i", imgPath);
      }
    }
    args.push("-");
  }
  return args;
}

module.exports = { buildAgyArgs, buildCodexArgs, buildKimiArgs };
