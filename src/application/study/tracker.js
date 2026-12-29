"use strict";

const { whenDelivered } = require("../../core/study/delivery.js");
const { watchResults } = require("../../core/tool-progress.js");
const { originOf } = require("../../core/study/trace.js");
const { protectPath, clean, safeText, canKeep, canRemember, keyFor } = require("../../core/study/state.js");
const { rememberVisit } = require("../../core/study/context.js");
const { returnedPassage, sourceFor, recordRead, recordMedia, markChanged } = require("../../core/study/coverage.js");
const { noteSections } = require("../../core/study/clips.js");
const { saveOutput, observedAnchors } = require("../../core/study/citations.js");
const { publicLocation, mediaLocation } = require("../../core/viewer.js");
const { rememberTopics } = require("./impact.js");
const { fileSource, stampOf, permitted } = require("./catalog.js");

const readActions=new Set(["read","read_range","read_file","read_many"]);
function reason(result) {
  if (!result.error)return "";
  if(/protected|sensitive|private/i.test(result.code+" "+result.error))return "protected";
  if(/denied|not approved|permission/i.test(result.error))return "denied";
  if(/missing|not found|no longer|changed|unavailable/i.test(result.error))return "unavailable";
  if(/out of range|outside|invalid/i.test(result.error))return "invalid";
  return "read_failed";
}

function installTracker(view,run,files,activeNote) {
  const study=run?.study;
  if(!study || study.omitted)return;
  const {scope:s,ignored}=study,{j,project}=s, {app}=view;
  study.observed=new Map();
  function observed(row,r,options={},media=false) {
    let fresh=study.observed.get(row.id);
    if (!fresh || fresh.generation!==row.generation) {
      fresh={type:row.type,generation:row.generation,pages:{}};
      study.observed.set(row.id,fresh);
    }
    if(media)recordMedia(fresh,r);
    else {
      recordRead(fresh,r,options);
      if(!options.excerpt && !r.heading && /\.md$/i.test(row.path || "")) {
        const file=app.vault.getAbstractFileByPath(row.path);
        const meta=file && app.metadataCache?.getFileCache?.(file);
        for(const name of observedAnchors(meta,r.text || r.content,r.offset)) {
          if(safe(name))(fresh.anchors ||= new Set()).add(name);
        }
      }
    }
  }
  study.written=new Map();
  const enabled=()=>!run.userAborted && run.runToken!==-1 && !run.abortController?.signal.aborted &&
    !s.chat.muted && j.data.enabled && s.ws.chats[s.chatId]===s.chat && view.plugin.settings.permissionMode!=="chat-only";
  const usable=path=>!!path && !ignored.includes(path) && run.context.useObsidianVault && permitted(view,s,path);
  const safe=value=>safeText(value,260) && canRemember(j.data,value);
  function local(path,r,action,options={}) {
    if(!usable(path))return;
    if(r.code==="protected" || r.redacted || [r.text,r.content].some(t=>typeof t==="string" && !canKeep(j.data,t))) {
      protectPath(j.data,path);return;
    }
    const row=fileSource(view,s,path,!!r.error && reason(r)!=="protected");
    if(!row)return;
    const heading=safe(r.heading)?r.heading:"";
    const opts={...options,reason:reason(r),heading,text:!r.pages && !r.image};
    if(r.heading && !heading)opts.excerpt=true;
    recordRead(row,{...r,heading},opts);
    if(!r.error && !options.discovered) {
      const used=(r.text || r.content || r.image) && !options.opened;
      if(used) {
        observed(row,{...r,heading},opts);
        if(!opts.excerpt && readActions.has(action))rememberTopics(study,row,r);
      }
      rememberVisit(s,{path,kind:used ? "read":"opened"},app.vault.configDir);
    }
  }

  const passages=new WeakMap();
  function captureWeb(result,meta=originOf(result)) {
    if(!result || ignored.includes("web") || run.browser?.localOnly && !run.browser?.fragment)return;
    if(Array.isArray(result.pages)) {for(const page of result.pages) captureWeb(page);return;}
    const address=publicLocation(meta?.url || result.url);
    if(!address || !canRemember(j.data,address) || /(?:^|\/)~(?:\/|$)/.test(address))return;
    if(result.players?.length) {
      for(const player of result.players)captureWeb({...player,url:address,evidence:"metadata"},originOf(player));
      return;
    }
    const media=!!result.videoId && !!result.evidence;
    const type=media ? "media" : meta?.remote?"remote":"web";
    const base=media ? mediaLocation(address) : address.replace(/#(?:t=|page=|\d).*$/,"");
    const title=safe(result.title)?clean(result.title,150):"";
    // Same-title players and replacements in a single page must not pool
    // samples, captions or checkpoint evidence. Never use this to authorize.
    const identity=media ? keyFor(base,meta?.mediaKey || result.videoId) : base;
    const row=sourceFor(project,{type,identity,url:base,name:title || base,kind:media?"video":result.kind});
    if(media) {
      if(Number.isSafeInteger(meta?.slot))row.player=meta.slot;
      recordMedia(row,result);
    }
    else {
      recordRead(row,result,{reason:reason(result)});
      if (type==="web" && result.text) {
        const range=meta?.passage && returnedPassage(passages.get(meta.passage),result);
        if (range) {
          passages.set(meta.passage,range);
          row.webText=range;
        } else delete row.webText;
      }
    }
    if(!result.error && (result.text || result.image || result.cues?.length || result.evidence==="playback"))observed(row,result,{},media);
  }

  const selected=new Map(),excerpts=new Set();
  for(const file of files || []) {
    if(file.kind!=="file" || !file.id || !safe(file.name))continue;
    selected.set(file.id,file.name);
    if(run.attachmentPreviews?.has(file.id))excerpts.add(file.id);
  }
  function attachment(id,r) {
    const name=selected.get(id);
    if(!name)return;
    const row=sourceFor(project,{type:"attachment",identity:id,name,kind:r.kind});
    recordRead(row,r,{reason:reason(r)});
    if(!r.error && (r.text || r.image))observed(row,r);
  }

  function observe(name,args={},r) {
    if (!enabled() || !r) return;
    if (r.error) return received(name,args,r);
    // A note may change before the provider acknowledges this tool batch.
    // Keep a version stamp, never credit an old reply to the new revision.
    const paths=new Map();
    if (["obsidian_vault","read_file","read_range","search_files","list_files"].includes(name)) {
      const items=[r.files,r.entries,r.matches,r.results].find(Array.isArray) || [];
      for (const item of [r,...items]) {
        const path=typeof item==="string"?item:item?.path;
        if (typeof path!=="string" || !usable(path)) continue;
        if (item.code==="protected" || item.redacted || [item.text,item.content].some(t=>typeof t==="string" && !canKeep(j.data,t))) {
          protectPath(j.data,path);
          j.save();
        }
        const file=app.vault.getAbstractFileByPath(path);
        paths.set(path,{file,stamp:stampOf(file)});
      }
    }
    whenDelivered(run,r,value=>received(name,args,value,paths));
  }

  function received(name,args,r,paths) {
    if(!enabled() || !r)return;
    // Each file in the same response has its own revision. A changed file
    // cannot invalidate a different, unchanged part of the same request.
    function confirmed(path,...rest) {
      const before=paths?.get(path);
      if(before && (before.file!==app.vault.getAbstractFileByPath(path) || before.stamp!==stampOf(before.file))) {
        run.observationIncomplete=true;
        return;
      }
      local(path,...rest);
    }
    const action=args?.action || name;
    if(name==="obsidian_browser")captureWeb(r);
    else if(name==="read_attachment")attachment(args?.ref,r);
    else if(name==="obsidian_vault" || ["list_files","read_file","read_range","search_files"].includes(name)) {
      if (action==="read_many") {
        for (const file of Array.isArray(r.files) ? r.files : [])confirmed(file.path,file,action);
      } else if(readActions.has(action)) {
        confirmed(r.path || (r.error && args?.path),r,action,{excerpt:!!args?.heading});
      } else if(action==="open" && r.status==="opened")confirmed(r.path,r,action,{opened:true});
      else if(["selection","cursor","state"].includes(action) && r.path)confirmed(r.path,r,action,{excerpt:true});
      else if(["tabs","search","list","attachments","list_files","search_files","fulltext","related"].includes(action)) {
        for(const item of [r.entries,r.files,r.results,r.matches].find(Array.isArray) || []) {
          if(item.type==="folder")continue;
          const path=typeof item==="string"?item:item.path;
          confirmed(path,item.snippet?{text:item.snippet}:{},action,{discovered:!item.snippet,excerpt:!!item.snippet});
        }
      } else if(["outline","links"].includes(action) && !r.error)confirmed(r.path || args.path,r,action,{opened:true});
    }
    j.save();
  }
  run.observeWrite=async items=>{
    const reports=[];
    if(!enabled())return;
    for (const item of items) {
      const path=item.to || item.path;
      if(!usable(path))continue;
      rememberVisit(s,{path,kind:"write"},app.vault.configDir);
      const row=project.sources[keyFor("vault",path)];
      const stamp=stampOf(app.vault.getAbstractFileByPath(path)) || "missing";
      if(row && !item.to && row.stamp!==stamp)markChanged(row,stamp);
      if(item.to || typeof item.after!=="string" || !/\.md$/i.test(path))continue;
      const resolve=(t,p)=>{
        const direct=app.vault.getAbstractFileByPath(t);
        const destination=direct && !direct.children ? direct:app.metadataCache?.getFirstLinkpathDest?.(t,p);
        return usable(destination?.path)?destination.path:"";
      };
      const target=saveOutput(project,j.data,path,item.after,resolve,p=>fileSource(view,s,p),stamp);
      delete target.changed;
      const headings=new Set(),duplicates=new Set();
      for(const {title} of noteSections(item.after).sections)if(safe(title)) {
        if(headings.has(title))duplicates.add(title);
        headings.add(title);
      }
      for(const title of duplicates)headings.delete(title);
      study.written.set(path,{headings,stamp});
      delete target.review;
      if(j.data.check && run.checkWritten) {
        try {
          const result=await run.checkWritten(path,item.after,target,item.before);
          if(result)reports.push(result);
          else if(enabled() && usable(path))reports.push({path,auto:"incomplete"});
        }catch(_){if(enabled() && usable(path))reports.push({path,auto:"incomplete"});}
      }
    }
    j.save();
    if(enabled())return reports.filter(r=>usable(r.path));
  };
  run.onStudyDispatched=()=>{
    if(!enabled())return;
    const active=activeNote && run.activeNotePath;
    const stamp=active && stampOf(app.vault.getAbstractFileByPath(active));
    const foreground=run.foregroundResult;
    delete run.foregroundResult;
    whenDelivered(run,null,()=>{
      if(!enabled())return;
      if(active && stamp && stamp===stampOf(app.vault.getAbstractFileByPath(active)))local(active,{text:"excerpt"},"note",{excerpt:true});
      if(foreground)captureWeb(foreground.result);
      for(const [id,name] of selected) {
        const row=sourceFor(project,{type:"attachment",identity:id,name});
        row.opened=true;
        if(excerpts.has(id))row.excerpt=true;
      }
      j.save();
    });
  };
  run.observeResult=observe;
  watchResults(run.browser || run,(name,args,r)=>run.observeResult?.(name,args,r));
}

module.exports = { installTracker, reason };
