"use strict";

// Serialized into the player's isolated world. An address must come from
// this player's own track or a completed request, never a generated URL.
// Keep the original query intact for the anonymous GET and nowhere else.
function captionResources(video,a,ranked,single,unsafe,safeLanguage,matches,inlineOnly) {
  const doc=video.ownerDocument,win=doc.defaultView,loc=win.location;
  const els=Array.from(video.querySelectorAll("track")).slice(0,512);
  const entries=win.performance.getEntriesByType("resource").slice(-2048);
  const last=new Map();
  for (const e of entries) if (e.name && e.name.length<=8192) last.set(e.name,e);
  const page=new URL(loc.href),src=video.currentSrc || video.src || "";
  const youtube=host=>/(?:^|\.)youtube(?:-nocookie)?\.com$/i.test(host);
  const bili=/(?:^|\.)bilibili\.com$/i.test(page.hostname);
  const pageId=page.searchParams.get("v") ||
    (youtube(page.hostname) ? /^\/(?:embed|shorts|live)\/([\w-]+)(?:\/|$)/.exec(page.pathname)?.[1] : "");
  const bvid=bili && /^\/video\/(BV[\w-]+)/i.exec(page.pathname)?.[1];
  const cid=bili && (video.getAttribute?.("data-cid") || video.closest("[data-cid]")?.getAttribute("data-cid") || page.searchParams.get("cid"));
  const queryFormat=/^(?:vtt|srt|json|json3|ttml|dfxp|xml|srv[123]|timedtext)$/i;
  const media=last.get(src);
  const since=video[Symbol.for("astronote.media.load.17")];
  const opaque=!!video.srcObject || /^(?:blob|data|mediastream):/i.test(src);
  const from=opaque ? since : media?.startTime;
  let stem="";
  if (/^https?:/.test(src)) {
    try { stem=decodeURIComponent(new URL(src).pathname.split("/").pop()).replace(/\.[^.]+$/,"").toLowerCase(); }
    catch (_) { return []; }
  }
  const formatHint=k=>/^(?:fmt|format)$/i.test(k);
  const languageHint=k=>/^(?:lang|language|tlang)$/i.test(k);
  const signature=/^(?:expires?|exp|signature|sig|sparams|lsig|auth_key|token|policy|key-pair-id|hdnts|hdnea|hmac|x-(?:amz|goog)-(?:signature|algorithm|credential|date|expires|security-token|signedheaders|content-sha256)|sv|spr|st|se|sr|sp)$/i;
  const timedKey=/^(?:ei|caps|cap|opi|xoaf|xowf|xospf|xotf|xoaft|xosf|ip|ipbits|key|kind|name|hl|c|cver|client|pot|potc|xorb|xobt|xovt|xos|xosv)$/i;
  const idKey=/^(?:v|videoid|video_id|bvid|aid|cid)$/i;
  const sensitivePath=/(?:^|\/)(?:sso|log[-_]?(?:in|out|on|off)|sign[-_]?(?:in|out)|pay|buy|purchase|checkout|billing|payment|password|captcha|unsubscribe|destroy|unenroll|delete|remove|transfer|erase|转账|支付|删除|退订|退课|购买|登录|登入|登出|注销)(?:[./]|$)/i;
  const observed=e=>e && (!e.responseStatus || e.responseStatus===200) && (e.responseStatus===200 || e.decodedBodySize>0) &&
    ["track","xmlhttprequest","fetch","video"].includes(e.initiatorType);
  // A Bilibili MSE player may have loaded its subtitles before the first
  // tool call. Only associate that history with a matching player request
  // for this specific part, never just a site's previous /video/ route.
  let partStart;
  if (opaque && bvid && cid && /^\d+$/.test(cid)) {
    const info=entries.findLast(e=>/^https:\/\/api\.bilibili\.com\/x\/player\/(?:wbi\/)?(?:v2|playurl)\?/.test(e.name));
    if (observed(info)) {
      const params=new URL(info.name).searchParams;
      if (params.get("bvid")===bvid && params.get("cid")===cid) partStart=info.startTime;
    }
  }
  function eligible(address,element,inline) {
    if (!address || typeof address!=="string" || address.length>8192 ||
        !/^https?:\/\//i.test(address) || /[\s\\\u0000-\u001f]/.test(address)) return null;
    try {
      const u=new URL(address),host=u.hostname;
      if (u.username || u.password || u.hash || !/^https?:$/.test(u.protocol)) return null;
      const same=u.origin===loc.origin;
      if (!same && (u.protocol!=="https:" || u.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ||
          /(?:^|\.)(?:local|lan|localhost|localdomain|home|internal|intranet|arpa|onion|invalid|nip\.io|sslip\.io)$/i.test(host) ||
          /(?:^|\.)(?:login|signin|idp|passport|sso|accounts|wallet|bank)\./i.test(host))) return null;
      const path=decodeURIComponent(u.pathname),entry=last.get(u.href);
      if (/[%?#;\\:\u0000-\u001f]/.test(path) || sensitivePath.test(path) ||
          /(?:^|\/)(?:accounts?|profile|preferences|analytics|telemetry|oauth|auth|credentials)(?:[./]|$)/i.test(path) ||
          /(?:^|\/)(?:signature|token|key|session|jwt|apikey|ticket|secret|access[_-]?token)(?:\/|=)/i.test(path)) return null;
      if (entry && entry.responseStatus && entry.responseStatus!==200) return null;
      if (!element && !inline && (!observed(entry) || entry.initiatorType==="track")) return null;
      const timed=path==="/api/timedtext" && (same || youtube(host) && youtube(page.hostname));
      const biliTrack=bili && /(?:^|\.)hdslb\.com$/i.test(host) &&
        (host==="aisubtitle.hdslb.com" || /\/(?:ai_)?subtitles?\//i.test(path)) && /\.json$/i.test(path);
      if (unsafe(biliTrack ? path.replace(/\/\d{15,19}\.json$/i,"/id.json"):path)) return null;
      if (timed && (!pageId || u.searchParams.get("v")!==pageId)) return null;
      if (inline && (!timed || !youtube(host))) return null;
      const sensitive=[],seen=new Set();
      let signed=false,hint="",bound=timed,part=false;
      for (const [key,v] of u.searchParams) {
        const k=key.toLowerCase();
        if (seen.has(k) || seen.size>=64 || /[\u0000-\u001f\\#]|(?:https?|javascript|file|data|obsidian):|%[a-f0-9]{2}/i.test(v)) return null;
        seen.add(k);
        if (languageHint(k) && safeLanguage(v)) continue;
        if (formatHint(k) && queryFormat.test(v)) {hint=v.toLowerCase();continue;}
        if (idKey.test(k) && /^[\w-]{1,64}$/.test(v)) {
          const expected=k==="bvid" ? bvid : k==="cid" ? cid : k==="aid" ? page.searchParams.get("aid") : pageId;
          if (expected && v!==expected) return null;
          if (expected) {bound=true;if (k==="cid") part=true;}
          signed=true;
          continue;
        }
        if (!signature.test(k) && !(timed && timedKey.test(k))) return null;
        if (!v || /^(?:bearer\s|eyJ[\w-]+\.[\w-]+\.)/i.test(v)) return null;
        signed=true;
        if (v.length>=5 || /^(?:signature|sig|token|auth_key|policy|hdnea|hdnts|hmac|x-(?:goog|amz)-signature)$/.test(k)) sensitive.push(v);
      }
      const ext=timed ? hint || "timedtext" :
        /\.(vtt|srt|json3?|ttml|dfxp|srv[123]|xml)$/i.exec(path)?.[1]?.toLowerCase() ||
        (element && /\/(?:subtitles?|captions?|transcripts?|timedtext)(?:\/|$)/i.test(path) ? hint || "vtt":"");
      if (!ext) return null;
      const track=element?.track,file=path.split("/").pop().toLowerCase();
      const language=safeLanguage(track?.language || inline?.language || u.searchParams.get("tlang") || u.searchParams.get("lang") ||
        u.searchParams.get("language") || /(?:^|[./_-])([a-z]{2}(?:-[a-z]{2})?)\.\w+$/i.exec(path)?.[1]);
      if (!a.track && language && a.language && !matches(language)) return null;
      const item={url:u.href,origin:u.origin,ext,track,language,same,element,script:inline?.script,sensitive};
      if (element || inline) return item;
      const linkedPart=biliTrack && (part || Number.isFinite(partStart) && entry.startTime>=partStart);
      const linkedTime=opaque && (timed || linkedPart);
      if (Number.isFinite(from) && !(entry.startTime>=from) && !linkedTime) return null;
      if (opaque && !Number.isFinite(since) && !linkedTime) return null;
      // JSON/XML may be preferences, telemetry or another player's state.
      // Require a caption namespace, a current media stem, or a site's own
      // timed-text endpoint. Never infer an arbitrary API by its query.
      const named=/(?:^|[._-])(?:subtitles?|captions?|transcripts?|timedtext)(?:[._-](?:[a-z]{2,3}(?:-[a-z]{2,8})?|\d+))?\.\w+$/i.test(file) ||
        /\/(?:subtitles?|captions?|transcripts?)\/(?:[a-z]{2,3}(?:-[a-z]{2,8})?|\d+|[0-9a-f]{20,64})\.\w+$/i.test(path);
      const exact=stem && file.startsWith(stem+".");
      const generic=/^(?:subtitles?|captions?|transcripts?|timedtext)(?:[._-][a-z]{2,3}(?:-[a-z]{2,8})?)?\.\w+$/i.test(file) ||
        /^[a-z]{2,3}(?:-[a-z]{2,8})?\.\w+$/i.test(file) && (!signed || matches(file.split(".")[0]));
      if (!timed && !biliTrack) {
        if (signed && !media && !opaque && Number.isFinite(since) && !(entry.startTime>=since) && !bound && !exact) return null;
        if (/^json/.test(ext) && !named || ext==="xml" && !named && !exact) return null;
        if (signed && !bound && !(src || video.srcObject)) return null;
        if ((signed || stem && media) && !exact && !generic && !bound && !(named && /\/(?:subtitles?|captions?|transcripts?)\//i.test(path))) return null;
      }
      return {...item,priority:bound ? 3 : exact ? 2 : biliTrack ? 1 : 0};
    } catch (_) { return null; }
  }

  // An inline player response is data, not executable code. Only inspect
  // the official player on a matching watch/embed page. Read just its JSON
  // assignment and use baseUrl literally; never construct a fallback URL.
  function inlineTracks() {
    if (!youtube(page.hostname) || !/^[\w-]{11}$/.test(pageId)) return [];
    const rows=[];
    let budget=4*1024*1024;
    for (const script of Array.from(doc.querySelectorAll("script:not([src])")).slice(0,256)) {
      if (script.src || script.closest?.("form,dialog,[data-private],[data-sensitive],[data-redact],[data-confidential]")) continue;
      const text=script.textContent;
      if (!text || text.length>budget || !text.includes("ytInitialPlayerResponse")) continue;
      budget-=text.length;
      const match=/(?:^|[;\n])\s*(?:(?:var|let|const)\s+)?(?:window\[['"]ytInitialPlayerResponse['"]\]|(?:window\.)?ytInitialPlayerResponse)\s*=\s*\{/.exec(text);
      if (!match) continue;
      const start=match.index+match[0].length-1;
      let end=start+1,depth=1,quoted=false;
      for (;end<text.length && depth;end++) {
        const c=text[end];
        if (quoted && c==="\\") end++;
        else if (c==='"') quoted=!quoted;
        else if (!quoted && c==="{") depth++;
        else if (!quoted && c==="}") depth--;
      }
      if (depth) continue;
      try {
        const response=JSON.parse(text.slice(start,end));
        if (response?.videoDetails?.videoId!==pageId || response.playabilityStatus && response.playabilityStatus.status!=="OK") continue;
        const tracks=response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
        if (!Array.isArray(tracks)) continue;
        for (const item of tracks.slice(0,128)) {
          const candidate=eligible(item?.baseUrl,null,{script,language:safeLanguage(item?.languageCode)});
          if (candidate) rows.push(candidate);
        }
        if (rows.length) break;
      } catch (_) { /* Ignore non-JSON assignments. */ }
    }
    const score=r=>r.language.toLowerCase()===a.language?.toLowerCase() ? 2 : matches(r.language) ? 1:0;
    return rows.sort((x,y)=>score(y)-score(x)).slice(0,1);
  }

  const linked=[],owned=new Set();
  for (const el of els) {
    if (!el.src) continue;
    owned.add(el.src);
    if (!ranked.includes(el.track) || el.readyState===3 || el.readyState===1 ||
        el.closest?.("[data-private],[data-sensitive],[data-redact],[data-confidential]")) continue;
    const item=eligible(el.src,el);
    if (item) linked.push(item);
  }
  if (linked.length) return linked.sort((x,y)=>ranked.indexOf(x.track)-ranked.indexOf(y.track)).slice(0,3);
  if (a.track || a.action==="video_playlist" || !single) return [];
  // Our own successful fetch adds a PerformanceResourceTiming entry.
  // Revalidate the exact inline descriptor, not the entry we just made.
  if (inlineOnly) return inlineTracks();
  const rows=[];
  for (const [url,entry] of last) {
    if (!observed(entry) || owned.has(url) || !/(?:\.(?:vtt|srt|json3?|ttml|dfxp|srv[123]|xml)|\/api\/timedtext)(?:[?#]|$)/i.test(url)) continue;
    const item=eligible(url);
    if (item) rows.push(item);
  }
  if (!rows.length) return inlineTracks();
  const top=Math.max(...rows.map(r=>r.priority));
  const relevant=rows.filter(r=>r.priority===top);
  const specific=relevant.filter(r=>matches(r.language));
  if (specific.length===1) return specific;
  if (relevant.length===1) return relevant;
  return inlineTracks();
}

module.exports = { captionResources };
