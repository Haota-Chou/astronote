"use strict";

const { keyFor, clean, uid } = require("./state.js");

const natural = n => Number.isSafeInteger(n) && n>0;
const nonnegative = n => typeof n==="number" && Number.isFinite(n) && n>=0;
const category = path => /实验|实训|上机|\blab(?:s|oratory)?\b/i.test(path) ? "lab" :
  /作业|练习|习题|习题集|homework|exercise|assignment/i.test(path) ? "assignment" :
  /试卷|真题|模拟题|exam\b/i.test(path) ? "exam" :
  /提纲|考点|考试范围|syllabus|outline/i.test(path) ? "outline" :
  /\.(?:pptx?|odp)$/i.test(path) ? "slides" : "other";

// Half-open intervals. Never infer an interval between two point samples.
function includeRange(list,from,to) {
  if (!nonnegative(from) || !nonnegative(to) || to<=from) return list;
  const rows=[];
  for (const next of [...list,[from,to]].sort((a,b)=>a[0]-b[0])) {
    const last=rows.at(-1);
    if (last && last[1]>=next[0]) last[1]=Math.max(last[1],next[1]);
    else rows.push(next.slice());
  }
  return rows;
}

function compactPages(numbers) {
  const rows=[];
  for(const n of [...new Set(numbers)].filter(natural).sort((a,b)=>a-b)) {
    const last=rows.at(-1);
    if(last && n===last[1]+1)last[1]=n;
    else rows.push([n,n]);
  }
  return rows;
}

// This counts text delivered by a read operation, never semantic understanding.
// Rendering a page, searching it and checking the calculation are separate facts.
function pageDone(page) {
  return !!page && natural(page.end) && page.ranges?.[0]?.[0]===0 &&
    page.ranges[0][1]===page.end && !!page.nonblank && !page.redacted && !page.uncertain;
}
function evidenceOf(row) {
  // A revision can change the number of pages as well as their content.
  // Do not attribute the previous page set or review status to the new file.
  if(row.stale)return {status:"updated",stages:["updated"],read:"outdated",seen:[],full:[],images:[],
    complete:false,pagesRead:0,pages:null};
  const full=[],seen=[],images=[];
  for(const [n,page] of Object.entries(row.pages)) {
    if (pageDone(page)) full.push(+n);
    if (page.ranges?.length || page.image) seen.push(+n);
    if (page.image) images.push(+n);
  }
  const partial=!!(seen.length || row.excerpt || row.sampled?.length || row.played?.length ||
    row.captions?.length || row.speech?.length);
  const all = natural(row.count) && full.length===row.count && full.every(n=>n<=row.count);
  const read=all?"complete":partial?"partial":row.opened?"opened":"discovered";
  const stages=[read];
  for (const key of ["analyzed","incorporated","reviewed"]) if (row[key]) stages.push(key);
  if(row.failed)stages.push("failed");
  return {status:stages.at(-1),stages,read,seen:compactPages(seen),full:compactPages(full),
    images:compactPages(images),complete:all,pagesRead:full.length,pages:row.count || null};
}

function sourceFor(project,meta) {
  const key=keyFor(meta.type,meta.identity || meta.path || meta.url);
  const row=project.sources[key] ||= {key,id:uid(),type:meta.type,path:meta.path,url:meta.url,
    name:meta.name || meta.path || meta.url,kind:meta.kind,category:category(meta.path || meta.name || ""),
    created:Date.now(),pages:{},generation:1};
  if(meta.stamp && row.stamp && meta.stamp!==row.stamp) markChanged(row,meta.stamp);
  else if (meta.stamp) row.stamp=meta.stamp;
  if(meta.kind)row.kind=meta.kind;
  return row;
}
function markChanged(row,stamp="unknown") {
  if(row.stale && row.stamp===stamp)return;
  if(!row.stale) {
    const old=evidenceOf(row);
    row.previous={at:Date.now(),full:old.full,total:old.pages,stages:old.stages};
  }
  row.stale=true;
  row.generation++;
  row.changed=Date.now();
  row.stamp=stamp;
}
function beginRevision(row) {
  if(!row.stale)return;
  row.pages={};
  for(const k of ["revision","count","opened","excerpt","analyzed","incorporated","reviewed","failed","stale","layout",
      "sampled","played","captions","chapterStarts","speech","speechCues","duration","partial","warning","sections","next","webText"]) delete row[k];
}

// Count only consecutive deliveries from one checked reader cursor. Do not
// merge different tabs, restarts, indirect hits, or gaps after compaction.
// Text offsets are UTF-16 positions after normalization, not byte counts.
function returnedPassage(previous, result) {
  const {start,end} = result.sourceRange || {};
  if (!Number.isSafeInteger(start) || start<0 || !natural(end) || end<=start ||
      typeof result.text!=="string" || end-start!==result.text.length || result.error) return;
  const linked=previous && previous.end===start && previous.more;
  const limited=!!(result.scanLimit || result.inaccessibleFrame || linked && previous.limited);
  return {start:linked?previous.start:start,end,more:!!result.more,limited};
}

function webTextOf(row) {
  if(row.type!=="web" || row.stale || !row.webText)return;
  const {start,end,more,limited}=row.webText;
  if(Number.isSafeInteger(start) && start>=0 && natural(end) && end>start &&
      typeof more==="boolean" && typeof limited==="boolean")return {start,end,more,limited};
}

function imageStatus(row,r) {
  if (r.imageRejected) row.warning="image_unavailable";
  else if (r.image && ["image_unavailable","no_text"].includes(row.warning)) delete row.warning;
}

function recordRead(row,r,options={}) {
  row.at=Date.now();
  if(r.error) {
    row.failed=options.reason || "read_failed";
    return;
  }
  if(options.discovered)return;
  if(options.opened) {row.opened=true;return;}
  const body=typeof r.text==="string" ? r.text : typeof r.content==="string" ? r.content : "";
  const format=clean(r.layout,100);
  if ((r.revision && row.revision && r.revision!==row.revision) ||
      (natural(r.pages) && row.count && row.count!==r.pages) || (format && row.layout && format!==row.layout))
    markChanged(row,row.stamp);
  if(row.stale && (r.matched===false || !body && !r.image && !r.evidence))return;
  beginRevision(row);
  imageStatus(row,r);
  if(r.revision && /^[\w-]{1,240}$/.test(r.revision))row.revision=r.revision;
  if(format)row.layout=format;
  if(natural(r.pages))row.count=r.pages;
  row.opened=true;
  delete row.failed;
  if(r.matched===false || r.queryMiss && !body)return;
  if(options.excerpt || r.heading || options.heading || row.type==="web") {
    if(body.trim() || r.image)row.excerpt=true;
    if(body && (r.heading || options.heading)) {
      const label=clean(r.heading || options.heading,180);
      if(label && !(row.sections ||= []).includes(label))row.sections.push(label);
    }
    if(r.inaccessibleFrame || r.partialText || r.more || r.truncated || r.redacted)row.partial=true;
    return;
  }
  const n=natural(r.page) ? r.page : 1;
  if(!row.count && options.text)row.count=1;
  const page=row.pages[n] ||= {ranges:[]};
  if(r.image)page.image=true;
  if(r.redacted)page.redacted=true;
  if(!body) {if(!r.image && !r.imageRejected && r.warning)row.warning="no_text";return;}
  const from=Number.isSafeInteger(r.offset) && r.offset>=0?r.offset:0, to=from+body.length;
  if(body.trim())page.nonblank=true;
  if(r.partial && !r.next)page.uncertain=true;
  page.ranges=includeRange(page.ranges,from,to);
  const next=r.next;
  if(r.truncated || next && (!next.page || next.page===n)) {
    row.next={page:n,offset:next?.offset ?? to};
  } else {
    const end=natural(r.length) ? r.length : to;
    if (page.end && page.end!==end || to>end)page.uncertain=true;
    page.end=end;
    if(next?.page)row.next={page:next.page,offset:next.offset || 0};
    else delete row.next;
  }
}

function recordMedia(row,r) {
  row.at=Date.now();
  if (r.error) { row.failed="media_failed";return; }
  beginRevision(row);
  imageStatus(row,r);
  if (nonnegative(r.duration) && r.duration>0)row.duration=r.duration;
  row.opened=true;
  delete row.failed;
  if (r.evidence==="playback") {
    row.played ||= [];
    if (r.decodedFrames>0 || r.decodedFrames==null && r.elapsedMs>0)row.played=includeRange(row.played,r.start,r.end);
  }
  if (r.evidence==="speech" && Array.isArray(r.cues) && r.cues.length) {
    const cues=r.cues.filter(c=>typeof c?.text==="string" && c.text.trim() && c.text.trim()!=="[private]");
    // An old transcript may have a segment window but no word timestamps.
    // Keep the processing window separate from citable utterances.
    row.speechCues ||= [];
    if (cues.length && cues.every(c=>c.start==null && c.end==null))
      row.speech=includeRange(row.speech || [],r.start,r.end);
    for (const c of cues) {
      if (!nonnegative(c.start) || !nonnegative(c.end)) continue;
      const a=Math.max(c.start,r.start), b=Math.min(c.end,r.end);
      row.speech=includeRange(row.speech || [],a,b);
      row.speechCues=includeRange(row.speechCues,a,b);
    }
  }
  if (r.evidence==="captions" && Array.isArray(r.cues)) {
    // HTML chapter cues commonly span the entire lecture. Their labels are
    // navigation metadata. Do not turn them into evidence for any timestamp.
    const usable=r.cues.filter(c=>nonnegative(c?.start) && nonnegative(c.end) && c.end>c.start &&
      (c.text==null || typeof c.text==="string" && c.text.trim() && c.text.trim()!=="[private]"));
    if (r.kind==="chapters")
      row.chapterStarts=[...new Set([...(row.chapterStarts||[]),...usable.map(c=>c.start)])].sort((a,b)=>a-b);
    else for(const cue of usable)row.captions=includeRange(row.captions || [],cue.start,cue.end);
  }
  if (r.image && Array.isArray(r.frames))row.sampled=[...new Set([...(row.sampled||[]),...r.frames.map(f=>f.time).filter(nonnegative)])].sort((a,b)=>a-b);
}

// An observation can be valid while the model is unable to consume its pixels.
function missingPages(row) {
  if(row.stale || !natural(row.count))return null;
  const missing=[];
  let at=1;
  for (const [start,end] of evidenceOf(row).full) {
    if(at<start)missing.push([at,start-1]);
    at=end+1;
  }
  if(at<=row.count)missing.push([at,row.count]);
  return missing;
}

function totals(rows,defined=false) {
  let filesRead=0,pagesRead=0,knownPages=0,unknown=0,failed=0,updated=0;
  const groups={};
  for(const row of rows) {
    const e=evidenceOf(row);
    if(e.complete)filesRead++;
    if(row.failed)failed++;
    if(row.stale)updated++;
    const by=groups[row.category] ||= {observed:0,complete:0};
    by.observed++;
    if(e.complete)by.complete++;
    if(!e.pages || row.stale)unknown++;
    else { knownPages+=e.pages;pagesRead+=e.pagesRead; }
  }
  return {filesRead,observed:rows.length,files:defined?rows.length:null,pagesRead,knownPages,
    pages:defined && !unknown ? knownPages:null,unknownPageCounts:unknown,failed,updated,groups};
}

module.exports = { returnedPassage, webTextOf, includeRange, compactPages, evidenceOf, sourceFor, markChanged, recordRead, recordMedia, missingPages, totals };
