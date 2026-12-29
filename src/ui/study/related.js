"use strict";

const { tr } = require("../../i18n/index.js");
const { discover } = require("../../application/study/discover.js");
const { omissions } = require("../../application/turn-options.js");
const { pinInput } = require("../../core/study/context.js");
const { validStudyAction } = require("../../core/study/tools.js");
const { plainVaultPath } = require("../../core/vault-operations.js");
const { canKeep } = require("../../core/study/state.js");
const { reveal } = require("./locate.js");
const { heading, line, hint, button, field } = require("./widgets.js");

function related(ui,{query="",start=false}={}) {
  const {s,view,body,signal,current,save}=ui;
  heading(body,tr("Related materials","关联资料"));
  hint(body,tr("Local search only. Choose a folder to include notes you haven’t opened.","仅在本机检索。选定目录可同时查找尚未打开的笔记。"));
  const term=field(body,tr("Topic or term","知识点或关键词"),canKeep(s.j.data,query)?query.slice(0,160):"");
  term.maxLength=160;
  const dir=field(body,tr("Folder in vault · optional","库内文件夹 · 可选"),s.project.folder || s.chat.inventory || "");
  const search=button(body,tr("Search locally","在本机查找"),"search",()=>run(),"is-primary");
  const result=body.createDiv();
  const labels={
    name:tr("File name","文件名"),alias:tr("Alias","别名"),heading:tr("Heading","标题"),body:tr("Note text","笔记正文"),
    tag:tr("Tags","标签"),shared_tag:tr("Shared tag","共同标签"),alias_neighbor:tr("Related alias","相关别名"),
    link:tr("Internal links","双链"),pin:tr("Pinned","已固定"),recent:tr("Recent","最近"),
    read:tr("Read this turn","本轮已读"),claim:tr("Claims","知识点")
  };
  let version=0,study;
  const reset=()=>{version++;study=null;result.empty();search.disabled=false;};
  function show(r) {
    result.empty();
    if(r.error)return hint(result,tr("Check the scope and search again.","请检查检索范围后重试。"),true);
    hint(result,tr("Checked {0}/{1} · {2} matches","已查 {0}/{1} · 命中 {2} 项",r.scanned,r.candidates,r.count));
    if(r.metadataOnly || r.skipped)hint(result,tr("{0} metadata only · {1} skipped","仅查索引 {0} 项 · 跳过 {1} 项",r.metadataOnly,r.skipped));
    for(const item of r.results) {
      const detail=item.reasons.map(k=>labels[k]).filter(Boolean);
      if(item.line)detail.push(tr("Line {0}","第 {0} 行",item.line));
      const row=line(result,item.path,detail.join(" · "),item.neighbor?"git-fork":"file-text");
      button(row,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path:item.path},item),"",true);
      if(!s.project.pins.includes(item.path))button(row,tr("Pin to project","固定到项目"),"pin",b=>{
        if(!current() || signal.aborted)return;
        if(pinInput(s,item.path,view.app.vault.configDir)){save();b.remove();}
      },"",true);
    }
    if(r.next)button(result,r.scanComplete?tr("Next page","下一页"):tr("Continue search","继续检索"),
      "chevron-right",()=>run(r.next),"is-wide");
    for(const pending of r.taskNotes || [])line(result,pending.text,tr("Current chat","当前会话"),"messages-square");
  }
  async function run(next) {
    const v=++version,allowed=()=>v===version && !signal.aborted && current();
    if(!allowed())return;
    const directory=dir.value.trim().replaceAll("\\","/").replace(/\/+$/,"");
    const args={action:"related",query:term.value.trim(),...(directory?{path:directory}:{}),...next};
    if(!validStudyAction(args) || directory && !plainVaultPath(directory,view.app.vault.configDir)) {
      term.focus();return show({error:true});
    }
    if(!next)study={scope:s,ignored:[...omissions(s.conv)]};
    search.disabled=true;
    try{
      if(!study || study.ignored.includes("*"))return show({error:true});
      const answer=await discover(view,{study},args,{root:s.root,app:view.app,allowed});
      if(allowed()){show(answer);ui.reposition();}
    }catch(_){if(allowed())show({error:true});}
    finally{if(allowed())search.disabled=false;}
  }
  for(const input of [term,dir]) {
    input.addEventListener("input",reset);
    input.addEventListener("keydown",e=>{
      if(e.isTrusted && e.key==="Enter" && !e.isComposing && !e.repeat && !search.disabled){
        e.preventDefault();e.stopPropagation();void run();
      }
    });
  }
  if(start && term.value)void run();
  else term.focus({preventScroll:true});
}

module.exports = { related };
