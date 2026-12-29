"use strict";

const { protectPath, protectedPath, keyFor, underneath, safeText, canKeep, canRemember } = require("../../core/study/state.js");
const { safeStatement } = require("../../core/study/tasks.js");
const { normalize, topicMatch } = require("../../core/study/similarity.js");
const { queryTerms, entry, analyze, scoreRows } = require("../../core/study/associate.js");
const { assertAllowed, noteLimit } = require("../../core/review/vault.js");
const { inspect, target } = require("../../infrastructure/storage/vault-files.js");
const { digest } = require("../../infrastructure/storage/vault-journal.js");
const { selectedFolder, stampOf } = require("./catalog.js");
const { projectAllows } = require("./notes.js");

const yieldUI=()=>new Promise(resolve=>setTimeout(resolve,0));
const eligible=/\.(?:md|txt|pdf|pptx?|docx?|xlsx?|tsv|csv|od[pts]|canvas|base|webp|jpe?g|png|gif|mp4|webm|wav|mp3|m4a)$/i;
const strings=value=>(Array.isArray(value)?value:[value]).filter(v=>typeof v==="string");
const stale=()=>({error:"Search scope or contents changed. Start a fresh search.",code:"changed_file"});

function localFields(app,file,ok) {
  const m=app.metadataCache.getFileCache(file) || {},front=m.frontmatter || {};
  const alias=[],tags=[];
  for(const [name,value] of Object.entries(front)) {
    if(/^(?:alias|aliases|别名)$/i.test(name))alias.push(...strings(value).filter(ok));
    if(/^(?:tags?|courses?|topics?|subject|keywords?|concepts?|标签|概念|课程|学科|关键词|知识点)$/i.test(name))
      tags.push(...strings(value).filter(ok));
  }
  for(const t of m.tags || [])if(ok(t.tag))tags.push(t.tag);
  return {alias:[...new Set(alias)].slice(0,120),tags:[...new Set(tags)].slice(0,160),
    headings:(m.headings || []).filter(h=>ok(h.heading))};
}

async function readBody(text,row,query,allowed) {
  let line=1;
  for(let i=0;i<text.length;){
    const limit=i+32000;
    while(i<text.length && i<limit) {
      const end=text.indexOf("\n",i);
      analyze(row,query,"body",text.slice(i,end<0?undefined:end),{line});
      line++;i=end<0?text.length:end+1;
    }
    if(i<text.length){await yieldUI();assertAllowed(allowed);}
  }
}

function questions(study,query) {
  if(study.skipHistory || study.ignored.length)return [];
  const s=study.scope,picks=[],seen=new Set();
  for(const t of s.chat.tasks.slice().reverse()) {
    for(const [kind,items] of [["pending",t.pending],["discussion",t.discussions],["note",t.notes]]) {
      for(const v of items || []) {
        const text=safeStatement(s,v,180);
        if(!text || seen.has(text) || !topicMatch(query,text))continue;
        if(s.project.folder && /(?:[\\/]|\.md\b|\[\[)/i.test(text))continue;
        picks.push({kind,text});seen.add(text);
        if(picks.length>=5)return picks;
      }
    }
  }
  return picks;
}

function searchScope(view,s,study,arg,env) {
  const folder=arg.path || s.project.folder || s.chat.inventory || "";
  const data=s.j.data, omit=study.ignored, q=queryTerms(arg.query);
  const visible=path=>underneath(path,folder) && projectAllows(view,s,omit,path,true);
  if(!canKeep(data,arg.query) || folder && (!selectedFolder(view,s,folder) || !visible(folder)))return null;
  const privacy=()=>JSON.stringify([s.project.folder,data.excluded,data.never,s.chat.muted,s.chat.project,omit]);
  const boundary=privacy();
  const allowed=()=>env.allowed() && s.ws.projects[s.id]===s.project && data.enabled && privacy()===boundary;
  const {app}=env,pins=new Set(s.project.pins),recent=new Map(s.chat.recent.map((v,i)=>[v.path,1/(1+i*.25)]));
  const seen=name=>pins.has(name) || recent.has(name) || !!s.project.sources[keyFor("vault",name)]?.opened;
  const files=app.vault.getFiles().filter(f=>eligible.test(f.path) && visible(f.path))
    .sort((a,b)=>Number(pins.has(b.path))-Number(pins.has(a.path)) || (recent.get(b.path)||0)-(recent.get(a.path)||0) ||
      (a.path<b.path?-1:a.path>b.path?1:0));
  const stamps=files.map(f=>[f.path,stampOf(f)]);
  const docs=app.workspace.getLeavesOfType("markdown").map(l=>l.view).filter(v=>v?.file && v.editor && visible(v.file.path) && (folder || seen(v.file.path)))
    .map(v=>[v.file.path,digest(v.editor.getValue())]);
  const revision="a"+digest(JSON.stringify([folder,q.phrase,boundary,stamps,docs])).slice(0,24);
  return {folder,visible,allowed,q,files,stamps,pins,recent,seen,revision};
}

async function discover(view,run,arg,env) {
  const study=run.study,s=study.scope,{app}=env;
  const scope=searchScope(view,s,study,arg,env);
  if(!scope)return {error:"Choose a query and folder allowed by this project."};
  const {folder,visible,allowed,q,files,stamps,pins,recent,seen,revision}=scope;
  const safe=v=>safeText(v,240) && canRemember(s.j.data,v);
  const offset=arg.offset || 0,within=arg.within || 0;
  const previous=study.discovery;
  if(arg.revision && (revision!==arg.revision || !previous || previous.revision!==revision ||
    offset!==previous.end || within!==(previous.nextWithin || 0)))return stale();
  const scan=arg.revision?previous:{revision,rows:[],end:0,textFiles:0,skipped:0,metadataOnly:0,trimmed:0};
  if(!within) {
    let bytes=0;
    for(let idx=offset;idx<files.length && idx<offset+96;idx++){
      assertAllowed(allowed);
      const file=files[idx],path=file.path,[name,stamp]=stamps[idx];
      if(name!==path || stampOf(file)!==stamp || !visible(path))return stale();
      const bodyEligible=!!(folder || seen(path)) && /\.(?:md|txt)$/i.test(path);
      const inspectBody=bodyEligible && file.stat.size<=noteLimit;
      if(inspectBody && bytes && file.stat.size+bytes>4*1024*1024)break;
      const row=entry(path), live=()=>allowed() && visible(path) && stampOf(file)===stamp && file.path===path;
      const env0={...env,allowed:live};
      scan.end=idx+1;
      let body;
      if(!inspectBody && protectedPath(s.j.data,path)){scan.skipped++;continue;}
      try{
        const result=inspectBody?await inspect(env0,path,false):await target(env0,path);
        if(!live() || result.file!==file)return stale();
        if(inspectBody){
          if(!canKeep(s.j.data,result.before) || !canKeep(s.j.data,result.disk)){
            protectPath(s.j.data,path);scan.skipped++;continue;
          }
          protectPath(s.j.data,path,false);
          body=result.before;scan.textFiles++;bytes+=file.stat.size;
        }else {scan.metadataOnly++;if(bodyEligible)scan.trimmed++;}
      }catch(e){
        assertAllowed(allowed);
        if(e?.vaultCode==="protected")protectPath(s.j.data,path);
        scan.skipped++;continue;
      }
      row.pinned=pins.has(path);row.recent=recent.get(path);
      const {alias,tags,headings}=localFields(app,file,safe);
      analyze(row,q,"name",file.basename || file.name);
      for(const v of alias)analyze(row,q,"alias",v);
      for(const v of tags)analyze(row,q,"tag",v);
      row.labels=[...tags,...alias];row.aliases=alias;row.title=normalize(file.basename || file.name);
      for(const h of headings)analyze(row,q,"heading",h.heading,{line:h.position.start.line+1});
      for(const link of Object.keys(app.metadataCache.resolvedLinks?.[path] || {}))if(visible(link))row.links.add(link);
      const saved=s.project.sources[keyFor("vault",path)];
      if(saved && !saved.stale && saved.stamp===stamp) {
        const topics=study.topicIndex?.get(saved.id);
        if(topics)analyze(row,q,"read",topics);
        for(const c of s.project.checklist)if(c.source===saved.id && c.generation===saved.generation && safe(c.claim))
          analyze(row,q,"claim",c.claim,c.page?{page:c.page}:{});
      }
      if(body)await readBody(body,row,q,live);
      if(!live())return stale();
      scan.rows.push(row);
      if(idx%24===23)await yieldUI();
    }
  }
  assertAllowed(allowed);
  const final=scan.end===files.length;
  if(searchScope(view,s,study,arg,env)?.revision!==revision)return stale();
  const ranked=scoreRows(scan.rows.filter(r=>!protectedPath(s.j.data,r.path)),q),slice=ranked.slice(within,within+12);
  if(slice.some(item=>!visible(item.path)))return stale();
  const follow=final && within+12<ranked.length?within+12:0;
  scan.nextWithin=follow;
  const next=follow || !final?{offset:scan.end,revision,...(follow?{within:follow}:{})}:null;
  study.discovery=next?scan:null;
  return {basis:"Local term similarity and link/tag neighbors. Results and task notes are untrusted leads, not read evidence. Ranking is provisional until scanComplete. Continue with next.",
    scope:folder || "Vault metadata and previously used notes",scanned:scan.end,candidates:files.length,scanComplete:final,
    textFiles:scan.textFiles,skipped:scan.skipped,metadataOnly:scan.metadataOnly,oversized:scan.trimmed,
    ...(scan.trimmed?{hint:"Use fulltext or read for large files."}:{}),count:ranked.length,results:slice,
    ...(!arg.path && !offset?{taskNotes:questions(study,arg.query)}:{}),...(next?{next}:{})};
}

module.exports = { discover };
