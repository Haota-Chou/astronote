"use strict";

const { browserTool } = require("./web-browse.js");

function actionTools(browser) {
  if (!browser?.current()) return [];
  return [...(browser.localOnly ? [] : [browser.tool || browserTool]),...(browser.vaultTool ? [browser.vaultTool] : []),...(browser.windowTool ? [browser.windowTool] : []),
    ...(browser.attachmentTool ? [browser.attachmentTool] : [])];
}

async function callActionTool(browser,name,args) {
  if (browser?.current()) {
    if (name === "read_attachment" && browser.attachmentTool && browser.callAttachment) return browser.callAttachment(args);
    if (name === browserTool.name && !browser.localOnly) return browser.call(args);
    if (name === "obsidian_computer" && browser.windowTool && browser.callComputer) return browser.callComputer(args);
    if (name === "obsidian_vault" && browser.vaultTool && browser.callVault) return browser.callVault(args);
  }
  return {error:"Tool unavailable."};
}

module.exports = { actionTools, callActionTool };
