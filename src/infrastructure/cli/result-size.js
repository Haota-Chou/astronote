"use strict";

const { rememberOrigin, originOf } = require("../../core/study/trace.js");

// The CLI handles images separately. Fit the JSON actually sent as text,
// including escaped quotes, control characters, and multibyte sequences.
function size(value) {
  const {image,images,audio,...body}=value;
  return Buffer.byteLength(JSON.stringify(body),"utf8");
}
function fitRead(row, limit, args, vault=false) {
  if (!row || row.error || typeof row.text!=="string" || !row.text || size(row)<=limit) return row;
  const page=row.page || args.page || 1;
  const base=row.offset ?? args.offset ?? 0;
  if (!Number.isSafeInteger(base) || base<0 || !Number.isSafeInteger(page)) return row;
  const part=n=>{
    const text=row.text.slice(0,n).replace(/[\uD800-\uDBFF]$/,"");
    const next={page,offset:base+text.length};
    if (vault && row.revision) next.revision=row.revision;
    if (args.cursor==="preview") next.cursor=args.cursor;
    return {...row,text,next,truncated:true};
  };
  let low=0, high=row.text.length;
  while (low+1<high) {
    const n=Math.floor((low+high)/2);
    if (size(part(n))<=limit) low=n;
    else high=n;
  }
  const shortened=part(low);
  return shortened.text ? rememberOrigin(shortened,originOf(row)) : row;
}

function trimLinks(value,limit) {
  if (!Array.isArray(value?.links) || size(value)<=limit) return value;
  const out={...value,links:value.links.slice(),partialLinks:true};
  while(out.links.length && size(out)>limit)out.links.pop();
  return rememberOrigin(out,originOf(value));
}
function fitMcpResult(value,limit,name,args={}) {
  if (!value || !Number.isSafeInteger(limit) || size(value)<=limit) return value;
  let out=value;
  if (name==="obsidian_browser" && typeof value.text==="string" && Array.isArray(value.links)) {
    // A page's text was fitted before computing the next continuation mark.
    out=trimLinks(value,limit);
  } else if (name==="obsidian_browser" && Array.isArray(value.pages)) {
    const pages=value.pages.slice();
    out={...value,pages};
    for (let i=0; i<pages.length && size(out)>limit; i++) {
      if (pages[i]?.alreadyRead && pages.length>1) { pages.splice(i--,1); continue; }
      pages[i]=trimLinks(pages[i],size(pages[i])+limit-size(out));
    }
  } else if (name==="obsidian_vault" && args.action==="read_many" && Array.isArray(value.files)) {
    const room=limit-size({...value,files:[]})-value.files.length;
    const share=Math.floor(room/Math.max(1,value.files.length));
    out={...value,files:value.files.map(row=>fitRead(row,share,args,true))};
  } else if (name==="read_attachment" || name==="obsidian_vault" && args.action==="read" ||
             name==="obsidian_browser" && args.action==="document") {
    out=fitRead(value,limit,args,name==="obsidian_vault");
  }
  if (size(out)<=limit) return rememberOrigin(out,originOf(value));
  // Never replay a write or claim receipt of data dropped by the CLI.
  const issue={code:"tool_output_limit",error:"Result exceeds the CLI history budget. Request a smaller read. Do not repeat a change.",
    ...(value.transaction ? {transaction:value.transaction} : {}),partial:true};
  return size(issue)<=limit ? issue : {code:"tool_output_limit",error:"Incomplete. Do not repeat the action."};
}

module.exports={ fitMcpResult };
