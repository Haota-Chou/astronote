"use strict";

const { browserTool } = require("./web-browse.js");
const { MAX_TOOL_ROUNDS } = require("../constants.js");

// These references live for one inference turn. They are never persisted.
// Signatures only compare progress. They are not used as permission tokens.
const turns = new WeakMap();
const imageGroups = new WeakSet();
const listeners = new WeakMap();
function watchResults(owner,callback) {
  if(owner && typeof callback==="function")listeners.set(owner,callback);
}
const imageLimit = 72;
const actionLimit = 512;
const roundLimit = 128;
const outputLimit = 2400000;

function sample(s) {
  if (typeof s !== "string") return "";
  return [s.length,s.slice(0,72),s.slice(-48)];
}
function signature(name,args,r) {
  const key = JSON.stringify([name,args?.action,args?.path,args?.query,args?.page,args?.offset,args?.start,args?.time,args?.tabId,args?.ref,
    args?.frameId,args?.cursor,args?.videoId,args?.index,args?.range,args?.direction,
    r?.path,r?.url,r?.page,r?.offset,r?.next,r?.code,r?.currentTime,r?.end,r?.scrollTop,r?.scroll?.y,r?.transaction,
    sample(r?.text || r?.content),sample(r?.image?.data),sample(JSON.stringify(r?.matches || r?.entries || r?.items || r?.controls || r?.cues || []))]);
  let h = 0;
  for (let i=0;i<key.length;i++) h = Math.imul(h,31)+key.charCodeAt(i)|0;
  return h;
}
function toolFlow(owner) {
  if (owner && turns.has(owner)) return turns.get(owner);
  const seen = new Set();
  let calls = 0, repeats = 0, fresh = 0, size = 0, pictures = 0, final = -1;
  const state = {
    get calls() { return calls; },
    get progress() { return fresh; },
    get stalled() { return repeats>=7; },
    get exhausted() { return calls>=actionLimit || size>=outputLimit; },
    get finishing() { return final>=0; },
    terminal(round) {
      if (final>=0) return round===final ? [] : null;
      final = round;
      return [];
    },
    blocked() {
      if (state.stalled) return {code:"no_progress",error:"Repeated operations gave no new evidence. Report progress, limitations and the next cursor."};
      if (state.exhausted || state.finishing) return {code:"segment_complete",error:"This segment is complete. Summarize verified results and give a continuation point."};
    },
    record(name,args,result) {
      calls++;
      const {image,...data} = result || {};
      if (image) pictures++;
      const id = signature(name,args,result);
      size += JSON.stringify(data).length;
      if (result?.error || !result || seen.has(id)) repeats++;
      else { repeats = 0; fresh++; }
      seen.add(id);
      // An optional observer cannot break the tool transaction or its result.
      try {listeners.get(owner)?.(name,args,result);}
      catch (_) {state.observationIncomplete=true;}
      return result;
    },
    get imageAvailable() { return pictures<imageLimit; }
  };
  if (owner) turns.set(owner,state);
  return state;
}

// Keep original tool-call IDs and order. Never modify an attachment, a user
// message or the most recent result. Flag compacted content explicitly.
function markImageGroup(message) { imageGroups.add(message); }
function reduceToolHistory(messages,limit=114000) {
  const parts = [], visual = [];
  let total = 0, reduced = false;
  for (const item of messages) {
    if (imageGroups.has(item)) { visual.push(item); continue; }
    const results = item.role === "tool" ? [item] : item.role === "user" && Array.isArray(item.content) ?
      item.content.filter(b=>b.type === "tool_result") : [];
    for (const part of results) {
      if (Array.isArray(part.content) && part.content.some(b=>b.type==="image")) visual.push(part);
      const raw = typeof part.content === "string" ? part.content : part.content?.[0]?.text;
      if (typeof raw !== "string") continue;
      total += raw.length;
      if (raw.length>650) parts.push({part,raw});
    }
  }
  for (const part of visual.slice(0,-6)) {
    if (imageGroups.has(part)) part.content = "An older tool image was omitted from this request. Obtain it again only if essential.";
    else part.content = part.content.filter(b=>b.type!=="image").concat({type:"text",text:"Earlier image omitted for context."});
    reduced=true;
    imageGroups.delete(part);
  }
  // Keep two complete recent results even if the endpoint's budget is small.
  for (const {part,raw} of parts.slice(0,-2)) {
    if (total <= limit) break;
    let value;
    try { value = JSON.parse(raw); } catch (_) { continue; }
    if (!value || typeof value!=="object" || value.omittedEarlierContent) continue;
    const saved = {omittedEarlierContent:true,previousCharacters:raw.length};
    for (const k of ["path","ref","title","url","kind","page","pages","offset","next","revision","code","status","error",
      "sourceRange","scanLimit","partialText","inaccessibleFrame","more",
      "start","end","videoId","transaction","assetRef","imageRef","evidence","partial","truncated","count","matched"]) {
      const v = value[k];
      if (v!=null && JSON.stringify(v).length <= 420) saved[k] = v;
    }
    const excerpt = value.text || value.content;
    if (typeof excerpt === "string") saved.excerpt = excerpt.slice(0,200).replace(/[\ud800-\udbff]$/,"");
    const short = JSON.stringify(saved);
    if (short.length >= raw.length) continue;
    if (typeof part.content === "string") part.content = short;
    else part.content[0].text = short;
    total -= raw.length-short.length;
    reduced=true;
  }
  return reduced;
}

// An observed result extends a working task. Repeated failures and resource
// exhaustion leave a final answer turn. Preserve the legacy read-only bridge.
function roundTools(tools,round,browser,flow) {
  if (flow && (flow.finishing || flow.blocked() || round >= roundLimit)) return flow.terminal(round);
  if (round < MAX_TOOL_ROUNDS) return tools;
  if (flow?.progress && (!browser || browser.enhanced || browser.attachmentTool)) return tools;
  if (browser?.enhanced && browser.engaged) return flow ? flow.terminal(round) : [];
  if (!browser?.auto || !browser.engaged || round > MAX_TOOL_ROUNDS + 3) return null;
  if (round === MAX_TOOL_ROUNDS + 3) return [];
  return tools.filter(t => (t.function?.name || t.name) === browserTool.name);
}

module.exports = { watchResults, roundTools, toolFlow, reduceToolHistory, markImageGroup, actionLimit, imageLimit, outputLimit, roundLimit };
