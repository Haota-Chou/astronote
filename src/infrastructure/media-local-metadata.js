"use strict";

const { resourceURL,readResource,mediaHeaders } = require("./media-local-access.js");
const { byteLimit } = require("./media-local-decode.js");
const { unsafeTransmission, privateText } = require("../core/private-text.js");
const { normalizeCues } = require("../core/media.js");
const { parseCaptionResource } = require("../core/media-captions.js");

const lang=/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const restricted=text=>privateText(text) || unsafeTransmission(text) ||
  /https?:\/\/[^\s/]+@|https?:\/\/\S+[?&](?:sig|lsig|signature|key|ticket|session|auth|access_key|key-pair-id|policy|x-(?:amz|goog)-(?:signature|credential|security-token))=/i.test(text);
const array=items=>Array.isArray(items) ? items : [];

// Select individual fields in the extractor. Never request its full report,
// a complete header map, browser credentials or page HTML.
function metadataArgs(page,proxy,language) {
  const langs=lang.test(language) ? language+","+language.split("-")[0]+".*" : "all,-live_chat";
  const headers=mediaHeaders(page);
  // Use the system trust store instead of a private CA bundle. Certificate verification stays on.
  return ["--proxy",proxy,"--simulate","--skip-download","--no-playlist","--playlist-items","1",
    "--compat-options","no-certifi","--no-mark-watched","--no-geo-bypass","--no-check-formats","--ignore-no-formats-error",
    "--socket-timeout","8","--retries","0","--extractor-retries","0",
    "--add-headers","User-Agent:"+headers["User-Agent"],"--add-headers","Accept-Language:"+headers["Accept-Language"],
    "--quiet","--no-progress","--output-na-placeholder","null","--write-subs","--write-auto-subs",
    "--sub-langs",langs,"--sub-format","vtt/srt/json3/json/srv3/srv2/srv1/ttml/dfxp/xml",
    "--print","%(.{duration,availability,live_status,has_drm,extractor_key})j",
    "--print","%(chapters.:.{title,start_time,end_time})j",
    "--print","%(formats.:.{url,ext,protocol,acodec,vcodec,height,filesize,filesize_approx,tbr,has_drm,http_headers.Accept,http_headers.Referer})j",
    "--print","%(requested_subtitles.:.{url,ext,name,data,language,http_headers.Accept,http_headers.Referer})j",
    "--print","%(subtitles.:.:.{url,data})j","--",page.href];
}

function parseReport(result) {
  if (result.code) return {code:result.code};
  const warnings=result.log || "";
  if (/captcha|turnstile|confirm you.re not a bot|verify you are human/i.test(warnings)) return {code:"captcha"};
  if (/\bdrm\b|encrypted media/i.test(warnings)) return {code:"protected_media"};
  if (/sign[ -]?in|log[ -]?in|members?[- ]only|age[- ]restricted|http error 401/i.test(warnings)) return {code:"login_required"};
  if (/forbidden|geo[- ]restricted|not available in your (?:country|region)|access denied|http error 403/i.test(warnings)) return {code:"restricted"};
  if (/too many requests|http error 429/i.test(warnings)) return {code:"media_error"};
  if (result.status || !result.out?.length) return {code:"local_unsupported"};
  try {
    const lines=result.out.toString("utf8").trim().split(/\r?\n/);
    if (lines.length!==5) return {code:"local_unsupported"};
    const [info,chapters,formats,subtitles,official]=lines.map(line=>JSON.parse(line));
    if (!info || typeof info!=="object") return {code:"local_unsupported"};
    if (info.has_drm) return {code:"protected_media"};
    if (info.availability && info.availability!=="public") return {code:"restricted"};
    if (info.live_status && !["not_live","was_live"].includes(info.live_status)) return {code:"local_unsupported"};
    const known=new Set(array(official).map(v=>v?.url || v?.data).filter(Boolean));
    return {duration:info.duration,formats:array(formats),chapters:array(chapters),tracks:array(subtitles).filter(Boolean).map(t=>({
      ...t,kind:known.has(t.url || t.data) ? "official":"automatic"
    }))};
  } catch (_) { return {code:"local_unsupported"}; }
}

function chapterPage(data,offset=0) {
  const all=[];
  for (const row of data.chapters) {
    if (typeof row?.title!=="string" || !Number.isFinite(row.start_time) || row.start_time<0) continue;
    const title=row.title.replace(/[\s\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g," ").trim();
    if (!title || restricted(title)) continue;
    all.push({title:title.slice(0,240),start:row.start_time,
      ...(Number.isFinite(row.end_time) && row.end_time>row.start_time ? {end:row.end_time}:{})});
  }
  const chapters=all.slice(offset,offset+60),next=offset+chapters.length;
  return {chapters,...(next<all.length ? {next}:{})};
}

// Direct streams only. A missing Content-Length is common, so use the
// reported average bitrate when available. A read can still hit the hard cap.
function availableFormat(page,formats,visual,duration,ceiling=Infinity) {
  const ranked=[];
  let large=false,encrypted=false;
  for (const f of formats) {
    if (!f || f.protocol!=="https" || !["webm","mp4","m4a","mp3","ogg","wav","flac","opus"].includes(f.ext)) continue;
    const height=Number.isFinite(f.height) && f.height>0 ? f.height:0;
    if (visual ? f.vcodec==="none" || height>2160 || height>=ceiling : f.acodec==="none") continue;
    if (f.has_drm) {encrypted=true;continue;}
    if (!resourceURL(page,f.url)) continue;
    const estimate=duration>0 && f.tbr>0 ? duration*f.tbr*125:0;
    const size=f.filesize>0 ? f.filesize:f.filesize_approx>0 ? f.filesize_approx:estimate;
    if (size>byteLimit) { large=true;continue; }
    // Prefer 1080p through 720p, then progressively cheaper tiers. Only use
    // higher resolutions when there is no suitable HD/SD option.
    const tier=visual ? [1081,900,720,480,360,0].find(min=>height>=min):0;
    const quality=visual ? (height>1080 ? 2160+height : 1080-height) : f.vcodec==="none" ? 0:1;
    ranked.push({quality,tier,size,url:f.url,headers:mediaHeaders(page,f)});
  }
  if (!ranked.length) return {code:encrypted ? "protected_media":large ? "local_limit":"local_unsupported"};
  return ranked.sort((a,b)=>a.quality-b.quality || (a.size || Infinity)-(b.size || Infinity))[0];
}

async function captions(page,data,options) {
  const {signal,track,offset=0,start=0,end=Infinity}=options;
  const list=data.tracks.filter(t=>["vtt","srt","json","json3","srv3","srv2","srv1","ttml","dfxp","xml","timedtext"].includes(t.ext) &&
    (typeof t.data==="string" || resourceURL(page,t.url)));
  const index=track ? track-1:Math.max(0,list.findIndex(t=>t.kind==="official"));
  const item=list[index];
  if (!item) return {code:"no_captions"};
  let body=item.data;
  if (typeof body!=="string") {
    const result=await readResource(page,item.url,signal,4*1024*1024,{caption:true,source:item,current:options.current});
    if (result.code) return result;
    body=result.bytes.toString("utf8");
  }
  if (signal?.aborted) return {code:"stopped"};
  if (/^\s*<(?:!doctype|html)/i.test(body)) return {code:"restricted"};
  const rows=parseCaptionResource(body,item.ext);
  if (!rows.length) return {code:"no_captions"};
  const text=rows.map(c=>c.text).join("\n");
  if (restricted(text)) return {code:"protected"};
  const relevant=normalizeCues(rows).filter(c=>c.start<end && c.end>start);
  let chars=0,pos=offset;
  const cues=[];
  for (;pos<relevant.length;pos++) {
    const c=relevant[pos];
    if (cues.length && (cues.length>=160 || chars+c.text.length>12000)) break;
    if (c.text.length>24000) return {code:"cue_too_long"};
    if (restricted(c.text)) return {code:"protected"};
    chars+=c.text.length;
    cues.push(c);
  }
  if (!cues.length) return {code:"no_captions"};
  const resource=resourceURL(page,item.url);
  const actual=item.language || resource?.searchParams.get("tlang") || resource?.searchParams.get("lang");
  return {track:index+1,tracksAvailable:list.length,kind:item.kind,language:actual && lang.test(actual) ? actual:"",
    cues,chapters:chapterPage(data).chapters,...(pos<relevant.length ? {next:pos}:{})};
}

module.exports={metadataArgs,parseReport,chapterPage,availableFormat,captions};
