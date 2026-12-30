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
  // TTML, DFXP and YouTube timed text use different time bases. Parse
  // only the timed body, never a DTD, external entity, script or style.
  function xml(raw) {
    const entities={amp:"&",lt:"<",gt:">",apos:"'",quot:'"',nbsp:" "};
    const unescape=s=>s.replace(/&(amp|lt|gt|apos|quot|nbsp|#\d{1,7}|#x[\da-fA-F]{1,6});/g,(_,name)=>{
      if (name[0]!=="#") return entities[name];
      const n=name[1]==="x" ? parseInt(name.slice(2),16) : Number(name.slice(1));
      return n>0 && n<=0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n):"";
    });
    let fps=30,ticks=1;
    function clock(s) {
      const m=/^(\d+(?:\.\d+)?)(ms|s|m|h|f|t)$/.exec(s);
      if (m) return +m[1]*({ms:.001,s:1,m:60,h:3600,f:1/fps,t:1/ticks})[m[2]];
      const c=/^(\d{1,5}):([0-5]\d):([0-5]\d)(?:(\.\d+)|:(\d+))?$/.exec(s);
      if (c) return +c[1]*3600 + +c[2]*60 + +c[3]+(c[5] ? +c[5]/fps : +(c[4] || 0));
      return timed(s);
    }
    const decimal=s=>/^\d{1,11}(?:\.\d+)?$/.test(s) ? +s : NaN;
    const items=[],stack=[];
    let root="",cue=null,at=0;
    function append(s) {
      if (cue && stack.at(-1)?.visible) cue.text+=s;
    }
    const attr=/\s+([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    while (at<raw.length) {
      if (raw[at]!=="<") {
        let end=raw.indexOf("<",at);
        if (end<0) end=raw.length;
        if (!stack.length && raw.slice(at,end).trim()) return [];
        if (cue) append(unescape(raw.slice(at,end)));
        at=end;
        continue;
      }
      if (raw.startsWith("<!--",at) || raw.startsWith("<![CDATA[",at)) {
        const data=raw.startsWith("<![",at),end=raw.indexOf(data ? "]]>" : "-->",at+4);
        if (end<0) return [];
        if (data) append(raw.slice(at+9,end));
        at=end+3;
        continue;
      }
      const end=raw.indexOf(">",at);
      if (end<0 || end-at>16384) return [];
      const token=raw.slice(at+1,end).trimEnd();
      at=end+1;
      if (!root && /^\?xml\s[^<]*\?$/.test(token)) continue;
      if (token[0]==="/") {
        const close=stack.pop();
        if (!close || token.slice(1)!==close.tag) return [];
        if (cue?.node===close) {
          items.push({start:close.start,end:close.end,text:cue.text.replace(/\s+/g," ").trim()});
          if (items.length>80000) return [];
          cue=null;
        }
        continue;
      }
      const tag=/^[\w.:-]+/.exec(token)?.[0],parent=stack.at(-1);
      if (!tag || stack.length>64) return [];
      const name=tag.split(":").pop(),attrs=Object.create(null);
      let pos=tag.length;
      while (pos<token.length) {
        attr.lastIndex=pos;
        const kv=attr.exec(token);
        if (!kv) break;
        const key=kv[1].split(":").pop();
        if (key in attrs) return [];
        attrs[key]=(kv[2] ?? kv[3]).trim();
        pos=attr.lastIndex;
      }
      const tail=token.slice(pos).trim();
      if (tail && tail!=="/") return [];
      if (!parent) {
        if (root || !["tt","timedtext","transcript"].includes(name)) return [];
        root=name;
        const ratio=/^(\d+)\s+(\d+)$/.exec(attrs.frameRateMultiplier);
        fps=decimal(attrs.frameRate || "30")*(ratio ? +ratio[1]/+ratio[2] : 1);
        ticks=attrs.tickRate ? decimal(attrs.tickRate) : attrs.frameRate ? fps*decimal(attrs.subFrameRate || "1"):1;
        if (!(fps>0 && ticks>0 && Number.isFinite(fps+ticks))) return [];
      }
      const visible=(!parent || parent.visible && ["body","div","p","text","s","span","br"].includes(name)) &&
        attrs.display!=="none" && attrs.visibility!=="hidden" && attrs.timeContainer!=="seq";
      let start=parent?.start ?? 0,stop=parent?.end ?? Infinity;
      if (root==="tt" && ["body","div","p"].includes(name)) {
        const base=start;
        if (attrs.begin!=null) start+=clock(attrs.begin);
        if (attrs.end!=null) stop=Math.min(stop,base+clock(attrs.end));
        if (attrs.dur!=null) stop=Math.min(stop,start+clock(attrs.dur));
      }
      if (root==="timedtext" && name==="p") {
        start=decimal(attrs.t)/1000;
        stop=(decimal(attrs.t)+decimal(attrs.d))/1000;
      }
      if (root==="transcript" && name==="text") {
        start=decimal(attrs.start);
        stop=start+decimal(attrs.dur);
      }
      if (name==="br" && visible) append(" ");
      if (tail==="/") continue;
      const node={tag,name,visible,start,end:stop};
      if (visible && name===(root==="transcript" ? "text":"p") &&
          (parent?.name===root || ["body","div"].includes(parent?.name))) {
        if (cue) return [];
        cue={node,text:""};
      }
      stack.push(node);
    }
    return stack.length ? [] : items;
  }
  const rows=["json","json3"].includes(kind) ? structured(raw) : ["vtt","srt"].includes(kind) ? subtitleFile(raw) :
    ["xml","ttml","dfxp","srv3","srv2","srv1","timedtext"].includes(kind) ?
      (/^\s*[\[{]/.test(raw) && kind==="timedtext" ? structured(raw):xml(raw)) : [];
  return rows.filter(r=>r && typeof r.text==="string" && r.text.trim() && Number.isFinite(r.start) &&
    Number.isFinite(r.end) && r.start>=0 && r.end>r.start && r.end<=31536000);
}

module.exports = { parseCaptionResource };
