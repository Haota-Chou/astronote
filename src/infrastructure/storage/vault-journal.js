"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { assertTarget, assetLimit, batchLimit, isBinary, summary, validateRows } = require("../../core/review/vault.js");
const { plainVaultPath, safeSource, transactionId } = require("../../core/vault-operations.js");

const io = fs.promises;
const digest = data => crypto.createHash("sha256").update(data).digest("hex");
const options = {mode:0o600,flag:"wx",flush:true};
const terminal = ["committed","rolled_back","recovered","aborted"];

async function plainFile(file,limit) {
  const stat = await io.lstat(file);
  assertTarget(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
  const data = await io.readFile(file);
  assertTarget(data.length === stat.size);
  return data;
}

async function folder(name,create) {
  if (create) {
    try { await io.mkdir(name,{mode:0o700}); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  const st = await io.lstat(name);
  assertTarget(st.isDirectory() && !st.isSymbolicLink());
  return name;
}

// Keep private snapshots out of the vault, settings, model log and sync tree.
// The vault's real root selects the namespace. No path comes from a tool ID.
async function directory(root,create) {
  const home = process.platform === "win32" && process.env.LOCALAPPDATA;
  const base = await io.realpath(home || os.homedir());
  const vault = await io.realpath(root);
  const key = digest(process.platform === "win32" ? vault.toLowerCase() : vault);
  const parts = [home ? "Astronote" : ".astronote","history-v1",key];
  const rel = path.relative(vault,path.join(base,...parts));
  assertTarget(rel === ".." || rel.startsWith(".."+path.sep) || path.isAbsolute(rel));
  let dir = base;
  for (const part of parts) dir = await folder(path.join(dir,part),create);
  return dir;
}

async function metadata(dir,id,configDir) {
  assertTarget(transactionId(id));
  const dest = await folder(path.join(dir,id),false);
  const m = JSON.parse(await plainFile(path.join(dest,"meta.json"),512*1024));
  assertTarget(m?.version === 1 && m.id === id && [...terminal,"pending","incomplete"].includes(m.status) &&
    m.time === Number(id.slice(0,13)) && (!m.undoOf || transactionId(m.undoOf)) &&
    Array.isArray(m.items) && m.items.length > 0 && m.items.length <= batchLimit &&
    /^[a-f0-9]{64}$/.test(m.hash) && Number.isSafeInteger(m.size) && m.size >= 0 &&
    m.items.every(i => i && Object.keys(i).every(key=>["action","path","to","before","after","unit"].includes(key)) &&
      plainVaultPath(i.path,configDir) && (i.action === "move" ? plainVaultPath(i.to,configDir) : i.to === undefined) &&
      ["move","create","trash","edit"].includes(i.action) && ["bytes","characters"].includes(i.unit) &&
      Number.isSafeInteger(i.before) && i.before >= 0 && Number.isSafeInteger(i.after) && i.after >= 0));
  return {dest,m};
}

async function listHistory(root,configDir) {
  let dir;
  try { dir = await directory(root,false); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
  const entries = [];
  for (const id of (await io.readdir(dir)).filter(transactionId).sort().reverse()) {
    try { entries.push((await metadata(dir,id,configDir)).m); }
    catch (_) { /* Do not expose or remove corrupt or incomplete metadata. */ }
  }
  return entries;
}

async function loadHistory(root,configDir,id,blobs = false) {
  const {dest,m} = await metadata(await directory(root,false),id,configDir);
  const raw = await plainFile(path.join(dest,"data.json"),96*1024*1024);
  assertTarget(digest(raw) === m.hash);
  const rows = JSON.parse(raw);
  validateRows(rows,configDir);
  assertTarget(JSON.stringify(rows.map(summary)) === JSON.stringify(m.items));
  if (blobs) {
    for (const row of rows) {
      if (!isBinary(row.before) || row.after !== null) continue;
      const bytes = await plainFile(path.join(dest,row.before.hash+".bin"),assetLimit);
      assertTarget(bytes.length === row.before.size && digest(bytes) === row.before.hash);
      row.bytes = bytes;
    }
  }
  return {rows,meta:m};
}

async function setStatus(dest,meta,status) {
  const next = {...meta,status};
  const pending = path.join(dest,"meta-"+crypto.randomBytes(8).toString("hex")+".tmp");
  await io.writeFile(pending,JSON.stringify(next),options);
  await io.rename(pending,path.join(dest,"meta.json"));
  meta.status = status;
}

// Persist and read back the complete BEFORE state before changing the first file.
// Only trashed attachments need a byte copy. New files need just a hash to undo.
async function startHistory(root,configDir,rows,{source,undoOf} = {}) {
  validateRows(rows,configDir);
  const dir = await directory(root,true);
  const time = Date.now(), id = time+"-"+crypto.randomBytes(8).toString("hex");
  const dest = path.join(dir,id);
  const data = JSON.stringify(rows.map(({path,to,before,after}) => ({path,to,before,after})));
  const meta = {version:1,id,time,status:"pending",hash:digest(data),items:rows.map(summary),
    source:safeSource(source),size:Buffer.byteLength(data),...(undoOf ? {undoOf} : {})};
  await io.mkdir(dest,{mode:0o700});
  try {
    const saved = new Set();
    for (const {before,after,bytes} of rows) {
      if (!isBinary(before) || after !== null || saved.has(before.hash)) continue;
      assertTarget(bytes && digest(bytes) === before.hash);
      await io.writeFile(path.join(dest,before.hash+".bin"),bytes,options);
      meta.size += bytes.length;
      saved.add(before.hash);
    }
    await io.writeFile(path.join(dest,"data.json"),data,options);
    await setStatus(dest,meta,"pending");
    await loadHistory(root,configDir,id,true);
    return {id,source:meta.source,finish:status=>setStatus(dest,meta,status)};
  } catch (error) {
    // Preparation is the only stage at which there can be no published edit.
    await discardHistory(dest);
    throw error;
  }
}

async function discardHistory(dest) {
  await folder(dest,false);
  const files = await io.readdir(dest,{withFileTypes:true});
  if (files.some(f => !f.isFile() || !/^(?:meta\.json|meta-[a-f0-9]{16}\.tmp|data\.json|[a-f0-9]{64}\.bin)$/.test(f.name))) return;
  for (const f of files) await io.unlink(path.join(dest,f.name));
  await io.rmdir(dest);
}

async function pruneHistory(root,configDir,keep) {
  const dir = await directory(root,false);
  let count = 0, size = 0;
  for (const item of await listHistory(root,configDir)) {
    if (!terminal.includes(item.status)) continue;
    count++;
    size += item.size;
    if (item.id === keep || count <= 50 && size <= 128*1024*1024) continue;
    const {dest,m} = await metadata(dir,item.id,configDir);
    if (m.status !== item.status) continue;
    await discardHistory(dest);
  }
}

async function restored(root,configDir,id) {
  const {dest,m} = await metadata(await directory(root,false),id,configDir);
  await setStatus(dest,m,m.status === "committed" ? "rolled_back" : "recovered");
}

module.exports = { restored, digest, listHistory, loadHistory, pruneHistory, startHistory };
