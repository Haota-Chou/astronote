"use strict";

const { tr } = require("../i18n/index.js");
const { toolFlow } = require("../core/tool-progress.js");
const { decisionRequest } = require("../core/questions.js");
const { beginDelivery } = require("../core/study/delivery.js");
const { toolImages } = require("../core/tool-images.js");
const {
  formatToolArgsPreview, formatToolResultPreview, formatWorkspaceToolLabel, inferLiveStepKind
} = require("../core/tools/format.js");

function isActionTool(name) {
  return name === "read_attachment" || name === "obsidian_browser" ||
    name === "obsidian_computer" || name === "obsidian_vault";
}

// Each provider still owns its request and tool result format. The turn shares
// progress, cancellation, evidence and the policy for asking a real question.
function apiTurnTools(view, attachments, hooks, status) {
  const { runCtx } = hooks;
  const trace = [];
  const flow = toolFlow(runCtx.browser || runCtx);
  const delivery = runCtx.collectEvidence ? beginDelivery(runCtx) : null;
  const images = toolImages(runCtx.browser, attachments);
  const controller = new AbortController();
  runCtx.abortController = controller;

  function checkActive() {
    if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
  }

  function startRound(id, round, model) {
    checkActive();
    const { browser } = runCtx;
    if (browser && (!browser.auto || browser.engaged) && !browser.current()) {
      throw new Error(browser.stopped?.() || tr("Web access ended. Check the active tab, reconnect and resend.", "网页连接已断开。请确认当前标签，重新连接后发送。"));
    }
    status(tr("Contacting {0}…", "正在请求 {0}…", model));
    hooks.startStep({
      id, kind: "plan", title: tr("Request from {0}", "请求 {0}", model),
      detail: round > 0 ? tr("Tool round {0}", "第 {0} 轮工具推理", round + 1) : tr("Analyze instructions", "分析指令")
    });
  }

  async function ask(id, args) {
    flow.interrupted();
    const { spec, result } = decisionRequest(args, runCtx);
    if (!spec) return result;
    hooks.startStep({ id, kind: "question", title: tr("Ask user", "向用户确认"), detail: spec.question });
    const answer = await view.promptUserQuestionCard(spec, status, runCtx);
    checkActive();
    hooks.finishStep(id, { status: "done" });
    trace.push(tr("Ask user: {0}", "向用户询问：{0}", spec.question));
    return answer;
  }

  async function execute(id, name, args) {
    checkActive();
    if (name === "ask_user_question") return ask(id, args);
    const title = formatWorkspaceToolLabel(name);
    status(tr("Using tool: {0}…", "调用工具：{0}…", title));
    hooks.startStep({ id, kind: inferLiveStepKind(name), title, detail: formatToolArgsPreview(args) });
    const result = flow.blocked() || flow.record(name, args, await view.executeWorkspaceTool(name, args, runCtx));
    runCtx.task?.recordTool(name, result);
    hooks.finishStep(id, {
      status: result?.error ? "error" : "done", outputPreview: formatToolResultPreview(result)
    });
    trace.push(name + "(" + JSON.stringify(args) + ")");
    return result;
  }

  return { runCtx, trace, flow, delivery, images, controller, startRound, execute, checkActive };
}

module.exports = { apiTurnTools, isActionTool };
