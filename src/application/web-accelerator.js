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
  const challenge=response.headers.get("cf-mitigated")==="challenge";
  if (challenge || !response.ok || !/^(?:video|audio)\//i.test(response.headers.get("content-type") || "") || !response.body) {
    try {await response.body?.cancel();} catch (_) { /* The barrier still applies. */ }
    if (challenge) return {code:"captcha"};
    if (response.status===401) return {code:"login_required"};
    if (response.status===403) return {code:"restricted"};
    if (response.status===429) return {code:"media_error"};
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

// A local extractor's 401/403, timeout or size limit says nothing about
// the user's authorized player. Only downgrade after re-checking that
// player, its frame and the current page's access barriers.
const hardStops=new Set(["denied","protected","protected_media","stopped","stale_element",
  "changed_tab","captcha","disabled","disconnected","unexpected_navigation","address","no_video"]);
const misses=new WeakMap();

function interrupted(ctx) {
  const {signal,current,session,page,player}=ctx;
  if (signal.aborted) return "stopped";
  if (!current()) return "changed_tab";
  if (player.protected) return "protected_media";
  if (session.localMediaRefused || session.refused || session.navigation?.blocked(page.url)) return "denied";
  return "";
}

async function barrier(ctx) {
  try {
    const block=interrupted(ctx);
    if (block) return block;
    const state=await ctx.run("probe");
    return interrupted(ctx) || state?.code || (state?.player?.protected ? "protected_media" :
      !state?.player || state.player.token && state.player.token!==ctx.player.token ? "stale_element":"");
  } catch (_) {return ctx.signal.aborted ? "stopped":"stale_element";}
}

async function accelerate(ctx,a) {
  if (a.engine==="player") return null;
  const {session,view,player,page}=ctx;
  const manual=a.engine==="local",block=interrupted(ctx);
  if (block) return {code:block};
  if (!view.plugin) return manual ? {code:"tools_unavailable"}:null;
  if (!manual && (a.track || a.action==="video_frames" && a.interval!=null)) return null;
  if (player.frameId!=="f0" || !webAddress(page.url,true,true)) return manual ? {code:"local_unsupported"}:null;

  // Per turn and player instance only. A deliberate change of executable
  // paths or a manual retry may use a newly available tool.
  const config=view.plugin.settings?.media || {};
  const key=JSON.stringify([config.ffmpeg,config.ffprobe,config.ytDlp]);
  if (!misses.has(session)) misses.set(session,new Map());
  const skipped=misses.get(session);
  const prior=skipped.get(player.token);
  const capability=a.action==="video_frames" || a.action==="video_audio_segment" ? "decode":"metadata";
  if (!manual && prior?.key===key && (prior.all || prior[capability])) return null;
  let result;
  try {result=await attempt(ctx,a,config);}
  catch (_) {result={code:"media_error"};}
  const closed=interrupted(ctx);
  if (closed || result.barrier || hardStops.has(result.code)) return {code:closed || result.code};
  const after=await barrier(ctx);
  if (after) return {code:after};
  if (!result.code) return result;
  if (manual) return {code:result.code};
  // A missing subtitle/metadata tool before any request does not imply
  // that a direct file cannot be decoded by an independently installed tool.
  const next=prior?.key===key ? prior : {key};
  next[ctx.localAttempted || result.code!=="tools_unavailable" ? "all":capability]=true;
  skipped.set(player.token,next);
  return null;
}

async function attempt(ctx,a,config) {
  const {session,run,player,page,signal}=ctx;
  const visual=a.action==="video_frames",sound=a.action==="video_audio_segment",decode=visual || sound;
  const found=await discoverMediaTools(config,signal);
  const block=interrupted(ctx);
  if (block) return {code:block};
  if (decode && !found.ffmpeg.available || !decode && !found.ytDlp.available) return {code:"tools_unavailable"};
  const check=decode ? await run("file_check",{},directFile) : {};
  if (check.code) return {code:check.code,barrier:["login_required","restricted"].includes(check.code)};
  const direct=!!check.direct;
  const url=direct ? null : localMediaCandidate(page.url);
  if (!direct && (!url || !found.ytDlp.available || ctx.count!==1)) return {code:"local_unsupported"};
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
    tr("An authenticated local relay lets the extractor contact this site and third-party public media services without sharing your browser login.",
       "提取工具将通过临时本机认证转发访问此站和第三方公开媒体服务，不共享浏览器登录状态。");
  const seconds=decode ? " · "+(a.start ?? 0)+"–"+(a.end ?? player.duration ?? "…")+" s":"";
  const checkPage=await barrier(ctx);
  if (checkPage) return {code:checkPage,barrier:true};
  let ok=false;
  try {
    ok=await session.confirm({title:tr("Run local media tools?","运行本机媒体工具？"),
      target:url || new URL(page.url).origin,detail:[purpose+seconds,disclosure,...Object.values(tools).map(t=>t.path)].join("\n"),
      approve:tr("Allow once","允许一次")},page);
  } catch (_) { /* An interrupted permission dialog is not consent. */ }
  if (!ok) {
    session.localMediaRefused=true;
    session.refusedMedia ??= new Map();
    session.refusedMedia.set(player.token,visual ? ["video_frames","video_frame","video_watch"] :
      sound ? ["video_audio_segment","video_transcript"] :
      a.action==="video_playlist" ? ["video_playlist"]:["video_subtitles","video_transcript"]);
    return {code:signal.aborted ? "stopped":"denied"};
  }
  const before=await barrier(ctx);
  if (before) return {code:before,barrier:true};
  ctx.localAttempted=true;
  return execute(ctx,a,tools,url,decode);
}

async function execute(ctx,a,tools,url,decode) {
  const {signal,run}=ctx;
  const job=new AbortController();
  const stop=()=>job.abort();
  signal.addEventListener("abort",stop,{once:true});
  let checking,issue,data,result;
  const current=()=>!job.signal.aborted && !interrupted(ctx);
  const guard=setInterval(()=>{
    if (checking || job.signal.aborted) return;
    checking=barrier(ctx).then(code=>{
      if (code) {issue=code;stop();}
    }).finally(()=>{checking=null;});
  },850);
  try {
    const verified=await probeMediaTools(tools,job.signal);
    const args={...a,tools:verified,signal:job.signal,current};
    if (!current()) result={code:"stopped"};
    else if (decode && !verified.ffmpeg.available || url && !verified.ytDlp.available) result={code:"tools_unavailable"};
    else if (url) result=await localMedia({...args,url});
    else {
      data=await run("file_data",{allowed:true},directFile,24000);
      if (!data.bytes) result={code:data.code || "media_error"};
      else if (current()) result=await decodeLocalMedia({...args,bytes:data.bytes});
    }
  } catch (_) {result={code:"media_error"};}
  finally {
    clearInterval(guard);
    signal.removeEventListener("abort",stop);
    data?.bytes?.fill?.(0);
    if (checking) await checking;
    stop();
  }
  if (issue) return {code:issue,barrier:true};
  if (!result || result.code) return {code:result?.code || "media_error"};
  return {...result,method:!url ? "ffmpeg":decode ? "yt-dlp+ffmpeg":"yt-dlp",source:result.source || (!url ? "public_file":"public_page")};
}

module.exports={accelerate};
