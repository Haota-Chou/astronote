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
  if (!count || count > 8192 || central + u32(end + 12) !== end) throw Error();
  let offset = central, remaining = 48 * 1024 * 1024;
  for (let i = 0; i < count; i++) {
    if (u32(offset) !== 0x02014b50 || (u16(offset + 8) & 1)) throw Error();
    const method = u16(offset + 10), compressed = u32(offset + 20), size = u32(offset + 24);
    const n = u16(offset + 28), start = u32(offset + 42);
    const name = utf8.decode(bytes.subarray(offset+46,offset+46+n));
    if (!n || n > 1024 || /^[\\/]|\\|\0|(?:^|\/)\.\.(?:\/|$)|vbaProject\.bin$/i.test(name) || entries.has(name)) throw Error();
    entries.set(name, { start, compressed, size, method, crc:u32(offset+16) });
    offset += 46 + n + u16(offset + 30) + u16(offset + 32);
  }
  if (offset !== end || !entries.has("[Content_Types].xml")) throw Error();
  async function xml(name) {
    if (!current() || !entries.has(name)) throw Error();
    const { start, compressed, size, method, crc } = entries.get(name);
    if (!size || size > 12 * 1024 * 1024 || (remaining -= size) < 0 ||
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
    const source = utf8.decode(result);
    if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error();
    const doc = new DOMParser().parseFromString(source,"application/xml");
    if (doc.getElementsByTagName("parsererror").length || doc.getElementsByTagName("*").length > 250000) throw Error();
    return doc;
  }
  return { xml, has:name => entries.has(name) };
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

// Word uses namespace prefixes for revisions. CSS tag selectors on
// unqualified "del" also miss deleted text in nested runs.
function omitted(node, stop) {
  for (let el = node.parentElement; el && el !== stop; el = el.parentElement) {
    if (["del","moveFrom","p"].includes(el.localName)) return true;
  }
  return false;
}

function paragraphs(doc) {
  const lines = [];
  for (const p of all(doc,"p")) {
    if (omitted(p,doc.documentElement)) continue;
    const line = [];
    for (const node of all(p,"*")) {
      if (!["t","tab","br"].includes(node.localName) || omitted(node,p)) continue;
      if (node.localName === "t") line.push(node.textContent);
      else if (node.localName === "tab") line.push("\t");
      else if (node.localName === "br") line.push("\n");
    }
    if (line.length) lines.push(line.join(""));
  }
  return lines.join("\n");
}

function worksheet(doc, shared) {
  const lines = [];
  let total = 0;
  for (const row of all(doc,"row")) {
    if (/^(1|true)$/i.test(row.getAttribute("hidden"))) continue;
    const cells = [];
    for (const c of all(row,"c")) {
      const type = c.getAttribute("t");
      const raw = all(c,"v")[0]?.textContent;
      const value = type === "inlineStr" ? strings(c) : type === "s" ? shared[Number(raw)] :
        type === "b" ? raw === "1" ? "TRUE" : "FALSE" : raw;
      if (!value) continue;
      const entry = (c.getAttribute("r") || "") + "=" + value;
      if ((total += entry.length) > 4000000) throw Error();
      cells.push(entry);
    }
    if (cells.length) lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

async function officeSource(kind, bytes, current) {
  const { xml, has } = archive(bytes,current);
  if (kind === "docx") {
    const doc = await xml("word/document.xml");
    if (doc.documentElement.localName !== "document") throw Error();
    const text = paragraphs(doc);
    return {kind, count:1, text:() => text};
  }
  const slides = kind === "pptx", dir = slides ? "ppt" : "xl", name = slides ? "presentation.xml" : "workbook.xml";
  const root = await xml(dir + "/" + name);
  const rels = await xml(dir + "/_rels/" + name + ".rels");
  const paths = new Map();
  for (const rel of all(rels,"Relationship")) {
    if (rel.getAttribute("TargetMode") === "External") continue;
    const target = rel.getAttribute("Target") || "";
    const path = target.startsWith("/") ? target.slice(1) : dir + "/" + target;
    if (slides ? /^ppt\/slides\/slide\d+\.xml$/.test(path) : /^xl\/worksheets\/sheet\d+\.xml$/.test(path)) paths.set(rel.getAttribute("Id"),path);
  }
  const ordered = [], names = [];
  for (const part of all(root,slides ? "sldId" : "sheet")) {
    const id = Array.from(part.attributes).find(a => a.localName === "id" && a.namespaceURI?.endsWith("/relationships"))?.value;
    if (!slides && /^(hidden|veryHidden)$/.test(part.getAttribute("state") || "")) continue;
    if (!paths.has(id)) throw Error();
    ordered.push(paths.get(id));
    if (!slides) names.push((part.getAttribute("name") || "").slice(0,120));
  }
  if (!ordered.length) throw Error();
  const shared = !slides && has("xl/sharedStrings.xml") ? all(await xml("xl/sharedStrings.xml"),"si").map(strings) : [];
  return {kind, count:ordered.length, names:slides ? null : names, async text(i) {
    const doc = await xml(ordered[i-1]);
    return slides ? paragraphs(doc) : worksheet(doc,shared);
  }};
}

module.exports = { officeSource };
