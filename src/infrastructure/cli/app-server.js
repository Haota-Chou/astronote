"use strict";

const { consumeLines, closeChild } = require("./stdio.js");
const { tr } = require("../../i18n/index.js");
const { privateOutbound } = require("../../core/private-text.js");

// Codex App Server v2, stdio. Server request IDs and client request IDs are
// independent spaces (both can be 1). A successful turn/start only accepts
// the turn. Its terminal notification, not the RPC response, ends the turn.
function appServer(client, child, transport) {
  let seq = 0, closed, received = false, errors = "";
  const pending = new Map();
  function write(frame) {
    if (closed || !child.stdin.writable) throw closed || Error("Codex stdio closed.");
    child.stdin.write(JSON.stringify(frame)+"\n","utf8");
  }
  function finish(error) {
    if (closed) return;
    closed = error;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    client.turn?.failed(error);
    closeChild(child);
    client.close();
  }
  function send(method,params,started) {
    return new Promise((resolve,reject)=>{
      if (closed) return reject(closed);
      const id=++seq;
      // User interaction and inference are notifications, never subject
      // to the setup/ack timer.
      const timer=setTimeout(()=>finish(Error("Codex "+method+" timeout.")),30000);
      pending.set(id,{resolve,reject,timer,method});
      try { write({id,method,params}); started?.(); }
      catch (error) { finish(error); }
    });
  }
  function line(value) {
    if (closed) return;
    let frame;
    try { frame=JSON.parse(transport?.redact(value) ?? value); }
    catch (_) { return finish(Error("Invalid Codex frame.")); }
    received=true;
    if (frame?.method) {
      const turn=client.turn;
      if (frame.id==null) {
        const own=client.id && frame.params?.threadId===client.id;
        // Compaction may also be reported after completion. An archived or
        // externally reconfigured idle thread must be revalidated on resume.
        if (own && frame.method==="thread/compacted") client.compacted=true;
        if (!turn && client.id && (own && ["thread/closed","thread/archived","thread/deleted",
            "thread/reverted","thread/settings/updated","turn/started"].includes(frame.method) ||
            ["account/login/completed","account/updated"].includes(frame.method))) {
          client.close();
          return;
        }
        turn?.notify(frame.method,frame.params || {});
        return;
      }
      // Never attach an unanswered RPC from an earlier turn to a later one.
      const answer = turn?.request(frame.method,frame.params || {},frame.id);
      Promise.resolve(answer).then(result=>{
        if (closed) return;
        if (result != null && turn && turn===client.turn && turn.current()) write({id:frame.id,result});
        else write({id:frame.id,error:{code:-32601,message:"Not available for this request."}});
      }).catch(finish);
      return;
    }
    const item=pending.get(frame?.id);
    if (!item) return;
    pending.delete(frame.id);
    clearTimeout(item.timer);
    if (frame.error) {
      const msg=frame.error.message;
      const error=Error(typeof msg==="string" && msg && !privateOutbound(msg) ? msg.slice(0,1024) : "Codex "+item.method+" failed.");
      if (item.method==="initialize" && frame.error.code===-32601) error.unsupported=true;
      item.reject(error);
    } else if (Object.hasOwn(frame,"result")) item.resolve(frame.result);
    else item.reject(Error("Invalid Codex response."));
  }
  function close() {
    if (closed) return;
    const turn=client.turn;
    if (turn?.id && !turn.ended) {
      try { write({id:++seq,method:"turn/interrupt",params:{threadId:client.id,turnId:turn.id}}); }
      catch (_) { /* The child is also terminated below. */ }
    }
    finish(Error(tr("Stopped","已停止")));
  }
  child.stderr.on("data",chunk=>{ if (!received && errors.length<4096) errors+=chunk.slice(0,4096-errors.length); });
  consumeLines(child,line,finish,code=>{
    const error=Error("Codex app-server closed ("+code+").");
    if (!received && code && pending.get(1)?.method==="initialize" &&
        /(?:unknown|unexpected|unrecognized|invalid|no such)[^\r\n]{0,65}(app-server|--stdio)/i.test(errors)) error.unsupported=true;
    finish(error);
  });
  return {send, close, initialized:()=>write({method:"initialized"})};
}

module.exports = { appServer };
