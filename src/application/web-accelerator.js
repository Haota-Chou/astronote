"use strict";

const { discoverMediaTools,probeMediaTools,localMediaCandidate,localMedia,decodeLocalMedia } = require("../infrastructure/media-tools.js");
const { webAddress } = require("../core/web-address.js");
const { tr } = require("../i18n/index.js");

// A direct file can go down a local pipe without a downloader. Keep its
// absolute location inside the isolated world. A signed or indirect URL
// never qualifies for a second request here.
async function directFile(video,a,signal,until,fresh,tree) {
  const win=video.ownerDocument.defaultView;
  if (!video.currentSrc || !fresh()) return {direct:false};
  let url;
  try {url=new URL(video.currentSrc);} catch (_) {return {direct:false};}
  if (!/^https?:$/.test(url.protocol) || url.origin!==win.location.origin || url.username || url.password ||
      url.search || url.hash || tree.confidential(url.pathname) || !/\.(?:m4[av]|mp[34]|webm|og[agv]|wav|flac|mov)$/i.test(url.pathname) ||
      !/^\/[\w./ -]+$/.test(url.pathname) || /[a-z0-9_-]{48,}|\/(?:delete|logout|password|account|private|upload|submit)\//i.test(url.pathname)) return {direct:false};
  if (a.action==="file_check") return {direct:true};
  if (!a.allowed) return {code:"denied"};
  const limit=48*1024*1024;
  const response=await win.fetch(url,{credentials:"omit",mode:"same-origin",redirect:"error",referrerPolicy:"no-referrer",signal});
  if (!response.ok || !/^(?:video|audio)\//i.test(response.headers.get("content-type") || "") || !response.body) {
    await response.body?.cancel();
    if ([401,403].includes(response.status)) return {code:"login_required"};
    if (response.status===429 || response.headers.get("cf-mitigated")==="challenge") return {code:"captcha"};
    return {code:"local_unsupported"};
  }
  if (+response.headers.get("content-length")>limit) {await response.body.cancel();return {code:"local_limit"};}
  const reader=response.body.getReader(),chunks=[];
  let n=0;
  while (!signal.aborted && fresh()) {
    const {value,done}=await reader.read();
    if (done) break;
    n+=value.length;
    if (n>limit) {await reader.cancel();return {code:"local_limit"};}
    chunks.push(value);
  }
  if (signal.aborted || !fresh() || !n) return {code:"stale_element"};
  const bytes=new Uint8Array(n);
  let pos=0;
  for(const b of chunks) {bytes.set(b,pos);pos+=b.length;}
  return {bytes};
}

const stopCodes=new Set(["denied","restricted","protected","protected_media","stopped","stale_element",
  "changed_tab","captcha","login_required","disabled","disconnected","unexpected_navigation"]);

async function accelerate(ctx,a) {
  const {session,view,run,player,page,current,signal}=ctx;
  const manual=a.engine==="local";
  const miss=code=>manual || stopCodes.has(code) ? {code}:null;
  if (a.engine==="player" || !view.plugin || !current()) return null;
  if (session.localMediaRefused || session.refused || session.navigation?.blocked(page.url)) return {code:"denied"};
  const visual=a.action==="video_frames",sound=a.action==="video_audio_segment",decode=visual || sound;
  // An explicit interval requests regular samples, not scene detection.
  if (!manual && visual && a.interval!=null) return null;
  if (a.track && !manual || player.frameId!=="f0" || player.protected || !webAddress(page.url,true,true))
    return miss("local_unsupported");
  const config=view.plugin.settings.media || {};
  const found=await discoverMediaTools(config,signal);
  if (!current()) return {code:"stopped"};
  if (decode && !found.ffmpeg.available || !decode && !found.ytDlp.available) return miss("tools_unavailable");
  const check=decode ? await run("file_check",{},directFile) : {};
  if (check.code) return miss(check.code);
  const direct=!!check.direct;
  const url=direct ? null : localMediaCandidate(page.url);
  if (!direct && (!url || !found.ytDlp.available || ctx.count!==1)) return miss("local_unsupported");
  const tools={};
  if (!direct) tools.ytDlp=found.ytDlp;
  if (decode) {
    tools.ffmpeg=found.ffmpeg;
    if (found.ffprobe.available) tools.ffprobe=found.ffprobe;
  }
  const purpose=sound ? tr("Audio segment","音频片段") : visual ? tr("Sample video frames","抽取视频帧") :
    a.action==="video_playlist" ? tr("Video information","视频信息") : tr("Read captions","读取字幕");
  const disclosure=direct ?
    tr("Read this public file without credentials. The decoder uses memory only.","以匿名方式读取当前公开文件。解码仅在内存中进行。") :
    tr("Use a temporary authenticated loopback relay for this public site and its media hosts. No browser login is shared.",
       "通过临时的本机认证转发访问当前公开站点及其媒体服务器，不共享浏览器登录状态。");
  const seconds=decode ? " · "+(a.start ?? 0)+"–"+(a.end ?? player.duration ?? "…")+" s":"";
  const ok=await session.confirm({title:tr("Run local media tools?","运行本机媒体工具？"),
    target:url || new URL(page.url).origin,detail:[purpose+seconds,disclosure,...Object.values(tools).map(t=>t.path)].join("\n"),
    approve:tr("Allow once","允许一次")},page);
  if (!ok) {
    session.localMediaRefused=true;
    session.refusedMedia ??= new Map();
    session.refusedMedia.set(player.token,visual ? ["video_frames","video_frame","video_watch"] :
      sound ? ["video_audio_segment","video_transcript"] :
      a.action==="video_playlist" ? ["video_playlist"]:["video_subtitles","video_transcript"]);
    return {code:signal.aborted ? "stopped":"denied"};
  }
  if (!current()) return {code:"changed_tab"};
  const before=await run("probe");
  if (!before.player) return {code:before.code || "stale_element"};
  const job=new AbortController();
  const stop=()=>job.abort();
  signal.addEventListener("abort",stop,{once:true});
  let checking,issue;
  const guard=setInterval(()=>{
    if (!current()) {issue="changed_tab";stop();return;}
    if (checking || job.signal.aborted) return;
    checking=run("probe").then(value=>{
      if (!value?.player) {issue=value?.code || "stale_element";stop();}
    }).catch(()=>{issue="stale_element";stop();}).finally(()=>{checking=null;});
  },850);
  let data;
  try {
    if (signal.aborted || !current()) return {code:"stopped"};
    const verified=await probeMediaTools(tools,job.signal);
    if (job.signal.aborted || !current()) return {code:issue || "stopped"};
    if (decode && !verified.ffmpeg.available || !direct && !verified.ytDlp.available) return miss("tools_unavailable");
    const args={...a,tools:verified,signal:job.signal,current};
    let result;
    if (direct) {
      data=await run("file_data",{allowed:true},directFile,24000);
      if (!data.bytes) return miss(data.code || "media_error");
      result=await decodeLocalMedia({...args,bytes:data.bytes});
    } else result=await localMedia({...args,url});
    if (job.signal.aborted || !current()) return {code:issue || "stopped"};
    const after=await run("probe");
    if (!after.player || !current()) return {code:after.code || "stale_element"};
    if (result.code) return miss(result.code);
    return {...result,method:direct ? "ffmpeg":decode ? "yt-dlp+ffmpeg":"yt-dlp",source:result.source || (direct ? "public_file":"public_page")};
  } catch (_) {return {code:issue || (job.signal.aborted ? "stopped":"media_error")};}
  finally {
    signal.removeEventListener("abort",stop);
    clearInterval(guard);stop();data?.bytes?.fill?.(0);
  }
}

module.exports={accelerate};
