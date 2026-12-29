"use strict";

const { all, attr, first, child, relations } = require("./package.js");
const { figure, drawFigure } = require("./figures.js");
const { font, lines, raster, visualCursor } = require("./canvas.js");

function hidden(node,stop) {
  for (let el=node; el && el!==stop;el=el.parentElement) {
    if (["del","moveFrom","delText","fallback","Fallback"].includes(el.localName)) return true;
    if (el.localName === "r") {
      const props = child(el,"rPr");
      const hide = child(props,"vanish") || child(props,"webHidden");
      if (hide && !/^(?:0|false|off)$/i.test(attr(hide,"val"))) return true;
    }
  }
  return false;
}

async function wordSource(pkg,current) {
  const part = "word/document.xml";
  const doc = await pkg.xml(part);
  const refs = await relations(pkg,part);
  const body = first(doc,"body");
  if (doc.documentElement.localName !== "document" || !body) throw Error();
  const blocks = [];
  for (const p of all(body,"p")) {
    if (!current()) throw Error();
    if (hidden(p,body)) continue;
    const props = child(p,"pPr");
    const style = attr(child(props,"pStyle"),"val") || "";
    const heading = /^(?:title|heading|标题)/i.test(style);
    const align = attr(child(props,"jc"),"val");
    const tc = p.parentElement?.localName === "tc" && p.parentElement;
    const format = {heading, align, cell:!!tc, row:tc ? tc.parentElement : null};
    const before = child(props,"pageBreakBefore");
    if (before && !/^(?:0|false|off)$/i.test(attr(before,"val")) && blocks.length) blocks.push({page:true});
    let text = "";
    const flush = () => { if (text) blocks.push({...format,text}); text=""; };
    for (const node of all(p,"*")) {
      if (!["t","tab","br","lastRenderedPageBreak","cr","drawing","noBreakHyphen"].includes(node.localName)) continue;
      if (hidden(node,p)) continue;
      let inner = false;
      for (let el=node.parentElement;el && el!==p;el=el.parentElement) {
        if (el.localName === "p" || el.localName === "drawing") {inner=true;break;}
      }
      if (inner) continue;
      if (node.localName === "t") text += node.textContent;
      else if (node.localName === "tab") text += "\t";
      else if (node.localName === "noBreakHyphen") text += "\u2011";
      else if (node.localName === "drawing") {
        flush();
        const art = await figure(pkg,node,refs);
        const extent = first(node,"extent");
        const w = Number(attr(extent,"cx")), h = Number(attr(extent,"cy"));
        blocks.push({art:art || {},text:art?.chart ? "[Chart]\n" + art.caption : art?.image ? "[Image]" : "[Unsupported drawing]",
          ratio:w && h ? h/w : .56});
      } else if (node.localName === "lastRenderedPageBreak" || attr(node,"type") === "page") {
        flush();
        const soft = node.localName === "lastRenderedPageBreak";
        if (!soft || blocks.length) blocks.push({page:true,soft});
      } else text += "\n";
    }
    if (text || !blocks.at(-1)?.page) text += tc && tc.nextElementSibling?.localName === "tc" ? "\t" : "\n";
    flush();
    const section = child(props,"sectPr");
    if (section && !["continuous","nextColumn"].includes(attr(child(section,"type"),"val"))) blocks.push({page:true});
  }
  // Keep straightforward table rows aligned. Complex cells with drawings,
  // nested paragraphs or long content retain the complete flowing text.
  const rows=[];
  for (let i=0;i<blocks.length;) {
    const row=blocks[i].row;
    if (!row) { rows.push(blocks[i++]); continue; }
    let j=i+1;
    while (blocks[j]?.row===row) j++;
    const cells=blocks.slice(i,j);
    for (const cell of cells) delete cell.row;
    if (cells.length>1 && cells.length<=8 && cells.length===Array.from(row.children).filter(n=>n.localName==="tc").length &&
        cells.every(b=>/^[^\n\t]{0,32}[\n\t]$/.test(b.text))) {
      rows.push({text:cells.map(b=>b.text).join(""),columns:cells.map(b=>b.text.slice(0,-1))});
    } else for (const cell of cells) rows.push(cell);
    i=j;
  }
  return flowDocument("docx",rows,pkg,current);
}

// Prefer explicit page breaks and the producer's last-rendered markers.
// Files without pagination metadata use a deterministic reading layout. Its
// virtual pages are never reported as exact print pages.
function flowDocument(kind,blocks,pkg,current) {
  const marked = blocks.some(b => b.page);
  const pages = [[]];
  let used = 0, last = null;
  const next = () => { if (pages.length >= 100000) throw Error(); pages.push([]); used = 0; };
  for (const b of blocks) {
    if (b.page) {
      if (!(last?.page && (b.soft || last.soft))) next();
    } else if (marked) pages.at(-1).push(b);
    else if (b.columns) {
      const units=1+Math.max(...b.columns.map(s=>Math.ceil(s.length*b.columns.length/45)));
      if (used+units>43) next();
      pages.at(-1).push(b);
      used+=units;
    } else if (b.art) {
      const units = Math.max(6,Math.min(32,Math.ceil((b.ratio || .56)*30)));
      if (used+units>43) next();
      pages.at(-1).push(b);
      used += units;
    } else {
      let start = 0, width = 0;
      const size = b.heading ? 1.35 : 1;
      for (let pos=0;pos<b.text.length;) {
        const cp = b.text.codePointAt(pos);
        width += (cp < 128 ? .54 : 1)*size;
        pos += cp > 65535 ? 2 : 1;
        if (width >= 42 || cp === 10 || pos === b.text.length) {
          width=0; used+=size;
          if (used >= 43 && pos < b.text.length) {
            pages.at(-1).push({...b,text:b.text.slice(start,pos)});
            start=pos;
            next();
          }
        }
      }
      pages.at(-1).push({...b,text:b.text.slice(start)});
      if (used>=43) next();
    }
    last = b;
  }
  if (pages.length>1 && !pages.at(-1).length && !marked) pages.pop();
  const content = pages.map(page => page.map(b => b.text).join(""));
  return {kind,count:pages.length,text:i=>content[i-1],
    layout:marked ? "reconstructed document with stored page breaks (print layout may differ)" :
      "reflowed reading pages (estimated pagination, not print page numbers)",
    async render(result) {
      const page = pages[result.page-1];
      const start = result.match ?? result.offset;
      return raster(1050,1360,current,async ctx=>{
        let pos=0, from, y=62, omitted=0;
        for (const b of page) {
          if (!current()) throw Error();
          const end = pos+b.text.length;
          if (end <= start) {pos=end; continue;}
          if (y>1252) break;
          if (b.columns) {
            const w=902/b.columns.length;
            font(ctx,18);
            const rows=b.columns.map(s=>lines(ctx,s,w-16,32).parts);
            const height=14+24*Math.max(1,...rows.map(r=>r.length));
            if (y+height>1302) break;
            from ??=pos;
            ctx.fillStyle="#212121";ctx.strokeStyle="#aab4c2";ctx.textAlign="left";
            rows.forEach((row,i)=>{
              const x=74+i*w;
              ctx.strokeRect(x,y,w,height);
              row.forEach((s,n)=>ctx.fillText(s,x+8,y+8+n*24,w-16));
            });
            y+=height;
          } else if (b.art) {
            const height=Math.round(Math.max(180,Math.min(900,902*(b.ratio || .56))));
            if (y+height>1302 && y>62) break;
            from ??= pos;
            try { if (!await drawFigure(ctx,pkg,b.art,{x:74,y,w:902,h:height})) omitted++; }
            catch (_) { omitted++; }
            y+=height+14;
          } else {
            const delta = Math.max(0,start-pos);
            from ??= pos+delta;
            const text = b.text.slice(delta,delta+60000);
            const size=b.heading ? 28 : 20, step=size*1.36;
            font(ctx,size,b.heading);
            const line=lines(ctx,text,882,Math.max(1,Math.floor((1290-y)/step)));
            ctx.fillStyle = b.heading ? "#193252" : "#212121";
            for (const s of line.parts) {
              if (b.cell) {ctx.strokeStyle="#aab4c2";ctx.strokeRect(74,y-3,902,step);}
              const center = b.align==="center", right=b.align==="right";
              ctx.textAlign = center ? "center" : right ? "right" : "left";
              ctx.fillText(s.replace(/\t/g,"    "),center?525:right?965:85,y,880);
              y+=step;
            }
            if (line.length+delta < b.text.length) {pos+=line.length+delta; break;}
            y+=b.heading ? 12 : 3;
          }
          pos=end;
        }
        return {...visualCursor(result,from ?? start,pos,content[result.page-1].length),
          ...(omitted ? {omittedDrawings:omitted} : {})};
      });
    }
  };
}

module.exports = { wordSource, flowDocument };
