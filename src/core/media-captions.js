"use strict";

// Shared by the public-media CLI and the isolated Web viewer. Keep this
// function self-contained: only this implementation is serialized, never
// page input. No HTML parser or document APIs are needed.
function parseCaptionResource(raw,format) {
  if (typeof raw!=="string" || raw.length>4*1024*1024 || typeof format!=="string") return [];
  const kind=format.toLowerCase().replace(/^\./,"");
  raw=raw.replace(/^\uFEFF/,"");
  function timed(s) {
    const m=/^(?:(\d{1,5}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(s?.trim());
    return m ? +(m[1] || 0)*3600 + +m[2]*60 + +m[3] + +(m[4] || "0")/10**(m[4]?.length || 0) : NaN;
  }
  function structured(raw) {
    let json;
    try { json=JSON.parse(raw); } catch (_) { return []; }
    const rows=Array.isArray(json) ? json : json?.body || json?.data?.body || json?.cues || json?.events;
    if (!Array.isArray(rows) || rows.length>80000) return [];
    const seconds=t=>typeof t==="string" && /^\d{1,8}(\.\d+)?$/.test(t) ? Number(t):t;
    return rows.map(c=>{
      if (!c || typeof c!=="object") return null;
      if (Array.isArray(c.segs) && Number.isFinite(c.tStartMs) && Number.isFinite(c.dDurationMs)) {
        return {start:c.tStartMs/1000,end:(c.tStartMs+c.dDurationMs)/1000,
          text:c.segs.map(s=>typeof s?.utf8==="string" ? s.utf8 : "").join("")};
      }
      return {start:seconds(c.from ?? c.start),end:seconds(c.to ?? c.end),text:c.content ?? c.text};
    });
  }
  function subtitleFile(raw) {
    const items=[];
    for (const block of raw.replace(/\r\n?/g,"\n").split(/\n[ \t]*\n/)) {
      const lines=block.trim().split("\n");
      if (/^(?:WEBVTT|NOTE|REGION|STYLE)(?:\s|$)/.test(lines[0])) continue;
      if (!lines[0].includes("-->")) lines.shift();
      const match=/^(\S+)\s+-->\s+(\S+)/.exec(lines.shift());
      if (match) items.push({start:timed(match[1]),end:timed(match[2]),text:lines.join(" ")});
      if (items.length>80000) return [];
    }
    return items;
  }
  const rows=["json","json3"].includes(kind) ? structured(raw) : ["vtt","srt"].includes(kind) ? subtitleFile(raw) : [];
  return rows.filter(r=>r && typeof r.text==="string" && r.text.trim() && Number.isFinite(r.start) &&
    Number.isFinite(r.end) && r.start>=0 && r.end>r.start && r.end<=31536000);
}

module.exports = { parseCaptionResource };
