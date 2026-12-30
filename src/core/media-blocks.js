"use strict";

// Keep raster/audio payloads out of tool JSON, telemetry, logs, and study
// records. image remains an alias for the first frame for single-image hosts.
function mediaBlocks(value) {
  const {image,images,audio,...body}=value || {};
  const pictures=Array.isArray(images) && images.length ? images : image ? [image] : [];
  return {pictures,audio,body};
}

function pictureLabel(row,index) {
  const frame=row.frames?.[index];
  if (row.layout==="grid" || !Number.isFinite(frame?.time)) return "";
  return "Frame "+(index+1)+" · "+frame.time.toFixed(3)+" s";
}

// Provider acknowledgement, never included in tool output, storage or logs.
// A refused transmission, disconnected peer or interrupted prompt leaves the
// cursor where it was. The recording owns the callback only while in flight.
const receipts=new WeakMap();
function onAudioAccepted(clip,notify) {
  if (clip && typeof notify==="function") receipts.set(clip,notify);
}
function audioAccepted(clip) {
  const notify=receipts.get(clip);
  receipts.delete(clip);
  notify?.();
}

module.exports={mediaBlocks,pictureLabel,onAudioAccepted,audioAccepted};
