"use strict";

const { estimateTokensFromText } = require("../token-estimate.js");
const { problem, navActions } = require("../viewer.js");
const { readOps, writeOps, privateText } = require("../vault-operations.js");
const { mediaActions } = require("../media.js");
const { assetReads, assetWrites } = require("../assets.js");
const { surfaceActions } = require("../surface.js");
const { studyActions } = require("./tools.js");

const allowedTools = new Set(["obsidian_vault","obsidian_browser","obsidian_computer","read_attachment","ask_user_question",
  "list_files","read_file","write_file","read_range","search_files","command_execution","file_change","web_search","mcp_tool_call","skill"]);
const allowedActions = new Set([...readOps,...writeOps,...studyActions,...navActions,...surfaceActions,...mediaActions,...assetReads,...assetWrites,
  "switch_view","course","full","locate","visit","read","open","next","previous","scroll_down","scroll_up","more","back","tabs","search","links","document","commands","run",
  "selection","fill","select","submit","get_window_state","get_active_view","screenshot","mouse_click","mouse_double_click",
  "mouse_hover","mouse_drag","keyboard_type","keyboard_press","wait_for_change","activate","split","close","get_view","view","action"]);
const knownCodes=["stopped","disabled","changed_tab","unexpected_navigation","disconnected","loading","network_timeout","stale_element","denied","submitted",
  "login_required","captcha","protected","restricted","unavailable"];
const verbatim=new Map(knownCodes.map(code=>[problem(code).error,code]));
for (const [text,code] of [
  ["No readable page. Open a result or visit a site first.","no_viewer"],["No visible web page.","no_viewer"],["Tool unavailable.","unavailable"],["Stopped.","stopped"],
  ["Page outside this document.","page"],["Offset outside this page.","offset"],["Protected text on this page.","protected"],
  ["Wait for the pending operation.","busy"],["Stale link. List page links again.","stale_element"],
  ["Computer Use was not approved to use Obsidian","denied"],["The browser access host is unavailable","unavailable"]
])verbatim.set(text,code);
const numeric=n=>Number.isSafeInteger(n) && n>=0 && n<=1e10 ? n:undefined;
const identifier=v=>typeof v==="string" && /^[A-Za-z0-9][a-zA-Z0-9._:+/-]{0,89}$/.test(v) && !privateText(v) &&
  !v.includes("..") && !v.includes("//") && !/(?:^sk-|^eyJ|passw|token|secret|api.key)/i.test(v) ? v : "";
const effort=v=>["none","minimal","low","medium","high","xhigh","max","auto","disabled","enabled"].includes(v)?v:"";
const names=tools=>(tools || []).map(x=>x?.function?.name || x?.name).filter(n=>allowedTools.has(n));
const add=(list,values,limit=24)=>{
  for(const v of values)if(v && list.length<limit && !list.includes(v))list.push(v);
};

// Deliberately project onto a small closed set. Never copy snippets, arbitrary
// codes, links, paths, parameters, screenshots, argument JSON or CLI stderr.
function eventOf(tool,args,r) {
  const row={tool:allowedTools.has(tool)?tool:"other",at:Date.now(),ok:!!r && !r.error,parameters:{}};
  if(allowedActions.has(args?.action))row.action=args.action;
  for(const k of ["page","offset","limit","index","count"]) {
    const n=numeric(args?.[k]);
    if(n!==undefined && n<=100000)row.parameters[k]=n;
  }
  if(typeof args?.visual==="boolean")row.parameters.visual=args.visual;
  if(!row.ok) {
    row.code=verbatim.get(r?.error) || (knownCodes.includes(r?.code) || ["no_progress","segment_complete"].includes(r?.code) ? r.code:"withheld");
    if(verbatim.has(r?.error))row.error=r.error;
  }
  return row;
}

function contentCost(content) {
  if(typeof content==="string")return estimateTokensFromText(content);
  if(!Array.isArray(content))return 0;
  let total=0;
  for(const part of content)total+=contentCost(part?.type==="tool_result"?part.content:part?.text);
  return total;
}
function observeRequest(record,body,count,compacted=false) {
  const messages=body.messages || [];
  const cost={system:contentCost(body.system),schemas:body.tools ? estimateTokensFromText(JSON.stringify(body.tools)):0,history:0,returns:0};
  // The last request may be just a cancellation notice after a permission
  // change. Count only the part of the prepared history present on the wire.
  const supplied=messages.filter(m=>m.role!=="system").length;
  record.historyCount=Number.isSafeInteger(count)?Math.max(0,Math.min(count,supplied)-1):undefined;
  let seen=0;
  for(const m of messages) {
    if(m.role==="system"){cost.system+=contentCost(m.content);continue;}
    if(seen++<record.historyCount)cost.history+=contentCost(m.content);
    if(m.role==="tool" || m.role==="user" && Array.isArray(m.content) && m.content.some(v=>v.type==="tool_result"))cost.returns+=contentCost(m.content);
  }
  record.requested=identifier(body.model);
  record.requestedEffort=effort(body.reasoning_effort || body.output_config?.effort || body.reasoning?.effort || body.thinking?.type);
  record.requests++;
  if(compacted && supplied>count)record.compactedAt=Date.now();
  record.cost={...record.cost,...cost};
  add(record.offered,names(body.tools));
  record.lastOffered=names(body.tools);
}
function observeResponse(record,data,claude) {
  const u=data?.usage || {};
  const input=numeric(u.prompt_tokens ?? u.input_tokens),out=numeric(u.completion_tokens ?? u.output_tokens);
  const added=claude ? (numeric(u.cache_read_input_tokens)||0)+(numeric(u.cache_creation_input_tokens)||0):0;
  record.responded++;
  record.reported=identifier(data?.model);
  record.effort=effort(data?.reasoning_effort || data?.reasoning?.effort || data?.output_config?.effort);
  if(input!=null && out!=null) {
    record.metered++;
    record.totalIn+=input+added;
    record.totalOut+=out;
    record.lastInput=input+added;
    record.lastOutput=out;
  } else {
    delete record.lastInput;
    delete record.lastOutput;
  }
  const window=numeric(data?.context_window || u.context_window);
  if(window)record.actualWindow=window;
}
function observeCli(row,ev) {
  const item=ev?.item;
  if(ev?.type==="turn.completed" && ev.usage) {
    const input=numeric(ev.usage.input_tokens), output=numeric(ev.usage.output_tokens);
    if(input!=null && output!=null){row.metered++;row.totalIn+=input;row.totalOut+=output;}
    row.responded++;
  }
  if(ev?.type==="turn.started" || ev?.type==="turn.completed") {
    row.reported=identifier(ev.model) || row.reported;
    row.effort=effort(ev.reasoning_effort) || row.effort;
  }
  if(ev?.type!=="item.completed" || !item)return;
  if(item.type==="mcp_tool_call") {
    const server=identifier(item.server);
    add(row.servers,[server]);
    if(server==="astronote_web")return;
    const name=identifier(item.tool);
    if(name && server)add(row.external,[server+" · "+name]);
  } else if (item.type==="skill")add(row.skills,[identifier(item.name)]);
  else if(!["command_execution","web_search","file_change"].includes(item.type))return;
  recordEvent(row,eventOf(item.type,null,item.error || item.status==="failed" ? {error:true}:{}));
}
function recordEvent(row,event) {
  row.calls++;
  if(!event.ok)row.failures++;
  row.events.push(event);
  if(row.events.length>40)row.events.shift();
  add(row[event.ok?"succeeded":"failed"],[event.tool]);
}
function newRecord(vendor,cli,settings,context) {
  return {at:Date.now(),vendor:identifier(vendor),cli,mode:context.permissionMode,
    auto:!!settings.autoBrowseWeb,enhanced:!!settings.enhancedActions,window:!!settings.windowActions,
    requested:identifier(context.profile?.modelId),requestedEffort:effort(context.profile?.effectiveEffort),state:"active",
    calls:0,failures:0,requests:0,responded:0,metered:0,totalIn:0,totalOut:0,events:[],offered:[],succeeded:[],failed:[],servers:[],external:[],skills:[],cost:{}};
}

module.exports = { newRecord, recordEvent, eventOf, observeRequest, observeResponse, observeCli, names, add, identifier, numeric };
