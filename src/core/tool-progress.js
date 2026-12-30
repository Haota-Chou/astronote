"use strict";

const { mediaBlocks } = require("./media-blocks.js");
const { estimateTokensFromText } = require("./token-estimate.js");
const { originOf, rememberOrigin } = require("./study/trace.js");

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
const automaticReadLimit = 768000;

// Compare complete JSON input and delivered output, not selected parameters or
// fragments of long pages. Hold only the immediately preceding call in memory.
function signature(name,args,result) {
  if (!(result?.image || result?.images || result?.audio)) return JSON.stringify([name,args,result]);
  // Do not hold or stringify base64 recordings and every HD frame twice.
  const {pictures,audio,body}=mediaBlocks(result);
  const digest=item=>{
    if (!item || typeof item!=="object") return item;
    const {data,...meta}=item;
    if (typeof data!=="string") return item;
    let code=2166136261;
    for (let i=0;i<data.length;i++) code=Math.imul(code^data.charCodeAt(i),16777619);
    return [meta,data.length,code];
  };
  return JSON.stringify([name,args,body,pictures.map(digest),digest(audio)]);
}

function toolFlow(owner) {
  if (owner && turns.has(owner)) return turns.get(owner);
  let previous;
  let calls = 0, repeats = 0, fresh = 0, size = 0, pictures = 0, final = -1;
  const state = {
    get calls() { return calls; },
    get progress() { return fresh; },
    get stalled() { return repeats>=7; },
    interrupted() { previous=undefined; repeats=0; },
    get exhausted() { return calls>=actionLimit || size>=outputLimit; },
    get finishing() { return final>=0; },
    terminal(round) {
      if (final>=0) return round===final ? [] : null;
      final = round;
      return [];
    },
    blocked() {
      if (state.exhausted || state.finishing) return {code:"segment_complete",error:"This segment is complete. Summarize verified results and give a continuation point."};
    },
    record(name,args,result) {
      calls++;
      const {pictures:images,body:data}=mediaBlocks(result);
      pictures+=images.length;
      const id = signature(name,args,result);
      size += JSON.stringify(data).length;
      if (id === previous) repeats++;
      else { repeats=0; if (result && !result.error) fresh++; }
      previous=id;
      if (state.stalled && result && typeof result === "object" && !Array.isArray(result)) {
        const withHint = {...result,progressHint:"The same call keeps returning the same result. Check the cursor, adjust the arguments or try another tool."};
        const origin = originOf(result);
        result = origin ? rememberOrigin(withHint,origin) : withHint;
      }
      // An optional observer cannot break the tool transaction or its result.
      try {listeners.get(owner)?.(name,args,result);}
      catch (_) {state.observationIncomplete=true;}
      return result;
    },
    get remainingImages() { return Math.max(0,imageLimit-pictures); },
    get imageAvailable() { return pictures<imageLimit; }
  };
  if (owner) turns.set(owner,state);
  return state;
}

// Keep original tool-call IDs and order. Never modify an attachment, a user
// message or the most recent result. Flag compacted content explicitly.
function markImageGroup(message) { imageGroups.add(message); }
function reduceToolHistory(messages,limit=420000,tokenLimit=Infinity) {
  const parts = [], visual = [];
  let total = 0, tokens = 0, reduced = false;
  for (const item of messages) {
    if (imageGroups.has(item)) { visual.push(item); continue; }
    const results = item.role === "tool" ? [item] : item.role === "user" && Array.isArray(item.content) ?
      item.content.filter(b=>b.type === "tool_result") : [];
    for (const part of results) {
      if (Array.isArray(part.content) && part.content.some(b=>b.type==="image")) visual.push(part);
      const raw = typeof part.content === "string" ? part.content : part.content?.[0]?.text;
      if (typeof raw !== "string") continue;
      total += raw.length;
      const cost = Number.isFinite(tokenLimit) ? estimateTokensFromText(raw) : 0;
      tokens += cost;
      if (raw.length>650) parts.push({part,raw,cost});
    }
  }
  for (const part of visual.slice(0,-6)) {
    if (imageGroups.has(part)) part.content = "An older tool image was omitted from this request. Obtain it again only if essential.";
    else part.content = part.content.filter(b=>b.type!=="image").concat({type:"text",text:"Earlier image omitted for context."});
    reduced=true;
    imageGroups.delete(part);
  }
  // Keep two complete recent results even if the endpoint's budget is small.
  for (const {part,raw,cost} of parts.slice(0,-2)) {
    if (total <= limit && tokens <= tokenLimit) break;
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
    if (cost) tokens -= cost-estimateTokensFromText(short);
    reduced=true;
  }
  return reduced;
}

// Every authorized tool stays available across rounds. A finite resource
// boundary still reserves one last response to report partial progress.
function roundTools(tools,round,browser,flow) {
  if (flow?.finishing || flow?.exhausted || round>=roundLimit) {
    return flow ? flow.terminal(round) : round===roundLimit ? [] : null;
  }
  return tools;
}

module.exports = { watchResults, roundTools, toolFlow, reduceToolHistory, markImageGroup, automaticReadLimit, actionLimit, imageLimit, outputLimit, roundLimit };
