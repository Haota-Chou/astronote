"use strict";

const { checkEquality } = require("./calculation.js");
const { wikiTarget } = require("../vault-links.js");
const { readTable, cells, tableHeader } = require("./plan-table.js");
const { checkSchedule } = require("./schedule.js");

function newReview() {
  const issues=[],pending=new Set(),math=[],links=[];
  const counts={headings:0,tables:0,links:0,formulas:0,rendered:0,equalities:0,examples:0,rows:0};
  const headings=new Map(),blocks=new Set();
  const review={counts,issues,pending,math,links,headings,blocks,count:0,limited:false};
  review.warn=(code,line,other)=>{
    review.count++;
    if(issues.length<512)issues.push({code,line,...(other?{with:other}:{})});
  };
  return review;
}
function finishReview(r) {
  const {count,issues,pending,counts,layout}=r;
  issues.sort((a,b)=>a.line-b.line);
  return {auto:count?"issues":r.limited?"incomplete":"passed",issues,count,counts,pending:[...pending],
    ...((count>issues.length)?{omitted:count-issues.length}:{}),...(layout?{layout}:{}),at:Date.now()};
}

function formula(r,s,line,display) {
  const body=s.trim();
  if(!body)return;
  r.counts.formulas++;
  if(r.math.length>=128 || body.length>2048)r.pending.add("render");
  else r.math.push({body,line,display});
  let level=0;
  for(const c of body.replace(/\\./g,"")) {
    if(c==="{")level++;
    if(c==="}" && --level<0)break;
  }
  if(level!==0)r.warn("braces",line);
  if(/[=＝]/.test(body))arithmetic(r,body,line);
  else if(/[a-zA-Z]/.test(body))r.pending.add("meaning");
}
function arithmetic(r,s,line) {
  const check=checkEquality(s);
  if(check) {
    r.counts.equalities+=check.checked;
    if(check.code)r.warn(check.code,line);
  }
  if(!check || check.partial)r.pending.add("meaning");
}
function findLinks(r,text,n,table) {
  const pattern=/(!?)\[\[([^[\]\n]{1,2048})\]\]|(!?)\[[^[\]]{0,512}\]\(\s*(?:<([^>]{1,2048})>|([^()\s]{1,2048}))(?:\s+"[^"]*")?\s*\)/g;
  for(const m of text.matchAll(pattern)) {
    const wiki=!!m[2], embed=!!(m[1] || m[3]);
    let link=wiki?wikiTarget(m[2],table):m[4] || m[5];
    if(link===null){r.warn("table_alias",n);continue;}
    if(/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(link)){r.pending.add("external");continue;}
    if(!wiki)try{link=decodeURIComponent(link);}catch(_){r.warn("path",n);continue;}
    r.counts.links++;
    if(!link || link.startsWith("/") || /[\\\u0000-\u001f]/.test(link)){r.warn("path",n);continue;}
    if(r.links.length>=2048){r.pending.add("links");r.limited=true;continue;}
    const anchor=link.indexOf("#");
    r.links.push({name:anchor<0?link:link.slice(0,anchor),fragment:anchor<0?"":link.slice(anchor+1),line:n,embed,wiki});
  }
}
function assessPlan(r,text,prior) {
  const table=readTable(text);
  if(!table.found && !prior)return;
  r.counts.rows=table.rows.length;
  if(table.found)for(const issue of checkSchedule(table).issues)r.warn(issue.code,issue.line,issue.with);
  if(prior && prior!==text) {
    const old=readTable(prior);
    const key=row=>row.id?"id:"+row.id:JSON.stringify([row.subject,row.title]);
    const lookup=new Map(table.rows.map(item=>[key(item),item]));
    for(const oldRow of old.rows) {
      if(!oldRow.done && !oldRow.exam)continue;
      const now=lookup.get(key(oldRow));
      if(!now || oldRow.done && !now.done || oldRow.exam && !now.exam || now.begin!==oldRow.begin || now.end!==oldRow.end)
        r.warn(oldRow.done?"completed_moved":"exam_moved",now?.line||oldRow.line);
    }
  }
  if(table.found)r.pending.add("constraints");
}
function scanMarkdown(text,{yaml,prior}={}) {
  const r=newReview(),{warn,pending,counts}=r;
  pending.add("appearance");
  // Keep large prose out of the event loop. A skipped section never gets a pass.
  if(text.length>900000){r.limited=true;pending.add("large");return r;}
  const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/);
  let start=0;
  if(/^---\s*$/.test(lines[0])) {
    const end=lines.findIndex((v,i)=>i>0 && /^(?:---|\.\.\.)\s*$/.test(v));
    if(end<0)warn("yaml",1);
    else {
      const header=lines.slice(1,end).join("\n");
      if(!yaml || header.length>65536 || /(?:^|\s)[&*][a-z0-9_-]+\b/im.test(header))pending.add("yaml");
      else try {
        const value=yaml(header);
        if(header.trim() && (typeof value!=="object" || !value || Array.isArray(value)))warn("yaml",1);
      }catch(_){warn("yaml",1);}
      start=end+1;
    }
  }
  let fence,display,list=[],last,level=0,table=0,example,comment=false;
  const symbols=new Map();
  const finishSection=()=>{if(last && !last.body)warn("empty",last.n);};
  const finishExample=()=>{if(example && !example.answer)warn("solution",example.n);};
  for(let i=start;i<lines.length;i++){
    let s=lines[i];const n=i+1;
    if(s.length>24000){pending.add("large");r.limited=true;continue;}
    const mark=/^ {0,3}(\x60{3,}|~{3,})/.exec(s)?.[1];
    if(fence){if(mark?.startsWith(fence.mark) && s.trim()===mark)fence=null;continue;}
    if(mark && !display){fence={mark,n};if(last)last.body=true;table=0;continue;}
    if(comment){const end=s.indexOf("-->");if(end<0)continue;s=s.slice(end+3);comment=false;}
    if(s.includes("<!--")) {
      s=s.replace(/<!--.*?-->/g,"");
      const u=s.indexOf("<!--");if(u>=0){comment=true;s=s.slice(0,u);}
    }
    if(!s.trim()){table=0;continue;}
    s=s.replace(/\x60[^\x60]*\x60/g,"…");
    const title=/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(s);
    if(title && !display) {
      const name=title[2].trim(),depth=title[1].length;
      if(last && depth<=level)finishSection();
      if(level && depth>level+1)warn("heading_jump",n);
      if(r.headings.has(name))warn("duplicate",n,r.headings.get(name));
      else r.headings.set(name,n);
      counts.headings++;level=depth;last={n,body:false};
    }else if(last)last.body=true;
    if(!display) {
      const block=/\s\^([\w-]+)\s*$/.exec(" "+s);
      if(block)r.blocks.add(block[1]);
      const item=/^([ \t]*)(?:[-*+]|\d+[.)])\s+/.exec(s);
      if(item){
        const indent=item[1].replace(/\t/g,"    ").length;
        if(list.length && indent>list.at(-1)+4)warn("list",n);
        if(list.length && indent<list.at(-1) && !list.includes(indent) && indent>list[0])warn("list",n);
        while(list.length && indent<=list.at(-1))list.pop();
        list.push(indent);
      }else list=[];
      if(s.includes("|")) {
        const cols=cells(s);
        if(!table && tableHeader(lines[i+1])) {
          table=cols.length;counts.tables++;
        } else if(table && cols.length!==table)warn("table_width",n);
      }else table=0;
      if(/^(?:#{1,6}\s*|\*\*)?(?:例题\s*\d*|例\s*\d+|example\s*\d+\b)/i.test(s)){
        finishExample();example={n,answer:false};counts.examples++;pending.add("reasoning");
      }
      if(example && /(?:^|\s|\*|【)(?:解(?:答|析)?|答(?:案)?|证明|推导|solution|answer)(?:[:：】\s*]|$)/i.test(s))example.answer=true;
      const def=/(?:^|[,，。]\s*)(?:设|令|记)\s*\$?([A-Za-z](?:_\w+)?)\$?\s*(?:表示|代表|为)\s*([^，,。；;]{1,80})/.exec(s);
      if(def) {
        const earlier=symbols.get(def[1]);
        if(earlier && earlier.value!==def[2].trim())warn("symbol",n,earlier.n);
        symbols.set(def[1],{n,value:def[2].trim()});
      }
    }
    let pos=0,left=-1,visible="";
    for(const token of s.matchAll(/(?<!\\)\${1,2}/g)){
      const two=token[0].length===2,at=token.index;
      if(display) {
        if(!two)continue;
        formula(r,display.body+s.slice(pos,at),display.n,true);display=null;
      } else if(two) {
        visible+=s.slice(pos,at);display={n,body:""};left=-1;
      } else if(left>=0) {
        formula(r,s.slice(left+1,at),n,false);left=-1;
      } else {
        visible+=s.slice(pos,at);left=at;
      }
      pos=at+token[0].length;
    }
    if(display) {
      if(display.body.length<=3000)display.body+=s.slice(pos)+"\n";
      if(display.body.length>3000)pending.add("render");
    } else {
      if(left>=0 && !/^\d/.test(s[left+1] || ""))warn("math_delimiter",n);
      visible+=s.slice(pos);
    }
    if(visible.includes("["))findLinks(r,visible,n,!!table);
    const raw=visible.replace(/^[-*]\s+/,"").replace(/[。，.]\s*$/,"").trim();
    if(raw.length<1024 && /^[\d.(+\-]/.test(raw) && /[=＝]/.test(raw))arithmetic(r,raw,n);
  }
  if(fence)warn("fence",fence.n);
  if(display)warn("math_delimiter",display.n);
  if(comment)pending.add("comments");
  finishSection();finishExample();
  if(counts.tables || prior?.includes("|")){
    if(prior?.length>900000){r.limited=true;pending.add("large");}
    assessPlan(r,text,prior?.length>900000?undefined:prior);
  }
  return r;
}

module.exports = { scanMarkdown, finishReview };
