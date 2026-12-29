"use strict";

const { resolveKimiBinary } = require("../../infrastructure/cli/launch.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const { tr } = require("../../i18n/index.js");
const { buildKimiArgs } = require("../arguments.js");
const { extractKimiWireText } = require("./history.js");
const {
  formatToolArgsPreview,
  formatToolResultPreview,
  formatWorkspaceToolLabel,
  inferLiveStepKind,
} = require("../../core/tools/format.js");
const { extractQuestionFromToolCall } = require("../../core/questions.js");
const { buildTurnTelemetry, estimateTokensFromText } = require("../../core/telemetry.js");

async function runKimiTurn(view, conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
  const { cfg, workspacePath, profile, permissionMode: permMode } = liveHooks.runCtx.context;
  const protocol = cliSessionPrompt(promptText, conv, liveHooks.runCtx);
  const bin = resolveKimiBinary(cfg.cliPath);
  let finalPrompt = protocol.text;
  if (permMode !== "workspace-write" && permMode !== "full-access") {
    finalPrompt = tr("[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}", "[约束：当前为只读/纯聊天模式，请仅读取分析，不要创建、修改或写入工作区文件]\n\n{0}", finalPrompt);
  }
  if (Array.isArray(imagePaths) && imagePaths.length > 0) {
    const imgList = imagePaths.map((p, idx) => tr("- Image {0}: {1}", "- 图片 {0}: {1}", idx + 1, p)).join("\n");
    finalPrompt += tr("\n\n[Local paths of attached images. Read as needed.]\n{0}", "\n\n[附件本地图片路径，请按需读取分析]\n{0}", imgList);
  }

  const args = buildKimiArgs({
    permissionMode: permMode,
    prompt: finalPrompt,
    model: profile.effectiveModelId || profile.modelId || "",
    sessionId: conv.sessionId || "",
    outputFormat: "stream-json"
  });

  const textChunks = [];
  const reasoningParts = [];
  const trace = [];
  let firstTokenMs = 0;
  let kimiStepSeq = 0;
  let capturedQuestion = null;
  const openToolIds = [];

  const handleLine = (line) => {
    if (liveHooks?.isCurrent && !liveHooks.isCurrent()) return;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch (_) {
      return;
    }
    if (ev.role === "meta") {
      if (ev.session_id) {
        conv.sessionId = ev.session_id;
        conv.sourceCwd = workspacePath;
      }
      setLiveStatus(tr("Kimi Code CLI is analyzing the task…", "Kimi Code CLI 正在分析任务…"));
      if (liveHooks) {
        liveHooks.addStep({
          id: "kimi-meta",
          kind: "plan",
          title: tr("Kimi Code CLI connected", "Kimi Code CLI 已连接"),
          detail: ev.session_id ? String(ev.session_id).slice(0, 8) : "",
          status: "done"
        });
      }
      return;
    }
    if (ev.role === "tool") {
      const targetId = ev.tool_call_id ? `kimi:${ev.tool_call_id}` : openToolIds.shift() || `kimi:tool-${++kimiStepSeq}`;
      const outTxt = extractKimiWireText(ev.content);
      if (liveHooks) {
        liveHooks.finishStep(targetId, {
          status: ev.is_error ? "error" : "done",
          outputPreview: outTxt ? formatToolResultPreview(outTxt) : ""
        });
      }
      return;
    }
    if (ev.role === "assistant") {
      if (typeof ev.thinking === "string" && ev.thinking.trim()) {
        reasoningParts.push(ev.thinking.trim());
        setLiveStatus(tr("Kimi is reasoning…", "Kimi 正在深度思考…"));
        if (liveHooks) liveHooks.appendReasoning(`${ev.thinking.trim()}\n`);
      }
      if (Array.isArray(ev.tool_calls)) {
        for (const tc of ev.tool_calls) {
          const fn = tc && tc.function ? tc.function.name : tc && tc.name;
          if (fn) {
            let parsedArgs = tc && tc.function ? tc.function.arguments : tc && tc.arguments;
            if (typeof parsedArgs === "string") {
              try {
                parsedArgs = JSON.parse(parsedArgs);
              } catch (_) { /* The CLI can also supply plain text arguments. */ }
            }
            const preview = formatToolArgsPreview(parsedArgs);
            const qSpec = extractQuestionFromToolCall(fn, parsedArgs);
            if (qSpec) {
              capturedQuestion = qSpec;
              if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(qSpec, { haltCliForUserChoice: true });
            }
            const stepId = tc && tc.id ? `kimi:${tc.id}` : `kimi:tool-${++kimiStepSeq}`;
            openToolIds.push(stepId);
            setLiveStatus(tr("Kimi is using {0}", "Kimi 调用工具：{0}", formatWorkspaceToolLabel(fn)));
            trace.push(`${fn}${preview ? `(${preview})` : ""}`);
            if (liveHooks) {
              liveHooks.startStep({
                id: stepId,
                kind: inferLiveStepKind(fn),
                title: formatWorkspaceToolLabel(fn),
                detail: preview
              });
            }
          }
        }
      }
      const txt = extractKimiWireText(ev.content);
      if (txt) {
        if (txt.startsWith("UserPromptSubmit hook\n\nA UserPromptSubmit hook failed to execute")) {
          return;
        }
        if (!firstTokenMs) firstTokenMs = Date.now();
        textChunks.push(txt);
        if (onStreamDelta) onStreamDelta(textChunks.join(""));
        setLiveStatus(tr("Kimi is responding…", "Kimi 正在输出回复…"));
        if (liveHooks) liveHooks.finishAllRunning("done");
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
  const content = textChunks.join("").trim();
  if (content && res.code !== 0) {
    return {
      content: tr("**Run failed**: {0}", "**执行失败**：{0}", tr("Kimi CLI exited with code {0}", "Kimi CLI 退出码 {0}", res.code)) + "\n\n" + content,
      isErrorReply: true, reasoning: reasoningParts.join("\n"), toolTrace: trace
    };
  }
  if (res.code === 0) protocol.accepted();
  if (!content) {
    const errText = (res.stderr || res.stdout || "").trim();
    if (/login|unauthorized|auth|credential/i.test(errText)) {
      throw new Error(tr("Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.", "Kimi Code CLI 需要登录认证，请先在终端运行 \"{0} login\"，或在设置中将 Kimi 切换为 API 模式。", bin));
    }
    if (res.code !== 0) {
      throw new Error(errText || tr("Kimi CLI exited with code {0}", "Kimi CLI 退出码 {0}", res.code));
    }
    return {
      content: res.stdout.trim() || tr("(Kimi returned no text)", "(Kimi 未返回文本)"),
      reasoning: reasoningParts.join("\n\n").trim(),
      toolTrace: trace,
      questionSpec: capturedQuestion || null
    };
  }
  const telemetry = buildTurnTelemetry({
    vendorId: "kimi",
    modelId: profile.modelId,
    codexCatalog: view.codexModels,
    inputTokens: estimateTokensFromText(finalPrompt),
    outputTokens: estimateTokensFromText(content),
    startMs: turnStartMs,
    firstTokenMs,
    endMs,
    estimated: true
  });
  return {
    content,
    reasoning: reasoningParts.join("\n\n").trim(),
    toolTrace: trace,
    telemetry,
    questionSpec: capturedQuestion || null
  };
}

module.exports = { runKimiTurn };
