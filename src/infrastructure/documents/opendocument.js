"use strict";

const { archive, all, attr, first, child } = require("./package.js");
const { flowDocument } = require("./word.js");
const { column, gridPage } = require("./sheets.js");
const { raster, label } = require("./canvas.js");
const { drawFigure } = require("./figures.js");
const { textLimit } = require("../../core/document.js");

function image(node,pkg) {
  const path=(attr(node,"href") || "").replace(/^\.\//,"");
  return /^Pictures\/[A-Za-z0-9._-]+\.(?:png|jpe?g|bmp|gif|webp)$/i.test(path) && pkg.has(path) ? {image:{path}} : null;
}

function unit(str) {
  const match=/^(-?[\d.]+)(cm|mm|in|pt|px)$/.exec(str);
  return match ? Number(match[1])*({cm:100,mm:10,in:254,pt:254/72,px:254/96})[match[2]] : 0;
}

// Style names are scoped to a family. The same heading may have a local
// automatic style that inherits a page break from the producer's named style.
async function styles(pkg,doc) {
  const entries=new Map();
  function add(root) {
    for (const style of all(root,"style")) {
      const family=attr(style,"family"),name=attr(style,"name");
      if (!family || !name) continue;
      const props=Array.from(style.children).filter(n=>n.localName.endsWith("-properties"));
      entries.set(family+":"+name,{props,parent:attr(style,"parent-style-name")});
    }
  }
  if (pkg.has("styles.xml")) add(await pkg.xml("styles.xml"));
  add(doc);
  function property(node,key) {
    const name=node.localName;
    const family=name==="p" || name==="h" ? "paragraph" : name==="span" ? "text" : name;
    let style=attr(node,"style-name");
    for (let n=0;style && n<24;n++) {
      const item=entries.get(family+":"+style);
      if (!item) break;
      for (const p of item.props) {
        const value=attr(p,key);
        if (value!==undefined) return value;
      }
      style=item.parent;
    }
  }
  function hidden(node) {
    return ["annotation","tracked-changes","deletion","notes","forms","hidden-text","hidden-paragraph"].includes(node.localName) ||
      /^(?:collapse|filter|hidden)$/.test(attr(node,"visibility")) ||
      /^(?:none|false)$/.test(attr(node,"display") || property(node,"display"));
  }
  return {property,hidden};
}

// Do not use textContent on a paragraph: it includes comments, revisions,
// hidden spans and the text of nested drawings.
function paragraph(node,style) {
  let text="";
  function walk(n,depth) {
    if (depth>64) throw Error();
    if (n.nodeType===3 || n.nodeType===4) text+=n.data;
    if (n.nodeType!==1 || style.hidden(n)) return;
    const key=n.localName;
    if (key==="frame" || key==="image" || key==="object") return;
    if (key==="tab") text+="\t";
    else if (key==="line-break") text+="\n";
    else if (key==="soft-page-break") text+="\f";
    else if (key==="s") {
      const count=Number(attr(n,"c") || 1);
      if (!Number.isInteger(count) || count<1 || count>4096 || text.length+count>1000000) throw Error();
      text+=" ".repeat(count);
    } else for (const part of n.childNodes) walk(part,depth+1);
  }
  walk(node,0);
  return text;
}

function visible(node,root,style) {
  for (let n=node;n && n!==root;n=n.parentElement) if (style.hidden(n)) return false;
  return true;
}

function writer(body,pkg,current,style) {
  const blocks=[];
  const page=soft=>{if (blocks.length && !blocks.at(-1).page) blocks.push({page:true,soft});};
  let total=0;
  for (const node of all(body,"*")) {
    if (!current()) throw Error();
    const key=node.localName;
    if (!["p","h","image"].includes(key) || !visible(node,body,style)) continue;
    if (key==="image") {
      const art=image(node,pkg);
      if (art) blocks.push({art,text:"[Image]"});
      continue;
    }
    if (style.property(node,"break-before")==="page") page(false);
    const value=paragraph(node,style);
    if ((total+=value.length+1)>textLimit) throw Error();
    const runs=value.split("\f");
    for (let i=0;i<runs.length;i++) {
      if (i) page(true);
      const text=runs[i]+(i===runs.length-1?"\n":"");
      if (text) blocks.push({heading:key==="h",text});
    }
    if (style.property(node,"break-after")==="page") page(false);
  }
  if (blocks.at(-1)?.page) blocks.pop();
  return flowDocument("odt",blocks,pkg,current);
}

function spreadsheet(body,pkg,current,style) {
  const sheets=Array.from(body.children).filter(t=>t.localName==="table" && !style.hidden(t));
  if (!sheets.length) throw Error();
  const names=sheets.map(t=>(attr(t,"name") || "").slice(0,120));
  let last,index;
  function load(i) {
    if (last && i===index) return last;
    const sheet=sheets[i-1],hidden=new Set(),out=[],pictures=[];
    let n=0,total=0,number=1,omitted=0;
    for (const col of all(sheet,"table-column")) {
      const count=Number(attr(col,"number-columns-repeated") || 1);
      if (!Number.isSafeInteger(count) || count<1 || number+count>16385) throw Error();
      if (!visible(col,sheet,style)) for (let j=0;j<count;j++) hidden.add(number+j);
      number+=count;
    }
    for (const row of all(sheet,"table-row")) {
      if (!current()) throw Error();
      const repeat=Number(attr(row,"number-rows-repeated") || 1);
      if (!Number.isSafeInteger(repeat) || repeat<1 || n+repeat>1048576) throw Error();
      const cells=[];
      let col=1;
      if (visible(row,sheet,style)) for (const c of row.children) {
        if (!["table-cell","covered-table-cell"].includes(c.localName)) continue;
        const count=Number(attr(c,"number-columns-repeated") || 1);
        if (!Number.isSafeInteger(count) || count<1 || col+count>16385) throw Error();
        if (style.hidden(c)) {col+=count;continue;}
        const paragraphs=Array.from(c.children).filter(p=>p.localName==="p");
        const value=paragraphs.length ? paragraphs.map(p=>paragraph(p,style)).join(" ") : attr(c,"value");
        if (value) {
          if ((total+=(value.length+12)*count*repeat)>textLimit) throw Error();
          for (let j=0;j<count;j++) if (!hidden.has(col+j)) cells.push([column(col+j),value]);
        }
        if (!hidden.has(col)) for (const frame of all(c,"frame")) {
          if (!visible(frame,c,style)) continue;
          const art=image(first(frame,"image"),pkg);
          if (art) pictures.push({art,at:column(col)+(n+1)});
          else omitted++;
        }
        col+=count;
      }
      if (cells.length) for(let j=0;j<repeat;j++) out.push(cells.map(([col,value]) => col+(n+j+1)+"="+value).join("\t"));
      n+=repeat;
    }
    let text=out.join("\n");
    const figures=[];
    for (const {art,at} of pictures) {
      if (text) text+="\n";
      const start=text.length;
      text+="[Image at "+at+"]";
      figures.push({start,end:text.length,art});
    }
    if (text.length>textLimit) throw Error();
    index=i;
    return last={text,figures,omitted};
  }
  return {kind:"ods",count:sheets.length,names,layout:"reconstructed worksheet (cached text and supported raster images)",
    text:i=>load(i).text,
    async render(result) {
      const {text,figures,omitted}=load(result.page);
      const view=await gridPage(text,"ods",result,current,figures,pkg);
      if (omitted) view.omittedDrawings=omitted+(view.omittedDrawings || 0);
      return view;
    }};
}

function presentation(body,pkg,current,style) {
  const pages=Array.from(body.children).filter(p=>p.localName==="page");
  if (!pages.length) throw Error();
  function text(node) {
    const parts=[];
    let size=0;
    for (const p of all(node,"p")) {
      if (!visible(p,node,style)) continue;
      const value=paragraph(p,style);
      if ((size+=value.length+1)>textLimit || !current()) throw Error();
      parts.push(value);
    }
    return parts.join("\n");
  }
  return {kind:"odp",count:pages.length,layout:"reconstructed slide (text boxes, frames and raster images)",
    text:i=>text(pages[i-1]),
    render:async result=>{
      const page=pages[result.page-1];
      const items=all(page,"*").filter(p=>["frame","custom-shape","rect","ellipse"].includes(p.localName) && visible(p,page,style));
      const frames=items.map(node=>({node,x:unit(attr(node,"x")),y:unit(attr(node,"y")),w:unit(attr(node,"width")),h:unit(attr(node,"height"))}));
      const width=frames.reduce((n,f)=>Math.max(n,f.x+f.w),2800);
      const height=frames.reduce((n,f)=>Math.max(n,f.y+f.h),1575);
      return raster(width,height,current,async ctx=>{
        let omitted=0,clipped=0;
        for(const frame of frames) {
          if (!current()) throw Error();
          if (!(frame.w>0 && frame.h>0)) {omitted++;continue;}
          const art=image(first(frame.node,"image"),pkg);
          if (art) {
            try {await drawFigure(ctx,pkg,art,frame);} catch (_) {omitted++;}
          } else {
            const words=text(frame.node);
            if (!words) omitted++;
            else if (label(ctx,words,frame,{size:Math.min(72,frame.h*.62),center:true})<words.length) clipped++;
          }
        }
        return {...(omitted ? {omittedDrawings:omitted}:{}),...(clipped ? {clippedShapes:clipped}:{})};
      });
    }};
}

async function openDocument(kind,bytes,current) {
  const pkg=archive(bytes,current);
  const doc=await pkg.xml("content.xml");
  if (doc.documentElement.localName!=="document-content") throw Error();
  const body=child(child(doc.documentElement,"body"),{odt:"text",ods:"spreadsheet",odp:"presentation"}[kind]);
  if (!body) throw Error();
  const style=await styles(pkg,doc);
  return (kind==="ods" ? spreadsheet : kind==="odt" ? writer : presentation)(body,pkg,current,style);
}

module.exports = { openDocument };
