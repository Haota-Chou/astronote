"use strict";

const { surfaceCanvas, decodeRaster, encodeCanvas } = require("./pixels.js");
const { frameDelta } = require("../core/media.js");

// Canvas origin checks remain in force. Sampling never seeks the live player,
// sends a playback event, or simulates learning progress.
async function sampleFrames(video,a,signal,until,fresh) {
  const doc = video.ownerDocument;
  let player = video, copy;
  if (!a.live) {
    const src = video.currentSrc;
    if (!src || !/^https?:/.test(src) || new URL(src).origin !== location.origin)
      return {code:"sampling_unavailable"};
    copy = doc.createElement("video");
    copy.muted = true;
    copy.preload = "metadata";
    copy.playsInline = true;
    copy.disablePictureInPicture = true;
    copy.src = src;
    player = copy;
  }
  const cleanup = () => {
    if (!copy) return;
    copy.pause();
    copy.removeAttribute("src");
    copy.load();
  };
  signal.addEventListener("abort",cleanup,{once:true});
  try {
    if (!await until(() => player.readyState >= 1 || player.error) || player.error || player.mediaKeys || !fresh())
      return {code:"sampling_unavailable"};
    const frames = [];
    for (const requested of a.times) {
      let mediaTime = null, callback;
      if (player.requestVideoFrameCallback) {
        callback = player.requestVideoFrameCallback((_,meta) => { mediaTime = meta.mediaTime; });
      }
      if (copy) copy.currentTime = requested;
      const ready = await until(() => !player.seeking && player.readyState >= 2 && player.videoWidth && player.videoHeight);
      if (ready && callback !== undefined && copy && mediaTime === null) await new Promise(resolve => setTimeout(resolve,70));
      if (callback !== undefined) player.cancelVideoFrameCallback(callback);
      if (!ready || signal.aborted || !fresh() || player.mediaKeys) return {code:"sampling_unavailable"};
      const clock = player.currentTime;
      if (copy && Math.abs(clock-requested) > .25) return {code:"seek_unverified"};
      const pts = Number.isFinite(mediaTime) && Math.abs(mediaTime-clock) < .5;
      const w = player.videoWidth, h = player.videoHeight, scale = Math.min(1,1440/w,1000/h);
      const canvas = doc.createElement("canvas");
      canvas.width = Math.max(1,Math.round(w*scale)); canvas.height = Math.max(1,Math.round(h*scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(player,0,0,canvas.width,canvas.height);
      const url = canvas.toDataURL("image/jpeg",.89);
      if (url.length > 2200000) return {code:"frame_budget"};
      frames.push({requested,time:pts ? mediaTime : clock,clock:pts ? "presentation" : "player",url});
      canvas.width = canvas.height = 0;
    }
    return {frames};
  } catch (_) { return {code:"sampling_unavailable"}; }
  finally { signal.removeEventListener("abort",cleanup); cleanup(); }
}

function signature(doc,image) {
  const small = doc.createElement("canvas");
  small.width = 64; small.height = 36;
  const ctx = small.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image,0,0,64,36);
  return ctx.getImageData(0,0,64,36).data;
}

async function composeFrames(doc,items,retain) {
  if (!Array.isArray(items) || !items.length || items.length > 8) throw Error("Invalid sample count");
  const frames = [], sources = [], changes = [];
  let last;
  for (const {time,requested,clock,url} of items) {
    if (!Number.isFinite(time) || !Number.isFinite(requested) || !["player","presentation"].includes(clock) ||
        !/^data:image\/jpeg;base64,/.test(url)) throw Error("Invalid frame");
    const source = await decodeRaster(doc,url), s = signature(doc,source);
    const delta = frameDelta(last,s);
    if (last && delta >= .036) changes.push({after:frames.at(-1).time,by:time,delta});
    frames.push({time,requested,clock,delta,...retain?.({mimeType:"image/jpeg",data:url.split(",")[1]},time)});
    sources.push(source); last = s;
  }
  if (frames.length === 1) return {frames,image:{mimeType:"image/jpeg",data:items[0].url.split(",")[1]}};
  const cols = 2, rows = Math.ceil(frames.length/cols), width = 712;
  const height = Math.min(505,Math.round(width*sources[0].naturalHeight/sources[0].naturalWidth));
  const canvas = surfaceCanvas(doc,cols*width,rows*(height+36)), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#171c20"; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.font = "500 19px system-ui"; ctx.fillStyle = "#eeefef";
  sources.forEach((source,i) => {
    const x = (i%cols)*width, y = Math.floor(i/cols)*(height+36);
    const scale = Math.min((width-4)/source.naturalWidth,height/source.naturalHeight);
    const w = source.naturalWidth*scale, h = source.naturalHeight*scale;
    ctx.drawImage(source,x+(width-w)/2,y+(height-h)/2,w,h);
    ctx.fillText(frames[i].time.toFixed(3)+" s",x+13,y+height+24);
  });
  return {frames,changes,image:encodeCanvas(canvas)};
}

module.exports = { sampleFrames, composeFrames };
