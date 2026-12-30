"use strict";

const { mediaBlocks,pictureLabel } = require("../../core/media-blocks.js");

const { restrictPermission } = require("../../core/permissions.js");
const { getVendorKey } = require("../../infrastructure/credentials.js");
const { planRequest } = require("../../core/request-history.js");
const { tr } = require("../../i18n/index.js");
const { apiTurnTools, isActionTool } = require("../api-tools.js");
const { apiInstructions, callActionTool, getAgentToolsForPermissionMode, roundTools } = require("../../core/tools.js");
const { reduceToolHistory } = require("../../core/tool-progress.js");
const { requestUrl } = require("obsidian");
const { buildTurnTelemetry } = require("../../core/telemetry.js");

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

  const reasoningParts = [];
  const { trace, runCtx, flow, delivery, images, controller, startRound, execute, checkActive } =
    apiTurnTools(view, attachments, liveHooks, setLiveStatus);

  let textRound = -1;
  for (let round = 0; ; ) {
    const allowedTools = roundTools(anthropicTools, round, runCtx?.browser, flow);
    if (!allowedTools) break;
    if (runCtx?.task?.gate) await runCtx.task.wait();
    const roundStepId = `claude-round-${round}` + (round === textRound ? "-text" : "");
    startRound(roundStepId, round, profile.modelLabel || model);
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
    checkActive();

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
      checkActive();
      const stepId = `claude-tool-${round}-${tu.id || trace.length}`;
      if (!allowedTools.length) {
        throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
      }
      if (isActionTool(tu.name)) {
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
      const result = await execute(stepId, tu.name, tu.input || {});
      const message = { type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(result) };
      toolResults.push(message);
      if (tu.name !== "ask_user_question") delivery?.bind(result, message);
    }

    apiMessages.push({ role: "user", content: toolResults });
    round++;
  }

  throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
}

module.exports = { runAnthropicTurn };
