"use strict";

const { RUN_FAILED, tr } = require("../i18n/index.js");
const { resolveModelContextWindow } = require("./models/profiles.js");
const { estimateTokensFromText } = require("./token-estimate.js");

const textCost = s => estimateTokensFromText(s);
const messageCost = m => 6 + textCost(m.content);

function clippedGoal(message, budget) {
  const suffix="\n[Earlier task text shortened for this context window.]";
  const value=message.content;
  if (typeof value!=="string" || budget<messageCost({content:suffix})+8) return;
  let left=0, right=Math.min(value.length,4*budget);
  while (left<right) {
    const mid=Math.ceil((left+right)/2);
    if (messageCost({content:value.slice(0,mid)+suffix})<=budget) left=mid;
    else right=mid-1;
  }
  return {role:"user",content:value.slice(0,left).replace(/[\ud800-\udbff]$/,"")+suffix};
}

// Only the current request can include its staged question. Exclusions, a
// user-selected fold, and the send-time boundary precede any budget decisions.
function requestHistory(messages, question, study, budget=96000) {
  const end=question ? messages.indexOf(question)+1 : messages.length;
  if (question && !end) throw new Error(tr("Run canceled", "已中止运行"));
  if (question?._contextFree || study?.skipHistory) return end ? [messages[end-1]] : [];
  const fold=!study?.omitted && Number.isSafeInteger(study?.fold) ? study.fold : 0;
  const start=Math.max(0,Math.min(end-1,fold));
  const eligible=messages.slice(start,end).filter(m=>!m._contextFree &&
    (!m._pendingDispatch || m===question) &&
    (m.role!=="assistant" || !RUN_FAILED.test(String(m.content || ""))));
  if (eligible.length<2) return eligible;
  const last=eligible.length-1, first=eligible.findIndex(m=>m.role==="user");
  let space=budget-messageCost(eligible[last]);
  if (space<=0) return [eligible[last]];
  let goal;
  if (first>=0 && first<last) {
    const original=eligible[first];
    goal=messageCost(original)<=space ? original : clippedGoal(original, Math.floor(space*.5));
    if (goal) space-=messageCost(goal);
  }
  let at=last;
  while (at>first+1) {
    const cost=messageCost(eligible[at-1]);
    if (cost>space) break;
    space-=cost;
    at--;
  }
  // Do not attribute an orphaned response to the pinned first question.
  if (at>first+1 || !goal || goal!==eligible[first]) {
    while (at<last && eligible[at].role==="assistant") at++;
  }
  return goal ? [goal,...eligible.slice(at)] : eligible.slice(at);
}

// Both chat APIs use the same estimate. Trust a measured window only for
// this model. Native CLIs own their own history and never receive this list.
function planRequest(conv,run,{model,system,extra,tools,attachments}) {
  const profile=run.context.profile;
  const measured=conv.telemetry?.modelId===model ? conv.telemetry.ctxMax : 0;
  const reported=profile?.ctxMax || profile?.modelSpec?.contextWindow || measured;
  const window=resolveModelContextWindow(run.vendorId,model,profile?.catalog,reported);
  const imageCount=(attachments || []).filter(a=>a.kind==="image").length;
  const overhead=textCost(system) + textCost(extra) + textCost(JSON.stringify(tools)) + imageCount*1600;
  const reserve=Math.min(16384,Math.floor(window*.15));
  const free=window-overhead-reserve;
  const history=requestHistory(conv.messages,run.question,run.study,Math.floor(free*.8));
  const spent=history.reduce((sum,m)=>sum+messageCost(m),0);
  const toolTokens=Math.max(0,free-spent);
  run.inputEstimate=overhead+spent;
  return {history,toolTokens,toolChars:Math.max(420000,toolTokens*4)};
}

module.exports = { requestHistory, planRequest };
