"use strict";

const { run,verified } = require("./media-local-process.js");
const { maxSamples } = require("../core/media.js");

const byteLimit=192*1024*1024;
const audioWindow=120;
function bounds(start=0,end) {
  return Number.isFinite(start) && start>=0 && start<31536000 &&
    (end===undefined || Number.isFinite(end) && end>start && end<=31536000);
}

// Never give FFmpeg a URL, playlist, file path, or user-generated filter.
// Pin the demuxer too. In particular, a playlist disguised as a movie must
// not trigger additional local reads or network connections.
function demuxer(b) {
  if (b.length<16) return null;
  const four=b.toString("latin1",0,4);
  if (b.readUInt32BE(0)===0x1a45dfa3) return "matroska";
  if (b.toString("ascii",4,8)==="ftyp" && b.readUInt32BE(0)>=8) return "mov";
  if (four==="RIFF" && b.toString("ascii",8,12)==="WAVE") return "wav";
  if (four==="OggS") return "ogg";
  if (four==="fLaC") return "flac";
  if (four.startsWith("ID3") || b[0]===255 && (b[1]&0xe6)===0xe2) return "mp3";
  return null;
}

function options(format) {
  return ["-max_alloc","134217728","-probesize","8388608","-analyzeduration","12000000",
    "-protocol_whitelist","pipe","-threads","2","-f",format,"-i","pipe:0"];
}

async function probe(input,format,tools,signal,visual) {
  if (!verified(tools,"ffprobe")) return {};
  const out=await run(tools.ffprobe,"ffprobe",["-v","error","-show_entries",
    "format=duration:stream=codec_type,width,height,codec_tag_string,sample_rate,channels","-of","json",...options(format)],
    {input,signal,timeout:20000});
  if (out.code) return out;
  if (out.status) return {code:"media_error"};
  try {
    const parsed=JSON.parse(out.out.toString("utf8"));
    const stream=parsed.streams.find(row=>row.codec_type===(visual ? "video":"audio"));
    if (!stream) return {code:"local_unsupported"};
    if (parsed.streams.some(s=>/^(?:encv|enca)$/i.test(s.codec_tag_string))) return {code:"protected_media"};
    if (visual ? !(stream.width>0 && stream.height>0 && stream.width*stream.height<=10000000) :
        !(stream.channels>0 && stream.channels<=16 && Number(stream.sample_rate)<=192000)) return {code:"local_limit"};
    const duration=Number(parsed.format?.duration);
    return {duration:duration>0 && Number.isFinite(duration) ? duration:undefined};
  } catch (_) { return {code:"media_error"}; }
}

function readScenes(out,start,end) {
  const times=Array.from(out.log.matchAll(/^\[Parsed_showinfo_\d+\s+@[^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:/gm),
    m=>({n:Number(m[1]),pts:Number(m[2])/1e6}));
  const frames=[],bytes=out.out;
  let pos=0;
  const jpegEnd=Buffer.from([0xff,0xd9]);
  while (pos<bytes.length) {
    const frame=times[frames.length];
    const time=frame?.pts;
    if (!frame || frame.n!==frames.length || !Number.isFinite(time) || time<start-.0001 || time>=end+.0001 ||
        frames.length && time<=frames.at(-1).time || bytes[pos]!==255 || bytes[pos+1]!==216) return {code:"media_error"};
    const stop=bytes.indexOf(jpegEnd,pos+2)+2;
    if (stop<=pos+4 || stop-pos>2100000) return {code:"local_limit"};
    if (frames.length===maxSamples) return {frames,next:time};
    frames.push({time,requested:time,clock:"decoder",url:"data:image/jpeg;base64,"+bytes.toString("base64",pos,stop)});
    pos=stop;
  }
  return frames.length ? {frames} : {code:"out_of_range"};
}

async function decodeLocalMedia({bytes,tools,signal,action,start=0,end}={}) {
  if (signal?.aborted) return {code:"stopped"};
  const visual=action==="video_frames";
  if (!visual && action!=="video_audio_segment") return {code:"local_unsupported"};
  if (!bounds(start,end)) return {code:"out_of_range"};
  if (!verified(tools,"ffmpeg")) return {code:"tools_unavailable"};
  if (!ArrayBuffer.isView(bytes) || bytes.BYTES_PER_ELEMENT!==1 || !bytes.byteLength) return {code:"media_error"};
  if (bytes.byteLength>byteLimit) return {code:"local_limit"};
  const input=Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const format=demuxer(input);
  if (!format) return {code:"local_unsupported"};
  const details=await probe(input,format,tools,signal,visual);
  if (details.code) return details;
  const stop=Math.min(end ?? 31536000,details.duration ?? 31536000,visual ? 31536000:start+audioWindow);
  if (stop<=start) return {code:"out_of_range"};
  const args=["-hide_banner","-nostdin","-nostats","-v",visual ? "info":"error",
    "-filter_threads","2","-max_pixels","10000000",...options(format),"-map_metadata","-1","-map_chapters","-1"];
  if (visual) args.push("-map","0:v:0","-an","-sn","-dn","-vf",
    "trim=start="+start.toFixed(6)+":end="+stop.toFixed(6)+",select='eq(n,0)+gt(scene,0.07)',"+
    "scale=w='min(iw,1600)':h='min(ih,1080)':force_original_aspect_ratio=decrease:force_divisible_by=2,settb=AVTB,showinfo",
    "-frames:v",String(maxSamples+1),"-fps_mode","vfr","-threads","2","-c:v","mjpeg","-q:v","4","-f","image2pipe","pipe:1");
  else args.push("-map","0:a:0","-vn","-sn","-dn","-ss",start.toFixed(6),"-t",(stop-start).toFixed(6),
    "-ac","1","-ar","16000","-b:a","48k","-write_xing","0","-id3v2_version","0","-progress","pipe:2","-f","mp3","pipe:1");
  const result=await run(tools.ffmpeg,"ffmpeg",args,{signal,input,timeout:visual?150000:60000,
    limit:visual ? 12*1024*1024:1024*1024,logLimit:1024*1024});
  if (result.code) return result;
  if (signal?.aborted) return {code:"stopped"};
  if (result.status) return {code:"media_error"};
  if (visual) return readScenes(result,start,stop);
  const elapsed=Number(Array.from(result.log.matchAll(/^out_time_us=(\d+)/gm)).at(-1)?.[1])/1000000;
  if (!(elapsed>0) || result.out.length<128) return {code:"out_of_range"};
  return {audio:{mimeType:"audio/mpeg",start,end:Math.min(stop,start+elapsed),data:result.out.toString("base64")}};
}

module.exports={byteLimit,bounds,demuxer,decodeLocalMedia};
