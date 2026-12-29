"use strict";

const { parseYaml, renderMath, loadMathJax } = require("obsidian");
const { documentLimit } = require("../../core/document.js");
const { noteRange, vaultLink } = require("../../core/vault-links.js");
const { canKeep, keyFor } = require("../../core/study/state.js");
const { finishReview, scanMarkdown } = require("../../core/study/quality.js");
const { assertAllowed, assertTarget } = require("../../core/review/vault.js");
const { stampOf } = require("./catalog.js");
const { projectAllows, noteSnapshot } = require("./notes.js");
const { target, inspect } = require("../../infrastructure/storage/vault-files.js");
const { digest } = require("../../infrastructure/storage/vault-journal.js");
const { openMarkdown } = require("../../infrastructure/editor.js");
const { pdfSource } = require("../../infrastructure/documents/read.js");
const { evaluateLayout } = require("../../infrastructure/note-review.js");

const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

async function checkMath(r,allowed,explicit) {
  if(!r.math.length)return;
  // An unattached render is enough for a syntax test. Do not execute extension
  // loading, new commands or rich HTML/link/image macros from an untrusted note.
  const unsafe=/\\(?:def|require|new|renew|let|global|expand|embed|include|html|url|href|class|style|css|unicode|verb|bbox|label|ref|color|catcode|csname|Declare|tag|set|physics|texhtml|unicode)/i;
  const candidates=r.math.filter(v=>!unsafe.test(v.body) && !/[<>]\w+[ >]|(?:[a-z]+:)?\/\//i.test(v.body));
  const limit=explicit?128:16;
  if(candidates.length<r.math.length || candidates.length>limit)r.pending.add("render");
  if(!candidates.length)return;
  try{await loadMathJax();}catch(_){r.pending.add("render");return;}
  let i=0;
  for(const {line,body,display} of candidates.slice(0,limit)){
    if(++i%4===0)await tick();
    assertAllowed(allowed);
    try {
      const el=renderMath(body,display);
      const bad="mjx-merror,merror,[data-mjx-error],[data-mml-node=merror],.MathJax_Error,.math-error";
      if(!el?.querySelector){r.pending.add("render");continue;}
      if(el.matches(bad) || el.querySelector(bad) || /\\[a-zA-Z]{3,}/.test(el.textContent || ""))r.warn("render",line);
      else if(!el.matches("mjx-container,math") && !el.querySelector("mjx-container,math")){r.pending.add("render");continue;}
      r.counts.rendered++;
    }catch(_){r.warn("render",line);}
  }
}

async function checkLinks(r,path,env,s,visible,explicit,signal) {
  if(!r.links.length)return;
  const {app,allowed}=env,{vault,metadataCache}=app;
  const names=new Map(),counts=new Map();
  const short=new Set(r.links.filter(l=>l.name && !l.name.includes("/")).map(l=>l.name.toLowerCase().replace(/\.md$/i,"")));
  let visited=0;
  if(short.size)for(const f of vault.getFiles()) {
    if(++visited%2000===0){await tick();assertAllowed(allowed);}
    const name=f.name.toLowerCase().replace(/\.md$/i,"");
    if(short.has(name) && visible(f.path))names.set(name,(names.get(name)||0)+1);
  }
  let i=0,bytes=0;
  for(const link of r.links){
    if(++i%100===0)await tick();
    assertAllowed(allowed);
    const {line,name,embed,fragment}=link;
    if((names.get(name.toLowerCase().replace(/\.md$/i,""))||0)>1)r.warn("ambiguous",line);
    if(name && !name.startsWith(".") && !visible(name) && name.includes("/") &&
        (!s.project.folder || name.startsWith(s.project.folder+"/"))){r.pending.add("links");continue;}
    const file=vaultLink(app,name,path);
    if(!file || file.children){r.warn(embed?"missing_embed":"missing_link",line);continue;}
    if(!visible(file.path)){r.pending.add("links");continue;}
    if(!fragment)continue;
    if(/\.md$/i.test(file.path)) {
      if(file.path===path) {
        if(!(fragment.startsWith("^")?r.blocks.has(fragment.slice(1)):r.headings.has(fragment)))r.warn("anchor",line);
      }else {
        const info=metadataCache.getFileCache(file);
        if(!info)r.pending.add("links");
        else if(!noteRange(info,fragment))r.warn("anchor",line);
      }
      continue;
    }
    if(!/\.pdf$/i.test(file.path)){r.pending.add("links");continue;}
    const m=/^page=(\d+)(?:&.*)?$/i.exec(fragment);
    if(!m || !Number.isSafeInteger(+m[1]) || +m[1]<1){r.warn("pdf_page",line);continue;}
    const stamp=stampOf(file);
    const row=s.project.sources[keyFor("vault",file.path)];
    let count=counts.get(file) || (row && row.stamp===stamp && !row.stale && row.count);
    if(explicit && !count && !counts.has(file) && file.stat.size>0 && bytes+file.stat.size<=documentLimit && counts.size<12) {
      let pdf;
      try {
        const current=()=>allowed() && visible(file.path) && stamp===stampOf(file) && vault.getAbstractFileByPath(file.path)===file;
        const checked=await target({...env,allowed:current},file.path);
        assertTarget(checked.file===file && checked.stat.size===file.stat.size);
        bytes+=file.stat.size;
        const data=await vault.readBinary(file);
        assertAllowed(current);
        pdf=await pdfSource(new Uint8Array(data),current,signal);
        assertAllowed(current);
        count=pdf.count;
      }catch(_){count=0;}
      finally{pdf?.close();}
      counts.set(file,count);
    }
    if(!count)r.pending.add("pdf");
    else if(+m[1]>count)r.warn("pdf_page",line);
  }
}

async function review(env,s,path,text,options) {
  const {explicit,prior,signal,visible,layout}=options;
  assertAllowed(env.allowed);
  const r=scanMarkdown(text,{yaml:parseYaml,prior});
  await checkLinks(r,path,env,s,visible,explicit,signal);
  await checkMath(r,env.allowed,explicit);
  assertAllowed(env.allowed);
  if(explicit && layout)r.layout=layout(r);
  return finishReview(r);
}
function summary(path,r) {
  return {path,auto:r.auto,count:r.count,first:r.issues.slice(0,6),pending:r.pending};
}
async function reviewNote(view,s,omit,path,env,signal,screen) {
  const {snapshot,valid}=await noteSnapshot(view,s,omit,env,path);
  const file=snapshot.file,stamp=stampOf(file);
  const visible=p=>projectAllows(view,s,omit,p);
  const allowed=()=>valid() && stamp===stampOf(file);
  const check=await review({...env,allowed},s,path,snapshot.before,{explicit:true,signal,visible,
    layout:r=>screen?.() && view.plugin.settings.windowActions===true?evaluateLayout(view,file,r):undefined});
  const latest=await inspect({...env,allowed},path,false);
  assertAllowed(allowed);
  assertTarget(latest.before===snapshot.before && latest.file===file);
  const target=s.project.outputs[keyFor("output",path)] ||= {path,created:Date.now()};
  delete target.changed;
  target.stamp=stamp;
  const signature=digest(snapshot.before);
  const previous=target.review?.digest===signature?target.review:null;
  target.review={...check,digest:signature,manual:previous?.manual,visual:previous?.visual};
  s.j.save();
  return check;
}

function bindQuality(view,run) {
  if(!run.study || run.study.omitted)return;
  const {scope:s,ignored}=run.study,signal=run.abortController?.signal;
  run.checkWritten=async(path,text,record,before)=>{
    const visible=p=>projectAllows(view,s,ignored,p);
    const allowed=()=>!signal?.aborted && !run.userAborted && run.runToken!==-1 && run.context.useObsidianVault &&
      !run.browser?.refused && s.j.data.check && visible(path);
    if(!allowed() || !canKeep(s.j.data,text))return;
    const env={app:view.app,root:run.context.workspacePath,allowed};
    const info=await review(env,s,path,text,{prior:before,visible,signal});
    assertAllowed(allowed);
    if(record.changed || stampOf(env.app.vault.getAbstractFileByPath(path))!==record.stamp)return {path,auto:"stale"};
    record.review={...info,digest:digest(text)};
    return summary(path,info);
  };
  run.quality=async(arg,env)=>{
    const check=await reviewNote(view,s,ignored,arg.path,env,signal,()=>run.browser?.windowTool && !run.browser.refused &&
      !run.browser.tabs?.background() && run.browser.current());
    const offset=arg.offset || 0;
    return {path:arg.path,...check,issues:check.issues.slice(offset,offset+48),
      ...(offset+48<check.issues.length?{next:{offset:offset+48}}:{}),
      basis:"Automatic checks of recognized Markdown. Pending checks remain unverified. Layout, if present, covers only the current reading viewport."};
  };
}

function currentReview(view,record) {
  const file=view.app.vault.getAbstractFileByPath(record.path);
  if(!file || !record.review?.digest || record.changed || stampOf(file)!==record.stamp)return false;
  const editor=openMarkdown(view.app,file)?.editor;
  return !editor || digest(editor.getValue())===record.review.digest;
}

async function setReviewMark(view,s,record,key,env) {
  assertTarget(key==="visual" || key==="manual");
  const info=record.review;
  const {snapshot,valid}=await noteSnapshot(view,s,[],env,record.path);
  assertAllowed(valid);
  assertTarget(info && info===record.review && digest(snapshot.before)===info.digest && currentReview(view,record));
  if(info[key])delete info[key];
  else info[key]=Date.now();
  s.j.save(true);
}

module.exports = { bindQuality, reviewNote, currentReview, setReviewMark };
