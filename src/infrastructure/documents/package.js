"use strict";

// OOXML parts stay in memory. Read only requested entries, never extract a
// path to disk or evaluate a relationship, macro, formula or external entity.
function archive(bytes, current) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = i => view.getUint32(i,true), u16 = i => view.getUint16(i,true);
  const utf8 = new TextDecoder("utf-8", { fatal:true });
  const entries = new Map();
  let end = bytes.length - 22;
  while (end >= Math.max(0,bytes.length - 65557) && u32(end) !== 0x06054b50) end--;
  if (end < 0 || u32(end) !== 0x06054b50 || u16(end + 20) + end + 22 !== bytes.length ||
      u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) throw Error();
  const count = u16(end + 10), central = u32(end + 16);
  if (!count || count > 32768 || central + u32(end + 12) !== end) throw Error();
  let offset = central, remaining = 192 * 1024 * 1024;
  for (let i = 0; i < count; i++) {
    if (u32(offset) !== 0x02014b50 || (u16(offset + 8) & 1)) throw Error();
    const method = u16(offset + 10), compressed = u32(offset + 20), size = u32(offset + 24);
    const n = u16(offset + 28), start = u32(offset + 42);
    const name = utf8.decode(bytes.subarray(offset+46,offset+46+n));
    if (!n || n > 1024 || /^[\\/]|\\|\0|(?:^|\/)\.\.(?:\/|$)|vbaProject\.bin$/i.test(name) || entries.has(name)) throw Error();
    entries.set(name, { start, compressed, size, method, crc:u32(offset+16) });
    offset += 46 + n + u16(offset + 30) + u16(offset + 32);
  }
  if (offset !== end || !entries.has("[Content_Types].xml") && !(entries.has("content.xml") && entries.has("META-INF/manifest.xml"))) throw Error();
  async function read(name,limit = 24 * 1024 * 1024) {
    if (!current() || !entries.has(name)) throw Error();
    const { start, compressed, size, method, crc } = entries.get(name);
    if (!size || size > limit || (remaining -= size) < 0 ||
        u32(start) !== 0x04034b50 || u16(start+8) !== method || ![0,8].includes(method) || (u16(start+6) & 1)) throw Error();
    const pos = start + 30 + u16(start + 26) + u16(start + 28);
    if (pos + compressed > central || utf8.decode(bytes.subarray(start+30,start+30+u16(start+26))) !== name) throw Error();
    const part = bytes.subarray(pos,pos+compressed);
    let result = part;
    if (method === 8) {
      result = new Uint8Array(size);
      const reader = new Blob([part]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      let length = 0;
      try {
        for (;;) {
          const {done,value} = await reader.read();
          if (done) break;
          if (!current() || length + value.length > size) throw Error();
          result.set(value,length);
          length += value.length;
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (length !== size) throw Error();
    }
    if (!current() || result.length !== size || checksum(result) !== crc) throw Error();
    return result;
  }
  async function source(name) {
    const result = await read(name,64*1024*1024);
    const source = utf8.decode(result);
    if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw Error();
    return source;
  }
  function parse(source) {
    if (source.length > 24000000 || !current()) throw Error();
    const doc = new DOMParser().parseFromString(source,"application/xml");
    if (doc.getElementsByTagName("parsererror").length || doc.getElementsByTagName("*").length > 500000) throw Error();
    return doc;
  }
  const xml = async name => parse(await source(name));
  return { xml, read, source, parse, names:() => Array.from(entries.keys()), has:name => entries.has(name) };
}

const table = Array.from({length:256}, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
function checksum(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return ~crc >>> 0;
}

function all(node, tag) { return Array.from(node.getElementsByTagNameNS("*",tag)); }
function strings(node) { return all(node,"t").map(t => t.textContent).join(""); }


function attr(node,name) {
  return node?.getAttribute(name) ?? (node && Array.from(node.attributes).find(a => a.localName === name)?.value);
}
function first(node,name) { return node?.getElementsByTagNameNS("*",name)[0]; }
function child(node,name) { return node && Array.from(node.children).find(c => c.localName === name); }
function rid(node) {
  return node && Array.from(node.attributes).find(a => a.localName === "id" && a.namespaceURI?.endsWith("/relationships"))?.value;
}

async function relations(pkg,part) {
  const parts = part.split("/"), file = parts.pop();
  const rels = parts.concat("_rels",file+".rels").join("/");
  const map = new Map();
  if (!pkg.has(rels)) return map;
  const doc = await pkg.xml(rels);
  for (const rel of all(doc,"Relationship")) {
    if (/^external$/i.test(attr(rel,"TargetMode"))) continue;
    const id = attr(rel,"Id");
    const target = attr(rel,"Target");
    if (!id || !target || /[:?#\\%\u0000-\u001f]|\/\//.test(target)) continue;
    const resolved = target.startsWith("/") ? [] : parts.slice();
    for (const segment of target.split("/")) {
      if (segment === "..") {
        if (!resolved.length) throw Error();
        resolved.pop();
      } else if (segment && segment !== ".") resolved.push(segment);
    }
    const path = resolved.join("/");
    if (map.has(id)) throw Error();
    if (pkg.has(path)) map.set(id,path);
  }
  return map;
}

function picture(node,refs) {
  const blip = first(node,"blip");
  const path = refs.get(attr(blip,"embed"));
  if (!path || !/^(?:word|ppt|xl)\/media\/[^/]+\.(?:jpe?g|png|bmp|webp|gif|avif)$/i.test(path)) return;
  const rect = first(node,"srcRect");
  const crop = {};
  if (rect) for (const side of ["l","r","t","b"]) {
    const n = Number(attr(rect,side))/100000;
    if (n > 0 && n < 1) crop[side] = n;
  }
  return {path,crop};
}

module.exports = { archive, checksum, all, strings, attr, first, child, rid, relations, picture };
