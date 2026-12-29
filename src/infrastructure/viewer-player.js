"use strict";

const { runGuest } = require("./viewer-guest.js");

// Runs only over visible, permitted HTMLMediaElements in the bound Web viewer.
// The caller never receives stream locations, page markup, cookies or DRM data.
async function playerTask(tree,a,task) {
  if (tree.error) return {code:tree.error};
  const key = Symbol.for("astronote.media.state.10");
  if (!document[key]) Object.defineProperty(document,key,{value:{sources:new WeakMap(),next:0,work:new Map()}});
  const {sources,work} = document[key];
  if (a.abort) {
    work.get(a.abort)?.abort();
    return {};
  }
  const visible = tree.entries.filter(({el}) => el.localName === "video" &&
    tree.visible(el) && !el.closest("[data-private],[data-sensitive],[hidden]") && !el.parentElement?.closest("form:has(input[type=password])") &&
    (!tree.privateNode(el) || (el.mediaKeys || el.webkitKeys || el.srcObject || el.controlsList?.contains("nodownload")) && !tree.privateNode(el.parentElement)));
  const players = a.frameId ? visible.filter(row => row.f.id === a.frameId) : visible;
  const times = t => Number.isFinite(t) && t >= 0 ? t : null;
  const title = t => tree.secret.test(t) ? "" : tree.clean(t);
  const protectedPlayer = v => !!(v.mediaKeys || v.webkitKeys || v.srcObject || v.controlsList?.contains("nodownload"));
  function describe({el:v,f},index) {
    const src = v.currentSrc || v.src || "";
    const previous = sources.get(v);
    if (previous?.src !== src) sources.set(v,{src,id:++document[key].next});
    const token = [tree.epoch,f.id,tree.id(v),sources.get(v).id].join("-");
    return {token,frameId:f.id,ordinal:index,
      title:title(v.getAttribute("aria-label") || v.title || f.doc.title),
      currentTime:times(v.currentTime),duration:times(v.duration),rate:v.playbackRate,paused:v.paused,ended:v.ended,
      width:v.videoWidth,height:v.videoHeight,readyState:v.readyState,protected:protectedPlayer(v),
      frames:v.getVideoPlaybackQuality?.().totalVideoFrames ?? null,
      tracks:Array.from(v.textTracks).slice(0,512).map((t,i) => ({track:i+1,kind:t.kind,
        language:tree.clean(t.language,22),label:title(t.label),mode:t.mode,cues:t.cues?.length ?? null}))};
  }
  if (!a.token) {
    // Compute a local discriminator in the isolated viewer. Stream locations,
    // signatures, query strings and fragments must never enter an API result.
    const list = await Promise.all(players.slice(0,100).map(async row => {
      const item = describe(row,visible.indexOf(row));
      const source = sources.get(row.el);
      if (item.protected || !source.src || source.src.length>8192) return item;
      try {
        if (source.digest === undefined) {
          const u = new URL(source.src);
          if (!/^https?:$/.test(u.protocol) || u.username || u.password || !globalThis.crypto?.subtle) return item;
          const ids = [];
          for (const name of ["id","v","vid","videoId","bvid","aid","cid","p","part","episode","chapter","lesson","lessonId","unit"]) {
            const id = u.searchParams.get(name);
            if (id && /^[a-zA-Z0-9_-]{1,24}$/.test(id)) ids.push([name,id]);
          }
          const bytes = new TextEncoder().encode(JSON.stringify([u.origin,u.pathname,ids]));
          const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes));
          source.digest = Array.from(hash,b=>b.toString(16).padStart(2,"0")).join("");
        }
        item.sourceDigest = source.digest;
      } catch (_) { /* Opaque streams keep only their live player identity. */ }
      return item;
    }));
    for (let i=0;i<list.length;i++) {
      if (!players[i].el.isConnected || describe(players[i],i).token!==list[i].token) return {code:"stale_element"};
    }
    return {players:list,partial:tree.partial || players.length>100};
  }
  const index = players.findIndex((row,i) => describe(row,i).token === a.token);
  if (index < 0) return {code:"stale_element"};
  const row = players[index], v = row.el, info = () => describe(row,index);
  const fresh = () => v.isConnected && info().token === a.token && !protectedPlayer(v) && tree.visible(v);
  if (protectedPlayer(v)) return {code:"protected_media"};
  if (v.error) return {code:"media_error"};
  if (a.action === "probe") return {player:info()};
  if (document.visibilityState !== "visible" && !a.cleanup) return {code:"changed_tab"};
  const controller = new AbortController(), signal = controller.signal;
  if (a.op) work.set(a.op,controller);
  const timer = setTimeout(() => controller.abort(),a.ms || 4000);
  function until(condition) {
    return new Promise(resolve => {
      function poll() {
        if (signal.aborted || !fresh()) resolve(false);
        else if (condition()) resolve(true);
        else setTimeout(poll,45);
      }
      poll();
    });
  }
  try {
    if (task) return await task(v,a,signal,until,fresh);
    if (a.action === "video_pause") v.pause();
    else if (a.action === "video_play") {
      const paused = v.paused;
      const cancel = () => { if (paused && fresh()) v.pause(); };
      signal.addEventListener("abort",cancel,{once:true});
      try { await v.play(); }
      catch (_) { return {code:signal.aborted ? "stopped" : "playback_denied"}; }
      finally { signal.removeEventListener("abort",cancel); }
      if (signal.aborted || !fresh()) { cancel(); return {code:"stale_element"}; }
    } else if (a.action === "video_seek") {
      if (a.time < 0 || a.time >= v.duration || !Number.isFinite(v.duration)) return {code:"out_of_range"};
      if (!Array.from({length:v.seekable.length},(_,i) => i).some(i => v.seekable.start(i) <= a.time && a.time <= v.seekable.end(i)))
        return {code:"not_seekable"};
      v.currentTime = a.time;
      if (!await until(() => !v.seeking && v.readyState >= 2) || Math.abs(v.currentTime-a.time) > .8) return {code:"seek_unverified"};
    } else if (a.action === "video_set_speed") {
      v.playbackRate = a.rate;
      if (Math.abs(v.playbackRate - a.rate) > .01) return {code:"restricted"};
    } else if (a.action === "video_subtitles") {
      const tracks = Array.from(v.textTracks);
      const t = a.track ? tracks[a.track-1] : tracks.find(t => /^(subtitles|captions)$/.test(t.kind) && t.mode === "showing")
        || tracks.find(t => /^(subtitles|captions)$/.test(t.kind));
      if (!t || !["subtitles","captions","chapters","descriptions"].includes(t.kind)) return {code:"no_captions"};
      const mode = t.mode;
      try {
        if (mode === "disabled") t.mode = "hidden";
        if (!await until(() => !!t.cues?.length)) return {code:"no_captions"};
        const cues = [], track = tracks.indexOf(t)+1;
        let chars = 0, pos = a.offset || 0;
        for (;pos < t.cues.length;pos++) {
          const c = t.cues[pos], start = c.startTime, end = c.endTime;
          if (end <= (a.start || 0) || start >= (a.end ?? Infinity) || typeof c.text !== "string") continue;
          if (cues.length && (chars+c.text.length > 12000 || cues.length >= 160)) break;
          if (c.text.length > 24000) return {code:"cue_too_long",track,offset:pos};
          const text = tree.confidential(c.text) ? "[private]" : c.text;
          chars += text.length;
          cues.push({start,end,text});
        }
        return {track,kind:t.kind,cues,language:tree.clean(t.language,22),...(pos < t.cues.length ? {next:pos} : {})};
      } finally { if (mode === "disabled" && t.mode === "hidden") t.mode = mode; }
    } else return {code:"unavailable"};
    return fresh() ? {player:info()} : {code:"stale_element"};
  } catch (_) { return {code:signal.aborted ? "network_timeout" : "media_error"}; }
  finally { clearTimeout(timer); if (a.op) work.delete(a.op); }
}

let serial = 0;
async function runPlayer(page,signal,a,task = null,ms = 4500) {
  if (signal.aborted) return {code:"stopped"};
  const op = ++serial;
  function cancel() {
    void runGuest(page,new AbortController().signal,playerTask,{abort:op},1200);
  }
  signal.addEventListener("abort",cancel,{once:true});
  try {
    const result = await runGuest(page,signal,playerTask,{...a,op,ms},ms+800,task);
    return result || {code:signal.aborted ? "stopped" : "network_timeout"};
  } finally { signal.removeEventListener("abort",cancel); }
}

module.exports = { runPlayer };
