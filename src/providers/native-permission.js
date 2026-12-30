"use strict";

const { tr } = require("../i18n/index.js");
const { privateOutbound } = require("../core/private-text.js");

// Adapted from google/antigravity/utils/interactive.py (see notices). Reject
// spoofed approval text instead of approving a sanitized, different command.
function safePrompt(text) {
  if (!text || privateOutbound(text)) return false;
  const clean=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g,"")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,"");
  return clean===text;
}

async function permissionPrompt(view,run,method,p,signal,current) {
  if (method==="item/permissions/requestApproval") return {permissions:{},scope:"turn"};
  if (method==="mcpServer/elicitation/request") return {action:"decline"};
  if (method==="item/fileChange/requestApproval") return {decision:"decline"};
  if (method!=="item/commandExecution/requestApproval") return;
  // Never turn a sandbox denial into ambient filesystem or network access.
  const command=p.command;
  if (run.context.permissionMode!=="full-access" || !current() || !view.confirmAction ||
      typeof command!=="string" || !safePrompt(command) || p.networkApprovalContext ||
      p.cwd && !safePrompt(p.cwd)) return {decision:"decline"};
  const approved=await view.confirmAction({title:tr("Local CLI","本机 CLI 模式"),
    target:p.cwd || run.context.workspacePath,detail:command,approve:tr("Allow once","允许一次"),danger:true},signal,current);
  return {decision:approved && current() && !signal.aborted ? "accept" : "decline"};
}

module.exports = { safePrompt, permissionPrompt };
