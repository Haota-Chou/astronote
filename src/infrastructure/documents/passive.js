"use strict";

const { archive, checksum, all, attr } = require("./package.js");
const { imageInfo } = require("./canvas.js");
const { privateText } = require("../../core/private-text.js");

// The office process never sees the original download, ZIP offsets, names
// from a filesystem, embedded packages, remote relationships or executable
// content. Repack only inspected XML and raster parts with fresh headers.
function storedPackage(parts) {
  let offset = 0;
  const bodies = [], directory = [];
  for (const [name,bytes] of parts) {
    const filename = Buffer.from(name,"ascii");
    const hdr = Buffer.alloc(30 + filename.length);
    hdr.writeUInt32LE(0x04034b50);
    hdr.writeUInt16LE(20,4);
    hdr.writeUInt32LE(checksum(bytes),14);
    hdr.writeUInt32LE(bytes.length,18); hdr.writeUInt32LE(bytes.length,22);
    hdr.writeUInt16LE(filename.length,26);
    filename.copy(hdr,30);
    const item = Buffer.alloc(46 + filename.length);
    item.writeUInt32LE(0x02014b50); item.writeUInt16LE(20,4);
    hdr.copy(item,6,4,30);
    item.writeUInt32LE(offset,42);
    filename.copy(item,46);
    offset += hdr.length + bytes.length;
    bodies.push(hdr,bytes);
    directory.push(item);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length,8); end.writeUInt16LE(parts.length,10);
  end.writeUInt32LE(directory.reduce((n,p) => p.length+n,0),12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...bodies,...directory,end]);
}

function internalPart(name,target,pkg) {
  if (!target || !/^[A-Za-z0-9._/-]+$/.test(target) || target.includes("//")) return false;
  const parts = target[0] === "/" ? [] : name.split("/").slice(0,-2);
  for (const bit of target.split("/")) {
    if (bit === "..") {
      if (!parts.length) return false;
      parts.pop();
    } else if (bit && bit !== ".") parts.push(bit);
  }
  return pkg.has(parts.join("/"));
}

function inspectXml(doc,name,pkg) {
  for (const node of all(doc,"*")) {
    const key = node.localName;
    if (/^(?:altChunk|object|oleObject|oleObj|control|controls|script|macro|activex|attachedTemplate|mailMerge|dataBinding|externalLink|externalData|externalReference|ddeLink|webPr|connection|queryTable|subDoc|audioFile|videoFile|hlinkClick|hlinkHover|embedRegular|del|moveFrom|vanish|webHidden|include|formula\d*|definedName)$/i.test(key)) return false;
    if (key === "Relationship") {
      if (attr(node,"TargetMode") && attr(node,"TargetMode") !== "Internal" ||
          !internalPart(name,attr(node,"Target"),pkg)) return false;
      if (/printerSettings$/i.test(attr(node,"Type"))) { node.remove(); continue; }
    }
    if (key === "sheet" && /hidden/i.test(attr(node,"state"))) return false;
    if (["row","col"].includes(key) && /^(true|1)$/i.test(attr(node,"hidden"))) return false;
    if (key === "f" && (!/\/charts\//.test(name) || !/^[^:/\\[\]()"<>!?]{1,34}!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?$/.test(node.textContent))) return false;
    if (["instrText","fldSimple"].includes(key) && !/^\s*(?:PAGE|NUMPAGES)\s*$/i.test(attr(node,"instr") || node.textContent)) return false;
    for (const a of node.attributes) {
      if (a.namespaceURI === "http://www.w3.org/2000/xmlns/") continue;
      if (/^(?:href|src|link|macro|action|codebase|base|onload|onclick|dataSource|sourceFileName)$/i.test(a.localName) ||
          /(?:javascript|vbscript|file|smb|vnd\.sun\.star\.script|macro|data|ftp):|\\\\|(?:macroEnabled|vbaProject|activeX|oleObject|externalLink)/i.test(a.value)) return false;
      if (/https?:\/\//i.test(a.value) && !/^https?:\/\/(?:schemas\.(?:openxmlformats\.org|microsoft\.com)|purl\.oclc\.org|www\.w3\.org|purl\.org)\//i.test(a.value)) return false;
    }
  }
  return true;
}

async function passivePackage(kind,bytes,current) {
  const root = {docx:"word/document.xml",pptx:"ppt/presentation.xml",xlsx:"xl/workbook.xml"}[kind];
  if (!root || bytes.length > 48*1024*1024) return;
  const pkg = archive(bytes,current);
  const names = pkg.names(), parts = [], seen = new Set();
  if (!pkg.has(root) || !pkg.has("_rels/.rels") || names.length>3000) return;
  let size=0;
  for (const name of names) {
    if (!current() || seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    if (name.endsWith("/") || /^(?:ppt|word|xl)\/printerSettings\/printerSettings\d+\.bin$/.test(name)) continue;
    if (name !== "[Content_Types].xml" && !/^(?:_rels|ppt|word|xl|customXml|docProps)\/[A-Za-z0-9._/-]+$/.test(name)) return;
    if (/\/(?:embeddings|externalLinks|activeX|macros|connections|customUI|webextensions|vba|oleObjects)/i.test(name)) return;
    let data;
    if (/\.(?:xml|rels)$/.test(name)) {
      const xml = await pkg.source(name);
      if (xml.length > 8000000 || /<\?(?!xml\s)/i.test(xml)) return;
      const doc = pkg.parse(xml);
      if (!inspectXml(doc,name,pkg) || privateText(doc.documentElement.textContent)) return;
      data = Buffer.from(new XMLSerializer().serializeToString(doc.documentElement),"utf8");
    } else if (/\.(?:png|jpe?g|gif|bmp)$/i.test(name)) {
      data = await pkg.read(name);
      const image = imageInfo(data);
      if (image.kind !== name.split(".").at(-1).toLowerCase().replace(/^jpg$/,"jpeg")) return;
    } else return;
    if ((size+=data.length) > 64*1024*1024) return;
    parts.push([name,data]);
  }
  if (current()) return storedPackage(parts);
}

module.exports = { passivePackage };
