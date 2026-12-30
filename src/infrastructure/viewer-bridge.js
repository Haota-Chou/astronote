"use strict";

const { contentsFor } = require("./viewer-runtime.js");

// A lease belongs to one live <webview>. Never take the debugger away
// from a user, keep it across operations or connect over a listening port.
const owners = new WeakMap();

async function withInspector(guest, job) {
  const wc=contentsFor(guest);
  if (!wc) return job(null);
  let handle=owners.get(guest);
  if (handle?.live && handle.wc.id===wc.id) handle.users++;
  else {
    let d;
    try {
      d=wc.debugger;
      if (!d || wc.isDevToolsOpened?.() || d.isAttached()) return job(null);
      d.attach("1.3");
    } catch (_) { return job(null); }
    const listeners=new Set();
    const valid=()=>handle.live && guest.isConnected && !wc.isDestroyed() &&
      wc.id===guest.getWebContentsId() && d.isAttached();
    const receive=(_event,method,params,sid)=>{
      if (!handle.live) return;
      for (const fn of listeners) fn(method,params,sid);
    };
    const lost=()=>{
      handle.live=false;
      listeners.clear();
      if (owners.get(guest)===handle) owners.delete(guest);
    };
    handle={users:1,wc,live:true,valid,
      listen(fn) { listeners.add(fn); return ()=>listeners.delete(fn); },
      async command(method,params={},sid) {
        if (!valid()) throw Error("Inactive Web viewer.");
        const result=await d.sendCommand(method,params,sid || undefined);
        if (!valid()) throw Error("Web viewer changed.");
        return result;
      },
      release() {
        try {
          d.removeListener("message",receive);
          d.removeListener("detach",lost);
          if (handle.live && d.isAttached() && !wc.isDevToolsOpened?.()) d.detach();
        } catch (_) { /* A closed/detached target has no further grants. */ }
        lost();
      }
    };
    try {
      d.on("detach",lost);
      d.on("message",receive);
      owners.set(guest,handle);
    } catch (_) { handle.release();return job(null); }
  }
  try { return await job(handle); }
  finally { if (!--handle.users) handle.release(); }
}

function currentInspector(guest) {
  const handle=owners.get(guest);
  return handle?.live && handle.valid() ? handle : null;
}

module.exports = { withInspector,currentInspector };
