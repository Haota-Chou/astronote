"use strict";

const { nativeTurn } = require("./session.js");
const { toolTransport } = require("../../infrastructure/cli/channel.js");
const { toolBudget } = require("./tool-budget.js");
const { installedCli } = require("../../infrastructure/cli/diagnostics.js");
const { resolveCodexBinary } = require("../../infrastructure/cli/launch.js");
const path = require("path");
const os = require("os");
const { buildCodexArgs } = require("../arguments.js");
const { tr } = require("../../i18n/index.js");
const {
  extractCodexFileChangeSummary,
  formatAgyToolLabel,
  formatToolArgsPreview,
  formatToolResultPreview,
  inferLiveStepKind,
} = require("../../core/tools/format.js");
const { extractQuestionFromToolCall, normalizeQuestionSpec, parseQuestionBlocksFromText } = require("../../core/questions.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const fs = require("fs");
const {
  extractLatestCodexTurnQuestion,
  findCodexRolloutPathBySessionId,
  readCodexSessionSnapshotAsync,
} = require("./history.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");

async function runCodexTurn(view, conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
  const { cfg, workspacePath, profile, permissionMode } = liveHooks.runCtx.context;
  const bin = resolveCodexBinary(cfg.cliPath);
  if (view.nativeSessions) {
    const result = await nativeTurn(view,conv,bin,promptText,imagePaths,setLiveStatus,onStreamDelta,turnStartMs,liveHooks);
    if (result) return result;
    await toolTransport(liveHooks);
  }
  const continuing = !!conv.sessionId;
  const protocol = cliSessionPrompt(promptText, conv, liveHooks.runCtx);
  const tmpOut = path.join(os.tmpdir(), `obsidian-codex-${Date.now()}-${liveHooks.runCtx.runToken}-${Math.random().toString(36).slice(2)}.txt`);

  const args = buildCodexArgs({
    workspacePath,
    sessionId: conv.sessionId,
    model: cfg.model ? profile.modelId : "",
    reasoningEffort: profile.effectiveEffort || "",
    fastMode: profile.supportsFastMode ? profile.fastMode : null,
    fastTierId: profile.fastTierId,
    permissionMode,
    imagePaths,
    tmpOut
  });

  const isolated = liveHooks.runCtx.contextFree===true;
  if (isolated) args.splice(1,0,"--ephemeral");
  const transport = liveHooks.runCtx.browser?.transport;
  // Scope the bearer credential to the MCP client. Preserve the user's
  // existing filters, including older shell_environment_policy settings.
  if (transport) {
    const policy = toolBudget(workspacePath);
    transport.outputBytes = policy.bytes;
    if (policy.config) args.splice(1, 0, "-c", policy.config);
    args.splice(1, 0, "-c", transport.config, "-c", 'shell_environment_policy.set.ASTRONOTE_WEB_TOKEN=""');
  }
  liveHooks.runCtx.inspectProtocol?.(protocol.text.slice(promptText.length),!!conv.sessionId,installedCli(cfg.cliPath));

  let finalText = "";
  let lastError = "";
  let turnFailure = "";
  let capturedQuestion = null;
  let firstTokenMs = 0;
  let turnUsage = null;
  const trace = [];
  const reasoningParts = [];
  const seenReasoningById = new Map();
  let anonymousStepSeq = 0;

  const resolveCodexStepId = (item) => {
    if (item && item.id) return `codex:${item.id}`;
    return `codex:anon-${++anonymousStepSeq}`;
  };

  const handleLine = (line) => {
    if (liveHooks?.isCurrent && !liveHooks.isCurrent()) return;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch (_) {
      return;
    }
    liveHooks.runCtx.inspectCli?.(ev);
    // The tab controller records each visited page with its actual title.
    // Never duplicate its tool arguments or raw results in workspace history.
    if (transport && ev.item?.type === "mcp_tool_call" && ev.item.server === "astronote_web" &&
        ["obsidian_browser","obsidian_vault","obsidian_computer","read_attachment"].includes(ev.item.tool)) {
      if (ev.item.tool !== "obsidian_browser") return;
      if (ev.type === "item.completed" && (ev.item.error || ev.item.status === "failed")) {
        liveHooks.runCtx.browser.trace.push(tr("Page unavailable", "网页不可用"));
      }
      return;
    }
    // With --json, stderr also contains warnings on successful turns.
    // An error may be retried, whereas turn.failed is terminal.
    if (ev.type === "error") {
      lastError = String(ev.message || ev.error?.message || "").trim() || lastError;
    } else if (ev.type === "turn.failed") {
      turnFailure = String(ev.error?.message || ev.message || "").trim() || lastError || tr("Codex turn failed", "Codex 本轮执行失败");
    } else if (ev.type === "thread.started" && ev.thread_id) {
      conv.sessionId = ev.thread_id;
      conv.sourceCwd = workspacePath;
      if (liveHooks && !continuing) {
        liveHooks.addStep({
          id: "codex-thread",
          kind: "plan",
          title: tr("Codex session connected", "Codex 会话已连接"),
          detail: String(ev.thread_id).slice(0, 8),
          status: "done"
        });
      }
    } else if (ev.type === "turn.started") {
      setLiveStatus(tr("Codex is planning…", "Codex 正在思考与规划…"));
      if (liveHooks) {
        liveHooks.startStep({ id: "codex-plan", kind: "plan", title: tr("Analyze task and plan steps", "分析任务与规划步骤") });
      }
    } else if (ev.type === "turn.completed" && ev.usage) {
      turnUsage = ev.usage;
      if (liveHooks) liveHooks.finishAllRunning("done");
    } else if (ev.type === "item.started" && ev.item) {
      if (liveHooks) liveHooks.finishStep("codex-plan", { status: "done" });
      const stepId = resolveCodexStepId(ev.item);
      if (ev.item.type === "command_execution" && ev.item.command) {
        setLiveStatus(tr("Run command: {0}", "执行命令：{0}", String(ev.item.command).slice(0, 42)));
        if (liveHooks) {
          liveHooks.startStep({
            id: stepId,
            kind: "command",
            title: tr("Run command", "执行命令"),
            detail: String(ev.item.command)
          });
        }
      } else if (ev.item.type === "file_change") {
        const summary = extractCodexFileChangeSummary(ev.item);
        setLiveStatus(tr("Edit file: {0}", "修改文件：{0}", summary.slice(0, 40)));
        if (liveHooks) {
          liveHooks.startStep({
            id: stepId,
            kind: "file",
            title: tr("Edit file", "修改文件"),
            detail: summary
          });
        }
      } else if (ev.item.type === "reasoning") {
        setLiveStatus(tr("Reasoning…", "正在深度推理…"));
      } else {
        const tcQuestion = extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
        const inlineSpec =
          tcQuestion ||
          (Array.isArray(ev.item.questions) && ev.item.questions.length > 0
            ? normalizeQuestionSpec({ questions: ev.item.questions })
            : null);
        if (inlineSpec) {
          capturedQuestion = inlineSpec;
          if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(inlineSpec, { haltCliForUserChoice: true });
        } else if (ev.item.type && ev.item.type !== "agent_message" && ev.item.type !== "user_message") {
          const label = ev.item.tool || ev.item.name || formatAgyToolLabel(ev.item.type);
          const detail = formatToolArgsPreview(ev.item.arguments || ev.item.query || ev.item.input || ev.item.command || "");
          setLiveStatus(tr("Run: {0}", "执行：{0}", String(label).slice(0, 36)));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: inferLiveStepKind(ev.item.type),
              title: label,
              detail
            });
          }
        }
      }
    } else if (ev.type === "item.updated" && ev.item) {
      const updSpec =
        (Array.isArray(ev.item.questions) && ev.item.questions.length > 0
          ? normalizeQuestionSpec({ questions: ev.item.questions })
          : null) ||
        extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
      if (updSpec) {
        capturedQuestion = updSpec;
        if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(updSpec, { haltCliForUserChoice: true });
      }
      if (ev.item.type === "reasoning") {
        const rKey = ev.item.id || "default";
        const nextText = typeof ev.item.text === "string" ? ev.item.text : "";
        const deltaText = typeof ev.delta === "string" ? ev.delta : "";
        if (nextText) {
          const prevLen = seenReasoningById.get(rKey) || 0;
          const added = nextText.length > prevLen ? nextText.slice(prevLen) : "";
          seenReasoningById.set(rKey, nextText.length);
          if (added && liveHooks) liveHooks.appendReasoning(added);
        } else if (deltaText && liveHooks) {
          liveHooks.appendReasoning(deltaText);
        }
      } else if (ev.item.type === "agent_message" && ev.item.text) {
        if (!firstTokenMs) firstTokenMs = Date.now();
        finalText = ev.item.text;
        if (onStreamDelta) onStreamDelta(finalText);
      }
    } else if (ev.type === "item.completed" && ev.item) {
      if (liveHooks) liveHooks.finishStep("codex-plan", { status: "done" });
      const stepId = resolveCodexStepId(ev.item);
      const doneTcQuestion = extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
      if (ev.item.type === "agent_message" && ev.item.text) {
        if (!firstTokenMs) firstTokenMs = Date.now();
        finalText = ev.item.text;
        if (onStreamDelta) onStreamDelta(finalText);
        setLiveStatus(tr("Codex is responding…", "Codex 正在输出回复…"));
        if (liveHooks) liveHooks.finishAllRunning("done");
      } else if (doneTcQuestion || (Array.isArray(ev.item.questions) && ev.item.questions.length > 0)) {
        const spec = doneTcQuestion || normalizeQuestionSpec({ questions: ev.item.questions });
        if (spec) {
          capturedQuestion = spec;
          if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(spec, { haltCliForUserChoice: true });
        }
      } else if (ev.item.type === "reasoning" && ev.item.text) {
        reasoningParts.push(ev.item.text);
        const rKey = ev.item.id || "default";
        const prevLen = seenReasoningById.get(rKey) || 0;
        const tail = ev.item.text.length > prevLen ? ev.item.text.slice(prevLen) : "";
        seenReasoningById.set(rKey, ev.item.text.length);
        if (liveHooks && (tail || prevLen === 0)) {
          liveHooks.appendReasoning(`${tail || ev.item.text}\n\n`);
        }
      } else if (ev.item.type === "command_execution" && ev.item.command) {
        trace.push(tr("Command: {0}", "执行命令: {0}", ev.item.command));
        const exitCode = typeof ev.item.exit_code === "number" ? ev.item.exit_code : 0;
        const outRaw = ev.item.aggregated_output || ev.item.output || "";
        const outPreview = outRaw
          ? formatToolResultPreview(String(outRaw))
          : exitCode !== 0
          ? tr("Exit code {0}", "退出码 {0}", exitCode)
          : "";
        if (liveHooks) {
          liveHooks.finishStep(stepId, {
            status: exitCode !== 0 ? "error" : "done",
            title: tr("Run command", "执行命令"),
            detail: String(ev.item.command),
            outputPreview: outPreview
          });
        }
      } else if (ev.item.type === "file_change") {
        const summary = extractCodexFileChangeSummary(ev.item);
        trace.push(tr("File changes: {0}", "文件修改: {0}", summary));
        setLiveStatus(tr("File changes complete", "已完成文件修改…"));
        if (liveHooks) {
          liveHooks.finishStep(stepId, {
            status: "done",
            title: tr("Edit file", "修改文件"),
            detail: summary
          });
        }
      } else if (ev.item.type && ev.item.type !== "user_message") {
        const label = ev.item.tool || ev.item.name || formatAgyToolLabel(ev.item.type);
        const detail = formatToolArgsPreview(ev.item.arguments || ev.item.query || ev.item.input || "");
        trace.push(`${label}${detail ? `: ${detail}` : ""}`);
        if (liveHooks) {
          liveHooks.finishStep(stepId, {
            status: ev.item.error ? "error" : "done",
            title: label,
            detail,
            outputPreview: ev.item.error ? formatToolResultPreview(ev.item.error) : ""
          });
        }
      }
    }
  };

  const res = await view.spawnCliCommand(
    bin,
    args,
    workspacePath,
    protocol.text,
    handleLine,
    undefined,
    liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null
  );
  const endMs = Date.now();

  if (fs.existsSync(tmpOut)) {
    try {
      const fromFile = fs.readFileSync(tmpOut, "utf8").trim();
      if (fromFile) finalText = fromFile;
      fs.unlinkSync(tmpOut);
    } catch (_) { /* Temporary files may already have been removed. */ }
  }

  if (liveHooks?.isCurrent && !liveHooks.isCurrent()) return;
  if (!isolated && !capturedQuestion && !parseQuestionBlocksFromText(finalText).questionSpec && conv.sessionId) {
    capturedQuestion = extractLatestCodexTurnQuestion(conv.sessionId, turnStartMs);
  }

  let telemetry = null;
  if (!isolated && conv.sessionId) {
    const rolloutPath = findCodexRolloutPathBySessionId(conv.sessionId);
    if (rolloutPath) {
      conv.sourceFile = rolloutPath;
      const current = () => !view._closed && (!liveHooks?.isCurrent || liveHooks.isCurrent());
      const snap = await readCodexSessionSnapshotAsync(rolloutPath, 8, view.codexModels, view._codexLog, current);
      if (!current()) return;
      if (snap && snap.telemetry) {
        telemetry = snap.telemetry;
      }
    }
  }
  if (turnUsage) {
    const reportedCtxMax = telemetry ? telemetry.ctxMax : 0;
    telemetry = buildTurnTelemetry({
      vendorId: "codex",
      modelId: profile.modelId,
      codexCatalog: view.codexModels,
      inputTokens: Number(turnUsage.input_tokens || 0),
      cacheReadTokens: Number(turnUsage.cached_input_tokens || 0),
      cacheIncludedInInput: true,
      outputTokens: Number(turnUsage.output_tokens || 0),
      reasoningTokens: Number(turnUsage.reasoning_output_tokens || 0),
      contextWindow: reportedCtxMax,
      startMs: turnStartMs,
      firstTokenMs,
      endMs,
      estimated: false
    });
  } else if (telemetry) {
    telemetry.durationSec = Math.max(0.05, (endMs - turnStartMs) / 1000);
    if (telemetry.outputTokens > 0) {
      telemetry.outTokPerSec = Math.min(9999, telemetry.outputTokens / telemetry.durationSec);
    }
  }

  if (turnFailure || (res.code !== 0 && !capturedQuestion)) {
    throw new Error(turnFailure || lastError || res.stderr.trim() || tr("Codex exited with code {0}", "Codex 退出码 {0}", res.code));
  }
  if (!finalText && !capturedQuestion) finalText = tr("(Codex returned no text)", "(Codex 未返回文本)");

  if (res.code === 0) protocol.accepted();
  return {
    content: finalText,
    reasoning: reasoningParts.join("\n\n").trim(),
    toolTrace: trace,
    telemetry,
    questionSpec: capturedQuestion || null
  };
}

module.exports = { runCodexTurn };
