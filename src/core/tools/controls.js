"use strict";

const { directPageRequest } = require("../web-request.js");

// Narrow an existing viewer grant only when the user explicitly limits this
// turn. A page, a tool response and assistant-generated labels cannot opt in.
function controlsOnly(prompt) {
  if(typeof prompt!=="string" || directPageRequest(prompt)!=="inspect")return false;
  if(/(?:结合|結合|对照|對照|并查|再读|再看|之后|然[后後]|另[一外])|\b(?:compare|then|afterwards|together with|alongside)\b/i.test(prompt))return false;
  return /(?:只|仅|僅)(?:能|需|要|限)?(?:检查|檢查|看|查看|读|读取|获取|列出)(?:页面的?|网页的?)?(?:控件|下拉框|选项|選項|按钮|按鈕)(?=$|[，。；、！？,.!?\s])|\b(?:controls? only|only (?:inspect|read|view|check|list|look at) (?:the )?(?:controls|dropdowns?|buttons|options))\b/i.test(prompt);
}

function controlTool(full) {
  const {query,offset,frameId}=full.inputSchema.properties;
  return {name:full.name, description:"Inspect available controls on this page only. Return observed labels and options. No activation or file access.",
    inputSchema:{type:"object",required:["action"],additionalProperties:false,
      properties:{action:{type:"string",enum:["inspect"]},query,offset,frameId}}};
}

function outsideScope() {
  return {code:"controls_only",error:"Only current page controls were requested. Use the inspected labels and options. No action was taken."};
}

// Keep a literal check beside the answer, never in provider history, draft
// storage, clipboard content or rendered Markdown. Only the original visible
// message object can display it during this session.
const checks = new WeakMap();
function verifyLabels(browser, message) {
  if (!browser?.controlScope || !browser.optionEvidence || message?.questionSpec ||
      !message?.content || typeof message.content !== "string" || !browser.current()) return;
  const {label,options} = browser.optionEvidence;
  if (options.every(o => message.content.includes(o))) return;
  checks.set(message,{label,options:options.slice()});
}

function observedLabels(message) {
  return checks.get(message);
}

// A sole dropdown with a literal list request needs no coordinates or
// mutable references. Preserve other results intact for meaningful followups.
function controlsPacket(browser,data) {
  if (!browser?.controlScope || !browser.optionEvidence || data.controls?.length !== 1) return data;
  const {label,options} = browser.optionEvidence;
  return {...data,controls:[{kind:"select",label,options}]};
}

module.exports = { controlsOnly, controlTool, outsideScope, verifyLabels, observedLabels, controlsPacket };
