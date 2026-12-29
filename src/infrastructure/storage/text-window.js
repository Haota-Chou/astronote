"use strict";

const fs = require("fs");
const { createHash } = require("crypto");
const { privateText } = require("../../core/vault-operations.js");
const { decodeText, signature } = require("../documents/text.js");

const blockSize = 128*1024;
const windowSize = 12000;
const validText = text => !/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f\ufffd]/.test(text);
const issues = {
  not_text:"Binary or unsupported text encoding. Use the appropriate document or image reader.",
  protected_text:"Sensitive content was withheld. Do not use other tools to retrieve it.",
  invalid_cursor:"The requested position or search term is invalid.",
  changed_file:"The file changed. Read it again before continuing.",
  stopped:"Reading was stopped or access ended.",
  inaccessible:"The file is unavailable or linked."
};
const issue = code => ({code,error:issues[code]});
function locator(args,revision) {
  const {offset=0,query} = args;
  if (!Number.isSafeInteger(offset) || offset<0 || query !== undefined &&
    (typeof query !== "string" || !query.trim() || query.length > 160 || /[\u0000-\u001f]/.test(query))) return issue("invalid_cursor");
  if (args.revision != null && args.revision !== revision) return issue("changed_file");
  const pattern = query ? new RegExp(query.replace(/[.*+?^$()|[\]\\{}]/g,"\\$&"),"iu") : null;
  return {offset,query,pattern,revision};
}
function lines(s,end) {
  let count = 0;
  for (let i=s.indexOf("\n");i>=0 && i<end;i=s.indexOf("\n",i+1)) count++;
  return count;
}

// Offset, next and match always use UTF-16 positions, including for files
// decoded from multibyte encodings. The line points at the match if present.
function section(raw,where,base,firstLine,final,encoding) {
  const {offset,query,pattern,revision} = where;
  const start = Math.max(0,offset-base);
  if (start > raw.length) return final ? issue("invalid_cursor") : null;
  if (start && /[\udc00-\udfff]/.test(raw[start])) return issue("invalid_cursor");
  const found = pattern ? raw.slice(start).search(pattern) : 0;
  if (found < 0) return final ? {matched:false,encoding,revision,searched:[offset,base+raw.length]} : null;
  const match = start+found;
  let from = Math.max(start,match-1000);
  if (from > start && /[\udc00-\udfff]/.test(raw[from])) from--;
  let end = Math.min(raw.length,from+windowSize);
  if (!final && end+256 >= raw.length) return null;
  if (end < raw.length && /[\ud800-\udbff]/.test(raw[end-1])) end--;
  if (privateText(raw.slice(Math.max(0,from-1024),end+256))) {
    return {...issue("protected_text"),...(end<raw.length || !final ? {next:{offset:base+end,revision}} : {})};
  }
  const next = {offset:base+end,...(revision ? {revision} : {})};
  return {text:raw.slice(from,end),offset:base+from,line:firstLine+lines(raw,match),encoding,
    ...(revision ? {revision} : {}),...(final ? {length:base+raw.length} : {}),
    ...(pattern ? {matched:true,match:base+match,nextMatch:{offset:base+match+query.length,query,...(revision ? {revision} : {})}} : {}),
    ...(end<raw.length || !final ? {next,truncated:true} : {})};
}

function windowFromText(text,args = {},revision,encoding="utf-8") {
  const where = locator(args,revision);
  if (where.error) return where;
  if (typeof text !== "string" || !validText(text) || /^(?:%PDF-|GIF8[79]a|Rar!|SQLite format 3|!<arch>)/.test(text))
    return issue("not_text");
  return section(text,where,0,1,true,encoding);
}

// Cache only sparse byte/character positions, never note text. A replacement,
// edit or changed size invalidates all cursors for that file.
const checkpoints = new Map();
function fingerprint(p,st) {
  if (typeof createHash !== "function") return undefined;
  return createHash("sha256").update([p,st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs].join("\0")).digest("hex").slice(0,24);
}
function decoderFor(bytes) {
  if (signature(bytes)) return null;
  const wide = bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 254 && bytes[1] === 255;
  if (!wide && !bytes.subarray(0,4096).includes(0)) {
    try {
      new TextDecoder("utf-8",{fatal:true}).decode(bytes,{stream:true});
      return "utf-8";
    } catch (_) { /* Chinese legacy text is checked by decodeText below. */ }
  }
  for (let cut=0;cut<4;cut++) {
    try { return decodeText(bytes.subarray(0,bytes.length-cut)).encoding; }
    catch (_) { /* A sample may stop mid-character. Try the preceding byte. */ }
  }
  return null;
}
async function streamWindow(handle,stat,where,current) {
  const {revision,offset} = where;
  let points = checkpoints.get(revision) || [];
  const anchor = points.findLast(a => a.chars+1024 <= offset);
  let position = anchor?.byte || 0, base = anchor?.chars || 0, line = anchor?.line || 1;
  let raw = "", encoding = anchor?.encoding, decoder, byte = position, block = Buffer.allocUnsafe(blockSize);
  while (position < stat.size && current()) {
    const remaining = Math.min(blockSize,stat.size-position);
    const part = await handle.read(block,0,remaining,position);
    if (!current()) return issue("stopped");
    if (!part.bytesRead) return issue("changed_file");
    position += part.bytesRead;
    const bytes = block.subarray(0,part.bytesRead), final = position === stat.size;
    if (!decoder) {
      encoding ||= decoderFor(bytes);
      if (!encoding) return issue("not_text");
      decoder = new TextDecoder(encoding.split(" ")[0],{fatal:true,ignoreBOM:!!anchor});
      if (!anchor) byte = bytes[0]===239 && bytes[1]===187 && bytes[2]===191 ? 3 :
        encoding.startsWith("utf-16") && [254,255].includes(bytes[0]) && [254,255].includes(bytes[1]) ? 2 : 0;
    }
    let text;
    try { text = decoder.decode(bytes,{stream:!final}); } catch (_) { return issue("not_text"); }
    if (!validText(text)) return issue("not_text");
    raw += text;
    const result = section(raw,where,base,line,final,encoding);
    if (result) return result;
    // Retain the beginning of a cross-block match and enough context either
    // side to check privacy markers and compute an accurate one-based line.
    let drop = Math.max(0,raw.length-windowSize-3072);
    if (drop && /[\ud800-\udbff]/.test(raw[drop-1])) drop--;
    if (drop) {
      line += lines(raw,drop);
      if (encoding === "utf-8" || encoding.startsWith("utf-16")) {
        byte += encoding === "utf-8" ? Buffer.byteLength(raw.slice(0,drop)) : 2*drop;
        if (revision && (points.at(-1)?.chars ?? -Infinity)+blockSize <= base+drop) {
          points.push({byte,chars:base+drop,line,encoding});
          if (points.length > 2048) points = points.filter((_,i) => i%2 === 0);
          if (!checkpoints.has(revision) && checkpoints.size >= 32) checkpoints.delete(checkpoints.keys().next().value);
          checkpoints.set(revision,points);
        }
      }
      base += drop; raw = raw.slice(drop);
    }
  }
  return issue("stopped");
}

// The caller validates the workspace root. This layer additionally verifies
// identity before, during and after a read, and never decodes a known binary.
async function readTextWindow(absPath,args = {},current = () => true) {
  let handle;
  try {
    if (!current()) return issue("stopped");
    const before = await fs.promises.lstat(absPath);
    const regular = s => s.isFile() && s.nlink === 1 && !s.isSymbolicLink?.();
    if (!regular(before)) return issue("inaccessible");
    const revision = fingerprint(absPath,before);
    const where = locator(args,revision);
    if (where.error) return where;
    const same = s => regular(s) && fingerprint(absPath,s) === revision;
    if (!current()) return issue("stopped");
    let value;
    if (before.size > blockSize) {
      handle = await fs.promises.open(absPath,"r");
      if (!same(await handle.stat())) return issue("changed_file");
      value = await streamWindow(handle,before,where,current);
      if (!same(await handle.stat())) return issue("changed_file");
    } else {
      const data = await fs.promises.readFile(absPath);
      if (typeof data === "string") value = windowFromText(data,args,revision);
      else if (data.length !== before.size) return issue("changed_file");
      else if (!data.length) value = windowFromText("",args,revision);
      else {
        let parsed;
        try { parsed = decodeText(data); } catch (_) { return issue("not_text"); }
        value = windowFromText(parsed.text,args,revision,parsed.encoding);
      }
    }
    if (!current()) return issue("stopped");
    if (!same(await fs.promises.lstat(absPath))) return issue("changed_file");
    return current() ? value : issue("stopped");
  } catch (_) { return issue("inaccessible"); }
  finally { if (handle) await handle.close().catch(()=>{}); }
}

module.exports = { readTextWindow, windowFromText };
