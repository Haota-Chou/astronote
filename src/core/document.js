"use strict";

const documentLimit = 24 * 1024 * 1024;
function documentKind(path) {
  if (typeof path !== "string") return "";
  try {
    const local = /^https?:\/\//i.test(path) ? decodeURIComponent(new URL(path).pathname) : path;
    return /\.(pdf|docx|pptx|xlsx|csv)$/i.exec(local)?.[1].toLowerCase() || "";
  } catch (_) { return ""; }
}

function documentArguments(arg) {
  return (arg.page === undefined || Number.isSafeInteger(arg.page) && arg.page >= 1 && arg.page <= 100000) &&
    (arg.offset === undefined || Number.isSafeInteger(arg.offset) && arg.offset >= 0 && arg.offset <= 4000000) &&
    (arg.query === undefined || typeof arg.query === "string" && !!arg.query.trim() && arg.query.length <= 160 && !/[\u0000-\u001f]/.test(arg.query));
}

// Cursor positions are UTF-16 offsets in extracted text, never byte offsets.
// Search a bounded batch and report exactly where the next batch starts.
async function documentPage(source, args, current) {
  if (!documentArguments(args)) return { error: "Invalid page, offset or query." };
  const { kind, count } = source;
  const page = args.page || 1, offset = args.offset || 0;
  const query = args.query?.trim();
  const base = { kind, pages: count, ...(source.names ? { sheets: source.names.slice(0, 80) } : {}) };
  if (page > count) return { ...base, error: "Page outside this document." };
  const end = Math.min(count, page + (query ? 24 : 0));
  let empty = 0;
  for (let i = page; i <= end; i++) {
    if (!current()) return { error: "Stopped." };
    const raw = await source.text(i);
    if (!current()) return { error: "Stopped." };
    const start = i === page ? offset : 0;
    if (start > raw.length) return { ...base, error: "Offset outside this page." };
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
      ...(query ? { match:start + found } : {}),
      text:raw.slice(from,to), ...(empty && !raw.trim() ? { warning:"No extractable text on this page. It may be a scan." } : {}),
      ...(to < raw.length ? { truncated:true, next:{page:i,offset:to} } : i < count ? { next:{page:i + 1} } : {})
    };
  }
  return { ...base, matched:false, searched:[page,end], pagesWithoutText:empty, ...(end < count ? {next:{page:end+1}} : {}) };
}

module.exports = { documentLimit, documentKind, documentArguments, documentPage };
