"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { documentKind, documentLimit } = require("../../core/document.js");
const { entryUrl } = require("../../core/web-entry.js");
const { permitted } = require("../../application/study/catalog.js");
const { target } = require("../../infrastructure/storage/vault-files.js");
const { readDocument } = require("../../infrastructure/documents/read.js");
const { openReplyDocument } = require("../chat/open-document.js");
const { button, heading, hint } = require("./widgets.js");

function unavailable() {new Notice(tr("Source unavailable","来源不可用"));}
const internal=path=>/\.(?:md|pdf|canvas|png|jpe?g|gif|webp|bmp|avif)$/i.test(path);
async function reveal(ui,row,ref={}) {
  const {view,s}=ui, {workspace}=view.app;
  if (!ui.current())return;
  if(row.url) {
    let address=entryUrl(row.url,false,true);
    if(!address || !view.app.internalPlugins?.plugins?.webviewer?.enabled)return unavailable();
    const location=new URL(address);
    if(Number.isFinite(ref.time)) {
      if(/(^|\.)bilibili\.com$/i.test(location.hostname))location.searchParams.set("t",String(Math.floor(ref.time)));
      else location.hash="t="+ref.time;
    } else if(ref.page && /\.pdf$/i.test(location.pathname))location.hash="page="+ref.page;
    if(!entryUrl(location.href,false,true))return unavailable();
    view.closePopover();
    const leaf=workspace.getLeaf("tab");
    await leaf.setViewState({type:"webviewer",active:true,state:{url:location.href}});
    return;
  }
  if(!row.path || !permitted(view,s,row.path))return unavailable();
  if(!internal(row.path)) {
    if(documentKind(row.path))return ui.show("document",{row,ref});
    return unavailable();
  }
  const allowed=()=>ui.current() && permitted(view,s,row.path);
  const {file}=await target({app:view.app,root:s.root,allowed},row.path);
  if(!file || !allowed())return unavailable();
  const subpath=ref.page && /\.pdf$/i.test(file.path) ? "#page="+ref.page :
    ref.heading && /\.md$/i.test(file.path) ? "#"+ref.heading.replace(/^#/,""):"";
  view.closePopover();
  const line=Number.isSafeInteger(ref.line) && ref.line>0 && /\.md$/i.test(file.path)?ref.line-1:undefined;
  await openReplyDocument(view,workspace.getLeaf("tab"),file,line===undefined?{subpath}:{line});
}

function inspectDocument(ui,{row,ref={}}) {
  const {body,s,view,signal}=ui, path=row.path;
  const page=ref.page || 1, offset=ref.offset || 0;
  const nav=heading(body,path.split("/").at(-1));
  nav.title=path;
  const msg=hint(body,tr("Reading document…","正在读取文档…"));
  const current=()=>!signal.aborted && msg.isConnected && ui.current() && permitted(view,s,path);
  const fail=()=>{if(!signal.aborted && msg.isConnected)msg.textContent=tr("Source unavailable","来源不可用");};
  async function load() {
    if(!current())return fail();
    const {file}=await target({app:view.app,root:s.root,allowed:current},path);
    if(!file?.stat?.size || file.stat.size>documentLimit || !current())return fail();
    const modified=file.stat.mtime;
    const active=()=>current() && file.path===path && file.stat.mtime===modified && view.app.vault.getAbstractFileByPath(path)===file;
    const bytes=await view.app.vault.readBinary(file);
    if(!active())return fail();
    const result=await readDocument(documentKind(path),bytes,{page,offset,visual:true},active,signal);
    if(!active() || result.error)return fail();
    const go=(page,offset=0)=>ui.show("document",{row,ref:{page,offset}});
    if(page>1 || offset)button(nav,tr("Previous page","上一页"),"chevron-left",()=>go(offset?page:page-1),"",true);
    if(result.next)button(nav,tr("Next page","下一页"),"chevron-right",()=>go(result.next.page,result.next.offset),"",true);
    msg.textContent=page+" / "+result.pages+(result.sheet?" · "+result.sheet:"")+(result.layout?" · "+result.layout:"");
    if(result.image) {
      const image=body.createEl("img",{cls:"mais-study-image",attr:{alt:path+" · "+page}});
      image.src="data:"+result.image.mimeType+";base64,"+result.image.data;
    }
    if(result.text)body.createDiv({cls:"mais-study-extract",text:result.text});
    ui.reposition();
  }
  void load().catch(fail);
}

module.exports = { reveal, inspectDocument };
