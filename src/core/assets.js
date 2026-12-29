"use strict";

const { publicLocation } = require("./viewer.js");

const assetReads = ["materials","material"];
const assetWrites = ["save_asset","download"];
const readGuide = "materials(frameId?,offset?,query?) lists readable figures, tables, formulas and code. material(ref,offset?) reads one. ";
const saveGuide = "save_asset(ref:assetRef or imageRef,path) creates one in-vault file from a returned artifact. download(ref:w-link or document assetRef,path) saves a listed, readable document. Use the returned extension, provenance and exact new path when embedding. Never overwrite. ";

function assetArguments(a,visual,writable) {
  const only = (...fields) => Object.keys(a).every(k => k === "action" || fields.includes(k));
  if ("frameId" in a && (typeof a.frameId !== "string" || !/^f(?:0|[1-9]\d{0,8})$/.test(a.frameId))) return false;
  if ("offset" in a && (!Number.isSafeInteger(a.offset) || a.offset < 0 || a.offset > 10000000)) return false;
  if ("query" in a && (typeof a.query !== "string" || !a.query.trim() || a.query.length > 160 || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(a.query))) return false;
  if (["materials","links"].includes(a.action)) return only("frameId","offset","query");
  if (typeof a.ref !== "string") return false;
  if (a.action === "material") return /^b[1-9]\d{0,8}$/.test(a.ref) && only("ref","offset","visual") &&
    (!("visual" in a) || visual && typeof a.visual === "boolean");
  if (!writable || !assetWrites.includes(a.action) || !only("ref","path") || typeof a.path !== "string" ||
      a.path.length > 480 || a.path.split("/").some(p => !p || /^[. ]|[. ]$|[|:<>"\\*?\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(p))) return false;
  if (a.action === "download") return /^(?:w[1-9]\d{0,5}-[1-9]\d?|z[1-9]\d{0,8})$/.test(a.ref) && /\.(?:pdf|docx|pptx|xlsx|csv)$/i.test(a.path);
  return /^z[1-9]\d{0,8}$/.test(a.ref) && /\.(?:pdf|docx|pptx|xlsx|csv|png|jpe?g|webp|txt|md)$/i.test(a.path);
}

// Only task-local references can enter the write path. Eviction never reuses
// an ID. Retaining document bytes does not make them a chat text message.
function captureStore(maxBytes = 112*1024*1024,maxCount = 64) {
  const entries = new Map();
  let serial = 0, bytes = 0;
  return {
    put(entry) {
      if (!Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > maxBytes) return null;
      while (entries.size >= maxCount || bytes+entry.size > maxBytes) {
        const first = entries.keys().next().value;
        bytes -= entries.get(first).size;
        entries.delete(first);
      }
      const ref = "z"+(++serial);
      bytes += entry.size;
      entries.set(ref,entry);
      return ref;
    },
    get(ref) { return entries.get(ref); },
    clear() { bytes = 0; entries.clear(); }
  };
}

function portableSource({title,url,page,time}) {
  const name = String(title || "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ")
    .replace(/https?:\/\/[^\s]+/gi,v=>publicLocation(v)).replace(/(?:token|password|cookie|secret|验证码|密码|密钥)\s*[:=：]\s*\S+/gi,"[private]").slice(0,200);
  return [name,publicLocation(url),Number.isSafeInteger(page) && page > 0 ? "p. "+page : "",
    Number.isFinite(time) ? String(Math.round(time*1000)/1000)+" s" : ""].filter(Boolean).join(" · ");
}

// Keep untrusted material inert even with Markdown execution plugins enabled.
// Escaping includes transclusions, block refs, HTML, frontmatter and pipes.
function portableText(material,source) {
  const escape = s => String(s || "").replace(/\s+/g," ").replace(/[^ \p{L}\p{M}\p{N}.,，。·]/gu,c => "&#"+c.codePointAt(0)+";");
  const provenance = "\n\n> "+escape(source)+"\n";
  if (material.kind === "table" && material.rows?.length && material.rows.length <= 2000) {
    const width = material.rows.reduce((w,row) => Math.max(w,row.length),0);
    if (width > 0 && width <= 256 && width*material.rows.length <= 24000) {
      const lines = material.rows.map(row => "| "+Array.from({length:width},(_,i) => escape(row[i])).join(" | ")+" |");
      lines.splice(1,0,"| "+Array(width).fill("---").join(" | ")+" |");
      return lines.join("\n")+provenance;
    }
  }
  const text = material.text || "";
  let size = 3;
  for (const run of text.matchAll(/~{3,}/g)) size = Math.max(size,run[0].length+1);
  const fence = "~".repeat(size);
  return fence+"text\n"+text+"\n"+fence+provenance;
}

module.exports = { assetReads, assetWrites, readGuide, saveGuide, assetArguments, captureStore, portableSource, portableText };
