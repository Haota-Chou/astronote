"use strict";

const { lineChanges } = require("./changes.js");
const { assetKinds, extension, invalidNote, plainVaultPath, privateText } = require("../vault-operations.js");
const { tr } = require("../../i18n/index.js");

const assetLimit = 96 * 1024 * 1024;
const noteLimit = 4000000;
const batchLimit = 96;
const characterLimit = 16000000;

function failure(code,message) {
  const error = new Error(message);
  error.vaultCode = code;
  return error;
}

function assertAllowed(allowed) {
  if (!allowed()) throw failure("stopped","The task ended or vault permissions changed.");
}

function assertTarget(ok) {
  if (!ok) throw failure("conflict","File or editor changed, path is protected, or another file already exists. Review the current files.");
}

function resultError(e) {
  return e?.vaultCode ? {code:e.vaultCode,error:e.message} :
    {code:"unavailable",error:"Obsidian could not complete this operation. Check local storage, files and permissions."};
}

function same(a,b) {
  return a === b || !!(a && b && typeof a === "object" && typeof b === "object" &&
    a.size === b.size && a.hash === b.hash);
}

function isBinary(a) { return !!a && typeof a === "object"; }
function effective(row) { return row.to || !same(row.before,row.after); }

function validateRows(rows,configDir) {
  assertTarget(Array.isArray(rows) && rows.length > 0 && rows.length <= batchLimit);
  const names = new Set();
  let characters = 0, size = 0;
  for (const {path,to,before,after} of rows) {
    for (const name of to === undefined ? [path] : [path,to]) {
      assertTarget(plainVaultPath(name,configDir) && !name.includes("\\") && assetKinds.has(extension(name)) &&
        extension(name) === extension(path) && !names.has(name.toLowerCase()));
      names.add(name.toLowerCase());
    }
    assertTarget((!to || before !== null && after !== null) && (before !== null || after !== null));
    for (const value of [before,after]) {
      if (value === null) continue;
      if (isBinary(value)) {
        assertTarget(extension(path) !== "md" && typeof value.hash === "string" && /^[0-9a-f]{64}$/.test(value.hash) &&
          Number.isSafeInteger(value.size) && value.size >= 0 && value.size <= assetLimit);
      } else {
        assertTarget(typeof value === "string" && ["md","txt","json","csv"].includes(extension(path)) &&
          !invalidNote(value) && !/[\ud800-\udfff]/u.test(value));
        // The next read and any recovery use the byte size on disk.
        if (value.length > noteLimit || value.length > noteLimit / 3 && new TextEncoder().encode(value).length > noteLimit)
          throw failure("limit","A note exceeds the transaction size limit in UTF-8.");
        if (privateText(value)) throw failure("protected","Sensitive material detected. Do not preview or modify this file.");
        characters += value.length;
      }
    }
    if (isBinary(before) || isBinary(after)) {
      assertTarget(before === null || after === null || to && same(before,after));
      size += (before || after).size;
    }
  }
  if (characters > characterLimit || size > assetLimit)
    throw failure("limit","Split this transaction into smaller groups of files.");
}

function reverse(row) {
  return {path:row.to || row.path,...(row.to ? {to:row.path} : {}),before:row.after,after:row.before};
}

function summary(row) {
  const {path,to,before,after} = row;
  const action = to ? "move" : before === null ? "create" : after === null ? "trash" : "edit";
  const length = value => isBinary(value) ? value.size : value?.length || 0;
  return {action,path,...(to ? {to} : {}),before:length(before),after:length(after),
    unit:isBinary(before) || isBinary(after) ? "bytes" : "characters"};
}

function highRisk(row) {
  if (row.after === null) return true;
  if (typeof row.before !== "string" || typeof row.after !== "string" || row.before === row.after) return false;
  const a = row.before.trim(), b = row.after.trim();
  if (b.length < a.length / 2) return true;
  if (a.length < 2000) return false;
  let start = 0, end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < a.length-start && a[a.length-1-end] === b[b.length-1-end]) end++;
  return start+end < a.length/5;
}

function tooManyLines(a,b) {
  if (a.length+b.length <= 80000) return false;
  let lines = 0;
  for (const value of [a,b]) {
    for (let i=value.indexOf("\n"); i>=0; i=value.indexOf("\n",i+1)) if (++lines > 80000) return true;
  }
  return false;
}

// Diff previews are bounded independently of the complete local snapshots.
// Avoid a multi-million row allocation for files with very short lines.
function displayDiff(row,limit) {
  const {before,after} = row;
  const item = summary(row);
  if (isBinary(before) || isBinary(after) || same(before,after)) return item;
  const a = before || "", b = after || "";
  if (limit <= 0 || tooManyLines(a,b)) return {...item,truncated:true};
  const lines = [];
  let cost = 0;
  const rows = lineChanges(a,b);
  for (const r of rows) {
    const space = limit-cost-40;
    if (space <= 0 || lines.length === 180) break;
    const text = r.text.slice(0,space).replace(/[\uD800-\uDBFF]$/,"");
    lines.push({...r,text});
    cost += text.length + 40;
    if (text.length < r.text.length) return {...item,lines,truncated:true};
  }
  return {...item,lines,...(lines.length < rows.length ? {truncated:true} : {})};
}

function previewRows(rows,offset = 0) {
  const items = [];
  let remaining = 20000;
  for (const row of rows.slice(offset,offset+24)) {
    if (remaining < 512 && items.length) break;
    const item = displayDiff(row,remaining);
    remaining -= JSON.stringify(item).length;
    items.push(item);
  }
  const next = offset + items.length;
  return {count:rows.length,items,...(next < rows.length ? {next:{offset:next}} : {})};
}

function approvalText(rows) {
  return rows.map(row => {
    const part = displayDiff(row,Math.max(240,Math.floor(22000/rows.length)));
    const label = {move:tr("Move","移动"),create:tr("Create","新建"),trash:tr("Trash","移到回收站"),edit:tr("Edit","编辑")}[part.action];
    const unit = part.unit === "bytes" ? tr("bytes","字节") : tr("characters","字");
    const title = label+" "+row.path+(row.to ? " → "+row.to : "")+"   "+part.before+" → "+part.after+" "+unit;
    return [title,...(part.lines || []).map(line => line.op+" "+line.text),
      ...(part.truncated ? [tr("Partial preview.","预览已截断。")] : [])].join("\n");
  }).join("\n\n");
}

module.exports = {
  approvalText, assertAllowed, assertTarget, assetLimit, batchLimit, characterLimit, effective, failure, highRisk, isBinary,
  noteLimit, previewRows, resultError, reverse, same, summary, validateRows
};
