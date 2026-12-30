"use strict";

const { randomBytes } = require("crypto");
const { postMedia } = require("./media-request.js");
const { getVendorKey } = require("./credentials.js");
const { privateText } = require("../core/private-text.js");
const { asrEndpoint } = require("../core/media-policy.js");

function parseSpeech(raw,clip) {
  const fail={code:"asr_invalid"};
  let doc;
  try { doc=JSON.parse(raw); } catch (_) { return fail; }
  if (!doc || typeof doc!=="object" || doc.error) return fail;
  const {start,end}=clip;
  const cues=[];
  if (Array.isArray(doc.segments) && doc.segments.length) {
    if (doc.segments.length>2000) return fail;
    for (const s of doc.segments) {
      if (!s || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start<0 || s.start>=s.end ||
          start+s.start>=end || typeof s.text!=="string" || s.text.length>24000) return fail;
      const text=s.text.trim();
      if (text) cues.push({start:start+s.start,end:Math.min(end,start+s.end),text});
    }
  } else if (typeof doc.text==="string" && doc.text.trim()) {
    cues.push({start,end,text:doc.text.trim()});
  }
  const text=cues.map(c=>c.text).join("\n");
  if (text.length>48000) return fail;
  if (privateText(text)) return {code:"protected"};
  return {cues,approximate:!doc.segments?.length,timing:doc.segments?.length ? "service_segments":"clip_only"};
}

async function transcribe(app,route,clip,language,signal,post=postMedia) {
  if (signal.aborted) return {code:"stopped"};
  if (!route.endpoint || route.endpoint!==asrEndpoint(route.endpoint) ||
      !/^[a-zA-Z0-9_.:/-]{1,120}$/.test(route.model) || !["audio/wav","audio/mpeg","audio/mp3"].includes(clip.mimeType) ||
      typeof clip.data!=="string" || !clip.data || clip.data.length>16000000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(clip.data))
    return {code:"restricted"};
  const key=route.secret ? getVendorKey(app,{apiKeySecret:route.secret}) : "";
  if (route.secret && (!key || /[^\x21-\x7e]/.test(key))) return {code:"asr_secret"};
  const boundary="----astronote-"+randomBytes(18).toString("hex");
  const part=(name,value)=>"--"+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n'+value+"\r\n";
  const compact=/^gpt-4o(?:-mini)?-transcribe/.test(route.model);
  let prefix=part("model",route.model)+part("response_format",compact ? "json":"verbose_json");
  if (!compact) prefix+=part("timestamp_granularities[]","segment");
  const lang=language?.split("-")[0];
  if (lang && /^[a-zA-Z]{2,3}$/.test(lang)) prefix+=part("language",lang.toLowerCase());
  const extension=clip.mimeType==="audio/wav" ? "wav":"mp3";
  prefix+="--"+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="segment.'+extension+
    '"\r\nContent-Type: '+clip.mimeType+"\r\n\r\n";
  const raw=Buffer.from(clip.data,"base64");
  const body=Buffer.concat([Buffer.from(prefix),raw,Buffer.from("\r\n--"+boundary+"--\r\n")]);
  raw.fill(0);
  try {
    const response=await post({url:route.endpoint,body,signal,timeout:120000,headers:{
      "Content-Type":"multipart/form-data; boundary="+boundary,
      ...(key ? {Authorization:"Bearer "+key}:{})
    }});
    if (signal.aborted) return {code:"stopped"};
    if (response.status<200 || response.status>=300) return {code:"asr_rejected"};
    return parseSpeech(response.text,clip);
  } catch (_) {return {code:signal.aborted ? "stopped":"asr_unavailable"};}
  finally {body.fill(0);}
}

module.exports={parseSpeech,transcribe};
