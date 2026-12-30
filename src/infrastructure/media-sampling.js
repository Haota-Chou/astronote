"use strict";

const { runPlayer } = require("./viewer-player.js");
const { cleanupSignal } = require("./viewer-frames.js");

// This fixed guest program touches only the selected player. Pixels never
// come from its JS realm. Use a short watchdog in case the host disappears.
async function frameStep(video,a,signal,until,fresh,tree) {
  const doc=video.ownerDocument;
  const mark=Symbol.for("astronote.media.seek.17");
  let state=video[mark];
  if (state && state.id!==a.sample) return {code:"playback_interrupted"};
  if (a.action==="release") return state ? state.restore() : {restored:false};
  if (a.action==="sample_start") {
    if (state || !fresh() || video.seeking || !await until(()=>video.readyState>=2 && video.videoWidth)) return {code:"sampling_unavailable"};
    const original=video.currentTime, paused=video.paused, rate=video.playbackRate;
    const scroll=[];
    let el=video;
    const windows=[];
    while (el && windows.length<16) {
      const win=el.ownerDocument.defaultView;
      if (!win) break;
      windows.push(win);
      for (let p=el.parentElement;p;p=p.parentElement) {
        if (p.scrollHeight>p.clientHeight || p.scrollWidth>p.clientWidth) scroll.push({node:p,x:p.scrollLeft,y:p.scrollTop});
      }
      try { el=win.frameElement; } catch (_) { break; }
    }
    // Hide only Chromium's native progress bar during an explicit seek.
    // Leave page controls, subtitles, styles and media attributes untouched.
    // Never obscure a hovered/focused or live player. Restore on takeover,
    // release or an independent short watchdog if the host disappears.
    let timer,panelTimer,sheet;
    const showPanel=()=>{
      clearTimeout(panelTimer);
      if (!sheet) return;
      try {
        sheet.replaceSync("");
        const list=doc.adoptedStyleSheets;
        const i=list.indexOf(sheet);
        if (i>=0) list.splice(i,1);
      } catch (_) { /* Unloaded guest. */ }
      sheet=null;
    };
    const preparePanel=()=>{
      try {
        if (a.live || !video.controls || !video.paused || video.matches(":hover,:focus-within") ||
            video.getRootNode()!==doc || doc.querySelectorAll("video").length!==1 ||
            doc.pictureInPictureElement || doc.fullscreenElement || !doc.adoptedStyleSheets) return showPanel();
        if (!sheet) {
          sheet=new doc.defaultView.CSSStyleSheet();
          sheet.replaceSync("video:not(:hover):not(:focus-within)::-webkit-media-controls-panel {transition:none;opacity:0}");
          doc.adoptedStyleSheets.push(sheet);
        }
        clearTimeout(panelTimer);
        panelTimer=setTimeout(showPanel,1200);
      } catch (_) { showPanel(); }
    };
    const changed=event=>{ if (event.isTrusted) { showPanel(); state.manual=true; } };
    const names=["pointerdown","keydown","wheel","touchstart"];
    const restore=async()=>{
      if (video[mark]!==state) return {restored:false};
      showPanel();
      delete video[mark];
      clearTimeout(timer);
      for (const win of windows) for (const name of names) win.removeEventListener(name,changed,true);
      if (state.manual || !fresh() || state.rate!==video.playbackRate) return {restored:false,manual:!!state.manual};
      try {
        if (!a.live) {
          if (!video.paused || Math.abs(video.currentTime-state.target)>.65) return {restored:false};
          if (Math.abs(video.currentTime-original)>.002 || video.seeking) video.currentTime=original;
          // No delayed play if the user has since taken over.
          if (!paused) await Promise.race([video.play(),new Promise(r=>setTimeout(r,1500))]);
        }
        const limit=Date.now()+1900;
        while (video.seeking && Date.now()<limit) await new Promise(r=>setTimeout(r,30));
        return {restored:a.live || video.paused===paused && !video.seeking &&
          Math.abs(video.currentTime-original)<(paused ? .15 : Math.max(1,rate*2)),position:video.currentTime,paused:video.paused};
      } catch (_) { return {restored:false}; }
      finally {
        for (const item of scroll) if (item.node.isConnected && item.node.scrollLeft===item.afterX && item.node.scrollTop===item.afterY)
          item.node.scrollTo({left:item.x,top:item.y,behavior:"instant"});
      }
    };
    state={id:a.sample,rate,target:original,restore,preparePanel,renew(){
      clearTimeout(timer);
      timer=setTimeout(()=>void restore(),14000);
    }};
    Object.defineProperty(video,mark,{configurable:true,value:state});
    state.renew();
    for (const win of windows) for (const name of names) win.addEventListener(name,changed,{capture:true,passive:true});
    if (!a.live && !paused) video.pause();
    state.target=video.currentTime;
    if (a.reveal) {
      const box=video.getBoundingClientRect(),win=doc.defaultView;
      if (box.x<0 || box.y<0 || box.right>win.innerWidth || box.bottom>win.innerHeight)
        video.scrollIntoView({behavior:"instant",block:"center",inline:"nearest"});
    }
    for (const item of scroll) { item.afterX=item.node.scrollLeft;item.afterY=item.node.scrollTop; }
    return {started:true,original,paused};
  }
  if (!state || state.manual || state.rate!==video.playbackRate ||
      !a.live && (!video.paused || Math.abs(video.currentTime-state.target)>.65)) return {code:"playback_interrupted"};
  state.renew();
  // A rendered native cue can change the compositor pixels even on a
  // stationary slide. Use opaque identities only. Never hide, restyle,
  // enable or copy text from the user's track for scene comparison.
  function overlay() {
    if (a.live || video.textTracks.length>32) return null;
    const enabled=Array.from(video.textTracks).filter(t=>t.mode==="showing" && ["subtitles","captions"].includes(t.kind));
    if (enabled.length!==1) return null;
    const track=enabled[0],active=track.activeCues;
    if (!active || active.length>1) return null;
    const cue=active[0];
    if (cue && (cue.line!=="auto" || cue.position!=="auto" || cue.align!=="center" || cue.vertical || cue.region)) return null;
    return {track:tree.id(track),cue:tree.id(cue),controls:!!video.controls};
  }
  if (a.action==="sample_verify") return {valid:true,time:video.currentTime,overlay:overlay()};
  let presentation,callback;
  try {
    if (!a.live) {
      const t=a.time;
      let allowed=false;
      for (let i=0;i<video.seekable.length;i++) if (video.seekable.start(i)<=t && video.seekable.end(i)>=t) allowed=true;
      if (!allowed) return {code:"not_seekable"};
      if (Math.abs(video.currentTime-t)>.001) {
        callback=video.requestVideoFrameCallback?.((_,meta)=>{presentation=meta.mediaTime;});
        state.target=t;
        video.currentTime=t;
      }
    }
    if (!await until(()=>!video.seeking && video.readyState>=2 && video.videoWidth && video.videoHeight)) return {code:"seek_unverified"};
    if (callback!==undefined && presentation==null) {
      const untilPaint=Date.now()+270;
      await until(()=>presentation!=null || Date.now()>untilPaint);
    }
    if (!fresh() || signal.aborted || state.manual || !a.live && Math.abs(video.currentTime-a.time)>.25) return {code:"seek_unverified"};
    state.preparePanel();
    const pts=Number.isFinite(presentation) && Math.abs(presentation-video.currentTime)<.5;
    return {time:pts ? presentation : video.currentTime,clock:pts ? "presentation":"player",overlay:overlay()};
  } finally { if (callback!==undefined) video.cancelVideoFrameCallback(callback); }
}

let task=0;
async function sampleFrames(context,times,live,capture) {
  const {player,page,signal,current,run}=context;
  const sample=++task,common={sample,live};
  const frames=[];
  let issue,restoration;
  try {
    const opened=await run("sample_start",{...common,reveal:true},frameStep,4600);
    if (!opened.started) return {code:opened.code || "sampling_unavailable"};
    for (const requested of times) {
      if (!current()) { issue="changed_tab";break; }
      const point=await run("sample_at",{...common,time:requested},frameStep,9200);
      if (point.code || !Number.isFinite(point.time)) { issue=point.code || "seek_unverified";break; }
      const frame=await capture(context);
      if (!frame?.url || !current()) { issue=frame?.code || "sampling_unavailable";break; }
      const after=await run("sample_verify",common,frameStep);
      if (!after.valid || !live && Math.abs(after.time-requested)>.25) { issue=after.code || "seek_unverified";break; }
      if (frame.clipped || frame.masked || JSON.stringify(point.overlay)!==JSON.stringify(after.overlay)) point.overlay=null;
      frames.push({...frame,...point,requested});
    }
  } catch (_) { issue="sampling_unavailable"; }
  finally {
    restoration=await runPlayer(page,cleanupSignal(signal),{
      action:"release",cleanup:true,token:player.token,frameId:player.frameId,...common
    },frameStep,4300);
  }
  if (signal.aborted || issue || !frames.length) return {code:signal.aborted ? "stopped":issue || "sampling_unavailable",restoration};
  return {frames,restoration};
}

module.exports={sampleFrames};
