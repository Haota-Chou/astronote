"use strict";

const { audioWindow } = require("../core/media-policy.js");

// Runs in the selected player's isolated document. Only an existing player's
// audio track is considered. Never request a microphone, tab or system stream.
async function audioSegment(video,a,signal,until,fresh) {
  const rate=16000;
  if (!Number.isFinite(a.start) || !Number.isFinite(a.end) || a.start<0 || a.start>=a.end || a.end-a.start>a.window+.001)
    return {code:"out_of_range"};
  const doc=video.ownerDocument,win=doc.defaultView;
  function encode(decoded,first,last,start,source) {
    const from=Math.round(first*rate),to=Math.min(Math.round(last*rate),decoded.length);
    if (decoded.sampleRate!==rate || !decoded.numberOfChannels || to<=from || to-from>rate*a.window)
      return {code:"audio_discontinuous"};
    const samples=new Float32Array(to-from);
    for (let c=0;c<decoded.numberOfChannels;c++) {
      const data=decoded.getChannelData(c);
      for(let i=0;i<samples.length;i++) samples[i]+=data[from+i]/decoded.numberOfChannels;
    }
    const pcm=new Int16Array(samples.length);
    let power=0;
    for(let i=0;i<samples.length;i++) {
      const f=Math.max(-1,Math.min(1,samples[i]));
      power+=f*f;pcm[i]=Math.round(f*32767);
    }
    const bytes=new Uint8Array(pcm.buffer);
    let raw="";
    for(let i=0;i<bytes.length;i+=16000) raw+=String.fromCharCode(...bytes.subarray(i,i+16000));
    return {pcm:btoa(raw),start,end:start+samples.length/rate,source,rms:Math.round(Math.sqrt(power/samples.length)*1e5)/1e5};
  }
  const decode=bytes=>new win.OfflineAudioContext(1,rate,rate).decodeAudioData(bytes);
  // Decode public, bounded, same-origin files at once, regardless of the
  // requested position. Never reissue a credential-bearing player URL.
  async function decodeFile() {
    if (!video.currentSrc || !Number.isFinite(video.duration) || video.duration*rate*4*2>185000000) return;
    const url=new URL(video.currentSrc);
    if (!/^https?:$/.test(url.protocol) || url.origin!==win.location.origin || url.search || url.hash ||
        url.username || url.password || !/\.(?:m4[av]|mp[34]|webm|og[agv]|wav|flac|mov)$/i.test(url.pathname)) return;
    const max=32*1024*1024;
    const response=await win.fetch(url,{mode:"same-origin",credentials:"omit",redirect:"error",signal,referrerPolicy:"no-referrer"});
    if (!response.ok || !response.body || !/^(?:audio|video)\//i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel();
      return {code:[401,403].includes(response.status) ? "login_required":"audio_restricted"};
    }
    const reader=response.body.getReader(),blocks=[];
    if (Number(response.headers.get("content-length"))>max) {await reader.cancel();return;}
    let n=0;
    while(!signal.aborted && fresh()) {
      const {value,done}=await reader.read();
      if (done) break;
      n+=value.byteLength;
      if (n>max) {await reader.cancel();return;}
      blocks.push(value);
    }
    if (!n || !fresh() || signal.aborted) return {code:"audio_restricted"};
    const buf=new Uint8Array(n);
    let off=0;
    for(const b of blocks) {buf.set(b,off);off+=b.byteLength;}
    const decoded=await decode(buf.buffer);
    if (Math.abs(decoded.duration-video.duration)>1.5 || !fresh() || signal.aborted) return {code:"audio_discontinuous"};
    return encode(decoded,a.start,a.end,a.start,"decoded_samples");
  }
  if (!fresh() || video.readyState<1) return {code:"audio_restricted"};
  try {
    const result=await decodeFile();
    if (result) return result;
  } catch (_) {if (!fresh() || signal.aborted) return {code:"stopped"};}
  // MSE and live sources have no transferable file. Use only the audio from
  // the selected video, seek if possible and restore playback on every exit.
  if (!fresh() || signal.aborted || typeof video.captureStream!=="function" ||
      !win.MediaRecorder?.isTypeSupported("audio/webm;codecs=opus")) return {code:"audio_restricted"};
  const original=video.currentTime,paused=video.paused,muted=video.muted,speed=video.playbackRate;
  const seekable=Number.isFinite(video.duration) && video.seekable.length>0;
  let recorder,stream,manual=false,hidden=false,changed=false,clock=original,failed=false;
  const choose=e=>{if(e.isTrusted) manual=true;};
  const hide=()=>{hidden=doc.hidden;};
  const stop=()=>{
    try {if (recorder?.state==="recording") recorder.stop();}
    catch (_) {failed=true;}
    // Do not return an unverified clip. Try every remaining track even
    // when the recorder or an individual track has already gone away.
    for (const track of stream?.getTracks() || []) {
      try {track.stop();} catch (_) {failed=true;}
    }
  };
  const events=["keydown","pointerdown","wheel","touchstart"];
  for (const k of events) win.addEventListener(k,choose,{capture:true,passive:true});
  doc.addEventListener("visibilitychange",hide);
  signal.addEventListener("abort",stop,{once:true});
  try {
    if (!seekable && (Math.abs(original-a.start)>.65 || paused || speed!==1)) return {code:"needs_live_playback"};
    if (seekable) {
      let ok=false;
      for(let i=0;i<video.seekable.length;i++) if (video.seekable.start(i)<=a.start && video.seekable.end(i)>=a.start) ok=true;
      if (!ok) return {code:"not_seekable"};
      changed=true;
      video.pause();video.muted=true;video.playbackRate=1;video.currentTime=a.start;
      if (!await until(()=>!video.seeking && video.readyState>=2) || Math.abs(video.currentTime-a.start)>.3)
        return {code:"seek_unverified"};
    }
    if (manual || hidden || signal.aborted) return {code:"stopped"};
    stream=video.captureStream();
    const track=stream.getAudioTracks()[0];
    if (!track) return {code:"audio_restricted"};
    recorder=new win.MediaRecorder(new win.MediaStream([track]),{mimeType:"audio/webm;codecs=opus",audioBitsPerSecond:48000});
    const chunks=[];
    let bytes=0;
    recorder.ondataavailable=e=>{
      bytes+=e.data.size;
      if(bytes>3000000) failed=true;
      else if(e.data.size) chunks.push(e.data);
    };
    recorder.onerror=()=>{failed=true;};
    const closed=new Promise(resolve=>{recorder.onstop=resolve;});
    if (seekable) {
      if (!fresh() || signal.aborted) return {code:"stopped"};
      try {await Promise.race([video.play(),new Promise(r=>setTimeout(r,2200))]);}
      catch (_) {return {code:"playback_denied"};}
    }
    if (video.paused || !await until(()=>!track.muted || video.paused || manual) || track.muted) return {code:"audio_restricted"};
    const start=video.currentTime,stamp=performance.now();
    if (Math.abs(start-a.start)>.65 || video.paused || manual || hidden || signal.aborted) return {code:"audio_discontinuous"};
    recorder.start(450);
    const done=await until(()=>{
      clock=video.currentTime;
      failed ||= Math.abs(clock-start-(performance.now()-stamp)/1000)>.85 || video.seeking ||
        video.playbackRate!==1 || track.muted && !video.ended || !track.enabled;
      return hidden || manual || failed || clock>=a.end || video.paused;
    });
    stop();
    await Promise.race([closed,new Promise(resolve=>setTimeout(resolve,1200))]);
    if (!done || signal.aborted || !fresh() || hidden || manual || failed || !chunks.length || clock<Math.min(a.end-.25,start+.15))
      return {code:"audio_discontinuous"};
    const decoded=await decode(await new win.Blob(chunks,{type:"audio/webm"}).arrayBuffer());
    if (!fresh() || signal.aborted || Math.abs(decoded.duration-(clock-start))>.85) return {code:"audio_discontinuous"};
    const clip=encode(decoded,0,Math.min(clock,a.end)-start,start,"player_audio");
    if (!clip.code && !clip.rms) return {code:"audio_restricted"};
    return clip;
  } catch (_) {return {code:signal.aborted ? "stopped":"audio_restricted"};}
  finally {
    stop();signal.removeEventListener("abort",stop);
    for (const k of events) win.removeEventListener(k,choose,true);
    doc.removeEventListener("visibilitychange",hide);
    if (changed && video.isConnected) {
      if (!manual && fresh()) {
        video.pause();
        video.currentTime=original;
      }
      if (video.playbackRate===1) video.playbackRate=speed;
      if (video.muted) video.muted=muted;
      if (!manual && !paused && fresh()) void video.play().catch(()=>{});
    }
  }
}

function wavFromSegment(data) {
  if (typeof data!=="string" || data.length>audioWindow*32000*4/3+4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const pcm=Buffer.from(data,"base64");
  if (pcm.length<2 || pcm.length%2 || pcm.length>audioWindow*32000) return null;
  const h=Buffer.alloc(44);
  h.write("RIFF",0);h.writeUInt32LE(36+pcm.length,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);
  h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(16000,24);h.writeUInt32LE(32000,28);
  h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(pcm.length,40);
  const buffer=Buffer.concat([h,pcm]);
  pcm.fill(0);
  return buffer;
}

async function playerAudio(run,start,end) {
  const b=await run("audio",{start,end,window:audioWindow},audioSegment,18000+(end-start)*1000);
  if (b.code) return b;
  const wave=wavFromSegment(b.pcm);
  if (!wave) return {code:"audio_restricted"};
  try {
    return {audio:{data:wave.toString("base64"),mimeType:"audio/wav",start:b.start,end:b.end},source:b.source,rms:b.rms};
  } finally {wave.fill(0);}
}

module.exports={playerAudio,audioSegment,wavFromSegment};
