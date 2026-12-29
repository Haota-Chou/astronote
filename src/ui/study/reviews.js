"use strict";

const { tr } = require("../../i18n/index.js");
const { keyFor } = require("../../core/study/state.js");
const { reviewNote, currentReview, setReviewMark } = require("../../application/study/review.js");
const { projectAllows } = require("../../application/study/notes.js");
const { mainLeaf } = require("../../infrastructure/web-viewer.js");
const { reveal } = require("./locate.js");
const { heading, line, hint, button, stamp } = require("./widgets.js");

function labels() {
  const words={};
  function add(keys,title){for(const k of keys.split(" "))words[k]=title;}
  add("heading_jump",tr("Skipped heading level","标题跳级"));
  add("duplicate",tr("Repeated heading","重复标题"));
  add("empty",tr("Empty section","空白章节"));
  add("table_alias",tr("Escape the pipe in a table link alias","表格内双链别名的竖线需要转义"));
  add("table_width",tr("Table column count differs","表格列数不一致"));
  add("list",tr("Check list indentation","核对列表缩进"));
  add("fence",tr("Unclosed code block","代码块未闭合"));
  add("yaml",tr("YAML frontmatter","YAML 属性"));
  add("missing_embed",tr("Missing embedded file","嵌入文件缺失"));
  add("missing_link path",tr("Link target not found","找不到链接目标"));
  add("ambiguous",tr("Several files share this name","存在同名文件"));
  add("anchor",tr("Check heading or block link","核对标题或块引用"));
  add("pdf_page",tr("PDF page out of range","PDF 页码超出范围"));
  add("pdf",tr("PDF page count","PDF 总页数"));
  add("braces render math_delimiter",tr("Check formula rendering","核对公式渲染"));
  add("arithmetic nonfinite",tr("Check numeric equality","核对数值等式"));
  add("dimension conversion",tr("Check unit conversion","核对单位换算"));
  add("symbol",tr("Symbol defined differently","同一符号的定义不同"));
  add("meaning reasoning",tr("Symbols and derivation","符号与推导过程"));
  add("solution",tr("No solution identified","未识别到例题解答"));
  add("weekday date",tr("Date and weekday","日期与星期"));
  add("duration totals time clock_change",tr("Check times and totals","核对时段与总时长"));
  add("overlap",tr("Overlapping time slots","时段重叠"));
  add("after_exam deadline",tr("Past deadline","已过截止时间"));
  add("prerequisite missing_dependency duplicate_id",tr("Check prerequisites","核对前置任务"));
  add("completed_moved",tr("Completed task changed","已完成任务有变动"));
  add("exam_moved",tr("Exam time changed","考试时间有变动"));
  add("constraints",tr("Other schedule constraints","其他日程约束"));
  add("sidenote_overlap",tr("Overlapping margin notes","边注重叠"));
  add("wide_table",tr("Table wider than view","表格超出可视宽度"));
  add("wide_formula",tr("Formula wider than view","公式超出可视宽度"));
  add("small_image",tr("Image may be too small","图片可能过小"));
  add("appearance images",tr("Layout and themes","排版与主题"));
  add("external",tr("External links","外部链接"));
  add("links",tr("Unresolved references","未核实的引用"));
  add("large comments",tr("Skipped sections","未检查的部分"));
  return words;
}
const allowed=(ui,path)=>projectAllows(ui.view,ui.s,[],path);
const source=ui=>mainLeaf(ui.view)?.view?.file;
function candidates(ui) {
  return Object.values(ui.s.project.outputs).filter(o=>/\.md$/i.test(o.path) && allowed(ui,o.path))
    .sort((a,b)=>(b.review?.at || b.at || 0)-(a.review?.at || a.at || 0));
}
function status(ui,record) {
  if(!record.review)return tr("Unverified","未验证");
  if(!currentReview(ui.view,record))return tr("Source changed","原始资料已更新");
  const r=record.review;
  return r.count?tr("{0} findings","发现 {0} 处问题",r.count):
    r.auto==="passed"?tr("Automatic checks passed","自动检查通过"):tr("Check incomplete","检查未完成");
}
function reviewButton(ui) {
  const records=candidates(ui);
  const alerts=records.filter(o=>o.review?.count && !o.changed).length;
  const title=tr("Note checks","文档验收");
  button(ui.body,alerts?title+" · "+tr("{0} to review","待复核 {0} 篇",alerts):title,
    alerts?"list-checks":"clipboard-check",()=>ui.show("reviews"),"is-wide");
}
function reviewAccess(ui) {
  const {view,s,signal}=ui;
  return {app:view.app,root:s.root,allowed:()=>!signal.aborted && ui.current()};
}

async function check(ui,path) {
  const env=reviewAccess(ui);
  if(!env.allowed() || !allowed(ui,path))return;
  await reviewNote(ui.view,ui.s,[],path,env,ui.signal,()=>true);
  if(env.allowed())ui.show("report",{path});
}

function reviewList(ui,{page=0}={}) {
  const {body,show}=ui;
  heading(body,tr("Note checks","文档验收"));
  const path=source(ui)?.path;
  if(path && /\.md$/i.test(path) && allowed(ui,path))
    button(body,tr("Check current note","检查当前笔记"),"scan-text",()=>check(ui,path),"is-wide");
  const list=candidates(ui);
  if(!list.length)hint(body,tr("No matching records","暂无匹配的记录"));
  for(const record of list.slice(page*20,page*20+20)){
    const row=line(body,record.path,status(ui,record),record.review?.count?"file-search":"file-text");
    button(row,tr("Details","详情"),"chevron-right",()=>show("report",{path:record.path}),"",true);
  }
  if(page)button(body,tr("Previous page","上一页"),"chevron-left",()=>show("reviews",{page:page-1}));
  if(list.length>page*20+20)button(body,tr("Next page","下一页"),"chevron-right",()=>show("reviews",{page:page+1}));
}
function showReport(ui,{path,page=0}={}) {
  const {s,view,body,show}=ui;
  const record=s.project.outputs[keyFor("output",path)];
  if(!record || !allowed(ui,path))return hint(body,tr("Source unavailable","来源不可用"),true);
  const top=heading(body,tr("Note checks","文档验收"));
  button(top,tr("Check note","检查笔记"),"refresh-cw",()=>check(ui,path),"",true);
  const row=line(body,path,status(ui,record),"file-text");
  button(row,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path}),"",true);
  const r=record.review;
  if(!r || !currentReview(view,record))return;
  const names=labels(),word=k=>names[k] || tr("Schedule","日程");
  const loc=issue=>issue.line?tr("Line {0}","第 {0} 行",issue.line)+(issue.with?" ↔ "+issue.with:""):tr("Visible area","当前可见区域");
  if(r.layout)hint(body,tr("Visible area","当前可见区域")+" · "+(r.layout.theme==="dark"?tr("Dark","深色"):tr("Light","浅色"))+
    " · "+Math.round(r.layout.width)+" × "+Math.round(r.layout.height));
  const pending=r.pending.filter(x=>!r.visual || !["appearance","images"].includes(x));
  if(pending.length)hint(body,tr("Unverified","未验证")+" · "+[...new Set(pending.map(word))].join(" / "));
  for(const issue of r.issues.slice(page*16,page*16+16)) {
    const item=line(body,word(issue.code),loc(issue),"circle-alert");
    if(issue.line)button(item,tr("Open source","打开来源"),"arrow-up-right",()=>{
      if(currentReview(view,record))return reveal(ui,{path},{line:issue.line});
      show("report",{path});
    },"",true);
  }
  if(page)button(body,tr("Previous page","上一页"),"chevron-left",()=>show("report",{path,page:page-1}));
  if(r.issues.length>page*16+16)button(body,tr("Next page","下一页"),"chevron-right",()=>show("report",{path,page:page+1}));
  if(r.omitted)hint(body,tr("{0} more findings","还有 {0} 处问题",r.omitted),true);
  hint(body,stamp(r.at));
  const mark=async key=>{
    const env=reviewAccess(ui);
    await setReviewMark(ui.view,s,record,key,env);
    if(env.allowed())show("report",{path,page});
  };
  for(const [key,label] of [["manual",tr("Manual review","人工复核")],["visual",tr("Visual review","视觉复核")]]){
    const b=button(body,label+" · "+(r[key]?tr("Reviewed","已复核"):tr("Mark reviewed","标为已复核")),
      r[key]?"check-circle":"circle",()=>mark(key),"is-wide");
    b.setAttribute("aria-pressed",String(!!r[key]));
  }
}

module.exports = { reviewButton, reviewList, showReport };
