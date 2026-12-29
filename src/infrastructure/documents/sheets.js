"use strict";

const { textLimit } = require("../../core/document.js");
const { all, first, attr, strings, relations, rid } = require("./package.js");
const { figure, drawFigure } = require("./figures.js");
const { label, raster, visualCursor } = require("./canvas.js");

function column(n) {
  let value = "";
  while (n>0) {n--;value=String.fromCharCode(65+n%26)+value;n=Math.floor(n/26);}
  return value;
}

function columnNumber(ref) {
  let n=0;
  for (const c of ref.toUpperCase()) {
    if (c<"A" || c>"Z") break;
    n=n*26+c.charCodeAt(0)-64;
  }
  return n;
}

// Parse ordinary worksheets in one pass. For large XML, bound DOM growth by
// parsing groups of complete rows/items while retaining the root namespaces.
async function parts(pkg,path,tag,current,consume) {
  const raw = await pkg.source(path);
  if (raw.length<=2600000) return consume(pkg.parse(raw));
  const root = /^(\s*<\?xml[^>]*>\s*)?\s*<([\w:]+)\b([^>]*)>/i.exec(raw);
  if (!root || !["worksheet","sst"].includes(root[2]) || !raw.trimEnd().endsWith("</"+root[2]+">")) throw Error();
  const wrapper = body => "<" + root[2] + root[3] + ">" + body + "</"+root[2]+">";
  const pattern = tag === "row" ? /<row(?=[\s/>])[^>]*(?:\/>|>[\s\S]*?<\/row\s*>)/g :
    /<si(?=[\s/>])[^>]*(?:\/>|>[\s\S]*?<\/si\s*>)/g;
  if (tag === "row") {
    const match = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData\s*>/.exec(raw);
    if (!match) throw Error();
    consume(pkg.parse(raw.slice(0,match.index)+"<sheetData/>"+raw.slice(match.index+match[0].length)));
  }
  let batch="", count=0;
  for (const match of raw.matchAll(pattern)) {
    batch+=match[0];
    count++;
    if (batch.length >= 600000) {
      if (!current()) throw Error();
      consume(pkg.parse(wrapper(batch)));
      batch="";
      await new Promise(resolve=>setTimeout(resolve,0));
    }
  }
  if (!count) throw Error();
  if (batch) consume(pkg.parse(wrapper(batch)));
}

async function sharedStrings(pkg,current) {
  const shared=[];
  if (pkg.has("xl/sharedStrings.xml")) await parts(pkg,"xl/sharedStrings.xml","si",current,doc=>{
    for (const s of all(doc,"si")) shared.push(strings(s));
  });
  return shared;
}

// Do not calculate formulas or look up a different sheet, source or file.
// Some chart producers store just a visible, one-dimensional cell range.
function chartCells(ref,name,values) {
  const part=/^([^!]{1,65})!\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/.exec(ref);
  if (!part || part[1].replace(/^'(.*)'$/,"$1").replaceAll("''","'")!==name) return [];
  const a=columnNumber(part[2]), b=columnNumber(part[4] || part[2]);
  const first=Number(part[3]), last=Number(part[5] || part[3]);
  if (first>last || a>b || a!==b && first!==last || b-a+last-first>=4096) return [];
  const out=[];
  for (let i=first;i<=last;i++) for (let j=a;j<=b;j++) {
    const value=values.get(column(j)+i);
    if (value===undefined || value.length>256) return [];
    out.push(value);
  }
  return out;
}

async function worksheet(pkg,path,shared,current,name) {
  const lines = [], hidden = new Set(), drawings = [];
  const refs = await relations(pkg,path);
  const chartData=Array.from(refs.values()).some(link=>link.startsWith("xl/drawings/")) ? new Map() : null;
  let size = 0;
  await parts(pkg,path,"row",current,doc => {
    if (doc.documentElement.localName !== "worksheet") throw Error();
    for (const col of all(doc,"col")) {
      if (!/^(1|true)$/i.test(attr(col,"hidden"))) continue;
      const a=Number(attr(col,"min")), b=Number(attr(col,"max"));
      if (!(a>=1 && b<=16384) || !Number.isInteger(a) || !Number.isInteger(b)) throw Error();
      for (let i=a;i<=b;i++) hidden.add(i);
    }
    for (const sheetArt of all(doc,"drawing")) {
      const link=refs.get(rid(sheetArt));
      if (link && /^xl\/drawings\/drawing\d+\.xml$/.test(link)) drawings.push(link);
    }
    for (const row of all(doc,"row")) {
      if (/^(1|true)$/i.test(attr(row,"hidden"))) continue;
      const cells = [];
      for (const c of all(row,"c")) {
        const ref = attr(c,"r") || "";
        if (hidden.has(columnNumber(ref))) continue;
        const t = attr(c,"t");
        const raw = first(c,"v")?.textContent;
        const value = t === "inlineStr" ? strings(c) : t === "s" ? shared[Number(raw)] :
          t === "b" ? raw === "1" ? "TRUE" : "FALSE" : raw;
        const formula = first(c,"f")?.textContent;
        if (!value && !formula) continue;
        if (value && chartData && chartData.size<100000) chartData.set(ref,value);
        const safe = !value && /^[A-Za-z0-9$ ,()+.*^:-]{1,250}$/.test(formula);
        const entry = ref + "=" + (value || "[formula, no cached value]" + (safe ? " "+formula : ""));
        if ((size += entry.length+1) > textLimit) throw Error();
        cells.push(entry);
      }
      if (cells.length) lines.push(cells.join("\t"));
    }
  });
  let text = lines.join("\n");
  const figures = [];
  for (const part of new Set(drawings)) {
    const doc = await pkg.xml(part), refs = await relations(pkg,part);
    for (const anchor of doc.documentElement.children) {
      const art = await figure(pkg,anchor,refs,ref=>chartCells(ref,name,chartData));
      if (!art) continue;
      const from = first(anchor,"from");
      const loc = from ? " at " + column(1+Number(first(from,"col")?.textContent)) + (1+Number(first(from,"row")?.textContent)) : "";
      if (text) text+="\n";
      const start=text.length;
      text += (art.image ? "[Image" : "[Chart") + loc + "]" + (art.caption ? "\n" + art.caption : "");
      if (text.length>textLimit) throw Error();
      figures.push({start,end:text.length,art});
    }
  }
  return {text,figures};
}

// Rows are segmented in source order, including wide rows. A tile never
// changes the text cursor. Search hits open the tile containing that cell.
function* records(raw,kind) {
  const csv = kind === "csv" || kind === "tsv";
  const sep = kind === "csv" ? "," : "\t";
  let row=1, col=1, quoted=false, start=0, cells=[];
  for(let p=0;p<=raw.length;p++) {
    const ch = raw[p];
    if (csv && ch === '"') {
      if (quoted && raw[p+1] === '"') {p++;continue;}
      if (quoted || start===p) quoted=!quoted;
    }
    if (p<raw.length && (quoted || ch!==sep && ch!=="\n")) continue;
    const value=raw.slice(start,p).replace(/\r$/,"");
    const tag=!csv && /^([A-Z]{1,3}\d+)=/.exec(value);
    const text=tag ? value.slice(tag[0].length) : csv && value.startsWith('"') && value.endsWith('"') ?
      value.slice(1,-1).replaceAll('""','"') : value;
    cells.push({ref:tag ? tag[1] : column(col)+row,text,start});
    if (ch!==sep || cells.length>=7) {
      yield {cells,offset:cells[0].start,end:Math.min(raw.length,p+1)};
      cells=[];
    }
    if (ch===sep) col++; else {col=1;row++;}
    start=p+1;
  }
}

async function gridPage(raw,kind,result,current,figures=[],pkg) {
  const anchor=result.match ?? result.offset;
  const entry=figures.find(f=>anchor>=f.start && anchor<=f.end);
  if (entry) return raster(1500,1060,current,async ctx=>{
    const box={x:20,y:20,w:1460,h:1020};
    let drawn=false;
    let failed=false;
    ctx.save();
    try {
      drawn=await drawFigure(ctx,pkg,entry.art,box);
    } catch (_) {
      failed=true;
    } finally {
      ctx.restore();
    }
    if (failed) {
      // Suppress partially drawn cells. Reading the caption is still possible.
      ctx.fillStyle="#fff";
      ctx.fillRect(box.x,box.y,box.w,box.h);
      if (entry.art.caption) label(ctx,entry.art.caption,box,{size:16});
    }
    if (!drawn && !entry.art.caption) label(ctx,"Drawing unavailable",box,{size:30,align:"ctr",center:true});
    return {...visualCursor(result,entry.start,Math.min(raw.length,entry.end+1),raw.length),
      layout:drawn ? entry.art.image ? "embedded worksheet image" : "chart reconstructed from visible worksheet values" :
        "chart values only (original drawing unavailable)",...(!drawn?{omittedDrawings:1}:{})};
  });
  const text = raw.slice(0,figures[0]?.start ?? raw.length);
  const rows=[];
  for (const row of records(text,kind)) {
    if (row.end<=anchor && row.end<text.length) continue;
    if (row.offset>=text.length && rows.length) break;
    rows.push(row);
    if (rows.length===16) break;
  }
  if (!rows.length) throw Error();
  return raster(1600,Math.max(240,64+rows.length*76),current,ctx=>{
    const n=Math.max(...rows.map(r=>r.cells.length)), width=1536/n;
    let clipped=0;
    for (const [i,row] of rows.entries()) {
      for (const [j,cell] of row.cells.entries()) {
        const x=32+j*width,y=32+i*76;
        ctx.fillStyle=i%2 ? "#f4f7fa" : "#fff";
        ctx.strokeStyle="#cdd7df";
        ctx.fillRect(x,y,width,76);ctx.strokeRect(x,y,width,76);
        label(ctx,cell.ref,{x:x+8,y:y+5,w:width-16,h:19},{size:14,bold:true,color:"#176344"});
        const used=label(ctx,cell.text,{x:x+8,y:y+25,w:width-16,h:49},{size:18});
        if (used<cell.text.length) clipped++;
      }
    }
    return { ...visualCursor(result,rows[0].offset,rows.at(-1).end,raw.length),
      ...(clipped ? {clippedCells:clipped,visualNote:"Read text for complete cell contents."} : {}) };
  });
}

module.exports = { column, sharedStrings, worksheet, gridPage };
