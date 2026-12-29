"use strict";

const { createHash } = require("crypto");
const { mediaLocation } = require("../../core/viewer.js");

const storeName = "astronote-media-v1";
const fields = ["position","nextSample","nextAudio","nextCue"];
const ttl = 30*86400000;
const maxRecords = 200;

// Persist numeric cursors only. Empty and inaccessible storage are distinct:
// a failed read must never turn the next save into an empty vault-wide reset.
function values(record) {
  const out = {};
  for (const name of fields) {
    if (Number.isFinite(record?.[name]) && record[name] >= 0) out[name] = record[name];
  }
  return out;
}

function snapshot(app) {
  try {
    if (typeof app.loadLocalStorage !== "function") return null;
    const raw = app.loadLocalStorage(storeName);
    if (raw == null) return {};
    if (typeof raw !== "object" || Array.isArray(raw) || Object.prototype.toString.call(raw)!=="[object Object]") return null;
    const entries = [];
    const now = Date.now();
    for (const [key,r] of Object.entries(raw)) {
      if (!/^[a-f0-9]{64}$/.test(key) || !Number.isFinite(r?.updated)) return null;
      if (r.updated > now-ttl) entries.push([key,{...values(r),updated:r.updated}]);
    }
    return Object.fromEntries(entries.sort((a,b) => b[1].updated-a[1].updated).slice(0,maxRecords));
  } catch (_) {
    return null;
  }
}

function persist(app,all,key,record) {
  if (!all) return false;
  try {
    if (typeof app.saveLocalStorage !== "function") return false;
    // Keep this update even when another entry has the same millisecond stamp.
    const others = Object.entries(all).filter(([k]) => k!==key);
    if (record) others.unshift([key,record]);
    app.saveLocalStorage(storeName,Object.fromEntries(others.slice(0,maxRecords)));
    const after = snapshot(app);
    if (!after) return false;
    if (!record) return !Object.hasOwn(after,key);
    return after[key]?.updated === record.updated && fields.every(k => after[key][k]===record[k]);
  } catch (_) {
    return false;
  }
}

function checkpoints(app) {
  // Failed updates stay private to this task. A null entry hides an older
  // stored cursor without incorrectly claiming that storage was cleared.
  const pending = new Map();
  return {
    key(page,info) {
      const source = /^[a-f0-9]{64}$/.test(info.sourceDigest) ? info.sourceDigest : info.token;
      return createHash("sha256").update(JSON.stringify([mediaLocation(page.url),
        source,info.ordinal,Math.round(info.duration || 0),info.width,info.height])).digest("hex");
    },
    state(key) {
      if (pending.has(key)) return {checkpoint:values(pending.get(key)),checkpointScope:"task"};
      const all = snapshot(app);
      return {checkpoint:values(all?.[key]),checkpointScope:all ? "vault_local" : "unavailable"};
    },
    set(key,patch) {
      const all = snapshot(app);
      const prior = pending.has(key) ? pending.get(key) : all?.[key];
      const next = patch ? {...values({...prior,...patch}),updated:Date.now()} : null;
      if (persist(app,all,key,next)) {
        pending.delete(key);
        return "vault_local";
      }
      pending.set(key,next);
      return "task";
    }
  };
}

module.exports = { checkpoints };
