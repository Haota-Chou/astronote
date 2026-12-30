"use strict";

const { mediaBlocks,pictureLabel } = require("../../core/media-blocks.js");

const { restrictPermission } = require("../../core/permissions.js");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { planRequest } = require("../../core/request-history.js");
const { tr } = require("../../i18n/index.js");
const { decisionRequest } = require("../../core/questions.js");
const { apiInstructions, callActionTool, getAgentToolsForPermissionMode, roundTools } = require("../../core/tools.js");
const { beginDelivery } = require("../../core/study/delivery.js");
const { toolImages } = require("../../core/tool-images.js");
const { toolFlow, reduceToolHistory } = require("../../core/tool-progress.js");
const { requestUrl } = require("obsidian");
const { buildTurnTelemetry } = require("../../core/telemetry.js");
const {
  formatToolArgsPreview,
  formatToolResultPreview,
  formatWorkspaceToolLabel,
  inferLiveStepKind,
} = require("../../core/tools/format.js");

async function runAnthropicTurn(view, conv, activeCtx, attachments, setLiveStatus, turnStartMs = Date.now(), liveHooks = null) {
  const { cfg, profile, permissionMode: permMode } = liveHooks.runCtx.context;
  const apiKey = getVendorKey(view.app, cfg);
  if (!apiKey) {
    throw new Error(tr("Set the Claude API key in Astronote settings.", "尚未配置 Claude 的 API Key，请点右上角齿轮设置填写。"));
  }

  const baseUrl = (cfg.baseUrl || "https://api.anthropic.com/v1").replace(/\/+$/, "");
  const model = profile.modelId;

  const systemText = round => apiInstructions(liveHooks.runCtx.context, liveHooks.runCtx.browser, round);

  const makeTools = () => getAgentToolsForPermissionMode(permMode, liveHooks.runCtx.browser).map((t) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters
  }));

  let anthropicTools = makeTools();
  const extraText = (liveHooks.runCtx.browser?.packet || "") + (liveHooks.runCtx.collectEvidence && liveHooks.runCtx.study?.text || "") +
    view.formatAttachmentsAsText(attachments) + (activeCtx || "");
  const {history:historySlice,toolChars,toolTokens} = planRequest(conv,liveHooks.runCtx,{
    model,system:systemText(0),extra:extraText,tools:anthropicTools,attachments
  });
  const apiMessages = historySlice.map((m, idx) => {
    const isLastUser = idx === historySlice.length - 1 && m.role === "user";
    if (!isLastUser) {
      return { role: m.role, content: m.content || "" };
    }
    const promptText = (m.content || "") + extraText;
    const imageAtts = (attachments || []).filter((a) => a.kind === "image" && a.base64);
    if (imageAtts.length === 0) {
      return { role: "user", content: promptText };
    }
    const blocks = imageAtts.map((img) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: img.mediaType || "image/png",
        data: img.base64
      }
    }));
    blocks.push({ type: "text", text: promptText });
    return { role: "user", content: blocks };
  });

  const trace = [];
  const reasoningParts = [];
  const runCtx = liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null;
  const flow = toolFlow(runCtx?.browser || runCtx);
  const delivery = runCtx?.collectEvidence ? beginDelivery(runCtx) : null;
  const images = toolImages(runCtx?.browser,attachments);
  const controller = new AbortController();
  if (runCtx) {
    runCtx.abortController = controller;
  } else {
    view.activeAbort = controller;
  }

  let textRound = -1;
  for (let round = 0; ; ) {
    const allowedTools = roundTools(anthropicTools, round, runCtx?.browser, flow);
    if (!allowedTools) break;
    if (runCtx?.task?.gate) await runCtx.task.wait();
    if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
    if (runCtx?.browser && (!runCtx.browser.auto || runCtx.browser.engaged) && !runCtx.browser.current()) {
      throw new Error(runCtx.browser.stopped?.() || tr("Web access ended. Check the active tab, reconnect and resend.", "网页连接已断开。请确认当前标签，重新连接后发送。"));
    }
    const roundStepId = `claude-round-${round}` + (round === textRound ? "-text" : "");
    setLiveStatus(tr("Contacting {0}…", "正在请求 {0}…", profile.modelLabel || model));
    if (liveHooks) {
      liveHooks.startStep({
        id: roundStepId,
        kind: "plan",
        title: tr("Request from {0}", "请求 {0}", profile.modelLabel || model),
        detail: round > 0 ? tr("Tool round {0}", "第 {0} 轮工具推理", round + 1) : tr("Analyze instructions", "分析指令")
      });
    }
    const reduced = round > 0 && reduceToolHistory(apiMessages,toolChars,toolTokens);
    const body = {
      model,
      max_tokens: 16384,
      system: systemText(round),
      messages: apiMessages,
      thinking: { type: "adaptive" }
    };
    if (profile.effectiveEffort) {
      body.output_config = { effort: profile.effectiveEffort };
    }
    if (allowedTools.length > 0) {
      body.tools = allowedTools;
    }

    if (permMode !== "chat-only" && restrictPermission(permMode, view.plugin.settings.permissionMode) === "chat-only") {
      throw new Error(tr("Permissions changed. Run canceled.", "权限已更改，已取消运行。"));
    }
    runCtx?.inspectRequest?.(body,historySlice.length,reduced);
    const request = requestUrl({
      url: `${baseUrl}/messages`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify(body),
      throw: false
    });
    liveHooks.runCtx.markDispatched?.();
    const res = await request;

    if (runCtx?.task?.gate) await runCtx.task.wait();
    if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));

    if (res.status < 200 || res.status >= 300) {
      runCtx?.inspectHttp?.(res.status);
      let errDetail = res.text || `HTTP ${res.status}`;
      try {
        const parsed = res.json || JSON.parse(res.text || "{}");
        if (parsed.error && parsed.error.message) errDetail = parsed.error.message;
      } catch (_) { /* Fall back to the HTTP response text. */ }
      if (images.recover(apiMessages,res.status,errDetail)) {
        liveHooks.finishStep(roundStepId,{status:"done",outputPreview:tr("Continuing with text only","当前模型不支持图片，继续使用文字")});
        anthropicTools = makeTools();
        textRound = round;
        continue;
      }
      if (liveHooks) liveHooks.finishStep(roundStepId, {status:"error",outputPreview:"HTTP " + res.status});
      throw new Error(tr("Claude API error ({0}): {1}", "Claude API 错误 ({0}): {1}", res.status, errDetail));
    }

    images.accepted();
    if (liveHooks) liveHooks.finishStep(roundStepId, { status: "done" });

    const data = res.json || JSON.parse(res.text || "{}");
    runCtx?.inspectResponse?.(data,true);
    const contentBlocks = Array.isArray(data.content) ? data.content : [];
    const textParts = [];
    const toolUses = [];

    for (const blk of contentBlocks) {
      if (!blk) continue;
      if (blk.type === "thinking" && blk.thinking) {
        const tStr = String(blk.thinking);
        reasoningParts.push(tStr);
        if (liveHooks) liveHooks.appendReasoning(`${tStr}\n\n`);
      } else if (blk.type === "text" && blk.text) {
        textParts.push(String(blk.text));
      } else if (blk.type === "tool_use") {
        toolUses.push(blk);
      }
    }

    if (!data.error && (toolUses.length || textParts.join("").trim())) delivery?.accepted(body.messages);
    if (toolUses.length === 0) {
      const usage = data.usage || {};
      const endMs = Date.now();
      const telemetry =
        Number(usage.input_tokens || 0) > 0 || Number(usage.output_tokens || 0) > 0
          ? buildTurnTelemetry({
              vendorId: "claude",
              modelId: model,
              codexCatalog: view.codexModels,
              inputTokens: Number(usage.input_tokens || 0),
              cacheReadTokens: Number(usage.cache_read_input_tokens || 0),
              cacheIncludedInInput: false,
              outputTokens: Number(usage.output_tokens || 0),
              startMs: turnStartMs,
              endMs,
              estimated: false
            })
          : null;
      return {
        content: textParts.join("\n").trim(),
        reasoning: reasoningParts.join("\n\n").trim(),
        toolTrace: trace,
        telemetry
      };
    }

    apiMessages.push({ role: "assistant", content: contentBlocks });
    const toolResults = [];

    for (const tu of toolUses) {
      if (runCtx?.task?.gate) await runCtx.task.wait();
      if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
      const stepId = `claude-tool-${round}-${tu.id || trace.length}`;
      if (!allowedTools.length) {
        throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
      }
      if (tu.name === "read_attachment" || tu.name === "obsidian_browser" || tu.name === "obsidian_computer" || tu.name === "obsidian_vault") {
        const raw = await callActionTool(runCtx?.browser,tu.name,tu.input || {});
        const {body:result,pictures}=mediaBlocks(raw);
        runCtx?.task?.recordTool(tu.name,result);
        const text = JSON.stringify(result);
        const content=pictures.length ? [{type:"text",text}] : text;
        for (const [i,image] of pictures.entries()) {
          const label=pictureLabel(result,i);
          if (label) content.push({type:"text",text:label});
          content.push({type:"image",source:{type:"base64",media_type:image.mimeType,data:image.data}});
        }
        const message = {type:"tool_result",tool_use_id:tu.id,content};
        delivery?.bind(raw,message);
        if (pictures.length) images.record(message,result);
        toolResults.push(message);
        continue;
      }
      if (tu.name === "ask_user_question") {
        flow.interrupted();
        const { spec, result } = decisionRequest(tu.input || {}, runCtx);
        if (!spec) {
          toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result) });
          continue;
        }
        if (liveHooks) {
          liveHooks.startStep({
            id: stepId,
            kind: "question",
            title: tr("Ask user", "向用户确认"),
            detail: spec.question
          });
        }
        const answer = await view.promptUserQuestionCard(spec, setLiveStatus, runCtx);
        if (liveHooks) liveHooks.finishStep(stepId, { status: "done" });
        trace.push(tr("Ask user: {0}", "向用户询问：{0}", spec.question));
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: JSON.stringify(answer)
        });
      } else {
        const toolLabel = formatWorkspaceToolLabel(tu.name);
        const argsPreview = formatToolArgsPreview(tu.input || {});
        setLiveStatus(tr("Using tool: {0}…", "调用工具：{0}…", toolLabel));
        if (liveHooks) {
          liveHooks.startStep({
            id: stepId,
            kind: inferLiveStepKind(tu.name),
            title: toolLabel,
            detail: argsPreview
          });
        }
        const result = flow.blocked() || flow.record(tu.name, tu.input || {}, await view.executeWorkspaceTool(tu.name, tu.input || {}, runCtx));
        runCtx?.task?.recordTool(tu.name,result);
        if (liveHooks) {
          liveHooks.finishStep(stepId, {
            status: result && result.error ? "error" : "done",
            outputPreview: formatToolResultPreview(result)
          });
        }
        trace.push(`${tu.name}(${JSON.stringify(tu.input || {})})`);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          content: JSON.stringify(result)
        });
        delivery?.bind(result,toolResults.at(-1));
      }
    }

    apiMessages.push({ role: "user", content: toolResults });
    round++;
  }

  throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
}

module.exports = { runAnthropicTurn };
