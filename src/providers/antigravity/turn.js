"use strict";

const { resolveAgyBinary } = require("../../infrastructure/cli/launch.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const { AGY_ERROR, tr } = require("../../i18n/index.js");
const { buildAgyArgs } = require("../arguments.js");
const { extractQuestionFromToolCall, normalizeQuestionSpec } = require("../../core/questions.js");
const { formatAgyToolLabel, inferLiveStepKind } = require("../../core/tools/format.js");
const { findAgyTranscriptPathBySessionId, readAgySessionSnapshot } = require("./history.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");

async function runAgyTurn(view, conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
  const { cfg, workspacePath, profile, permissionMode } = liveHooks.runCtx.context;
  const protocol = cliSessionPrompt(promptText, conv, liveHooks.runCtx);
  const bin = resolveAgyBinary(cfg.cliPath);

  let finalPrompt = protocol.text;
  if (Array.isArray(imagePaths) && imagePaths.length > 0) {
    const imgList = imagePaths.map((p, idx) => tr("- Image {0}: {1}", "- 图片 {0}: {1}", idx + 1, p)).join("\n");
    finalPrompt += tr("\n\n[Local paths of attached images. Inspect as needed.]\n{0}", "\n\n[附件本地图片路径，请按需查看分析]\n{0}", imgList);
  }

  const args = buildAgyArgs({
    prompt: finalPrompt,
    model: cfg.model ? profile.modelId : "",
    reasoningEffort: profile.effectiveEffort || "",
    permissionMode,
    sessionId: conv.sessionId || "",
    outputFormat: "stream-json"
  });

  let finalText = "";
  let deltaText = "";
  let errorDetail = "";
  let capturedQuestion = null;
  let firstTokenMs = 0;
  let resultUsage = null;
  const hadSessionId = Boolean(conv.sessionId);
  const reasoningParts = [];
  const trace = [];
  const recordedTraceKeys = new Set();

  const handleLine = (line) => {
    if (liveHooks?.isCurrent && !liveHooks.isCurrent()) return;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch (_) {
      return;
    }
    if (ev.conversation_id) {
      conv.sessionId = ev.conversation_id;
      conv.sourceCwd = workspacePath;
    }
    if (ev.error) {
      const msg = typeof ev.error === "string" ? ev.error : ev.error.message || JSON.stringify(ev.error);
      if (msg) errorDetail = msg;
    }
    if (ev.event === "init") {
      setLiveStatus(tr("Gemini CLI connected. Planning…", "Gemini CLI 已连接，正在规划…"));
      if (liveHooks) {
        liveHooks.addStep({
          id: "agy-init",
          kind: "plan",
          title: tr("Antigravity CLI connected", "Antigravity CLI 已连接"),
          detail: ev.conversation_id ? String(ev.conversation_id).slice(0, 8) : "",
          status: "done"
        });
      }
    } else if (ev.event === "step_update" && ev.step_update) {
      const su = ev.step_update;
      if (su.error) {
        const em = typeof su.error === "string" ? su.error : su.error.message || JSON.stringify(su.error);
        if (em) errorDetail = em;
      }
      const suSpec =
        (Array.isArray(su.questions) && su.questions.length > 0
          ? normalizeQuestionSpec({ questions: su.questions })
          : null) ||
        extractQuestionFromToolCall(su.tool_name || su.step_type, su.args || su.input || su);
      if (suSpec) {
        capturedQuestion = suSpec;
        if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(suSpec, { haltCliForUserChoice: true });
      }
      if (su.step_type === "agent_response") {
        if (su.text_delta) {
          if (!firstTokenMs) firstTokenMs = Date.now();
          deltaText += su.text_delta;
          if (onStreamDelta) onStreamDelta(deltaText);
        }
        setLiveStatus(tr("Gemini is responding…", "Gemini 正在生成回复…"));
        if (liveHooks) liveHooks.finishAllRunning("done");
      } else if (su.step_type && /think|reason/i.test(su.step_type)) {
        if (su.text_delta) {
          reasoningParts.push(su.text_delta);
          if (liveHooks) liveHooks.appendReasoning(su.text_delta);
        }
        setLiveStatus(tr("Gemini is reasoning…", "Gemini 正在深度思考…"));
      } else if (su.step_type) {
        const rawName = su.tool_name || su.step_type;
        const label = formatAgyToolLabel(rawName);
        const rawTitle = su.title && su.title !== su.step_type ? String(su.title) : "";
        const rawDetail = rawTitle || su.detail || su.summary || "";
        const stepId = `agy:${su.step_id || su.id || `${su.step_type}:${rawTitle}`}`;
        const stUpper = String(su.state || "").toUpperCase();
        if (stUpper === "DONE" || stUpper === "COMPLETED") {
          const traceEntry = rawDetail ? `${label}: ${rawDetail}` : label;
          if (!recordedTraceKeys.has(stepId)) {
            recordedTraceKeys.add(stepId);
            trace.push(traceEntry);
          }
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: "done",
              title: label,
              detail: rawDetail
            });
          }
        } else if (stUpper === "ERROR" || stUpper === "FAILED") {
          const errStr = su.error ? String(su.error) : rawDetail;
          if (!recordedTraceKeys.has(stepId)) {
            recordedTraceKeys.add(stepId);
            trace.push(tr("{0} (failed{1})", "{0} (失败{1})", label, errStr ? `: ${errStr}` : ""));
          }
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: "error",
              title: label,
              detail: errStr
            });
          }
        } else {
          setLiveStatus(tr("Run: {0}", "执行：{0}", String(rawDetail || label).slice(0, 40)));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: inferLiveStepKind(rawName),
              title: label,
              detail: rawDetail
            });
          }
        }
      }
    } else if (ev.event === "result" && ev.result) {
      if (ev.result.conversation_id) {
        conv.sessionId = ev.result.conversation_id;
      }
      if (ev.result.usage || ev.usage) {
        resultUsage = ev.result.usage || ev.usage;
      }
      if (ev.result.response) {
        finalText = String(ev.result.response);
      }
      const rErr = ev.result.error || ev.result.message;
      if (rErr) {
        const em = typeof rErr === "string" ? rErr : rErr.message || JSON.stringify(rErr);
        if (em) errorDetail = em;
      }
      if (liveHooks) {
        const failed = ev.result.status && ev.result.status !== "SUCCESS";
        liveHooks.finishAllRunning(failed ? "error" : "done");
      }
      if (ev.result.status && ev.result.status !== "SUCCESS" && !finalText) {
        const extra = errorDetail ? tr(" ({0})", "（{0}）", errorDetail) : "";
        const hint = hadSessionId
          ? tr("\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.", "\n提示：若当前绑定会话正在桌面端运行，侧栏会自动实时同步桌面端写入内容；如需在侧栏独立发问，请点右上角「+」新建会话。")
          : "";
        finalText = tr("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}", ev.result.status, extra, hint);
      }
    }
  };

  const res = await view.spawnCliCommand(
    bin,
    args,
    workspacePath,
    undefined,
    handleLine,
    undefined,
    liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null
  );
  if (liveHooks?.isCurrent && !liveHooks.isCurrent()) return;
  const endMs = Date.now();
  const content = (finalText || deltaText).trim();
  if (content && res.code !== 0) {
    return {
      content: tr("**Run failed**: {0}", "**执行失败**：{0}", tr("Process exited with code {0}", "进程退出码 {0}", res.code)) + "\n\n" + content,
      isErrorReply: true, reasoning: reasoningParts.join("\n"), toolTrace: trace
    };
  }

  let telemetry = null;
  if (conv.sessionId) {
    const tPath = findAgyTranscriptPathBySessionId(conv.sessionId);
    if (tPath) {
      conv.sourceFile = tPath;
      const snap = readAgySessionSnapshot(tPath, 10, view.codexModels);
      if (snap && snap.telemetry) {
        telemetry = snap.telemetry;
      }
    }
  }
  if (!telemetry && resultUsage) {
    telemetry = buildTurnTelemetry({
      vendorId: "antigravity",
      modelId: profile.modelId,
      codexCatalog: view.codexModels,
      inputTokens: Number(resultUsage.input_tokens || resultUsage.prompt_tokens || 0),
      cacheReadTokens: Number(resultUsage.cache_read_tokens || 0),
      cacheIncludedInInput: false,
      outputTokens: Number(resultUsage.output_tokens || resultUsage.completion_tokens || 0),
      startMs: turnStartMs,
      firstTokenMs,
      endMs,
      estimated: false
    });
  }

  if (!content || AGY_ERROR.test(content)) {
    if (res.stderr && res.stderr.trim() && AGY_ERROR.test(content)) {
      return {
        content: `${content}\n\n\`\`\`text\n${res.stderr.trim().slice(0, 800)}\n\`\`\``,
        reasoning: reasoningParts.join("").trim(),
        toolTrace: trace,
        telemetry,
        isErrorReply: true,
        questionSpec: capturedQuestion || null
      };
    }
    if (!content && res.code !== 0) {
      throw new Error(res.stderr.trim() || errorDetail || tr("Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.", "Antigravity CLI 退出码 {0}（若未登录请先在终端运行 agy 完成登录）", res.code));
    }
    if (!content) {
      return {
        content: res.stdout.trim() || res.stderr.trim() || tr("(Antigravity returned no text)", "(Antigravity 未返回文本)"),
        reasoning: "",
        toolTrace: trace,
        telemetry,
        isErrorReply: true,
        questionSpec: capturedQuestion || null
      };
    }
    return {
      content,
      reasoning: reasoningParts.join("").trim(),
      toolTrace: trace,
      telemetry,
      isErrorReply: true,
      questionSpec: capturedQuestion || null
    };
  }

  if (res.code === 0) protocol.accepted();
  return {
    content,
    reasoning: reasoningParts.join("").trim(),
    toolTrace: trace,
    telemetry,
    questionSpec: capturedQuestion || null
  };
}

module.exports = { runAgyTurn };
