"use strict";

const { raster, label, bitmap, drawPicture } = require("./canvas.js");

// Follow the latest edit and its persist-directory chain. Reading raw text
// atoms across the entire PowerPoint stream would also return deleted slides,
// master prompts and notes that are not on the requested slide.
function legacySlides(pkg,current) {
  const user=pkg.read("Current User"),doc=pkg.read("PowerPoint Document");
  if (user.readUInt16LE(2)!==4086 || user.readUInt32LE(12)!==0xe391c05f) throw Error();
  let visited=0;
  function record(i,bound=doc.length) {
    if (!Number.isSafeInteger(i) || i+8>bound || ++visited>1000000 || !current()) throw Error();
    const type=doc.readUInt16LE(i+2),instance=doc.readUInt16LE(i)>>>4;
    const start=i+8,end=start+doc.readUInt32LE(i+4);
    if (end>bound) throw Error();
    return {type,start,end,instance,data:doc.subarray(start,end)};
  }
  function* entries(parent) {
    for(let p=parent.start;p<parent.end;) {
      const r=record(p,parent.end);yield r;p=r.end;
    }
  }
  const positions=new Map(), seen=new Set();
  let root;
  for(let edit=user.readUInt32LE(16);edit;) {
    const item=record(edit);
    if (item.type!==4085 || seen.has(edit) || item.data.length>28) throw Error();
    seen.add(edit);
    root ??= item.data.readUInt32LE(16);
    const dir=record(item.data.readUInt32LE(12));
    if (![6001,6002].includes(dir.type)) throw Error();
    for (let pos=0;pos<dir.data.length;) {
      const raw=dir.data.readUInt32LE(pos), first=raw&0xfffff,n=raw>>>20;
      pos+=4;
      if (!n || pos+n*4>dir.data.length) throw Error();
      for (let j=0;j<n;j++,pos+=4) if (!positions.has(first+j)) positions.set(first+j,dir.data.readUInt32LE(pos));
    }
    edit=item.data.readUInt32LE(8);
  }
  const document=record(positions.get(root));
  if (document.type!==1000) throw Error();
  const images=[], pages=[];
  let sx,sy,pictures;
  const textAtom=r=>r.type===4000 ? r.data.toString("utf16le") : r.type===4008 ? r.data.toString("latin1") : "";
  function catalog(group,depth=0) {
    if (depth>8) throw Error();
    for (const r of entries(group)) {
      if (r.type===0xf007) images.push(r.data.readUInt32LE(28));
      if (r.type===0xf000 || r.type===0xf001) catalog(r,depth+1);
    }
  }
  for (const r of entries(document)) {
    if (r.type===1001) {sx=r.data.readInt32LE();sy=r.data.readInt32LE(4);}
    if (r.type===1035) catalog(r);
    if (r.type!==4080 || r.instance!==0) continue;
    for (const el of entries(r)) {
      if (el.type===1011) {
        const ref=el.data.readUInt32LE();
        pages.push({offset:positions.get(ref),outline:[]});
      } else if (textAtom(el) && pages.length) pages.at(-1).outline.push(textAtom(el));
    }
  }
  if (!pages.length || !(sx>0 && sy>0 && sx/sy>.1 && sx/sy<10)) throw Error();
  const scale=1600/sx;
  function slide(i) {
    const {offset,outline}=pages[i-1], canvas=record(offset);
    if (canvas.type!==1006) throw Error();
    const words=[...outline], shapes=[];
    function inspect(group,depth=0,shape=null) {
      if (depth>40) throw Error();
      for (const r of entries(group)) {
        if (r.type===0xf004) {
          const item={text:[]};
          inspect(r,depth+1,item);
          if (item.text.length || item.image) shapes.push(item);
        } else if ([1036,0xf002,0xf003,0xf00d].includes(r.type)) inspect(r,depth+1,shape);
        else if (shape && r.type===0xf010 && r.data.length>=8) {
          const read=k=>r.data.length===8 ? r.data.readInt16LE(2*k) : r.data.readInt32LE(4*k);
          const y=read(0),x=read(1),w=read(2)-x,h=read(3)-y;
          if (w>0 && h>0) shape.box={x:x*scale,y:y*scale,w:w*scale,h:h*scale};
        } else if (shape && r.type===0xf00b) {
          for (let j=0;j<r.instance;j++) {
            const code=r.data.readUInt16LE(6*j);
            if ((code&0x3fff)===0x104 && code&0x4000) shape.image=r.data.readUInt32LE(6*j+2);
          }
        } else if (shape && r.type===3998) {
          const text=outline[r.data.readUInt32LE()];
          if (text) shape.text.push(text);
        } else if (textAtom(r)) {
          words.push(textAtom(r));
          if (shape) shape.text.push(textAtom(r));
        }
      }
    }
    inspect(canvas);
    const text=words.join("\n").replace(/[\r\v]/g,"\n");
    if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)) throw Error();
    return {shapes,text};
  }
  function picture(id) {
    pictures ||= pkg.read("Pictures");
    const pos=images[id-1];
    if (!Number.isInteger(pos) || pos+8>pictures.length) throw Error();
    const type=pictures.readUInt16LE(pos+2);
    if (![0xf01d,0xf01e,0xf02a].includes(type)) throw Error();
    const header=pos+8+17+((pictures.readUInt16LE(pos)>>>4)&1?16:0);
    const end=pos+8+pictures.readUInt32LE(pos+4);
    if (end<=header || end>pictures.length || end-header>24*1024*1024) throw Error();
    return pictures.subarray(header,end);
  }
  return {kind:"ppt",count:pages.length,layout:"reconstructed PowerPoint 97-2003 slide (text boxes and supported raster pictures only)",
    text:i=>slide(i).text,render:r=>raster(1600,sy*scale,current,async ctx=>{
      const {shapes,text}=slide(r.page);
      let missed=0,clipped=0;
      for (const shape of shapes) {
        if (!current()) throw Error();
        if (!shape.box) {missed++;continue;}
        if (shape.image) {
          try {await bitmap(picture(shape.image),img=>drawPicture(ctx,img,shape.box,false));} catch (_) {missed++;}
        }
        const s=shape.text.join("\n");
        if (s && label(ctx,s,shape.box,{size:Math.max(12,Math.min(46,shape.box.h*.55)),center:true})<s.length) clipped++;
      }
      if (!shapes.some(s=>s.text.length && s.box) && text) label(ctx,text,{x:32,y:32,w:1536,h:sy*scale-64},{size:24});
      return {...(missed ? {omittedDrawings:missed}:{}),...(clipped ? {clippedShapes:clipped}:{})};
    })};
}

module.exports = { legacySlides };
