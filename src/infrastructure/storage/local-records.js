"use strict";

const { protectionFor } = require("./windows-profile.js");
const fs = require("fs");
const path = require("path");
const { createHash, randomBytes, createCipheriv, createDecipheriv } = require("crypto");

// Local to an OS user and Obsidian profile. No new plaintext in data.json,
// the vault, Obsidian Sync, browser storage, or a temporary directory.
const digest = value => createHash("sha256").update(value).digest("hex");
const version = 1;

function regular(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("unsafe_storage");
    return stat;
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

function directory(parent,name) {
  const dir = path.join(parent,name);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir,{mode:0o700});
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("unsafe_storage");
  return dir;
}

function recordStore(profile,scope,safe) {
  if (!path.isAbsolute(profile) || !scope || !safe?.isEncryptionAvailable?.() ||
      safe.getSelectedStorageBackend?.() === "basic_text") throw new Error("no_secure_storage");
  const identity = digest(scope);
  const root = directory(directory(profile,".astronote-private"),identity);
  const resolve = name => path.join(root,digest(name)+".bin");
  const revisions = new Map();
  const encode = (name,body) => {
    const raw = JSON.stringify({version,identity,key:digest(name),body});
    return Buffer.from(safe.encryptString(raw));
  };
  const decode = (name,bytes) => {
    const item = JSON.parse(safe.decryptString(bytes));
    if (item.version !== version || item.identity !== identity || item.key !== digest(name) ||
        !Object.hasOwn(item,"body")) throw new Error("incompatible_record");
    return item.body;
  };
  function read(name) {
    const file = resolve(name);
    if (!regular(file)) {
      revisions.set(name,null);
      return null;
    }
    const data = fs.readFileSync(file);
    const value = decode(name,data);
    revisions.set(name,digest(data));
    return value;
  }
  function replace(name,bytes) {
    const file = resolve(name);
    const lock = file+".lock";
    const tmp = file+"."+randomBytes(10).toString("hex")+".new";
    // A second window must not overwrite a newer draft or a correction. A
    // conflicting record is kept and surfaced to the user for recovery.
    let fd;
    try {
      fd = fs.openSync(lock,"wx",0o600);
      const previous = regular(file) && fs.readFileSync(file);
      const latest = previous ? digest(previous) : null;
      if (latest !== (revisions.get(name) ?? null)) throw new Error("changed_record");
      if (bytes) {
        fs.writeFileSync(tmp,bytes,{flag:"wx",mode:0o600,flush:true});
        if (!fs.readFileSync(tmp).equals(bytes)) throw new Error("record_write_failed");
        fs.renameSync(tmp,file);
        revisions.set(name,digest(bytes));
      } else {
        if (previous) fs.unlinkSync(file);
        revisions.set(name,null);
      }
    } finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
        try { fs.unlinkSync(lock); } catch (_) { /* The record itself stays intact. */ }
      }
      try { if (regular(tmp)) fs.unlinkSync(tmp); } catch (_) { /* An incomplete encrypted file is never loaded. */ }
    }
  }
  // Never marshal a large file as a plaintext base64 string through Electron.
  // A fresh key lives only inside its OS-encrypted parent draft. Bind each
  // binary record to its scope, owning draft and random opaque file name.
  const validateBlob=(parent,ref)=>{
    if(!parent.startsWith("draft/") || !/^blob\/[a-f0-9]{48}$/.test(ref?.name) ||
      !/^[a-f0-9]{64}$/.test(ref.key) || !Number.isSafeInteger(ref.size) || ref.size<=0 || ref.size>96*1024*1024)throw Error("bad_blob");
    return Buffer.from(JSON.stringify([identity,digest(parent),ref.name,ref.size]));
  };
  function saveBlob(parent,value) {
    const key=randomBytes(32),iv=randomBytes(12);
    const ref={name:"blob/"+randomBytes(24).toString("hex"),key:key.toString("hex"),size:value.byteLength};
    const cipher=createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(validateBlob(parent,ref));
    const encrypted=cipher.update(value),last=cipher.final();
    replace(ref.name,Buffer.concat([iv,cipher.getAuthTag(),encrypted,last]));
    return ref;
  }
  function readBlob(parent,ref) {
    const aad=validateBlob(parent,ref);
    const file=resolve(ref.name);
    if(regular(file)?.size!==ref.size+28)throw Error("bad_blob");
    const bytes=fs.readFileSync(file);
    const cipher=createDecipheriv("aes-256-gcm",Buffer.from(ref.key,"hex"),bytes.subarray(0,12));
    cipher.setAAD(aad);
    cipher.setAuthTag(bytes.subarray(12,28));
    const result=cipher.update(bytes.subarray(28));
    const last=cipher.final();
    if(last.length || result.length!==ref.size)throw Error("bad_blob");
    revisions.set(ref.name,digest(bytes));
    return result;
  }
  function removeBlob(parent,ref) {
    validateBlob(parent,ref);
    if(!revisions.has(ref.name))readBlob(parent,ref);
    replace(ref.name,null);
  }
  return {
    saveBlob,readBlob,removeBlob,read,
    exists(name) { return !!regular(resolve(name)); },
    save(name,body) {
      const bytes = encode(name,body);
      if (!bytes.length) throw new Error("record_write_failed");
      return replace(name,bytes);
    },
    remove(name) { replace(name,null); }
  };
}

function localStore(app,shared = false) {
  const root = app.vault.adapter?.getBasePath?.();
  if (!root || !app.appId) throw new Error("host_unavailable");
  const remote = require("electron").remote;
  if (!remote?.app?.getPath) throw new Error("host_unavailable");
  const profile = remote.app.getPath("userData");
  const scope = shared ? "profile-preferences" : JSON.stringify([app.appId,path.resolve(root)]);
  return recordStore(profile,scope,protectionFor(app,remote.safeStorage));
}

// The user explicitly exports the reviewed Markdown. Never write a report to
// the synchronized vault, replace a previous export or pick a user file.
function saveFeedback(text) {
  const profile=require("electron").remote.app.getPath("userData");
  if(!path.isAbsolute(profile))throw new Error("host_unavailable");
  const dir=directory(directory(profile,".astronote-private"),"reports");
  const file=path.join(dir,"Astronote-"+new Date().toISOString().replace(/[:.]/g,"-")+"-"+randomBytes(4).toString("hex")+".md");
  fs.writeFileSync(file,text,{flag:"wx",mode:0o600,flush:true});
  if(!regular(file) || fs.readFileSync(file,"utf8")!==text)throw new Error("record_write_failed");
  return file;
}

module.exports = { localStore, recordStore, saveFeedback };
