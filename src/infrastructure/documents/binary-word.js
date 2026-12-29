"use strict";

const { flowDocument } = require("./word.js");
const { imageInfo } = require("./canvas.js");

// Resolve the current Word 97-2003 piece table, never scan slack space for
// strings. Only the main story is exposed; fields contribute their result,
// not instructions or a path from an INCLUDEPICTURE field.
function legacyWord(pkg,current) {
  const doc=pkg.read("WordDocument");
  const flags=doc.readUInt16LE(10);
  if (doc.readUInt16LE(0)!==0xa5ec || doc.readUInt16LE(2)<0xc1 || flags&0x8100 ||
      doc.readUInt16LE(32)!==14 || doc.readUInt16LE(62)!==22 || doc.readUInt16LE(152)<34) throw Error();
  const table=pkg.read(flags&512?"1Table":"0Table");
  const count=doc.readUInt32LE(76);
  function block(i) {
    const off=doc.readUInt32LE(154+8*i),size=doc.readUInt32LE(158+8*i);
    if (off+size>table.length) throw Error();
    return table.subarray(off,off+size);
  }
  const pageBreaks=new Set(), pictures=new Map();
  function properties(index) {
    const entries=block(index), n=(entries.length-4)/8;
    if (!entries.length) return;
    if (!Number.isInteger(n) || n>doc.length/512) throw Error();
    for (let i=0;i<n;i++) {
      const off=512*entries.readUInt32LE(4*(n+1+i));
      const page=doc.subarray(off,off+512), runs=page[511];
      if (page.length!==512 || 4*(runs+1)+runs*(index===12?1:13)>511) throw Error();
      for(let k=0;k<runs;k++) {
        const start=page.readUInt32LE(k*4),pos=page[4*(runs+1)+k*(index===12?1:13)]*2;
        if (!pos) continue;
        let from=pos+1, n=page[pos];
        if (index===13) {
          if (!n) n=page[from++]*2;
          else n=n*2-1;
          from+=2;n-=2;
        }
        const end=from+n;
        if (end>511) continue;
        while (from+2<=end) {
          const code=page.readUInt16LE(from);
          from+=2;
          let size=[1,1,2,4,2,2,0,3][code>>>13];
          if (!size) size=page[from++];
          if (from+size>end) break;
          if (code===0x2407 && page[from]===1) pageBreaks.add(start);
          if (code===0x6a03) pictures.set(start,page.readUInt32LE(from));
          from+=size;
        }
      }
    }
  }
  properties(12);
  properties(13);
  const assets=pictures.size && pkg.has("Data") ? pkg.read("Data") : null;
  const embedded=new Map(), blocks=[];
  function inlinePicture(start) {
    if (!assets || !pictures.has(start)) return;
    const pos=pictures.get(start);
    if (pos+68>assets.length) return;
    const n=assets.readUInt32LE(pos);
    if (n<68 || n>24*1024*1024 || pos+n>assets.length || assets.readUInt16LE(pos+6)!==100) return;
    const frame=assets.subarray(pos+68,pos+n);
    const pixel=[frame.indexOf(Buffer.from([137,80,78,71,13,10,26,10])),frame.indexOf(Buffer.from([255,216,255]))]
      .filter(i=>i>=0).sort((a,b)=>a-b)[0];
    if (pixel===undefined) return;
    const raw=frame.subarray(pixel);
    try {
      const {width,height}=imageInfo(raw);
      embedded.set(start,raw);
      return {art:{image:{path:start}},ratio:height/width,text:"[Image]"};
    } catch (_) { return; }
  }

  const clx=block(33);
  let p=0;
  while (clx[p]===1) p+=3+clx.readUInt16LE(p+1);
  if (clx[p]!==2) throw Error();
  const len=clx.readUInt32LE(p+1), parts=(len-4)/12;
  p+=5;
  if (p+len!==clx.length || !Number.isInteger(parts) || parts>1000000 || count>doc.length) throw Error();
  let cursor=0,text="";
  const fields=[];
  function flush() {if (text) blocks.push({text}); text="";}
  for (let k=0;k<parts && cursor<count;k++) {
    const a=clx.readUInt32LE(p+k*4),b=Math.min(count,clx.readUInt32LE(p+k*4+4));
    if (a!==cursor || b<a || !current()) throw Error();
    cursor=b;
    const pos=clx.readUInt32LE(p+4*(parts+1)+k*8+2);
    const cp=!!(pos&0x40000000), step=cp?1:2, start=(pos&0x3fffffff)/(cp?2:1);
    if (!Number.isInteger(start) || start<doc.readUInt32LE(24) || start+step*(b-a)>doc.readUInt32LE(28)) throw Error();
    const raw=doc.subarray(start,start+step*(b-a));
    const chars=new TextDecoder(cp?"windows-1252":"utf-16le",{fatal:true}).decode(raw);
    for (let i=0;i<chars.length;i++) {
      const at=start+i*step,c=chars[i];
      if (c==="\x13") {if (fields.length>80) throw Error();fields.push(false);continue;}
      if (c==="\x14" && fields.length) {fields[fields.length-1]=true;continue;}
      if (c==="\x15") {fields.pop();continue;}
      if (fields.includes(false)) continue;
      if (c==="\f" || pageBreaks.has(at)) {
        flush();
        if (blocks.length && !blocks.at(-1).page) blocks.push({page:true});
        if (c==="\f") continue;
      }
      if (c==="\x01") {flush();blocks.push(inlinePicture(at) || {text:"[Drawing omitted]"});}
      else if (c==="\r" || c==="\x0b") {text+="\n";flush();}
      else if (c==="\t" || c==="\x07") text+="\t";
      else if (c>=" ") text+=c;
    }
  }
  if (cursor!==count || fields.length) throw Error();
  flush();
  const out=flowDocument("doc",blocks,{read:id=>embedded.get(id)},current);
  out.layout="Word 97-2003 main text and supported inline pictures, "+out.layout;
  return out;
}

module.exports = { legacyWord };
