"use strict";

const { privateText } = require("./private-text.js");

// Compressed document bytes. Individual decoded parts, pixels and text
// excerpts have their own budgets. Never silently read only a binary prefix.
const documentLimit = 96 * 1024 * 1024;
const textLimit = 128 * 1024 * 1024;
const imageKinds = ["jpg","jpeg","png","webp","gif","bmp","avif"];
function documentKind(path) {
  if (typeof path !== "string") return "";
  try {
    const remote = /^https?:\/\//i.test(path);
    const local = remote ? decodeURIComponent(new URL(path).pathname) : path;
    const ext = /\.([a-z0-9]+)$/i.exec(local)?.[1].toLowerCase();
    // Keep direct web transport narrower than explicitly selected local files.
    if (["pdf","docx","pptx","xlsx","csv"].includes(ext)) return ext;
    if (remote) return "";
    if (["ppt","xls","doc","tsv","txt","odt","odp","ods",...imageKinds].includes(ext)) return ext;
    return "";
  } catch (_) { return ""; }
}

function documentArguments(arg) {
  return (arg.page === undefined || Number.isSafeInteger(arg.page) && arg.page >= 1 && arg.page <= 100000) &&
    (arg.offset === undefined || Number.isSafeInteger(arg.offset) && arg.offset >= 0 && arg.offset <= textLimit) &&
    (arg.query === undefined || typeof arg.query === "string" && !!arg.query.trim() && arg.query.length <= 160 && !/[\u0000-\u001f]/.test(arg.query));
}

// A generic read can omit a locator from the question. Honor one explicit
// page next to the exact file. Never choose a file or override tool arguments.
function requestedPage(question,path) {
  if (typeof question !== "string" || question.length > 4096 || typeof path !== "string") return;
  const kind = documentKind(path);
  if (!["pdf","pptx","xlsx","docx","ppt","xls","doc","odp","ods","odt"].includes(kind) || /https?:\/\/|不要|不用|忽略|跳过|跳過|除了|别读|別讀|\b(?:not|except|skip|ignore|without|never|don[\u2019\x27]t)\b/i.test(question)) return;
  const name = path.split("/").pop().toLowerCase(), text = question.toLowerCase();
  const at = text.indexOf(name);
  if (at < 0 || at && /[\w.-]/.test(text[at-1]) || text.match(/\.(?:pdf|pptx?|xlsx?|docx?|csv|od[pts])\b/g)?.length !== 1) return;
  const before = text.slice(0,at), after = text.slice(at+name.length);
  if ((before+after).match(/\d+/g)?.length !== 1) return;
  const lead = /\b(page|slide|sheet)\s+([1-9]\d{0,5})\s+(?:of|in)\s+$/.exec(before);
  const tail = /^\s*(page|slide|sheet|#page=)\s*([1-9]\d{0,5})(?=[\s,，。.!?？\]]|$)/.exec(after);
  const zh = /^\s*的?\s*第\s*([1-9]\d{0,5})\s*(页|頁|张幻灯片|張投影片|张表|張表|个工作表|個工作表)(?=$|[^\d\-~至到])/.exec(after);
  if (!lead && !tail && !zh) return;
  const type = zh ? zh[2] : (lead || tail)[1];
  const accepted = ["xlsx","xls","ods"].includes(kind) ? ["sheet","张表","張表","个工作表","個工作表"] :
    ["pptx","ppt","odp"].includes(kind) ? ["slide","页","頁","张幻灯片","張投影片"] : ["page","#page=","页","頁"];
  const page = Number(zh ? zh[1] : (lead || tail)[2]);
  if (page <= 100000 && accepted.includes(type)) return page;
}

// Cursor positions are UTF-16 offsets in extracted text, never byte offsets.
// Search a bounded batch and report exactly where the next batch starts.
async function documentPage(source, args, current) {
  if (!documentArguments(args)) return { error: "Invalid page, offset or query." };
  const { kind, count } = source;
  if (source.names?.some(privateText)) return {error:"Protected worksheet name."};
  const page = args.page || 1, offset = args.offset || 0;
  const query = args.query?.trim();
  const base = { kind, pages: count, ...(source.layout ? { layout:source.layout } : {}),
    ...(source.encoding ? { encoding:source.encoding } : {}),
    ...(source.names ? { sheets: source.names.slice(0, 80), ...(count > 80 ? {sheetsListed:80} : {}) } : {}) };
  if (page > count) return { ...base, error: "Page outside this document." };
  const end = Math.min(count, page + (query ? 24 : 0));
  let empty = 0;
  for (let i = page; i <= end; i++) {
    if (!current()) return { error: "Stopped." };
    const raw = await source.text(i);
    if (!current()) return { error: "Stopped." };
    // An excerpt may look harmless even when an image of the same page is not.
    if (privateText(raw)) return {error:"Protected text on this page.",page:i,pages:count};
    const start = i === page ? offset : 0;
    if (start > raw.length || start && /[\uDC00-\uDFFF]/.test(raw[start])) return { ...base, error: "Offset outside this page." };
    if (!raw.trim()) empty++;
    const pattern = query && new RegExp(query.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&"), "iu");
    const found = pattern ? raw.slice(start).search(pattern) : 0;
    if (found < 0) continue;
    let from = start + Math.max(0, found - 1000);
    if (from && /[\uDC00-\uDFFF]/.test(raw[from])) from--;
    let to = Math.min(raw.length, from + 12000);
    if (to < raw.length && /[\uD800-\uDBFF]/.test(raw[to-1])) to--;
    return {
      ...base, page:i, ...(source.names ? {sheet:source.names[i - 1]} : {}), offset:from,
      ...(query ? { match:start + found, nextMatch:{page:i,offset:start + found + query.length,query} } : {}),
      text:raw.slice(from,to), ...(empty && !raw.trim() ? { warning:source.emptyWarning || "No extractable text on this page. It may be a scan." } : {}),
      ...(to < raw.length ? { truncated:true, next:{page:i,offset:to} } : i < count ? { next:{page:i + 1} } : {})
    };
  }
  return { ...base, matched:false, searched:[page,end], pagesWithoutText:empty, ...(end < count ? {next:{page:end+1,query}} : {}) };
}

module.exports = { documentLimit, textLimit, imageKinds, documentKind, documentArguments, requestedPage, documentPage };
