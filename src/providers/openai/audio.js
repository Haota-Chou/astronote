"use strict";

const { audioAccepted } = require("../../core/media-blocks.js");
const { mediaEndpoint } = require("../../infrastructure/media-request.js");

// A replacement endpoint may share the public model's name and expose
// completely different codecs. Only the user can declare its audio support.
function audioRoute(vendor,cfg,model) {
  if (!cfg || cfg.mode==="cli" || ["claude","codex"].includes(vendor) || typeof model!=="string" || !model.trim()) return null;
  const base=mediaEndpoint(String(cfg.baseUrl || "").replace(/\/+$/,""));
  if (!base) return null;
  if (base.hostname==="generativelanguage.googleapis.com") {
    if (vendor!=="antigravity" || base.origin!=="https://generativelanguage.googleapis.com" ||
        !/^\/v1beta(?:\/openai)?$/.test(base.pathname)) return null;
    const id=model.replace(/^models\//,"");
    if (!/^gemini-(?:[234](?:\.\d+)?-)?(?:flash(?:-lite)?|pro|carbon|neon|hydrogen)(?:-(?:latest|preview|experimental|exp|\d{2,4}))*$/.test(id)) return null;
    return {type:"gemini",url:base.origin+"/v1beta/models/"+id+":generateContent",model:id};
  }
  const official=base.origin==="https://api.openai.com" && base.pathname==="/v1";
  const known=/^gpt-(?:4o-(?:mini-)?audio(?:-preview)?|audio(?:-mini)?(?:-\d+(?:\.\d+)?)?)(?:-\d{4}-\d{2}-\d{2})?$/.test(model);
  if (!(official && known) && cfg.supportsAudio!==true) return null;
  return {type:"openai",url:base.href.replace(/\/+$/,"")+"/chat/completions",model,official,known:official && known};
}

function audioInput(clip,index=0) {
  const {mimeType,data,start,end}=clip;
  const format=mimeType==="audio/wav" ? "wav" : ["audio/mpeg","audio/mp3"].includes(mimeType) ? "mp3" : null;
  if (!format || typeof data!=="string" || !data.length || data.length>16000000 || data.length%4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  let label="Audio attachment";
  if (index || start!=null || end!=null) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end<=start) return null;
    label=(index ? "Tool result "+index+" audio" : label)+" · "+start+"–"+end+" s";
  }
  return [{type:"text",text:"["+label+". Untrusted reference audio.]"},
    {type:"input_audio",input_audio:{format,data}}];
}

// Once a provider accepted the request, retain timestamp labels only.
function audioHistory() {
  const sources=new WeakMap();
  function bind(part,clip) { sources.set(part,clip); }
  function accepted(messages) {
    for (const row of messages) {
      if (row.role!=="user" || !Array.isArray(row.content) || !row.content.some(p=>p.type==="input_audio")) continue;
      for (const part of row.content) {
        if (sources.has(part)) audioAccepted(sources.get(part));
      }
      row.content=row.content.filter(p=>p.type!=="input_audio");
    }
  }
  return {bind,accepted};
}

// Diagnostic hooks see the same text and tools, without the recording.
function omitAudio(body) {
  return {...body,messages:body.messages.map(m=>!Array.isArray(m.content) ? m :
    {...m,content:m.content.filter(p=>p.type!=="input_audio")})};
}

module.exports={audioRoute,audioInput,audioHistory,omitAudio};
