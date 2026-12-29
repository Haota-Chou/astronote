"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { prepareClip, clipTarget, maySave } = require("../../application/study/clips.js");
const { projectAllows } = require("../../application/study/notes.js");
const { noteSections } = require("../../core/study/clips.js");
const { safeNoteTitle } = require("../../core/notes.js");
const { uniqueSources } = require("../../core/sources.js");
const { plainVaultPath } = require("../../core/vault-operations.js");
const { mainLeaf } = require("../../infrastructure/web-viewer.js");
const { internalLink } = require("../chat/document-menu.js");
const { button, field, select, hint, heading, line } = require("./widgets.js");
const { reveal } = require("./locate.js");

const available=(ui,path)=>projectAllows(ui.view,ui.s,[],path);
const doc=ui=>mainLeaf(ui.view)?.view?.file;
const canEdit=ui=>maySave(ui.view,ui.s);
function replyActions(ui,entry) {
  const {show,body,view,s}=ui;
  if(!entry?.message)return;
  if(entry.partial)hint(body,tr("Selected excerpt · {0} characters","仅选中段落 · {0} 字",entry.excerpt.length));
  const action=(title,icon,fn)=>button(body,title,icon,fn,"is-wide");
  if(canEdit(ui)){
    const note=doc(ui);
    if(note && note.extension==="md" && available(ui,note.path)) {
      action(tr("Insert or replace selection","插入或替换选区"),"text-cursor-input",()=>{
        if(!canEdit(ui) || note!==doc(ui) || !available(ui,note.path))return;
        view.closePopover();view.plugin.previewInsertion(entry.excerpt);
      });
      action(tr("Create internal link","创建双链"),"link",()=>show("clip",{entry,link:true,from:note}));
    }
    action(tr("Save to note or template","保存到笔记或模板"),"file-plus",()=>show("clip",{entry}));
    if (ui.tracking) {
      action(tr("Study card","学习卡片"),"layers",()=>show("clip",{entry,kind:"card"}));
      action(tr("Add to review list","加入待复习列表"),"list-checks",()=>show("clip",{entry,kind:"review"}));
    }
  }
  if (!ui.tracking) return;
  const refs=uniqueSources(entry.message.sources || []).filter(r=>!r.external && available(ui,r.path));
  if(s.j.data.enabled && !s.chat.muted)
    action(tr("Related sources","相关来源"),"library",()=>refs.length?show("replySources",{entry,refs}):show("sources",{tab:"claims"}));
}
function replySources(ui,{refs}) {
  heading(ui.body,tr("Related sources","相关来源"));
  for(const item of refs) {
    if(!available(ui,item.path))continue;
    const meta=item.page?tr("Page {0}","第 {0} 页",item.page):item.line?tr("Line {0}","第 {0} 行",item.line):"";
    const row=line(ui.body,item.path,meta,"file-text");
    button(row,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path:item.path},item),"",true);
  }
  button(ui.body,tr("Claims","知识点"),"book-open",()=>ui.show("sources",{tab:"claims"}),"is-wide");
}
function suggestName(ui,entry,type) {
  const {view,s}=ui,{app}=view,first=entry.excerpt.trim().split(/\r?\n/)[0];
  const configured=type==="template"?app.internalPlugins?.plugins?.templates?.instance?.options?.folder:"";
  const fallback=app.fileManager?.getNewFileParent?.(doc(ui)?.path || "")?.path;
  const folder=[configured,fallback,s.project.folder].find(name=>name && name!=="/" && available(ui,name)) || s.project.folder;
  const name=safeNoteTitle(first).slice(0,52).replace(/[\uD800-\uDBFF]$/,"");
  const base=(folder?folder+"/":"")+name;
  let candidate=base+".md";
  for(let i=1;i<=200 && app.vault.getAbstractFileByPath(candidate);i++)candidate=base+" "+i+".md";
  return candidate;
}

function clipForm(ui,{entry,link=false,from,kind="plain"}) {
  const {view,s,body,signal,current}=ui,{app}=view;
  if(!canEdit(ui))return hint(body,tr("Source unavailable","来源不可用"),true);
  const title=link?tr("Create internal link","创建双链"):kind==="card"?tr("Study card","学习卡片"):
    kind==="review"?tr("Add to review list","加入待复习列表"):tr("Save to note or template","保存到笔记或模板");
  heading(body,title);
  const note=doc(ui),initial=note?.extension==="md" && available(ui,note.path)?note.path:"";
  const dest=link?null:select(body,tr("Destination","保存位置"),[
    ["existing",tr("Append to note","追加到笔记")],["new",tr("New note","新建笔记")],
    ["template",tr("Reusable template","可复用模板")]],initial?"existing":"new");
  const path=field(body,tr("File path","文件路径"),initial);
  const hits=body.createDiv({cls:"mais-study-hits"});
  const section=body.createDiv();
  const label=!link && kind!=="plain"?field(body,kind==="card"?tr("Question","问题"):tr("Review task","复习任务")):null;
  const content=link?null:field(body,tr("Note text","笔记正文"),entry.excerpt,"long");
  const status=hint(body,"");
  const existing=()=>link || dest.value==="existing";
  const clean=()=>path.value.trim().replaceAll("\\","/");
  const live=()=>!signal.aborted && current() && canEdit(ui);
  const changeError=()=>{status.textContent=tr("Check the path, contents and permissions. No changes applied.","请核对路径、内容和权限，未应用修改。");status.addClass("is-warning");};
  let sequence=0,parts=[],position,snapshot,last;
  const update=async()=>{
    const ticket=++sequence,chosen=clean();
    last=null;parts=[];position=null;section.empty();hits.empty();
    status.textContent="";status.removeClass("is-warning");
    if(!existing()) {
      if(dest.value==="template")hint(section,tr("Choose your template folder. The Markdown is saved without running macros.","请指定模板目录。只保存 Markdown，不执行宏。"));
      return;
    }
    const file=app.vault.getAbstractFileByPath(chosen);
    if(!file || file.extension!=="md" || !available(ui,chosen) || link && file===from) {
      let count=0;
      for(const f of app.vault.getMarkdownFiles()) {
        if(!f.path.toLowerCase().includes(chosen.toLowerCase()) || !available(ui,f.path) || link && f===from)continue;
        button(hits,f.path,"file-text",()=>{path.value=f.path;return update();},"is-wide");
        if(++count>=6)break;
      }
      return;
    }
    if(link){last=file;return;}
    try {
      const found=await clipTarget(view,s,chosen,live);
      if(!live() || ticket!==sequence || found.file!==file)return;
      last=file;snapshot=found.before;
      parts=noteSections(snapshot).sections;
      if(parts.length)position=select(section,tr("Heading","标题"),[["",tr("End of note","笔记末尾")],
        ...parts.map((p,i)=>[String(i),"#".repeat(p.level)+" "+p.title+" · "+p.line])],"");
    }catch(_){if(live() && ticket===sequence)changeError();}
  };
  path.addEventListener("input",()=>{void update();});
  dest?.addEventListener("change",()=>{
    path.value=existing()?initial:suggestName(ui,entry,dest.value);
    void update();
  });
  if(link || !initial)path.value=link?"":suggestName(ui,entry,"new");
  void update();
  button(body,tr("Review changes","预览修改"),"file-diff",async()=>{
    const name=clean();
    if(!live() || !plainVaultPath(name,app.vault.configDir) || !available(ui,name) ||
      existing() && (!last || last!==app.vault.getAbstractFileByPath(name)))return changeError();
    if(link) {
      if(from!==doc(ui) || !available(ui,from.path))return changeError();
      const text=internalLink(app,last,from.path,"");
      view.closePopover();view.plugin.previewInsertion(text);return;
    }
    const target=position?.value?parts[+position.value]:null,version=sequence;
    if(label && !label.value.trim()){label.focus();return;}
    const options={path:name,content:content.value,format:kind,label:label?.value || "",heading:target,existing:existing(),snapshot};
    try {
      const apply=await prepareClip(view,s,entry,options,live);
      if(!live() || version!==sequence || options.content!==content.value || (label && label.value!==options.label) ||
        (position?.value?parts[+position.value]:null)!==target)return;
      view.closePopover();
      const result=await apply();
      if(result.canceled)return;
      if(result.error)throw Error();
      new Notice(tr("Saved to {0}","已保存到 {0}",name));
    }catch(_){
      if(live())changeError();
      else new Notice(tr("Check the path, contents and permissions. No changes applied.","请核对路径、内容和权限，未应用修改。"));
    }
  },"is-primary");
  if(link)path.focus({preventScroll:true});
  else if(label)label.focus({preventScroll:true});
}

module.exports = { replyActions, clipForm, replySources };
