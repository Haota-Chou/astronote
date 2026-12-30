"use strict";

const { createHash } = require("crypto");
const path = require("path");
const fs = require("fs");

// The bundler fills this marker after hashing the canonical JS and CSS.
// Detect accidental mixed installations. This is not a publisher signature.
const fingerprint="__ASTRONOTE_EMBED_BUILD_1__";
const [version,jsHash,cssHash]=fingerprint.split("|");
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
// Only the ASCII fingerprint changes after bundling. Hash its byte ranges
// without decoding and re-encoding the entire source on the UI thread.
function canonicalHash(bytes) {
  // Community installs append this exact comment. Remove it at most once,
  // leaving every byte of the shipped bundle (including its final LF) intact.
  const footer = Buffer.from("\n/* nosourcemap */");
  if (bytes.subarray(-footer.length).equals(footer)) bytes = bytes.subarray(0, -footer.length);
  const start = bytes.indexOf(fingerprint);
  if (start < 0) return null;
  const marker = ["__ASTRONOTE", "EMBED_BUILD_1__"].join("_");
  return createHash("sha256")
    .update(bytes.subarray(0, start))
    .update(marker)
    .update(bytes.subarray(start + Buffer.byteLength(fingerprint)))
    .digest("hex");
}

function runningBuild() {
  return jsHash?{version,id:jsHash.slice(0,12)}:{};
}
function checkBuild(plugin) {
  const info=runningBuild();
  const dir=plugin.manifest?.dir, root=plugin.app?.vault?.adapter?.getBasePath?.();
  const state={...info,host:plugin.manifest?.version};
  if(!dir || !root || !info.version || !path.isAbsolute(root))return state;
  try {
    if(path.isAbsolute(dir) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(dir))return state;
    const folder=path.join(root,dir);
    if(fs.realpathSync.native(folder).toLowerCase()!==folder.toLowerCase())return state;
    const read=name=>{
      const file=path.join(folder,name),stat=fs.lstatSync(file);
      if(!stat.isFile() || stat.isSymbolicLink() || stat.size>16*1024*1024)throw Error("unavailable");
      return fs.readFileSync(file);
    };
    const manifest=JSON.parse(read("manifest.json").toString("utf8"));
    if(typeof manifest.version==="string" && /^[\w.-]{1,60}$/.test(manifest.version))state.disk=manifest.version;
    state.manifest=state.disk===version && state.host===version && manifest.id===plugin.manifest.id;
    state.main=canonicalHash(read("main.js"))===jsHash;
    state.styles=sha(read("styles.css"))===cssHash;
    state.matches=state.manifest && state.main && state.styles;
  }catch(_){state.matches=false;}
  return state;
}

function settingsCompatible(saved) {
  const obj=v=>v && typeof v==="object" && !Array.isArray(v);
  if(saved==null)return true;
  if(!obj(saved) || saved.astronoteSchema!=null && saved.astronoteSchema!==1)return false;
  if(saved.vendors!=null && (!obj(saved.vendors) || Object.values(saved.vendors).some(c=>!obj(c))))return false;
  if(saved.activeConversationByVendor!=null && !obj(saved.activeConversationByVendor))return false;
  const groups=saved.conversationsByVendor;
  if(groups==null)return true;
  return !!obj(groups) && Object.values(groups).every(list=>Array.isArray(list) && list.every(c=>obj(c) &&
    typeof c.id==="string" && (c.title==null || typeof c.title==="string") &&
    (c.sessionId==null || typeof c.sessionId==="string") && Array.isArray(c.messages) &&
    c.messages.every(m=>obj(m) && typeof m.role==="string")));
}

module.exports = { runningBuild, checkBuild, settingsCompatible };
