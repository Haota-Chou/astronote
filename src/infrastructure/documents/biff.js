"use strict";

const { column, gridPage } = require("./sheets.js");
const { textLimit } = require("../../core/document.js");

function* records(bytes,offset,current) {
  let count=0;
  while (offset<bytes.length) {
    if (!(++count%512) && !current()) throw Error();
    const type=bytes.readUInt16LE(offset), n=bytes.readUInt16LE(offset+2);
    offset+=4;
    if (offset+n>bytes.length || type===0x2f) throw Error(); // FILEPASS
    yield {type,data:bytes.subarray(offset,offset+n)};
    if (type===0x0a) return;
    offset+=n;
  }
  throw Error();
}

function sharedStrings(parts) {
  let part=0, pos=8;
  const result=[], count=parts[0].readUInt32LE(4);
  if (count>2000000) throw Error();
  function byte() {
    if (pos===parts[part].length) {part++;pos=0;}
    if (!parts[part]?.length) throw Error();
    return parts[part][pos++];
  }
  const word=()=>byte()+256*byte();
  for(let i=0;i<count;i++) {
    const n=word(), flags=byte(), runs=flags&8 ? word() : 0;
    const extra=flags&4 ? word()+65536*word() : 0;
    if (extra>16777216) throw Error();
    let wide=flags&1, text="";
    for (let j=0;j<n;j++) {
      if (pos===parts[part].length) wide=byte()&1;
      text+=String.fromCharCode(wide?word():byte());
    }
    for(let j=0;j<runs*4+extra;j++) byte();
    result.push(text);
  }
  return result;
}

function rk(data,pos) {
  const bits=data.readInt32LE(pos);
  if (bits&2) return (bits>>2)/(bits&1?100:1);
  const number=Buffer.alloc(8);
  number.writeInt32LE(bits&~3,4);
  return number.readDoubleLE()/(bits&1?100:1);
}

// BIFF8 visible worksheet records only. Formulae are never calculated.
// A special non-numeric result is either cached text, a Boolean, or an error.
function legacySheets(pkg,current) {
  const bytes=pkg.read(pkg.has("Workbook")?"Workbook":"Book");
  if (bytes.readUInt16LE(0)!==0x809 || bytes.readUInt16LE(4)!==0x600) throw Error();
  const pages=[], sst=[];
  let inSst=false;
  for(const {type,data} of records(bytes,0,current)) {
    if (type===0xfc || type===0x3c && inSst) {sst.push(data);inSst=true;continue;}
    inSst=false;
    if (type!==0x85 || data[4]&3 || data[5]!==0) continue;
    const n=data[6],wide=data[7]&1;
    const name=data.toString(wide?"utf16le":"latin1",8,8+n*(wide?2:1));
    const offset=data.readUInt32LE();
    if (name.length!==n || bytes.readUInt16LE(offset)!==0x809 || bytes.readUInt16LE(offset+6)!==0x10) throw Error();
    pages.push({offset,name});
  }
  if (!pages.length || pages.length>65535) throw Error();
  const shared=sst.length ? sharedStrings(sst) : [];
  let index,content;
  function text(page) {
    if (index===page) return content;
    const rows=new Map(), hidden=new Set(), cols=new Set();
    let size=0, pending;
    function add(row,col,value) {
      if (value===undefined || value==="" || hidden.has(row) || cols.has(col)) return;
      if (row>65535 || col>255) throw Error();
      const entry=column(col+1)+(row+1)+"="+value;
      if ((size+=entry.length+1)>textLimit) throw Error();
      if (!rows.has(row)) rows.set(row,[]);
      rows.get(row).push(entry);
    }
    for (const {type,data} of records(bytes,pages[page-1].offset,current)) {
      if (type===0x208 && data.readUInt16LE(12)&32) {hidden.add(data.readUInt16LE());continue;}
      if (type===0x7d && data.readUInt16LE(8)&1) {
        for(let c=data.readUInt16LE();c<=Math.min(255,data.readUInt16LE(2));c++) cols.add(c);
        continue;
      }
      if (type===0x207 && pending) {
        const n=data.readUInt16LE(),wide=data[2]&1;
        add(...pending,data.toString(wide?"utf16le":"latin1",3,3+n*(wide?2:1)));
        pending=null;
        continue;
      }
      if (![0xfd,0x203,0x27e,0xbd,0x204,0x205,0x06].includes(type)) continue;
      const row=data.readUInt16LE(),col=data.readUInt16LE(2);
      if (type===0xfd) {
        const value=shared[data.readUInt32LE(6)];
        if (value===undefined) throw Error();
        add(row,col,value);
      } else if (type===0x203) add(row,col,data.readDoubleLE(6));
      else if (type===0x27e) add(row,col,rk(data,6));
      else if (type===0xbd) {
        for (let j=4;j+6<=data.length-2;j+=6) add(row,col+(j-4)/6,rk(data,j+2));
      } else if (type===0x204) {
        const n=data.readUInt16LE(6),wide=data[8]&1;
        add(row,col,data.toString(wide?"utf16le":"latin1",9,9+n*(wide?2:1)));
      } else if (type===0x205) add(row,col,data[7]?"[cell error]":data[6]?"TRUE":"FALSE");
      else if (data.readUInt16LE(12)!==65535) add(row,col,data.readDoubleLE(6));
      else if (data[6]===0) pending=[row,col];
      else if (data[6]!==3) add(row,col,data[6]===1 ? data[8] ? "TRUE" : "FALSE" : "[formula error]");
    }
    content=Array.from(rows.keys()).sort((a,b)=>a-b).filter(row=>!hidden.has(row)).map(row=>rows.get(row).join("\t")).join("\n");
    index=page;
    return content;
  }
  return {kind:"xls",count:pages.length,names:pages.map(p=>p.name),text,
    layout:"reconstructed BIFF8 cell grid (cached values only, no charts or original formatting)",
    render:r=>gridPage(text(r.page),"xls",r,current)};
}

module.exports = { legacySheets };
