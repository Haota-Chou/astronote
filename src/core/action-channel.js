"use strict";

const { outsideScope } = require("./tools/controls.js");
const { toolFlow } = require("./tool-progress.js");
const { browserTool } = require("./web-browse.js");

function actionTools(browser) {
  if (!browser?.current()) return [];
  if (browser.controlScope) return [browser.tool];
  return [...(browser.localOnly ? [] : [browser.tool || browserTool]),...(browser.vaultTool ? [browser.vaultTool] : []),...(browser.windowTool ? [browser.windowTool] : []),
    ...(browser.attachmentTool ? [browser.attachmentTool] : [])];
}

async function dispatch(browser,name,args) {
  if (browser?.current()) {
    if (browser.controlScope && (name !== browserTool.name || args?.action !== "inspect")) return outsideScope();
    if (name === "read_attachment" && browser.attachmentTool && browser.callAttachment) return browser.callAttachment(args);
    if (name === browserTool.name && !browser.localOnly) return browser.call(args);
    if (name === "obsidian_computer" && browser.windowTool && browser.callComputer) return browser.callComputer(args);
    if (name === "obsidian_vault" && browser.vaultTool && browser.callVault) return browser.callVault(args);
  }
  return {error:"Tool unavailable."};
}

async function callActionTool(browser,name,args,prepare) {
  if (!browser?.current()) return {error:"Tool unavailable."};
  const flow = toolFlow(browser);
  const stopped = flow.blocked();
  if (stopped) return stopped;
  const result = await dispatch(browser,name,args);
  // Evidence must describe the actual reply after transport pagination.
  return flow.record(name,args,prepare ? prepare(result) : result);
}

module.exports = { actionTools, callActionTool };
