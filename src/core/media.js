"use strict";

const maxSamples=20;
const visualMedia = ["video_frame","video_frames"];
const mediaActions = ["video_list","video_info","video_play","video_pause","video_seek","video_set_speed",
  ...visualMedia,"video_subtitles","video_transcript","video_audio_segment","video_playlist","video_watch","video_resume","video_forget"];
const seconds = {type:"number",minimum:0,maximum:31536000};
const mediaFields = {
  videoId:{type:"string",description:"Use a player ID returned by video_list. Optional with a single video."},
  start:seconds,end:seconds,time:seconds,interval:{type:"number",minimum:.1,maximum:3600},
  rate:{type:"number",minimum:.25,maximum:4},duration:{type:"number",minimum:.5,maximum:30},
  layout:{type:"string",enum:["sequence","grid"]},engine:{type:"string",enum:["auto","player","local"]},
  track:{type:"integer",minimum:1,maximum:512},language:{type:"string",description:"Preferred caption or transcription language, e.g. zh-CN."}
};
const mediaGuide = "video_list or video_info(videoId?) returns metadata. video_play, video_pause, video_seek(time), video_set_speed(rate), video_watch(duration) for actual playback, video_resume for a saved position, video_forget to clear it. video_playlist for accessible chapters. video_subtitles(track?), video_transcript or video_audio_segment(start,end,language?) for timed cues or authorized audio. Follow next for longer intervals. engine:auto, player, or local (optional installed tools on public media only). All times in seconds. Distinguish metadata, captions, playback and sampling. Never claim unwatched intervals.";
const frameGuide = " video_frame(time?) or video_frames(start,end,interval) returns separate time-labelled keyframes (optional layout:grid). Player sampling seeks then restores. Use next. Report sampled times only.";

function mediaArguments(a,visual) {
  const only = (...fields) => Object.keys(a).every(k => ["action","frameId","videoId",...fields].includes(k));
  const has = k => Object.hasOwn(a,k);
  if (has("videoId") && (typeof a.videoId !== "string" || !/^v[1-9]\d{0,7}$/.test(a.videoId))) return false;
  if (has("frameId") && (typeof a.frameId !== "string" || !/^f(?:0|[1-9]\d{0,8})$/.test(a.frameId))) return false;
  if (has("offset") && (!Number.isSafeInteger(a.offset) || a.offset < 0 || a.offset > 10000000)) return false;
  if (has("language") && (typeof a.language !== "string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(a.language))) return false;
  if (has("layout") && !mediaFields.layout.enum.includes(a.layout) || has("engine") && !mediaFields.engine.enum.includes(a.engine)) return false;
  if (has("track") && !Number.isSafeInteger(a.track)) return false;
  for (const k of ["time","start","end","interval","rate","duration","track"]) {
    if (has(k) && (!Number.isFinite(a[k]) || a[k] < mediaFields[k].minimum || a[k] > mediaFields[k].maximum)) return false;
  }
  if (has("end") && a.end <= (a.start || 0)) return false;
  switch (a.action) {
    case "video_list": return !has("videoId") && only();
    case "video_playlist": return only("offset","engine");
    case "video_info": case "video_play": case "video_pause": case "video_resume": case "video_forget": return only();
    case "video_watch": return only("duration");
    case "video_seek": return has("time") && only("time");
    case "video_set_speed": return has("rate") && only("rate");
    case "video_frame": return visual && only("time");
    case "video_frames": return visual && only("start","end","interval","layout","engine");
    case "video_subtitles":
    case "video_transcript": return only("track","start","end","offset","language","engine");
    case "video_audio_segment": return only("start","end","language","engine") && has("start") && has("end");
    default: return false;
  }
}

function mediaPlan(a,duration,position) {
  const single = a.action === "video_frame";
  const start = single ? a.time ?? position : a.start ?? position;
  const end = Math.min(a.end ?? (duration || start+60),duration || Infinity);
  const step = a.interval || Math.min(3600,Math.max(.5,Math.ceil((end-start)*1000/maxSamples)/1000));
  if (!Number.isFinite(start) || start < 0 || start >= end) return {code:"out_of_range"};
  const times = [];
  for (let i=0;i<(single ? 1 : maxSamples);i++) {
    const t = Math.round((start+i*step)*1000)/1000;
    if (t >= end) break;
    times.push(t);
  }
  const next = Math.round((start+times.length*step)*1000)/1000;
  return {times,...(!single && next < end ? {next:{...a,start:next,end,interval:step}} : {})};
}

function frameDelta(a,b) {
  if (!a?.length || a.length !== b?.length) return null;
  let total = 0;
  for (let i=0;i<a.length;i++) total += Math.abs(a[i]-b[i]);
  return Math.round(10000*total/(a.length*255))/10000;
}

function normalizeCues(cues) {
  return cues.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start && typeof c.text === "string")
    .map(c => ({start:c.start,end:c.end,text:c.text.replace(/<[^>\n]{1,120}>/g,"").replace(/\u0000/g,"").trim()})).filter(c=>c.text);
}

module.exports = { maxSamples, mediaActions, mediaFields, mediaGuide, frameGuide, visualMedia, mediaArguments, mediaPlan, frameDelta, normalizeCues };
