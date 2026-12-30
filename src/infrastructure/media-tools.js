"use strict";

const { discoverMediaTools,probeMediaTools,run,verified } = require("./media-local-process.js");
const { localMediaCandidate,withRelay,readResource } = require("./media-local-access.js");
const { decodeLocalMedia,bounds,byteLimit } = require("./media-local-decode.js");
const { metadataArgs,parseReport,availableFormat,chapterPage,captions } = require("./media-local-metadata.js");

// Called only with a currently authorized page and a fresh, probed tool set.
// No model argument selects an executable, network origin or output path.
async function localMedia(options={}) {
  const {tools,url,signal,action,start,end,offset,track,language}=options;
  const current=()=>!signal?.aborted && (!options.current || options.current());
  if (!current()) return {code:"stopped"};
  const candidate=localMediaCandidate(url);
  if (!candidate) return {code:"restricted"};
  if (!bounds(start,end) || offset!=null && (!Number.isSafeInteger(offset) || offset<0) ||
      track!=null && (!Number.isInteger(track) || track<1 || track>512) ||
      language!=null && (typeof language!=="string" || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(language)))
    return {code:"out_of_range"};
  const visual=action==="video_frames",sound=action==="video_audio_segment";
  if (!visual && !sound && !["video_playlist","video_transcript","video_subtitles"].includes(action)) return {code:"local_unsupported"};
  if (!verified(tools,"ytDlp") || (visual || sound) && !verified(tools,"ffmpeg")) return {code:"tools_unavailable"};
  const page=new URL(candidate);
  const extracted=await withRelay(page,signal,proxy=>
    run(tools.ytDlp,"ytDlp",metadataArgs(page,proxy,language),{signal,timeout:30000,limit:8388608}));
  if (!current()) return {code:"stopped"};
  const data=parseReport(extracted);
  if (data.code) return data;
  if (action==="video_playlist") {
    const items=chapterPage(data,offset);
    return items.chapters.length ? items : {code:"local_unsupported"};
  }
  if (!visual && !sound) {
    const result=await captions(page,data,options);
    return current() ? result : {code:"stopped"};
  }
  const media=availableFormat(page,data.formats,visual);
  if (media.code) return media;
  const got=await readResource(page,media.url,signal,byteLimit);
  if (!current()) return {code:"stopped"};
  if (got.code) return got;
  const result=await decodeLocalMedia({bytes:got.bytes,tools,signal,action,start,end});
  return current() ? result : {code:"stopped"};
}

module.exports={discoverMediaTools,probeMediaTools,localMediaCandidate,localMedia,decodeLocalMedia};
