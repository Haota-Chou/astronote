"use strict";

const { webAddress,loopbackOrigin,sideEffectUrl } = require("./web-address.js");

const audioWindow=90;
function asrEndpoint(value) {
  if (typeof value!=="string" || !value || value.length>1024 || !webAddress(value,true) ||
      /[?#%\\\s]/.test(value) || sideEffectUrl(value)) return null;
  const url=new URL(value);
  if (!loopbackOrigin(url) && url.protocol!=="https:") return null;
  if (!/^\/[A-Za-z0-9._/-]*$/.test(url.pathname)) return null;
  url.pathname=url.pathname.replace(/\/+$/,"") || "/v1";
  if (!url.pathname.endsWith("/audio/transcriptions")) url.pathname+="/audio/transcriptions";
  return url.href;
}

// Only settings chosen in Obsidian participate in routing. There is no URL,
// binary path, account, key or command in the model-facing arguments.
function mediaSettings(saved) {
  const path=k=>typeof saved?.[k]==="string" && saved[k].length<=1024 &&
    !/[\u0000-\u001f\u007f]/.test(saved[k]) ? saved[k].trim() : "";
  const base=path("asrBase"),endpoint=asrEndpoint(base);
  const asrModel=path("asrModel") || "whisper-1";
  const apiKeySecret=path("apiKeySecret");
  const bound=!!endpoint && !!apiKeySecret && endpoint===saved?.asrTarget;
  return {ytDlp:path("ytDlp"),ffmpeg:path("ffmpeg"),ffprobe:path("ffprobe"),
    asrBase:endpoint ? base : "",asrModel:/^[a-zA-Z0-9_.:/-]{1,120}$/.test(asrModel) ? asrModel : "",
    apiKeySecret:bound ? apiKeySecret:"",asrTarget:bound ? endpoint:""};
}

function audioRoute(session,config) {
  if (typeof session?.acpAudio==="function") return {native:"acp"};
  if (["gemini","openai"].includes(session?.nativeAudio)) return {native:session.nativeAudio};
  const endpoint=asrEndpoint(config?.asrBase);
  if (!endpoint || !/^[a-zA-Z0-9_.:/-]{1,120}$/.test(config?.asrModel || "")) return {code:"audio_unavailable"};
  if (config.apiKeySecret && config.asrTarget!==endpoint) return {code:"asr_secret"};
  return {endpoint,model:config.asrModel,secret:config.apiKeySecret || ""};
}

function audioPlan(a,player,window=audioWindow) {
  const start=a.start ?? player.currentTime;
  const through=Math.min(a.end ?? Infinity,player.duration ?? Infinity),end=Math.min(through,start+window);
  if (!Number.isFinite(start) || start<0 || !Number.isFinite(end) || end<=start) return {code:"out_of_range"};
  return {start,end,through};
}

module.exports={audioWindow,asrEndpoint,mediaSettings,audioRoute,audioPlan};
