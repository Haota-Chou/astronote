"use strict";

const { onAudioAccepted } = require("../core/media-blocks.js");
const { audioPlan,audioRoute } = require("../core/media-policy.js");
const { playerAudio } = require("../infrastructure/media-audio.js");
const { transcribe } = require("../infrastructure/media-asr.js");
const { tr } = require("../i18n/index.js");

// A clip may contain private speech. Confirm the exact destination and
// interval once, before capture. Provider and service identities come only
// from the negotiated session and user settings.
async function requestAudio(ctx,a,accelerate) {
  const {page,session,view,signal,player,run,current}=ctx;
  const route=audioRoute(session,view.plugin?.settings?.media);
  if (route.code) return route;
  if (session.audioRefused || route.endpoint && session.navigation?.blocked(route.endpoint)) return {code:"denied"};
  const plan=audioPlan(a,player);
  if (plan.code) return plan;
  const {start,end,through}=plan;
  const target=route.endpoint || session.audioTarget || route.native;
  const valid=()=>target===(route.endpoint || session.audioTarget || route.native) && current() && JSON.stringify(route)===JSON.stringify(audioRoute(session,view.plugin?.settings?.media));
  const ok=await session.confirm({
    title:route.native ? tr("Send the selected audio to the current model?","将所选音频交给当前模型？") :
      tr("Send audio for transcription?","发送音频片段进行转写？"),
    target,
    detail:page.host+" · "+start.toFixed(2)+"–"+end.toFixed(2)+" s · "+(route.native || route.model)+"\n"+
      tr("The selected service may charge for this request.","所选服务可能按次或时长计费。")+
      (route.native && session.audioRetry ? "\n"+tr("If images are rejected, retry once without them.","若接口明确拒收图片，将去图后重试一次。"):""),
    approve:tr("Allow once","允许一次")
  },page);
  if (!ok) {
    session.audioRefused=true;
    if (route.endpoint) session.navigation?.deny?.(route.endpoint);
    return {code:signal.aborted ? "stopped":"denied"};
  }
  if (!valid()) return {code:"changed_tab"};
  const probe=await run("probe");
  if (!probe.player || !valid()) return {code:probe.code || "stale_element"};
  const sampled=await accelerate?.({...a,action:"video_audio_segment",start,end}) || await playerAudio(run,start,end);
  if (sampled.code) return sampled;
  const clip=sampled.audio;
  if (!clip?.data || !Number.isFinite(clip.start) || !Number.isFinite(clip.end) ||
      clip.start<start-.05 || clip.start>end || clip.end> end+.04 || clip.end<=clip.start) return {code:"audio_discontinuous"};
  if (!valid()) return {code:"changed_tab"};
  const after=await run("probe");
  if (!after.player || !valid()) return {code:after.code || "stale_element"};
  const next=clip.end+.075<through ? {...a,action:"video_audio_segment",start:clip.end,
    end:Number.isFinite(through) ? through : clip.end+(end-start)} : null;
  const result={start:clip.start,end:clip.end,source:sampled.source || "local_decoder",rms:sampled.rms,
    ...(next ? {next}:{}),...(clip.start-start>.04 ? {uncovered:[start,clip.start]}:{})};
  if (route.native) {
    onAudioAccepted(clip,()=>ctx.acknowledge?.(next?.start ?? null));
    result.method=route.native;
    result.mimeType=clip.mimeType;
    if (route.native==="acp") {
      if (!session.acpAudio(clip)) return {code:"audio_pending"};
      result.delivery="queued_for_same_session";
    } else result.audio=clip;
    return result;
  }
  const speech=await transcribe(view.app,route,clip,a.language,signal);
  if (!valid()) return {code:"stopped"};
  return speech.code ? speech : {...result,...speech,method:"transcriptions"};
}

module.exports={requestAudio};
