"use strict";

const { CLAUDE_SESSION_ID, claudeText, isClaudeTranscript } = require("./history.js");
const { tr } = require("../../i18n/index.js");
const { toolTransport, claudeMcpArgs, claudeInput } = require("../../infrastructure/cli/channel.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const { formatToolResultPreview } = require("../../core/tools/format.js");

async function runClaudeTurn(view, conv, promptText, setLiveStatus, onStreamDelta, liveHooks, images = []) {
  const { cfg, workspacePath, permissionMode } = liveHooks.runCtx.context;
  const protocol = cliSessionPrompt(promptText, conv, liveHooks.runCtx);
  const bin = (cfg.cliPath || "claude").trim();
  const args = ["--print", "--output-format", "stream-json", "--verbose"];
  if (permissionMode === "read-only" || permissionMode === "workspace-ask") args.push("--permission-mode", "plan");
  else if (permissionMode === "workspace-write") args.push("--permission-mode", "acceptEdits");
  if (cfg.model?.trim()) args.push("--model",cfg.model.trim());
  const sid = conv.sessionId;
  if (sid) {
    if (!CLAUDE_SESSION_ID.test(sid) || (conv.sourceFile && !isClaudeTranscript(conv.sourceFile, sid))) {
      throw new Error(tr("Source unavailable", "来源不可用"));
    }
    args.push("--resume", sid);
  }

  if (setLiveStatus) setLiveStatus(tr("Running {0} CLI…", "正在运行 {0} CLI…", bin));
  liveHooks.startStep({
    id: "claude-cli", kind: "command",
    title: tr("Run {0} CLI", "运行 {0} CLI", bin), detail: workspacePath
  });
  let result, partial = "";
  const onLine = line => {
    if (liveHooks.isCurrent && !liveHooks.isCurrent()) return;
    let event;
    try { event = JSON.parse(line); } catch (_) { return; }
    if (!event || event.parent_tool_use_id || (sid && event.session_id && event.session_id !== sid)) return;
    if (event.type === "system" && event.subtype === "init" && !conv.sessionId && CLAUDE_SESSION_ID.test(event.session_id)) {
      conv.sessionId = event.session_id;
      conv.sourceCwd = workspacePath;
    }
    if (event.type === "result") result = event;
    if (event.type !== "assistant") return;
    const text = claudeText(event);
    if (!text) return;
    partial += (partial ? "\n\n" : "") + text;
    if (onStreamDelta) onStreamDelta(partial);
    if (setLiveStatus) setLiveStatus(tr("{0} CLI is responding…", "{0} CLI 正在输出…", bin));
  };
  let clear;
  try {
    const transport = await toolTransport(liveHooks);
    clear = claudeMcpArgs(bin,transport,args);
    const input = claudeInput(args,protocol.text,images);
    if ((liveHooks.isCurrent && !liveHooks.isCurrent()) || liveHooks.runCtx.userAborted ||
        (transport && !liveHooks.runCtx.browser.current())) throw Error(tr("Stopped","已停止"));
    const res = await view.spawnCliCommand(bin, args, workspacePath, input,
      onLine, line => liveHooks.updateStep("claude-cli", { outputPreview: formatToolResultPreview(line) }), liveHooks.runCtx);
    if (res.code !== 0 || result?.is_error) {
      if (res.stderr.includes("not recognized") || res.stderr.includes("无法将")) {
        throw new Error(tr("Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.", "未检测到本机 CLI \"{0}\"。请安装官方 CLI，或在「设置 → Astronote」将 {1} 切换为 API 模式。", bin, "Claude"));
      }
      const reason = result?.result || result?.errors?.join?.("\n") || res.stderr.trim();
      throw new Error(reason || tr("Process exited with code {0}", "进程退出码 {0}", res.code));
    }
    if (!result || !CLAUDE_SESSION_ID.test(result.session_id) || (conv.sessionId && result.session_id !== conv.sessionId)) {
      throw new Error(tr("Source unavailable", "来源不可用"));
    }
    const content = String(result.result || partial).trim();
    if (!content) throw new Error(tr("The provider returned an empty response", "接口返回内容为空"));
    if (!liveHooks.runCtx.userAborted && liveHooks.runCtx.runToken !== -1) {
      conv.sessionId = result.session_id;
      conv.sourceCwd = workspacePath;
      protocol.accepted();
    }
    liveHooks.finishStep("claude-cli", { status: "done" });
    return { content, reasoning: "", toolTrace: [] };
  } catch (err) {
    liveHooks.finishStep("claude-cli", { status: "error", outputPreview: err.message });
    if (err.code === "ENOENT") throw new Error(
      tr("Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.", "未找到本机命令 \"{0}\" ({1})。请先安装官方 CLI，或在设置中切换为 API 模式。", bin, err.message)
    );
    throw err;
  } finally {
    clear?.();
  }
}

module.exports = { runClaudeTurn };
