"use strict";

const { signature } = require("./text.js");

// Only top-level Office content streams are readable. Names are keys into an
// in-memory table, never paths. Reject cycles, aliased stream sectors, partial
// allocations and unsupported/encrypted compound documents.
function compound(bytes,current) {
  if (signature(bytes)!=="ole" || bytes.length<512) throw Error();
  const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16=i=>data.readUInt16LE(i),u32=i=>data.readUInt32LE(i);
  const version=u16(26), page=2**u16(30);
  if (u16(28)!==65534 || u16(32)!==6 || u32(56)!==4096 ||
      !(version===3 && page===512 || version===4 && page===4096) || data.length%page) throw Error();
  const count=data.length/page-1, per=page/4;
  const sector=i=>{
    if (!Number.isInteger(i) || i<0 || i>=count || !current()) throw Error();
    return data.subarray((i+1)*page,(i+2)*page);
  };
  const fat=[], taken=new Set(), miniTaken=new Set();
  const take=(set,n)=>{if (set.has(n)) throw Error();set.add(n);};
  const nFat=u32(44);
  if (!nFat || nFat>Math.ceil(count/per)+1) throw Error();
  const fatPage=i=>{take(taken,i);fat.push(sector(i));};
  for (let i=0;i<109 && fat.length<nFat;i++) fatPage(u32(76+i*4));
  let at=u32(68);
  for (let i=0;i<u32(72);i++) {
    take(taken,at);
    const extra=sector(at);
    for (let k=0;k<per-1 && fat.length<nFat;k++) fatPage(extra.readUInt32LE(k*4));
    at=extra.readUInt32LE(page-4);
  }
  if (fat.length!==nFat) throw Error();
  let mini,small;
  function chain(start,size,short=false) {
    if (size===0) return Buffer.alloc(0);
    if (size>bytes.length) throw Error();
    const max=short? Math.floor(small.length/64):count;
    const parts=[],unit=short?64:page;
    let i=start;
    while (i!==0xfffffffe) {
      if (i>=max || !current() || parts.length*unit>=(size || bytes.length)) throw Error();
      take(short?miniTaken:taken,i);
      parts.push(short ? small.subarray(64*i,64*i+64) : sector(i));
      i=short?mini.readUInt32LE(i*4):fat[Math.floor(i/per)].readUInt32LE(i%per*4);
    }
    if (size && parts.length*unit<size) throw Error();
    return Buffer.concat(parts,size);
  }
  const dir=chain(u32(48));
  function record(i) {
    const row=dir.subarray(128*i,128*(i+1));
    const n=row.readUInt16LE(64);
    if (n<2 || n>64 || n%2) throw Error();
    const name=row.toString("utf16le",0,n-2);
    if (!name || name.includes("\0") || version===4 && row.readUInt32LE(124)) throw Error();
    return {name,type:row[66],start:row.readUInt32LE(116),size:row.readUInt32LE(120),
      child:row.readUInt32LE(76),left:row.readUInt32LE(68),right:row.readUInt32LE(72)};
  }
  const root=record(0);
  if (root.type!==5) throw Error();
  mini=chain(u32(60),u32(64)*page);
  small=chain(root.start,root.size);
  const stack=[root.child], seen=new Set(), entries=new Map();
  while (stack.length) {
    const i=stack.pop();
    if (i===0xffffffff) continue;
    take(seen,i);
    const node=record(i);
    if (entries.has(node.name) || /^(?:_VBA_PROJECT_CUR|VBA|Macros|EncryptionInfo|EncryptedPackage)$/i.test(node.name)) throw Error();
    if (node.type===2) entries.set(node.name,node);
    stack.push(node.left,node.right);
  }
  return {has:name=>entries.has(name), read(name) {
    const r=entries.get(name);
    if (!r || !r.size) throw Error();
    return chain(r.start,r.size,r.size<4096);
  }};
}

module.exports = { compound };
