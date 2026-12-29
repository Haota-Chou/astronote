"use strict";

const { privateText } = require("../core/private-text.js");

const { rememberOrigin } = require("../core/study/trace.js");
const { createHash } = require("crypto");
const { mediaPlan, normalizeCues } = require("../core/media.js");
const { problem, publicLocation } = require("../core/viewer.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { delay } = require("../infrastructure/web-navigation.js");
const { runPlayer } = require("../infrastructure/viewer-player.js");
const { sampleFrames, composeFrames } = require("../infrastructure/media-frames.js");
const { audioSegment, wavFromSegment, recognizeSpeech } = require("../infrastructure/media-audio.js");
const { tr } = require("../i18n/index.js");

const errors = {
  no_video:"No accessible video. Inspect the page or switch to the visible, permitted player.",
  select_video:"Select the videoId from video_list.",
  protected_media:"Media is protected. Do not extract it or bypass site restrictions.",
  playback_denied:"The player requires a local user gesture. Do not bypass autoplay restrictions.",
  media_error:"The player reported a media or decoder error.",
  no_captions:"No readable subtitle track. Check tracks, or use permitted audio.",
  sampling_unavailable:"No permitted separate decoder or canvas pixels. Check subtitles or visible player controls.",
  cue_too_long:"An individual cue exceeds the safe message budget.",
  out_of_range:"Use a time within the available media.",
  not_seekable:"The requested time is not seekable.",
  seek_unverified:"Seek did not settle at the target. Check video_info.",
  no_checkpoint:"No saved playback position for this video.",
  needs_live_playback:"For this stream use normal 1x playback at the requested start. Capture is local and time-limited.",
  audio_restricted:"No permitted decodable audio in this player.",
  audio_discontinuous:"Audio and player clocks diverged, so no timeline was inferred.",
  speech_language:"No matching local language. Use a listed recognizer or the subtitle track.",
  speech_unavailable:"Local speech recognition is unavailable. No audio was uploaded.",
  speech_timeout:"Local speech recognition timed out.",
  frame_budget:"Image limit reached. Narrow the sample or continue in a new segment.",
  playback_interrupted:"No verified playback interval. Playback stalled or the position changed."
};
function issue(code) {
  return errors[code] ? {code,error:errors[code],retryable:false} : problem(code);
}

// Vault-scoped, local only. No media bytes, URLs, titles or transcript text.
// Playback positions and sample cursors are deliberately separate.
function checkpoints(app) {
  const name = "astronote-media-v1";
  let memory = {};
  function get() {
    try {
      const value = app.loadLocalStorage?.(name);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch (_) {}
    return memory;
  }
  return {
    key(page,info) {
      const source = /^[a-f0-9]{64}$/.test(info.sourceDigest) ? info.sourceDigest : info.token;
      return createHash("sha256").update(JSON.stringify([publicLocation(page.url).replace(/#(?:t=|page=|\\d).*$/,""),
        source,info.ordinal,Math.round(info.duration || 0),info.width,info.height])).digest("hex");
    },
    read(key) {
      const record = get()[key];
      if (!record || !(record.updated > Date.now()-30*86400000)) return {};
      const valid = {};
      for (const k of ["position","nextSample","nextAudio","nextCue"]) {
        if (Number.isFinite(record[k]) && record[k] >= 0) valid[k] = record[k];
      }
      return valid;
    },
    set(key,patch) {
      const all = {...get()};
      if (patch) all[key] = {...this.read(key),...patch,updated:Date.now()};
      else delete all[key];
      const entries = Object.entries(all).filter(([k,r]) => /^[a-f0-9]{64}$/.test(k) && r?.updated > Date.now()-30*86400000)
        .sort((a,b) => b[1].updated-a[1].updated).slice(0,200);
      memory = Object.fromEntries(entries);
      try {
        if (app.saveLocalStorage) {
          app.saveLocalStorage(name,memory);
          return "vault_local";
        }
      } catch (_) {}
      return "task";
    }
  };
}

function mediaController(view,session,report) {
  const signal = session.signal, saved = checkpoints(view.app);
  const ids = new Map(), started = new Map();
  function clear(complete) {
    ids.clear();
    if (!complete) for (const [token,page] of started) {
      void runPlayer(page,new AbortController().signal,{action:"video_pause",token,cleanup:true});
    }
    started.clear();
  }
  function expose(page,info,key = saved.key(page,info)) {
    const {token,ordinal,sourceDigest,...player} = info;
    if (!ids.has(token)) ids.set(token,"v"+(ids.size+1));
    return rememberOrigin({videoId:ids.get(token),...player,checkpoint:saved.read(key)},{mediaKey:key,slot:ordinal+1});
  }
  function current(page) {
    return session.current() && !session.tabs?.background() && samePage(page,currentPage(view));
  }
  function label(evidence) {
    if (evidence === "sampled_frames") return tr("Sample video frames","抽取视频帧");
    if (evidence === "playback") return tr("Verify playback","核对播放片段");
    if (evidence === "captions") return tr("Read captions","读取字幕");
    if (evidence === "speech") return tr("Transcribe locally","本机转写");
    return tr("Video information","视频信息");
  }
  async function call(a) {
    const page = currentPage(view);
    if (!page || !current(page)) return problem("disconnected");
    const found = await runPlayer(page,signal,{frameId:a.frameId});
    if (found.code) return issue(found.code);
    const players = found.players.map(p => expose(page,p));
    const location = publicLocation(page.url);
    if (a.action === "video_list") {
      report(label("metadata"));
      return {players,evidence:"metadata",url:location,partial:found.partial};
    }
    if (!players.length) return issue("no_video");
    if (!a.videoId && players.length !== 1) return {...issue("select_video"),players};
    const idx = a.videoId ? players.findIndex(p => p.videoId === a.videoId) : 0;
    if (idx < 0) return issue("stale_element");
    const player = found.players[idx], {token,frameId} = player, {videoId} = players[idx];
    const base = {videoId,frameId,url:location,title:player.title};
    const key = saved.key(page,player);
    const run = (action,fields = {},task,ms) => current(page) ?
      runPlayer(page,signal,{action,token,...fields},task,ms) : Promise.resolve({code:"changed_tab"});
    const finish = (evidence,result,chars,mark) => {
      if (!current(page)) return issue("changed_tab");
      report(label(evidence),!!result.image,chars);
      return rememberOrigin({...base,evidence,...result,...(mark ? {checkpointScope:saved.set(key,mark)} : {})},
        {mediaKey:key,slot:player.ordinal+1});
    };
    if (a.action === "video_info") return finish("metadata",players[idx]);
    if (a.action === "video_forget") return {videoId,status:"cleared",scope:saved.set(key,null)};
    if (player.protected) return issue("protected_media");
    if (a.action === "video_subtitles" || a.action === "video_transcript") {
      const c = await run("video_subtitles",{track:a.track,start:a.start,end:a.end,offset:a.offset});
      if (!c.code) {
        const cues = normalizeCues(c.cues);
        if (privateText(cues.map(v=>v.text).join("\n"))) return problem("protected");
        return finish("captions",{cues,track:c.track,kind:c.kind,language:c.language,
          ...(c.next != null ? {next:{...a,track:c.track,offset:c.next,videoId}} : {})},
          cues.reduce((n,q) => n+q.text.length,0),{nextCue:c.next ?? null});
      }
      if (a.action !== "video_transcript" || c.code !== "no_captions" || a.track) return issue(c.code);
    }
    if (a.action === "video_audio_segment" || a.action === "video_transcript") {
      const start = a.start ?? player.currentTime, end = Math.min(a.end ?? Infinity,player.duration ?? Infinity,start+45);
      if (!Number.isFinite(start) || !(end > start)) return issue("out_of_range");
      const b = await run("audio",{start,end},audioSegment,Math.max(15000,(end-start+6)*1000));
      if (b.code) return issue(b.code);
      if (!current(page)) return issue("changed_tab");
      const wave = wavFromSegment(b.pcm);
      if (!wave) return issue("audio_restricted");
      const speech = await recognizeSpeech(wave,a.language,signal);
      wave.fill(0);
      if (speech.code) return {...issue(speech.code),languages:speech.languages,sampled:[b.start,b.end]};
      const cues = speech.results.filter(c => Number.isFinite(c.start) && Number.isFinite(c.duration) && c.duration > 0 &&
        typeof c.text === "string" && c.start >= 0 && c.start+b.start < b.end)
        .map(c => ({start:b.start+c.start,end:Math.min(b.end,b.start+c.start+c.duration),text:privateText(c.text) ? "[private]" : c.text,confidence:c.confidence}));
      const more = b.end+.1 < Math.min(a.end ?? Infinity,player.duration ?? Infinity);
      return finish("speech",{method:"Windows offline dictation",start:b.start,end:b.end,source:b.source,language:speech.language,
        rms:b.rms,cues,approximate:true,...(more ? {next:{...a,videoId,start:b.end}} : {})},
        cues.reduce((n,q) => n+q.text.length,0),{nextAudio:more ? b.end : null});
    }
    const retain = (img,time) => session.rememberImage?.(img,{...base,time,kind:"video_frame"});
    const compose = frames => composeFrames(view.rootEl.ownerDocument,frames,retain);
    if (a.action === "video_frame" || a.action === "video_frames") {
      const plan = mediaPlan(a,player.duration,player.currentTime);
      if (plan.code) return issue(plan.code);
      if (!session.reserveImage()) return issue("frame_budget");
      const frames = await run("frames",{times:plan.times,live:a.action === "video_frame" && a.time == null},sampleFrames,22000);
      if (frames.code) return issue(frames.code);
      if (!current(page)) return issue("changed_tab");
      const result = await compose(frames.frames);
      if (!result.image) return issue("frame_budget");
      return finish("sampled_frames",{...result,...(plan.next ? {next:{...plan.next,videoId}} : {})},0,
        a.action === "video_frames" ? {nextSample:plan.next?.start ?? null} : null);
    }
    if (a.action === "video_watch") {
      const played = await watch(run,player,a.duration || 6,session.visual && session.reserveImage(),page,started,signal);
      if (played.code) return issue(played.code);
      if (!current(page)) return issue("changed_tab");
      const {samples,...result} = played;
      const visuals = samples.length ? await compose(samples) : {};
      return finish("playback",{...result,...visuals,visualEvidence:!!visuals.image},0,{position:played.end});
    }
    const resume = a.action === "video_resume";
    const time = resume ? saved.read(key).position : a.time;
    if (resume && !Number.isFinite(time)) return issue("no_checkpoint");
    const v = await run(resume ? "video_seek" : a.action,{time,rate:a.rate});
    if (v.code) return issue(v.code);
    if (a.action === "video_play" && player.paused) started.set(token,page);
    if (a.action === "video_pause") started.delete(token);
    const result = expose(page,v.player,key);
    const save = ["video_seek","video_pause"].includes(a.action);
    if (save) result.checkpoint.position = result.currentTime;
    return finish("player_state",{...result,status:resume ? "position_restored" : "observed"},0,save ? {position:result.currentTime} : null);
  }
  return {call,clear};
}

// Observe real playback. A seek or an unexplained jump invalidates the
// interval. Keep the user's own already-running playback running.
async function watch(run,player,duration,visual,page,started,signal) {
  const samples = [], start = player.currentTime;
  const end = Math.min(start+duration,player.duration ?? Infinity);
  if (end <= start) return {code:"out_of_range"};
  if (player.paused) {
    const play = await run("video_play");
    if (play.code) return play;
    started.set(player.token,page);
  }
  let last = player, previous = Date.now(), next = start;
  const began = previous, deadline = began + Math.min(50000,8000+duration*1000/Math.max(.25,player.rate));
  try {
    do {
      const data = await run("probe");
      if (data.code) return data;
      const p = data.player, now = Date.now(), jump = p.currentTime-last.currentTime;
      if (jump < -.05 || p.rate !== player.rate || jump > player.rate*(now-previous)/1000+.65 ||
        (p.paused && !p.ended && p.currentTime < end)) return {code:"playback_interrupted"};
      last = p; previous = now;
      if (visual && samples.length < 5 && p.currentTime >= next) {
        const result = await run("frames",{times:[p.currentTime],live:true},sampleFrames,2500);
        if (result.frames?.length === 1) samples.push(result.frames[0]);
        else visual = false;
        next += Math.max(.3,duration/5);
      }
      if (p.currentTime >= end || p.ended || now >= deadline) break;
    } while (await delay(signal,235));
  } finally {
    if (player.paused) {
      const result = await run("video_pause");
      if (result.player) { last = result.player; started.delete(player.token); }
      else if (started.has(player.token)) {
        void runPlayer(page,new AbortController().signal,{token:player.token,action:"video_pause",cleanup:true});
      }
    }
  }
  const decoded = last.frames != null && player.frames != null ? last.frames-player.frames : null;
  if (signal.aborted || last.currentTime <= start || decoded === 0) return {code:"playback_interrupted"};
  return {start,end:last.currentTime,rate:player.rate,decodedFrames:decoded,elapsedMs:Date.now()-began,
    complete:last.currentTime+.05 >= end,samples};
}

module.exports = { mediaController };
