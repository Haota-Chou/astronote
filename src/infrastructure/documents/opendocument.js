"use strict";

const { archive, all, attr, first } = require("./package.js");
const { flowDocument } = require("./word.js");
const { column, gridPage } = require("./sheets.js");
const { raster, label } = require("./canvas.js");
const { drawFigure } = require("./figures.js");
const { textLimit } = require("../../core/document.js");

function image(node,pkg) {
  const path=attr(node,"href");
  return /^Pictures\/[A-Za-z0-9._-]+\.(?:png|jpe?g|bmp|gif|webp)$/i.test(path) && pkg.has(path) ? {image:{path}} : null;
}

function unit(str) {
  const match=/^([\d.]+)(cm|mm|in|pt|px)$/.exec(str);
  return match ? Number(match[1])*({cm:100,mm:10,in:254,pt:254/72,px:254/96})[match[2]] : 0;
}

function spreadsheet(doc,current) {
  const sheets = all(doc,"table").filter(t=>t.parentElement?.localName==="spreadsheet" && attr(t,"display")!=="false" &&
    attr(t,"visibility")!=="collapse");
  if (!sheets.length) throw Error();
  const names=sheets.map(t=>(attr(t,"name") || "").slice(0,120));
  function text(i) {
    let n=0,total=0;
    const out=[];
    for (const row of all(sheets[i-1],"table-row")) {
      if (!current()) throw Error();
      const repeat=Number(attr(row,"number-rows-repeated") || 1);
      if (!Number.isSafeInteger(repeat) || repeat<1 || n+repeat>1048576) throw Error();
      const cells=[];
      let index=1;
      if (!["collapse","filter"].includes(attr(row,"visibility"))) for (const c of row.children) {
        if (!["table-cell","covered-table-cell"].includes(c.localName)) continue;
        const count=Number(attr(c,"number-columns-repeated") || 1);
        if (!Number.isSafeInteger(count) || count<1 || index+count>16385) throw Error();
        const value=all(c,"p").map(t=>t.textContent).join(" ") || attr(c,"value");
        if (value) {
          if ((total+=(value.length+12)*count*repeat)>textLimit) throw Error();
          for (let j=0;j<count;j++) cells.push([column(index+j),value]);
        }
        index+=count;
      }
      if (cells.length) for(let j=0;j<repeat;j++) out.push(cells.map(([col,value]) => col+(n+j+1)+"="+value).join("\t"));
      n+=repeat;
    }
    return out.join("\n");
  }
  return {kind:"ods",count:sheets.length,names,layout:"reconstructed table (cached text)",text,
    render:result=>gridPage(text(result.page),"ods",result,current)};
}

async function openDocument(kind,bytes,current) {
  const pkg=archive(bytes,current);
  const doc=await pkg.xml("content.xml");
  if (kind==="ods") return spreadsheet(doc,current);
  if (kind==="odt") {
    const body=first(doc,"text");
    if (!body) throw Error();
    const blocks=[];
    for (const p of all(body,"*")) {
      if (["p","h"].includes(p.localName)) blocks.push({heading:p.localName==="h",text:p.textContent+"\n"});
      if (p.localName==="image") {
        const art=image(p,pkg);
        if (art) blocks.push({art,text:"[Image]"});
      }
      if (p.localName==="soft-page-break") blocks.push({page:true,soft:true});
    }
    return flowDocument(kind,blocks,pkg,current);
  }
  const pages=all(doc,"page").filter(p=>p.parentElement?.localName==="presentation");
  if (!pages.length) throw Error();
  return {kind,count:pages.length,layout:"reconstructed slide (frames and images)",
    text:i=>all(pages[i-1],"p").map(p=>p.textContent).join("\n"),
    render:async result=>{
      const page=pages[result.page-1],items=all(page,"frame");
      const frames=items.map(node=>({node,x:unit(attr(node,"x")),y:unit(attr(node,"y")),w:unit(attr(node,"width")),h:unit(attr(node,"height"))}));
      const width=frames.reduce((n,f)=>Math.max(n,f.x+f.w),2800);
      const height=frames.reduce((n,f)=>Math.max(n,f.y+f.h),1575);
      return raster(width,height,current,async ctx=>{
        for(const frame of frames) {
          const art=image(first(frame.node,"image"),pkg);
          if (art) await drawFigure(ctx,pkg,art,frame);
          else label(ctx,all(frame.node,"p").map(p=>p.textContent).join("\n"),frame,{size:54});
        }
      });
    }
  };
}

module.exports = { openDocument };
