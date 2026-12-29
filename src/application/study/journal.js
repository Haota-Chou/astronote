"use strict";

const { localStore } = require("../../infrastructure/storage/local-records.js");
const { emptyState, validState, scopeOf, conversationKey } = require("../../core/study/state.js");

// This never enters the plugin settings, session sync, or chat history.
// Keep private project state local even when the vault is synchronized.
function createJournal(app,open=localStore) {
  let store, sharedStore, shared = [], delayed, dirty = false, error = "";
  let data = emptyState();
  const load = () => {
    store = open(app);
    const saved = store.read("journal");
    if (saved !== null && !validState(saved)) throw new Error("incompatible_record");
    if (saved) data = saved;
  };
  const sharing = on => {
    if (!on) {
      sharedStore = null;
      shared = [];
      data.sharing = false;
      return true;
    }
    try {
      const global = open(app,true), records = global.read("preferences") || [];
      if (!Array.isArray(records) || !records.every(r=>r && r.scope==="global")) throw new Error("incompatible_record");
      sharedStore = global;
      shared = records;
      data.sharing = true;
      return true;
    } catch (_) { sharedStore = null; shared = []; data.sharing=false; return false; }
  };
  try {
    load();
  } catch (e) {
    error = e.message === "incompatible_record" ? "incompatible_record" : "storage";
    // Do not create a replacement on top of an unreadable file.
    store = null;
    data.enabled = false;
  }
  // Draft recovery and exclusions must remain local when tracking is off.
  // Forget the in-memory copy without deleting the user's saved preference.
  function activateSharing(active) {
    if (!active) {
      sharedStore=null;
      shared=[];
    } else if (data.sharing && !sharedStore && !sharing(true)) error="preferences";
  }
  const changed = new Set();
  function inform() {
    for (const fn of changed) {
      try { fn(); } catch (_) { /* a sidebar can be closing */ }
    }
  }
  function flush() {
    clearTimeout(delayed);
    delayed=null;
    if (!dirty) return !error;
    if (!store) return false;
    try {
      store.save("journal",data);
      dirty = false;
      if (error !== "preferences") error = "";
      return true;
    } catch (e) {
      error = e.message==="changed_record" ? "conflict" : "write";
      if (error==="conflict") data.enabled=false;
      return false;
    }
  }
  function save(now=false,global=false) {
    if (global) {
      if (!sharedStore || !data.sharing) return false;
      try { sharedStore.save("preferences",shared); error = ""; }
      catch (_) { sharing(false); error = "preferences"; inform(); return false; }
    }
    dirty = true;
    if (!now && !delayed) delayed = setTimeout(()=>{delayed=null;flush();},350);
    const ok = !now || flush();
    if (now) delayed = null;
    inform();
    return ok;
  }
  function forget(vendor,conv) {
    const id = conversationKey(vendor,conv);
    for (const ws of Object.values(data.workspaces)) {
      delete ws.chats[id];
      for(const [key,chat] of Object.entries(ws.chats)) {
        if(!key.startsWith(JSON.stringify(["conversation",vendor]).slice(0,-1)+","))continue;
        if(chat.parent?.id===conv.id)delete chat.parent;
        chat.branches=chat.branches.filter(link=>link.id!==conv.id);
      }
    }
    return save(true);
  }
  return {data,store,sharing,activateSharing,save,flush,changed,forget,disabled:new Set(),get shared(){return shared;},
    get error(){return error;},get dirty(){return dirty;},clearTimer(){clearTimeout(delayed);delayed=null;}};
}

function currentScope(view,options={}) {
  const j = view?.plugin?.journal;
  if (!j) return null;
  const vendor = options.vendor || view.plugin.settings.activeVendor;
  const conv = options.conv || view.getCurrentConversation();
  const root = options.root || view.getActiveWorkspacePath();
  if (!vendor || !conv?.id || !root) return null;
  return {...scopeOf(j.data,root,vendor,conv),j,root,vendor,conv};
}

module.exports = { createJournal, currentScope };
