"use strict";

const { openMarkdown } = require("../editor.js");
const { noteRange } = require("../../core/vault-links.js");
const { extension, invalidNote, privateText } = require("../../core/vault-operations.js");
const { assertAllowed, assertTarget, noteLimit } = require("../../core/review/vault.js");
const { noteRevision } = require("../note-reference.js");
const { target } = require("./vault-files.js");
const { readTextWindow, windowFromText } = require("./text-window.js");

const protectedNote = () => ({code:"protected",error:"Binary, invalid or sensitive text. No note content was returned."});
const changed = () => ({code:"changed_file",error:"The note changed. Read the new version before continuing."});

// Preserve line breaks and UTF-16 offsets so a masked line cannot shift anchors.
// Multiline keys and ambiguous matches fail closed instead of returning pieces.
function maskNote(value) {
  if (invalidNote(value)) return null;
  if (!privateText(value)) return value;
  if (/-----BEGIN [\w ]*PRIVATE KEY-----/i.test(value)) return null;
  const masked = value.replace(/[^\r\n]+/g,line=>privateText(line) ? "█".repeat(line.length) : line);
  return privateText(masked) ? null : masked;
}

function section(app,file,heading) {
  const meta = app.metadataCache.getFileCache(file);
  const range = noteRange(meta,heading);
  if (!range) return null;
  const block = heading.startsWith("^") && meta.blocks?.[heading.slice(1)]?.position;
  const start = block ? block.start : meta.headings?.find(h=>h.position.start.line === range.start)?.position.start;
  const end = block ? block.end : meta.headings?.find(h=>h.position.start.line === range.end)?.position.start;
  if (!Number.isSafeInteger(start?.offset) || range.end !== undefined && !Number.isSafeInteger(end?.offset)) return null;
  return {start:start.offset,end:end?.offset ?? Infinity,line:range.start+1};
}

async function readVaultText(env,file,args = {}) {
  const {app,allowed} = env;
  const path = file.path, kind = extension(path);
  if (args.page && args.page !== 1) return {error:"A plain text note has one page. Use the character offset to continue."};
  const {check,stat,file:actual} = await target(env,path);
  assertTarget(actual === file && (kind === "md" || kind === "txt"));
  const range = args.heading && section(app,file,args.heading);
  if (args.heading && !range) return {error:"Heading or block missing or ambiguous. Use outline to check."};
  const start = range?.start || 0, end = range?.end ?? Infinity;
  const offset = start+(args.offset || 0);
  if (!Number.isSafeInteger(offset) || offset > end) return {error:"Offset outside this section."};
  const params = {offset,query:args.query,revision:args.revision};
  const editor = openMarkdown(app,file)?.editor;
  const current = () => allowed() && file.path === path && app.vault.getAbstractFileByPath(path) === file &&
    openMarkdown(app,file)?.editor === editor;
  let data, masked = false;
  if (editor || kind === "md" && stat.size <= noteLimit) {
    const raw = editor ? editor.getValue() : await app.vault.read(file);
    if (!current()) return changed();
    const text = maskNote(raw);
    if (text === null) return protectedNote();
    masked = raw !== text;
    const revision = noteRevision(path,raw);
    if (args.revision && args.revision !== revision) return changed();
    data = await windowFromText(text,params,revision,"utf-8");
    if (editor && editor.getValue() !== raw) return changed();
  } else data = await readTextWindow(check.absPath,params,current);
  assertAllowed(allowed);
  if (!current()) return changed();
  if (data.error) return data;
  const result = {path,kind,page:1,pages:1,...data,...(masked ? {redacted:true} : {})};
  if (data.text !== undefined && (invalidNote(data.text) || privateText(data.text))) return protectedNote();
  if (!range) return result;
  result.heading = args.heading;
  if (data.match >= end || args.query && data.match !== undefined && data.match + args.query.trim().length > end)
    return {path,kind,page:1,pages:1,heading:args.heading,matched:false,revision:data.revision};
  if (data.text !== undefined) {
    const from = Math.max(start,data.offset), to = Math.min(end,data.offset+data.text.length);
    result.text = data.text.slice(from-data.offset,Math.max(0,to-data.offset));
    result.offset = from-start;
    if (data.match !== undefined) result.match -= start;
    if (!args.query && !args.offset) result.line = range.line;
  }
  if (data.nextMatch?.offset !== undefined) {
    if (data.nextMatch.offset >= end) delete result.nextMatch;
    else result.nextMatch = {...data.nextMatch,offset:data.nextMatch.offset-start};
  }
  if (data.searched) result.searched = data.searched.map(pos=>Math.min(pos,end)-start);
  if (data.length !== undefined) result.length = Math.min(data.length,end)-start;
  if (data.next?.offset >= end) {
    delete result.next;
    delete result.truncated;
  } else if (data.next?.offset !== undefined) result.next = {...data.next,offset:data.next.offset-start};
  return result;
}

module.exports = { maskNote, readVaultText };
