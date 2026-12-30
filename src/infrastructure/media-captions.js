"use strict";

const { parseCaptionResource } = require("../core/media-captions.js");
const { loopbackOrigin, webAddress } = require("../core/web-address.js");

// Serialized as a single fixed program in the player's isolated world.
// Only sanitized text and timestamps cross back. No resource addresses,
// response metadata or page-provided functions are returned to the host.
async function captionTask(video,a,signal,until,fresh,tree,row,parse) {
  const doc=video.ownerDocument, win=doc.defaultView;
  const chapters=a.action==="video_playlist", empty=chapters ? "no_chapters":"no_captions";
  const at=a.offset || 0, from=a.start ?? 0, to=a.end ?? Infinity;
  const lang=a.language?.toLowerCase();
  const issue=()=>signal.aborted ? "stopped" : video.mediaKeys || video.webkitKeys ? "protected_media" :
    !fresh() ? "stale_element" : doc.visibilityState!=="visible" ? "changed_tab":"";
  const validTime=t=>Number.isFinite(t) && t>=0 && t<=31536000;
  const safeLanguage=s=>typeof s==="string" && /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i.test(s) ? s : "";
  const matches=s=>!!lang && safeLanguage(s).toLowerCase().split("-")[0]===lang.split("-")[0];
  const unsafe=s=>tree.confidential(s) || /(?:[?&#]|\b)(?:signature|x-amz-signature|authkey|csrf|xsrf|sid|ticket|sig|auth_token|id_token)=\S+|https?:\/\/[^/\s]*@/i.test(s);
  const safe=s=>{
    if (typeof s!=="string") return "";
    const text=s.replace(/<[^>\n]{1,120}>/g,"").replace(/&(lt|gt|amp|quot|nbsp|#39);/g,
      (_,k)=>({lt:"<",gt:">",amp:"&",quot:'"',nbsp:" ","#39":"'"}[k]));
    return unsafe(text.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g,"")) ? "[private]" : tree.clean(text,24001);
  };
  function timed(s) {
    const m=/^(?:(\d{1,5}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(s?.trim());
    return m ? +(m[1] || 0)*3600 + +m[2]*60 + +m[3] + +(m[4] || "0")/10**(m[4]?.length || 0) : NaN;
  }
  function page(list,info,select=x=>x) {
    const result=[],texts=[];
    let chars=0,i=at;
    for (;i<list.length;i++) {
      const item=select(list[i]);
      if (!item) continue;
      const {start,end}=item;
      if (!chapters && (!validTime(start) || !validTime(end) || end<=start || end<=from || start>=to)) continue;
      if (item.text?.length>24000) return {code:"cue_too_long",offset:i};
      const text=safe(item.text);
      if (!text) continue;
      if (result.length && (chars+text.length>12000 || result.length>=160)) break;
      chars+=text.length;
      texts.push(text);
      result.push(chapters ? {title:text,...(validTime(start)?{start}:{})} : {start,end,text});
    }
    if (!result.length) return null;
    if (unsafe(texts.join("\n"))) return {code:"protected"};
    return {...info,[chapters ? "chapters":"cues"]:result,...(i<list.length ? {next:i,partial:true}:{})};
  }

  const els=Array.from(video.querySelectorAll("track"));
  const tracks=Array.from(video.textTracks).slice(0,512);
  const validTrack=t=>chapters ? t.kind==="chapters" : a.track ?
    ["subtitles","captions","chapters","descriptions"].includes(t.kind) : ["subtitles","captions"].includes(t.kind);
  const ranked=tracks.filter((t,i)=>validTrack(t) && (!a.track || i+1===a.track));
  const score=t=>(lang && t.language?.toLowerCase()===lang ? 12:matches(t.language) ? 8:0)+
    (t.mode==="showing" ? 4:t.mode==="hidden" ? 2:0);
  ranked.sort((x,y)=>score(y)-score(x));
  const trackElement=t=>els.find(el=>el.track===t);
  function native() {
    for (const t of ranked) {
      const element=trackElement(t),disabled=t.mode==="disabled";
      // A disabled <track> might start a credentialed request if enabled.
      // Only expose an already loaded or programmatically installed track.
      if (disabled && element && element.readyState!==2) continue;
      try {
        if (disabled && !t.cues?.length) t.mode="hidden";
        if (!t.cues?.length) continue;
        const info={source:"textTracks",...(chapters ? {}:{track:tracks.indexOf(t)+1}),kind:t.kind,language:safeLanguage(t.language)};
        const out=page(t.cues,info,c=>({start:c.startTime,end:c.endTime,text:c.text}));
        if (out) return out;
      } finally { if (disabled && t.mode==="hidden") t.mode="disabled"; }
    }
    return null;
  }

  // Bind page-level panels to one player, or require a one-player wrapper.
  // A second player's transcript must never be attributed to this source.
  const others=tree.entries.filter(r=>r.f===row.f && r.el!==video && r.el.localName==="video");
  const single=!tree.partial && !others.length;
  const visibleOthers=others.filter(r=>tree.visible(r.el));
  const wrapper=video.closest("#bilibili-player,.bpx-player-container,.video-js,.dplayer,.art-video-player,.xgplayer,#movie_player,.html5-video-player,[data-player]");
  const scope=tree.partial ? null : !visibleOthers.length ? doc :
    wrapper && !visibleOthers.some(r=>wrapper.contains(r.el)) ? wrapper : null;
  const privateArea="form,dialog,[aria-modal=true],input,textarea,select,[role=textbox],[contenteditable],[inert],[hidden],[aria-hidden=true],[data-private],[data-sensitive],[data-redact],[data-confidential]";
  const usable=el=>!!el && tree.visible(el) && !el.closest(privateArea) && !tree.privateNode(el) && !tree.blockedForm(el);
  const visibleText=el=>usable(el) && !el.querySelector(privateArea+",script,style,template,iframe,object") && !tree.aggregatesPrivate(el)
    ? tree.clean(el.innerText,24001) : "";
  const collect=selector=>{
    if (!scope) return [];
    const list=Array.from(scope.querySelectorAll(selector)).slice(0,12000);
    if (scope===doc) for (const root of row.f.roots) {
      if (root===scope || list.length>=12000) continue;
      list.push(...Array.from(root.querySelectorAll(selector)).slice(0,12000-list.length));
    }
    return list.filter(usable);
  };
  function timestamp(el) {
    for (const key of ["data-start-ms","data-timestamp-ms","data-start","data-start-time","data-chapter-start","data-timestamp"]) {
      const val=el.getAttribute(key);
      if (val && /^\d{1,10}(\.\d+)?$/.test(val)) return Number(val)/(key.endsWith("-ms")?1000:1);
      if (val && validTime(timed(val))) return timed(val);
    }
    return timed(visibleText(el.querySelector(".segment-timestamp,.ytwTranscriptSegmentViewModelTimestamp,.timestamp,.chapter-time,.time-stamp,#time,time")));
  }
  function chapterList() {
    const items=[],seen=new Set();
    const selector="#multi_page .cur-list li,#multi_page .list-box li,.video-pod__item,.video-episode-card,"+
      ".video-section-list .episode-item,.bpx-player-viewpoint-item,.bilibili-player-video-part-item,"+
      "ytd-macro-markers-list-item-renderer,ytd-playlist-panel-video-renderer,.ytp-chapter-title-content,"+
      ".chapter-list .chapter-item,[data-chapter-start],.vjs-chapters-button .vjs-menu-item";
    for (const el of collect(selector)) {
      const title=el.querySelector(".part,.title,.chapter-title,.video-episode-card__info-title,.bpx-player-viewpoint-title,#title,#video-title,.vjs-menu-item-text");
      const text=visibleText(title || el), start=timestamp(el), key=String(start)+"|"+text;
      if (!text || seen.has(key)) continue;
      seen.add(key); items.push({text,start});
    }
    return page(items,{source:"chapter_panel",kind:"chapters",partial:true});
  }
  function transcript() {
    const items=[];
    for (const el of collect("ytd-transcript-segment-renderer,.ytwTranscriptSegmentViewModelSegment,.transcript-segment,.bili-subtitle-item[data-start]")) {
      const start=timestamp(el);
      const text=visibleText(el.querySelector(".segment-text,.ytwTranscriptSegmentViewModelText,.bili-subtitle-text") || el);
      if (!text || !validTime(start)) continue;
      items.push({start,text});
    }
    // Rendered transcripts can be virtualized. Ends inferred from the next
    // segment (or a short final display window) are labelled approximate.
    for (const [i,item] of items.entries()) {
      const next=items[i+1]?.start;
      item.end=next>item.start ? next : Math.min(item.start+3,video.duration || Infinity);
    }
    return page(items,{source:"transcript_panel",kind:"subtitles",partial:true,approximate:true});
  }
  function activeCaption() {
    const selector=".bili-subtitle-x-subtitle,.bili-subtitle-x-subtitle-panel,.bili-subtitle-text,.bili-subtitle-item,"+
      ".bili-subtitle-x-subtitle-panel-text,.bili-subtitle-x-subtitle-panel-text-span,.bili-subtitle-x-subtitle-line,"+
      ".bpx-player-subtitle-panel,.bpx-player-subtitle-panel-text,.ytp-caption-segment,.vjs-text-track-cue,.vjs-text-track-display,"+
      ".dplayer-subtitle,.art-subtitle,.art-subtitle-item,.xgplayer-subtitles,.xgplayer-subtitle,"+
      ".xgplayer-subtitles-box,.xgplayer-subtitles-text,xg-subtitle,xg-text-track";
    const lines=collect(selector).filter(el=>!el.querySelector(selector)).map(visibleText).filter(Boolean);
    const start=video.currentTime;
    if (!lines.length || !validTime(start) || start<from || start>=to) return null;
    return page([{start,end:start+.001,text:[...new Set(lines)].join("\n")}],
      {source:"visible_caption",kind:"subtitles",partial:true,approximate:true,observedAt:start});
  }

  function eligible(entry) {
    if (!entry?.name || entry.name.length>2048 || entry.responseStatus && entry.responseStatus!==200 ||
        !["track","xmlhttprequest","fetch","video"].includes(entry.initiatorType)) return null;
    try {
      const u=new URL(entry.name),host=u.hostname;
      if (u.username || u.password || u.hash || !/^https?:$/.test(u.protocol)) return null;
      const same=u.origin===win.location.origin;
      if (!same && (u.protocol!=="https:" || u.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
          /(?:^|\.)(?:local|lan|localhost|localdomain|home|internal|intranet|arpa|onion|invalid|nip\.io|sslip\.io)$/i.test(host) ||
          /(?:^|\.)(?:login|signin|idp|passport|sso|accounts|wallet|bank)\./i.test(host))) return null;
      const path=decodeURIComponent(u.pathname);
      if (unsafe(path) || /[%?#;\\:\u0000-\u001f]/.test(path) ||
          /(?:^|\/)(?:sso|log[-_]?(?:in|out|on|off)|sign[-_]?(?:in|out)|pay|buy|purchase|checkout|billing|payment|password|captcha|unsubscribe|destroy|unenroll|delete|remove|transfer|erase|转账|支付|删除|退订|退课|购买|登录|登入|登出|注销)(?:[./]|$)/i.test(path) ||
          /(?:^|\/)(?:signature|token|key|session|jwt|apikey|ticket|secret|access[_-]?token)(?:\/|=)/i.test(path)) return null;
      for (const [k,v] of u.searchParams) {
        if (/^(?:lang|language|tlang)$/i.test(k) && safeLanguage(v)) continue;
        if (/^(?:fmt|format)$/i.test(k) && /^(?:vtt|srt|json|json3)$/i.test(v)) continue;
        return null;
      }
      const ext=/\.(vtt|srt|json)$/i.exec(path)?.[1]?.toLowerCase();
      if (!ext) return null;
      const element=els.find(el=>el.src===u.href), track=element?.track;
      if (entry.responseStatus!==200 && !(entry.decodedBodySize>0) && element?.readyState!==2) return null;
      if (element && !ranked.includes(track) || !element && (!single || a.track || chapters || entry.initiatorType==="track")) return null;
      // A directory called "subtitles" also contains preferences and
      // analytics. Match a subtitle filename or an ID within a subtitle
      // namespace, never a generic JSON document or a JSON API response.
      if (!element && ext==="json" &&
          !/(?:^|[./_-])(?:subtitles?|captions?|transcripts?|timedtext)(?:[._-](?:[a-z]{2,3}(?:-[a-z]{2,8})?|\d+))?\.json$/i.test(path) &&
          !/\/(?:subtitles?|captions?|transcripts?)\/(?:[a-z]{2,3}(?:-[a-z]{2,8})?|\d+|[0-9a-f]{20,64})\.json$/i.test(path)) return null;
      const language=safeLanguage(track?.language || u.searchParams.get("lang") || /(?:^|[./_-])([a-z]{2}(?:-[a-z]{2})?)\.\w+$/i.exec(path)?.[1]);
      if (!element && language && lang && !matches(language)) return null;
      return {url:u.href,origin:u.origin,ext,track,language,same,path,started:entry.startTime};
    } catch (_) { return null; }
  }
  function candidates() {
    // Keep only already observed resources. Don't guess URLs or try one
    // lesson after another. Prefer a track owned by this exact video.
    const options=new Map();
    const resources=win.performance.getEntriesByType("resource").slice(-2048);
    for (const entry of resources) {
      const item=eligible(entry);
      if (item) options.set(item.url,item);
    }
    const rows=[...options.values()];
    const linked=rows.filter(r=>r.track).sort((x,y)=>ranked.indexOf(x.track)-ranked.indexOf(y.track));
    if (linked.length) return linked.slice(0,3);
    // On an SPA, performance may still include subtitles for the previous
    // player. A matching filename is stronger than a language hint. Generic
    // captions can be used if they belong to the current load window.
    const src=video.currentSrc;
    const opaque=!!video.srcObject || /^(?:blob|data|mediastream):/i.test(src);
    const current=opaque ? null:resources.findLast(entry=>entry.name===src);
    const since=video[Symbol.for("astronote.media.load.17")];
    if (opaque && !Number.isFinite(since)) return [];
    const from=opaque ? since : current?.startTime;
    const freshRows=rows.filter(r=>!Number.isFinite(from) || Number.isFinite(r.started) && r.started>=from);
    let stem="";
    if (/^https?:/.test(src)) {
      try { stem=decodeURIComponent(new URL(src).pathname.split("/").pop()).replace(/\.[^.]+$/,"").toLowerCase(); }
      catch (_) { return []; }
    }
    const expected=freshRows.filter(r=>stem && r.path.split("/").pop().toLowerCase().startsWith(stem+"."));
    const relevant=expected.length ? expected : freshRows.filter(r=>{
      if (!stem || !current) return true;
      return /^(?:(?:subtitles?|captions?|transcripts?|timedtext)(?:[._-][a-z]{2,3}(?:-[a-z]{2,8})?)?|[a-z]{2,3}(?:-[a-z]{2,8})?)\.\w+$/i.test(r.path.split("/").pop());
    });
    const specific=relevant.filter(r=>matches(r.language));
    if (specific.length===1) return specific;
    return relevant.length===1 ? relevant : [];
  }
  async function resource(item) {
    // Reuse an available browser cache entry, otherwise permit only a
    // credential-free GET at exactly the observed address. Never follow
    // redirects, rehydrate a signed link or inspect request headers.
    const response=await win.fetch(item.url,{method:"GET",signal,mode:item.same ? "same-origin":"cors",
      credentials:"omit",redirect:"error",cache:"force-cache",referrerPolicy:"no-referrer"});
    if (response.headers.get("cf-mitigated")==="challenge") return {code:"captcha"};
    if (response.status===401) return {code:"login_required"};
    if (response.redirected || response.url!==item.url || response.status!==200 && response.status!==404)
      return {code:"restricted"};
    if (response.status!==200 || !response.body) return null;
    const type=response.headers.get("content-type")?.split(";")[0].trim() || "";
    if (/^(?:text\/html|application\/xhtml\+xml)$/i.test(type)) {
      await response.body.cancel();
      return {code:"restricted"};
    }
    const size=4*1024*1024;
    if (!/^(?:text\/(?:plain|vtt|srt)|application\/(?:x-subrip|octet-stream|json|vtt))$/i.test(type) ||
        Number(response.headers.get("content-length"))>size) { await response.body.cancel(); return null; }
    const reader=response.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
    let bytes=0,text="",done=false;
    try {
      while (!done) {
        if (issue()) return {code:issue()};
        const part=await reader.read();
        done=part.done;
        if (done) break;
        bytes+=part.value.byteLength;
        if (bytes>size) return null;
        text+=decoder.decode(part.value,{stream:true});
      }
      text+=decoder.decode();
    } finally { if (!done) await reader.cancel(); }
    if (issue()) return {code:issue()};
    if (/^\s*(?:<!DOCTYPE html|<html\b|<form\b)/i.test(text)) return {code:"restricted"};
    const rows=parse(text,item.ext);
    return page(rows,{source:"resource_"+item.ext,association:item.track ? "player":"document",
      kind:item.track?.kind || "subtitles",language:item.language,
      ...(item.track && !chapters ? {track:tracks.indexOf(item.track)+1}:{})});
  }

  if (issue()) return {code:issue()};
  if (!a.check) {
    if (ranked.some(t=>t.mode!=="disabled" && trackElement(t)?.readyState===1)) {
      const limit=Date.now()+1500;
      await until(()=>Date.now()>limit || !ranked.some(t=>t.mode!=="disabled" && trackElement(t)?.readyState===1));
      if (issue()) return {code:issue()};
    }
    const original=native();
    if (original) return original;
    if (a.track && !ranked.length) return {code:empty};
  }
  const resources=candidates();
  // Ask the host about origins only. Keep full addresses in this realm,
  // and compare the selected resource set again after the policy check.
  const ticket=Symbol.for("astronote.media.captions.17");
  const locations=resources.map(r=>r.url);
  if (!a.check && resources.length) {
    const hold={id:a.op,locations};
    Object.defineProperty(video,ticket,{value:hold,configurable:true});
    win.setTimeout(()=>{ if (video[ticket]===hold) delete video[ticket]; },10000);
    return {check:a.op,origins:[...new Set(resources.map(r=>r.origin))]};
  }
  if (a.check) {
    const held=video[ticket];
    if (!held || held.id!==a.check) return {code:"stale_element"};
    delete video[ticket];
    if (JSON.stringify(held.locations)!==JSON.stringify(locations)) return {code:"stale_element"};
  }
  for (const item of resources) {
    if (issue()) return {code:issue()};
    try {
      const content=await resource(item);
      if (content) return content;
    } catch (_) {
      // Fetch deliberately does not distinguish failed redirects from a
      // CORS denial. Do not retry by another route in either case.
      return {code:issue() || "restricted"};
    }
  }
  if (issue()) return {code:issue()};
  if (a.track) return {code:empty};
  return (chapters ? chapterList() : transcript() || activeCaption()) || {code:empty};
}

// runGuest serializes its fixed program with .toString(). Close over the
// same pure parser used by the optional local tools. Both sources are
// module-owned and immutable, no request parameter participates here.
const program=Object.freeze({
  toString:()=>"((...args)=>("+captionTask.toString()+")(...args,"+parseCaptionResource.toString()+"))"
});

async function readCaptions(run,a,navigation) {
  const {action,track,start,end,offset,language}=a;
  const args={track,start,end,offset,language};
  let result=await run(action,args,program,7600);
  // Reuse the current navigation grant. Loading a page does not grant
  // access to unrelated services even if the page embeds their URLs.
  if (result?.origins) {
    if (!Number.isSafeInteger(result.check) || result.check<1 || !result.origins.length) return {code:"stale_element"};
    for (const origin of result.origins) {
      if (!webAddress(origin,true)) return {code:"restricted"};
      if (navigation?.blocked(origin)) return {code:"denied"};
      const url=new URL(origin);
      if ((url.port || url.protocol!=="https:" || loopbackOrigin(origin)) && !navigation?.granted(origin))
        return {code:"address"};
    }
    result=await run(action,{...args,check:result.check},program,7600);
  }
  if (!result || result.code && !["no_captions","no_chapters"].includes(result.code)) return result || {code:"stale_element"};
  // An asynchronous track response must still refer to this media, frame
  // and document. Also re-evaluate privacy / CAPTCHA barriers before delivery.
  const check=await run("probe");
  return check?.player ? result : {code:check?.code || "stale_element"};
}

module.exports = { readCaptions };
