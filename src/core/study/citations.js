"use strict";

const { uid, canRemember, safeText, clean, keyFor } = require("./state.js");
const { tableHeader } = require("./plan-table.js");
const { wikiTarget } = require("../vault-links.js");
const { evidenceOf } = require("./coverage.js");

const origins=["teacher","course","official","user","summary","extension","inference","calculation"];
const scopeFlags=["required","priority","possible","optional","excluded","unmentioned","absent_in_exams","unlikely","unknown"];
const studyParts=["topic","chapter","problem","example","derivation","lab","abstract","methods","experiment","data","full_text","schedule"];
const impactTypes=["section","calculation","plan","reference"];

function cite(project,row,ref,by="model") {
  if (!row || row.stale || !ref || !safeText(ref.claim,220) || !origins.includes(ref.origin) ||
      !scopeFlags.includes(ref.scope || "unknown") || !studyParts.includes(ref.part || "topic") ||
      ref.page!==undefined && (!Number.isSafeInteger(ref.page) || ref.page<1 || !row.pages[ref.page]) ||
      ref.time!==undefined && (!Number.isFinite(ref.time) || ref.time<0 || row.type!=="media" || row.duration && ref.time>row.duration) ||
      ref.heading!==undefined && !safeText(ref.heading,180)) return null;
  const claim=clean(ref.claim,220);
  const short={claim,origin:ref.origin,scope:ref.scope || "unknown",part:ref.part || "topic",
    ...(ref.page?{page:ref.page}:{}),...(ref.time!==undefined?{time:ref.time}:{}),...(ref.heading?{heading:clean(ref.heading,180)}:{})};
  const existing=project.checklist.find(v=>v.source===row.id && v.generation===row.generation &&
    Object.entries(short).every(([k,value])=>v[k]===value) && ["page","time","heading"].every(k=>v[k]===short[k]));
  if(existing)return existing;
  const item={...short,id:uid(),source:row.id,generation:row.generation,by,created:Date.now()};
  project.checklist.push(item);
  return item;
}

// Metadata alone does not establish that these lines reached the model.
// Match against the actual returned UTF-16 window as well. The temporary set
// lives only in this turn. Only a cited title is copied to the journal.
function observedAnchors(meta,body,offset=0) {
  const found=new Set(),visited=new Set(),duplicates=new Set();
  if(!meta || !body || typeof body!=="string" || !Number.isSafeInteger(offset) || offset<0)return found;
  const delivered=position=>{
    const from=position?.start?.offset,end=position?.end?.offset;
    if(!Number.isSafeInteger(from) || !Number.isSafeInteger(end) ||
        from<offset || end<=from || end>offset+body.length)return "";
    return body.slice(from-offset,end-offset);
  };
  for(const {heading,position} of meta.headings || []) {
    if(visited.has(heading))duplicates.add(heading);
    visited.add(heading);
    if(!safeText(heading,180))continue;
    const text=delivered(position).trim();
    if(text && text.replace(/^#{1,6}\s+/,"").replace(/\s+#+$/,"").trim()===heading)found.add(heading);
  }
  for(const name of duplicates)found.delete(name);
  for(const [id,block] of Object.entries(meta.blocks || {})) {
    if(!/^[\w-]{1,179}$/.test(id))continue;
    const text=delivered(block.position).trimEnd();
    if(text.endsWith("^"+id))found.add("^"+id);
  }
  return found;
}

function locationObserved(row,ref) {
  if(row.stale || ref.generation!==row.generation)return false;
  if(ref.page) {
    const page=row.pages[ref.page];
    return !!(page?.ranges?.length || page?.image);
  }
  if(ref.time!==undefined)return row.sampled?.some(t=>Math.abs(t-ref.time)<.11) ||
    [row.played,row.speechCues,row.captions].some(list=>list?.some(([a,b])=>a<=ref.time && b>ref.time)) || false;
  if(ref.heading)return !!(row.sections?.includes(ref.heading) || row.anchors?.has(ref.heading));
  return ["partial","complete"].includes(evidenceOf(row).read);
}

function coverageGaps(project,rows) {
  const scope=new Map(rows.map(r=>[r.id,r]));
  const topics=project.checklist.filter(t=>!t.source || scope.has(t.source));
  const current=t=>!t.source || !scope.get(t.source)?.stale && scope.get(t.source)?.generation===t.generation;
  const byClaim=new Map();
  for(const topic of topics) {
    if(!current(topic))continue;
    const facts=byClaim.get(topic.claim) || new Set();
    if(topic.reviewed)facts.add(topic.part);
    facts.add(topic.scope);
    byClaim.set(topic.claim,facts);
  }
  return topics.map(item=>{
    // Keep the old attribution available for review, without applying its
    // exam scope or derivation to the evidence in a different revision.
    if(!current(item))return {item,verified:false,reasons:["outdated"]};
    const r=scope.get(item.source),verified=!!item.reviewed;
    const reasons=[],facts=byClaim.get(item.claim);
    if(r && !locationObserved(r,item))reasons.push("evidence_missing");
    if(!verified)reasons.push("not_verified");
    if(item.part==="problem" && item.scope!=="excluded") {
      for(const k of ["example","derivation"])if(!facts.has(k))reasons.push("missing_"+k);
    }
    if(item.scope==="excluded" && (item.origin!=="teacher" || !verified))reasons.push("exclusion_unconfirmed");
    if(item.scope==="excluded" && (facts.has("required") || facts.has("priority")) ||
      ["priority","required"].includes(item.scope) && facts.has("excluded"))reasons.push("conflict");
    return {item,verified,reasons};
  });
}

function relationship(project,source,output,section,kind="reference",via="link",locator="") {
  if(!source || source.path===output || !impactTypes.includes(kind))return;
  if(via==="link")project.dependencies=project.dependencies.filter(d=>d.source!==source.id || d.output!==output || d.section!==section || d.via!=="match");
  const item={source:source.id,output,section,kind,via,locator,generation:source.generation,at:Date.now()};
  const i=project.dependencies.findIndex(d=>d.source===source.id && d.output===output && d.section===section && d.via===via && d.locator===locator);
  // Re-observing an unchanged link cannot turn stale advice back into verified content.
  if(i<0)project.dependencies.push(item);
  return i<0 ? item:project.dependencies[i];
}

function kindOf(title) {
  return /计算|公式|推导|例题|calculation|formula|example/i.test(title)?"calculation":
    /计划|日程|排期|课表|schedule|plan/i.test(title)?"plan":"section";
}

// Parse section boundaries in generated Markdown only. Keep source paths,
// anchors and headings locally. Code examples and YAML are not citations.
function noteReferences(text,sourcePath,resolve) {
  const lines=text.replace(/\r\n?/g,"\n").split("\n"), out=[];
  let table=false,fence="",yaml=lines[0]?.trim()==="---",section="";
  for (let i=0;i<lines.length;i++) {
    const raw=lines[i];
    if(yaml) {if(i && /^(?:---|\.\.\.)\s*$/.test(raw))yaml=false;continue;}
    const f=/^ {0,3}(\x60{3,}|~{3,})/.exec(raw)?.[1];
    if(fence) { if (f?.[0]===fence[0] && f.length>=fence.length)fence="";continue; }
    if(f) {fence=f;table=false;continue;}
    const line=raw.replace(/\x60[^\x60]*\x60/g,"");
    const h=/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if(h)section=clean(h,180);
    table=line.includes("|") && (table || tableHeader(lines[i+1]));
    for(const match of line.matchAll(/(?<!\\)\[\[([^\[\]\n]+)\]\]|(?<!\\)\[[^\]\n]*\]\(<?([^()<>\s#]+)(#[^<>\s)]*)?>?\)/g)) {
      let target=match[2],locator=match[3] || "";
      if(match[1]) {
        target=wikiTarget(match[1],table);
        if(!target || target.includes("\\"))continue;
        const hash=target.indexOf("#");
        if(hash>=0){locator=target.slice(hash);target=target.slice(0,hash).trim();}
      } else {try{target=decodeURIComponent(target);}catch(_){continue;}}
      if(!target || /^(?:[a-z]+:|\/)/i.test(target))continue;
      const path=resolve(target,sourcePath);
      if(path && path!==sourcePath)out.push({path,section,locator:clean(locator,180),kind:kindOf(section || sourcePath)});
    }
  }
  return out;
}

function saveOutput(project,state,path,text,resolve,lookup,stamp) {
  const key=keyFor("output",path);
  const target=project.outputs[key] ||= {path,created:Date.now()};
  target.at=Date.now();target.stamp=stamp;
  if(typeof text!=="string")return target;
  const references=noteReferences(text,path,resolve).filter(r=>canRemember(state,r.section) && canRemember(state,r.locator));
  project.dependencies=project.dependencies.filter(d=>d.output!==path || d.via!=="link" ||
    references.some(r=>r.section===d.section && r.locator===d.locator && lookup(r.path)?.id===d.source));
  for(const entry of references) {
    const source=lookup(entry.path);
    if(!source)continue;
    const link=relationship(project,source,path,entry.section,entry.kind,"link",entry.locator);
    if(link && !source.stale && link.generation===source.generation)source.incorporated=target.at;
  }
  return target;
}

// Changes propagate only along actual references. An inferred match from a new
// outline is listed separately by the caller and never edits downstream notes.
function impacts(project,visible) {
  const byId=new Map(visible.map(s=>[s.id,s])), byPath=new Map(visible.filter(s=>s.path).map(s=>[s.path,s]));
  const result=[],queue=[],seen=new Set();
  const report=(link,reason)=>{
    const key=keyFor(link.source,link.output,link.section);
    if(seen.has(key))return;
    seen.add(key);
    result.push({path:link.output,section:link.section,change:link.kind,source:link.source,reason,via:link.via});
    const dep=byPath.get(link.output);
    if(dep)queue.push(dep.id);
  };
  const edges=new Map();
  for(const d of project.dependencies) {
    const source=byId.get(d.source);
    if(!source)continue;
    if(!edges.has(d.source))edges.set(d.source,[]);
    edges.get(d.source).push(d);
    if(d.dirty || source.stale || source.generation!==d.generation)report(d,d.dirty || "updated");
  }
  const visited=new Set();
  while(queue.length) {
    const id=queue.pop();
    if(visited.has(id))continue;
    visited.add(id);
    for(const link of edges.get(id)||[])report(link,"upstream");
  }
  return result;
}

module.exports = { observedAnchors, origins, scopeFlags, studyParts, cite, locationObserved, coverageGaps, relationship, kindOf, noteReferences, saveOutput, impacts };
