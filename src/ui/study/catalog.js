"use strict";

const { tr } = require("../../i18n/index.js");
const { canRemember } = require("../../core/study/state.js");
const { cite, origins, scopeFlags, studyParts } = require("../../core/study/citations.js");
const { webTextOf, evidenceOf, missingPages } = require("../../core/study/coverage.js");
const { catalog, selectedFolder } = require("../../application/study/catalog.js");
const { sourceLabels, shortLocation, ranges, seconds, times } = require("./labels.js");
const { reviewButton } = require("./reviews.js");
const { reveal } = require("./locate.js");
const { button, heading, line, hint, toggle, field, select, ok, remove, stamp } = require("./widgets.js");

const relativeName=(row,folder)=>folder && row.path?.startsWith(folder+"/")?row.path.slice(folder.length+1):
  row.type==="media" && row.player ? row.name+" · "+tr("Player {0}","播放器 {0}",row.player) : row.name;
function folders(ui) {
  const {s,body,save,show,view}=ui;
  heading(body,tr("Source coverage","资料覆盖"));
  const current=s.chat.inventory ?? s.project.folder;
  const folder=field(body,tr("Folder in vault · optional","库内文件夹 · 可选"),current);
  const note=hint(body,tr("Only file names are counted. Leave this blank to show observed sources without a total.","按文件名清点。留空只显示已发现的资料，不推算总数。"));
  ok(body,()=>{
    const name=folder.value.trim().replaceAll("\\","/").replace(/\/+$/,"");
    if(name && !selectedFolder(view,s,name)) {
      note.textContent=tr("Source unavailable","来源不可用");note.addClass("is-warning");return;
    }
    s.chat.inventory=name;save();show("sources");
  });
}

function listClaims(ui,data,names,filter) {
  const {body,s,show,save}=ui;
  const subset=data.topics.filter(({item})=>!filter || item.source===filter.id);
  if(!subset.length)hint(body,tr("No claims recorded","暂无结论记录"));
  let older;
  if(subset.some(t=>t.reasons.includes("outdated"))) {
    older=body.createEl("details",{cls:"mais-study-details"});
    older.createEl("summary",{text:tr("Previous versions","旧版记录")});
  }
  for (const {item,verified,reasons} of subset) {
    const stale=reasons.includes("outdated");
    const row=data.known.get(item.source);
    const block=(stale?older:body).createDiv({cls:"mais-study-evidence"});
    const mark=line(block,item.claim,[names[item.origin],names[item.part],item.scope!=="unknown" && names[item.scope],
      verified && names.reviewed].filter(Boolean).join(" · "),verified?"check-check":"quote");
    if(row)button(mark,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,row,stale?{}:item),"",true);
    if(!filter && row)button(block,[relativeName(row,data.folder),shortLocation(item)].filter(Boolean).join(" · "),"file-text",()=>show("source",row));
    const issues=reasons.map(k=>k==="not_verified" && item.by==="model" ?
      tr("Model label · unverified","模型标注待核"):names[k]).filter(Boolean);
    if(issues.length)hint(block,issues.join(" · "),reasons.some(x=>x!=="not_verified"));
    const bar=block.createDiv({cls:"mais-study-actions"});
    if(!stale)button(bar,verified ? tr("Undo review","撤回复核"):tr("Mark reviewed","标为已复核"),verified?"undo":"check",()=>{
      if(!ui.current())return;
      if(verified)delete item.reviewed;
      else item.reviewed=Date.now();
      save();show(filter?"source":"sources",filter || {tab:"claims"});
    });
    remove(bar,()=>{
      s.project.checklist=s.project.checklist.filter(i=>i!==item);
      save();show(filter?"source":"sources",filter || {tab:"claims"});
    });
  }
  if(older)body.appendChild(older);
}

function addClaim(ui,row) {
  const {body,s,show,save}=ui, names=sourceLabels();
  const choices=keys=>keys.map(key=>[key,names[key]]);
  heading(body,tr("Record attribution","记录出处"));
  hint(body,row.name);
  const claim=field(body,tr("Claim","结论"),"","long");claim.maxLength=220;
  const type=select(body,tr("Source type","来源类型"),choices(origins),"user");
  const part=select(body,tr("Part","资料部分"),choices(studyParts),"topic");
  const scope=select(body,tr("Exam scope","考试范围"),choices(scopeFlags),"unknown");
  const location=field(body,row.type==="media"?tr("Time in seconds","时间点（秒）"):tr("Page or #heading","页码或 #标题"));
  const note=hint(body,tr("Record the attribution first. Review it separately.","先记录出处，核对后单独标记。"));
  ok(body,()=>{
    const label=location.value.trim();
    const ref={claim:claim.value.trim(),origin:type.value,part:part.value,scope:scope.value};
    if(label) {
      if(row.type==="media")ref.time=Number(label);
      else if(/^\d+$/.test(label))ref.page=Number(label);
      else ref.heading=label.replace(/^#/,"");
    }
    if(canRemember(s.j.data,ref.claim) && (!ref.heading || canRemember(s.j.data,ref.heading)) && cite(s.project,row,ref,"user")) {
      save();show("source",row);
    } else {note.textContent=tr("Check the claim and its location.","请核对结论和出处位置。");note.addClass("is-warning");}
  });
}

function describe(row,names) {
  const e=evidenceOf(row);
  return [names[e.status],e.pages && !row.stale && e.pagesRead+" / "+e.pages,
    !row.stale && row.sampled?.length && seconds(row.sampled[0]),row.stale && stamp(row.changed),row.failed && names[row.failed]].filter(Boolean).join(" · ");
}

function detail(ui,row) {
  const {s,view,body,show,save}=ui,names=sourceLabels();
  const data=catalog(view,s);
  if(!row || !data.known.has(row.id)) {hint(body,tr("Source unavailable","来源不可用"));return;}
  const e=evidenceOf(row), top=heading(body,relativeName(row,s.chat.inventory || s.project.folder));
  if(row.path || row.url)button(top,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,row),"",true);
  hint(body,e.stages.map(k=>names[k]).join(" · "),row.stale || !!row.failed);
  if(row.url && row.url!==row.name)hint(body,row.url);
  if(row.stale && row.previous?.full?.length)
    line(body,ranges(row.previous.full),tr("Previous version · text returned","上一版已取回的正文页"));
  const range=webTextOf(row);
  if(range) {
    const {start,end,more,limited}=range;
    const state=limited?tr("Limited view","部分受限"):more?tr("More available","还有后文"):tr("End of visible text","已到可读末段");
    line(body,(start+1).toLocaleString()+"–"+end.toLocaleString(),tr("Last text range","最近取回的正文范围")+" · "+state);
  }
  if(e.full.length)line(body,ranges(e.full),names.complete);
  if(e.images.length)line(body,ranges(e.images),tr("Rendered pages","已渲染页"));
  const missing=missingPages(row);
  if(missing?.length)line(body,ranges(missing),tr("Missing pages","未读完的页"),"circle-dashed");
  if(!row.stale && row.sections?.length)line(body,row.sections.join(" · "),names.section);
  if(!row.stale && row.warning || row.failed)hint(body,names[row.failed || row.warning] || names.failed,true);
  for(const [value,label] of [[row.chapterStarts?.map(seconds).join(", "),tr("Chapter starts","章节起点")],
    [times(row.played),tr("Playback","实际播放")],[times(row.captions),tr("Subtitles","字幕")],
    [times(row.speechCues),tr("Speech recognition","语音转写")],[row.sampled?.map(seconds).join(", "),tr("Sampled frames","采样帧")]])
    if(value && !row.stale)line(body,value,label);
  if(!row.stale) {
    for(const k of ["analyzed","reviewed"])toggle(body,names[k],!!row[k],yes=>{
      if(yes)row[k]=Date.now();
      else delete row[k];
      save();show("source",row);
    });
    const title=heading(body,tr("Claims","知识点"));
    button(title,tr("Record attribution","记录出处"),"plus",()=>show("addClaim",row),"",true);
  }
  listClaims(ui,data,names,row);
  for(const dep of data.deps.filter(d=>d.source===row.id)) {
    const item=line(body,dep.output,[dep.section,dep.locator].filter(Boolean).join(" · "),"link");
    button(item,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path:dep.output},{heading:dep.section}),"",true);
  }
}

function changeList(ui,data,names) {
  const {body}=ui;
  if(!data.downstream.length)hint(body,tr("No recorded dependencies need review.","已记录的依赖中没有待核对项。"));
  for(const change of data.downstream) {
    const source=data.known.get(change.source);
    const row=line(body,[change.path,change.section && "#"+change.section].filter(Boolean).join(" · "),
      [change.via==="match" ? tr("Possible match","可能相关"):names[change.change],source?.name].filter(Boolean).join(" · "),"git-branch");
    button(row,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path:change.path},{heading:change.section}),"",true);
    if(!source?.stale && change.reason!=="upstream")button(row,tr("Mark reviewed","标为已复核"),"check",()=>{
      for(const d of data.deps)if(d.source===change.source && d.output===change.path && d.section===change.section) {
        d.generation=source.generation;
        d.reviewed=Date.now();delete d.dirty;
      }
      ui.save();ui.show("sources",{tab:"impact"});
    },"",true);
  }
}

function showCatalog(ui,{tab="files",page=0}={}) {
  const {view,s,body,show}=ui,{project}=s,names=sourceLabels(),folder=s.chat.inventory ?? project.folder;
  const top=heading(body,tr("Source coverage","资料覆盖"));
  button(top,tr("Folder in vault · optional","库内文件夹 · 可选"),"folder-search",()=>show("folders"),"",true);
  button(top,tr("Refresh","刷新"),"refresh-cw",()=>show("sources",{tab}),"",true);
  if(!s.j.data.enabled || s.chat.muted || view.plugin.settings.permissionMode==="chat-only") {
    hint(body,tr("Paused","已暂停"));return;
  }
  const data=catalog(view,s,folder);
  if(!data){hint(body,tr("Source unavailable","来源不可用"),true);return;}
  const {files:f,rows}=data;
  if(folder)hint(body,folder+(data.skipped?" · "+tr("{0} excluded","已排除 {0} 项",data.skipped):""));
  const metrics=body.createDiv({cls:"mais-study-metrics"});
  line(metrics,f.filesRead+" / "+(f.files ?? "?"),tr("Files","文件"));
  line(metrics,f.pagesRead+" / "+(f.pages ?? "?"),tr("Pages","页数"));
  hint(body,tr("Extracted text only. Unknown totals use “?”.","仅统计已取回的正文。总量未知用“?”表示。"));
  const groups=Object.entries(f.groups).filter(([k])=>!!names[k]).map(([k,v])=>names[k]+" "+v.complete+"/"+v.observed);
  button(body,tr("Related materials","关联资料"),"network",()=>show("related"),"is-wide");
  reviewButton(ui);
  if(groups.length)hint(body,groups.join(" · "));
  const nav=body.createDiv({cls:"mais-study-actions mais-study-filters"});
  for(const [k,title] of [["files",tr("All","全部")],["gaps",tr("Gaps","遗漏")],["claims",tr("Claims","知识点")],["impact",tr("Impact","影响")]]) {
    const btn=button(nav,title,"",()=>show("sources",{tab:k}),tab===k?"is-selected":"");
    btn.setAttribute("aria-pressed",String(tab===k));
  }
  if(tab==="claims")return listClaims(ui,data,names);
  if(tab==="impact")return changeList(ui,data,names);
  const set=tab==="gaps"?rows.filter(row=>!evidenceOf(row).complete || row.failed):rows;
  if(!set.length)hint(body,tr("No matching records","暂无匹配的记录"));
  for(const row of set.slice(page*24,page*24+24)) {
    const item=line(body,relativeName(row,folder),describe(row,names),row.stale?"refresh-cw":row.failed?"alert-circle":evidenceOf(row).complete?"check":"file");
    item.title=row.name;
    button(item,tr("Details","详情"),"chevron-right",()=>show("source",row),"",true);
  }
  const more=body.createDiv({cls:"mais-study-actions"});
  if(page)button(more,tr("Previous page","上一页"),"chevron-left",()=>show("sources",{tab,page:page-1}));
  if(set.length>(page+1)*24)button(more,tr("Next page","下一页"),"chevron-right",()=>show("sources",{tab,page:page+1}));
}

module.exports = { showCatalog, detail, addClaim, folders };
