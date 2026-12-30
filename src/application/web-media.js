"use strict";

const { privateText } = require("../core/private-text.js");

const { rememberOrigin } = require("../core/study/trace.js");
const { checkpoints } = require("../infrastructure/storage/media.js");
const { mediaPlan, normalizeCues } = require("../core/media.js");
const { problem, publicLocation } = require("../core/viewer.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { delay } = require("../infrastructure/viewer-time.js");
const { cleanupSignal } = require("../infrastructure/viewer-frames.js");
const { runPlayer,findPlayers } = require("../infrastructure/viewer-player.js");
const { captureFrames,composeFrames } = require("../infrastructure/media-frames.js");
const { readCaptions } = require("../infrastructure/media-captions.js");
const { accelerate } = require("./web-accelerator.js");
const { requestAudio } = require("./web-audio.js");
const { tr } = require("../i18n/index.js");

const errors = {
  no_video:"No accessible video. Inspect the page or switch to the visible, permitted player.",
  select_video:"Select the videoId from video_list.",
  protected_media:"Media is protected. Do not extract it or bypass site restrictions.",
  playback_denied:"The player requires a local user gesture. Do not bypass autoplay restrictions.",
  media_error:"The player reported a media or decoder error.",
  no_captions:"No readable subtitle track. Check tracks, or use permitted audio.",
  sampling_unavailable:"The visible player could not be captured safely. Keep the video in view or check the available captions.",
  cue_too_long:"An individual cue exceeds the safe message budget.",
  out_of_range:"Use a time within the available media.",
  not_seekable:"The requested time is not seekable.",
  seek_unverified:"Seek did not settle at the target. Check video_info.",
  checkpoint_unavailable:"Stored progress could not be verified. Older vault progress may remain. Check storage before resuming.",
  no_checkpoint:"No saved playback position for this video.",
  needs_live_playback:"For this stream use normal 1x playback at the requested start. Capture is local and time-limited.",
  audio_restricted:"No permitted decodable audio in this player.",
  audio_discontinuous:"Audio and player clocks diverged, so no timeline was inferred.",
  tools_unavailable:"No verified local accelerator. Check Audio and video settings or use the player.",
  local_unsupported:"This source is not available for public local decoding. Use an authorized player.",
  local_limit:"Local processing reached a resource limit. Use the player or reduce the interval.",
  no_chapters:"No accessible chapter list.",
  audio_unavailable:"No native audio input or configured transcription service. Choose an audio-capable model or configure transcription in Astronote. Nothing was captured.",
  audio_pending:"Audio delivery is pending in the current session. Finish the current prompt before requesting more.",
  asr_unavailable:"Transcription service unavailable. Check the endpoint. The request will not be replayed.",
  asr_invalid:"The transcription service returned incomplete or invalid timing. No transcript was inferred.",
  asr_rejected:"The configured transcription service rejected this request. Check the endpoint and model.",
  asr_secret:"The selected transcription credential is unavailable for this address. Select the secret again in settings.",
  frame_budget:"Image limit reached. Narrow the sample or continue in a new segment.",
  playback_interrupted:"No verified playback interval. Playback stalled or the position changed."
};
function issue(code) {
  return errors[code] ? {code,error:errors[code],retryable:false} : problem(code);
}

function mediaController(view,session,report) {
  const signal = session.signal, saved = checkpoints(view.app);
  const ids = new Map(), started = new Map(),byId=new Map(),receipts=new Map();
  function clear(complete) {
    ids.clear();byId.clear();receipts.clear();
    if (!complete) for (const [token,{page,frameId}] of started) {
      void runPlayer(page,cleanupSignal(signal),{action:"video_pause",frameId,token,cleanup:true});
    }
    started.clear();
  }
  function expose(page,info,key = saved.key(page,info)) {
    const {token,node,epoch,ordinal,sourceDigest,...player} = info;
    if (!ids.has(token)) ids.set(token,"v"+(ids.size+1));
    byId.set(ids.get(token),info.frameId);
    return rememberOrigin({videoId:ids.get(token),...player,...saved.state(key)},{mediaKey:key,slot:ordinal+1});
  }
  function current(page) {
    return !signal.aborted && session.current() && !session.tabs?.background() && samePage(page,currentPage(view));
  }
  function label(evidence) {
    if (evidence === "sampled_frames") return tr("Sample video frames","抽取视频帧");
    if (evidence === "playback") return tr("Verify playback","核对播放片段");
    if (evidence === "captions") return tr("Read captions","读取字幕");
    if (evidence === "speech") return tr("Transcribe audio","转写音频");
    if (evidence === "audio") return tr("Audio segment","音频片段");
    return tr("Video information","视频信息");
  }
  async function call(a) {
    const page = currentPage(view);
    if (!page || !current(page)) return problem("disconnected");
    const found = await findPlayers(page,signal,a.frameId || byId.get(a.videoId),a.action==="video_list");
    if (!current(page)) return issue("changed_tab");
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
      runPlayer(page,signal,{action,token,frameId,...fields},task,ms) : Promise.resolve({code:"changed_tab"});
    const finish = (evidence,result,chars,mark) => {
      if (!current(page)) return issue("changed_tab");
      report(label(evidence),!!result.image,chars);
      return rememberOrigin({...base,evidence,...result,...(mark ? {checkpointScope:saved.set(key,mark)} : {})},
        {mediaKey:key,slot:player.ordinal+1});
    };
    if (a.action === "video_info") return finish("metadata",players[idx]);
    if (a.action === "video_forget") {
      receipts.delete(key);
      const scope = saved.set(key,null);
      return scope === "vault_local" ? {videoId,status:"cleared",scope} :
        {...issue("checkpoint_unavailable"),videoId,status:"task_cleared",scope};
    }
    if (player.protected) return issue("protected_media");
    const refused=session.refusedMedia?.get(token);
    if (refused && refused.includes(a.action)) return issue("denied");
    const ctx={doc:view.rootEl?.ownerDocument,page,signal,player,current:()=>current(page),run,view,session,count:players.length};
    if (["video_subtitles","video_transcript","video_playlist"].includes(a.action)) {
      let c=a.engine==="local" ? await accelerate(ctx,a):await readCaptions(run,a,session.navigation);
      if (a.engine!=="local" && ["no_captions","no_chapters"].includes(c.code) && !a.track) {
        const local=await accelerate(ctx,a);
        // A private course can publish a player track while the anonymous
        // extractor is running. Check once before considering any audio.
        if (local) c=local;
        else if (ctx.localAttempted) c=await readCaptions(run,a,session.navigation);
      }
      if (!c.code) {
        const {next,...details}=c;
        // Extractor track numbers are not DOM TextTrack indices. Preserve
        // auto on continuation rather than silently pinning a local engine.
        const pin=c.track && (c.method!=="yt-dlp" || a.engine==="local");
        const more=next!=null ? {next:{...a,...(pin ? {track:c.track}:{}),offset:next,videoId}}:{};
        if (a.action==="video_playlist") {
          if (privateText(c.chapters.map(q=>q.title).join("\n"))) return problem("protected");
          return finish("chapters",{...details,...more});
        }
        const cues=normalizeCues(c.cues);
        if (privateText(cues.map(v=>v.text).join("\n"))) return problem("protected");
        return finish("captions",{...details,cues,...more},cues.reduce((n,q)=>n+q.text.length,0),{nextCue:next ?? null});
      }
      if (a.action!=="video_transcript" || c.code!=="no_captions" || a.track) return issue(c.code);
    }
    if (a.action==="video_audio_segment" || a.action==="video_transcript") {
      const sequence={};
      ctx.acknowledge=next=>{
        if (receipts.get(key)!==sequence || signal.aborted || !session.current()) return;
        receipts.delete(key);
        saved.set(key,{nextAudio:next});
        session.markAudio?.();
      };
      const result=await requestAudio(ctx,{...a,videoId},args=>accelerate(ctx,args));
      if (result.code) return issue(result.code);
      if (result.cues) receipts.delete(key);
      else receipts.set(key,sequence);
      return finish(result.cues ? "speech":"audio",result,result.cues?.reduce((n,c)=>n+c.text.length,0) || 0,
        result.cues ? {nextAudio:result.next?.start ?? null}:null);
    }
    const retain=(img,time)=>session.rememberImage?.(img,{...base,time,kind:"video_frame"});
    const compose=async(frames,layout)=>{
      const result=await composeFrames(ctx.doc,frames,retain,layout,session.imageCapacity());
      return result.image && session.reserveImage(result.images?.length || 1) ? result : {};
    };
    if (a.action==="video_frame" || a.action==="video_frames") {
      const plan=mediaPlan(a,player.duration,player.currentTime);
      if (plan.code) return issue(plan.code);
      if (!session.imageCapacity()) return issue("frame_budget");
      const accelerated=a.action==="video_frames" && await accelerate(ctx,{...a,start:plan.times[0],end:a.end ?? player.duration ?? undefined});
      const sampled=accelerated || await captureFrames(ctx,plan.times,a.action==="video_frame" && a.time==null);
      if (sampled.code) return {...issue(sampled.code),restoration:sampled.restoration};
      if (!current(page)) return issue("changed_tab");
      const {more,...result}=await compose(sampled.frames,a.layout);
      if (!result.image) return issue("frame_budget");
      const cursor=more ?? sampled.next;
      const next=cursor!=null ? {...a,start:cursor} : accelerated ? null : plan.next;
      return finish("sampled_frames",{...result,method:sampled.method || "compositor",restoration:sampled.restoration,
        ...(next ? {next:{...next,videoId}}:{})},0,a.action==="video_frames" ? {nextSample:next?.start ?? null}:null);
    }
    if (a.action==="video_watch") {
      const played=await watch(ctx,a.duration || 6,session.visual && session.imageCapacity(),started);
      if (played.code) return issue(played.code);
      if (!current(page)) return issue("changed_tab");
      const {samples,...result}=played;
      const visuals=samples.length ? await compose(samples):{};
      return finish("playback",{...result,...visuals,visualEvidence:!!visuals.image},0,{position:played.end});
    }
    const resume = a.action === "video_resume";
    if (resume && players[idx].checkpointScope === "unavailable") return issue("checkpoint_unavailable");
    const time = resume ? players[idx].checkpoint.position : a.time;
    if (resume && !Number.isFinite(time)) return issue("no_checkpoint");
    const v = await run(resume ? "video_seek" : a.action,{time,rate:a.rate});
    if (v.code) return issue(v.code);
    if (a.action === "video_play" && player.paused) started.set(token,{page,frameId});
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
async function watch(ctx,duration,visual,started) {
  const {run,player,page,signal}=ctx;
  const samples = [], start = player.currentTime;
  const end = Math.min(start+duration,player.duration ?? Infinity);
  if (end <= start) return {code:"out_of_range"};
  if (player.paused) {
    const play = await run("video_play");
    if (play.code) return play;
    started.set(player.token,{page,frameId:player.frameId});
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
        const result = await captureFrames(ctx,[p.currentTime],true);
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
        void runPlayer(page,cleanupSignal(signal),{token:player.token,frameId:player.frameId,action:"video_pause",cleanup:true});
      }
    }
  }
  const decoded = last.frames != null && player.frames != null ? last.frames-player.frames : null;
  if (signal.aborted || last.currentTime <= start || decoded === 0) return {code:"playback_interrupted"};
  return {start,end:last.currentTime,rate:player.rate,decodedFrames:decoded,elapsedMs:Date.now()-began,
    complete:last.currentTime+.05 >= end,samples};
}

module.exports = { mediaController };
