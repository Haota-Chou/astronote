"use strict";

const { safePrompt } = require("./native-permission.js");

// Adapt the Codex TUI PlanUpdateCell compact selection to a single Obsidian
// row (see THIRD_PARTY_NOTICES.md). ACP and Codex both replace the complete
// checklist. These labels are for display only, never instructions or tools.
function nativePlan(items,protocol) {
  if (!Array.isArray(items) || !items.length || !["codex","acp"].includes(protocol)) return null;
  const rows=[];
  let done=0;
  const active=protocol==="acp" ? "in_progress":"inProgress";
  for (const item of items) {
    const text=protocol==="acp" ? item?.content:item?.step;
    const state=item?.status;
    if (typeof text!=="string" || !text.trim() || !safePrompt(text) ||
        ![active,"completed","pending"].includes(state)) return null;
    if (state==="completed") done++;
    rows.push({text:text.trim().replace(/\s+/gu," "),status:state===active ? "running" : state});
  }
  const next=rows.find(s=>s.status==="running") || rows.find(s=>s.status==="pending");
  return {rows, done, current:next?.text || ""};
}

module.exports={nativePlan};
