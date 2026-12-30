"use strict";

const { consumeLines, closeChild } = require("./stdio.js");
const { tr } = require("../../i18n/index.js");

// ACP v1 JSON-RPC over the stdio of a single local child. The transport is
// bidirectional; neither stdout nor stderr from the client is a user prompt.

function acpClient(child, { current, signal, update, permission, form, redact, dispatched }) {
  let seq = 0, failure, received = false, errors = "", active = "";
  const pending = new Map();
  let epoch = 0;
  let decisions = Promise.resolve();
  const stopped = () => Error(tr("Stopped","已停止"));
  function write(value) {
    if (failure || !child.stdin.writable) throw failure || stopped();
    child.stdin.write(JSON.stringify(value)+"\n","utf8");
  }
  function finish(error) {
    if (failure) return;
    failure = error;
    signal.removeEventListener("abort",cancel);
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    closeChild(child);
  }
  function cancel() {
    if (active && !failure) {
      try { write({jsonrpc:"2.0",method:"session/cancel",params:{sessionId:active}}); }
      catch (_) { return finish(stopped()); }
    }
    finish(stopped());
  }
  const send = (method, params, timeout = 30000) => new Promise((resolve,reject) => {
    if (failure || !current() || signal.aborted) return reject(failure || stopped());
    const id = ++seq;
    // No wall-clock cutoff for an active model turn or a human decision.
    const timer = timeout ? setTimeout(()=>finish(Error("ACP "+method+" timeout.")),timeout) : null;
    pending.set(id,{method,timer,resolve,reject});
    try {
      if (method === "session/prompt") { active = params.sessionId; epoch++; }
      write({jsonrpc:"2.0",id,method,params});
      if (active) dispatched();
    } catch (err) { finish(err); }
  });
  async function respond({method,id,params}) {
    const frame = {jsonrpc:"2.0",id};
    if (method === "elicitation/create") {
      frame.result = {action:"cancel"};
      if (active && params?.sessionId === active && current()) {
        const answer = await form(params);
        if (answer && current() && active === params.sessionId) frame.result = answer;
      }
    } else if (method === "session/request_permission") {
      frame.result = {outcome:{outcome:"cancelled"}};
      if (active && params?.sessionId === active && current()) {
        const answer = await permission(params);
        if (answer && current() && active === params.sessionId) frame.result = answer;
      }
    } else {
      // This is NOT an editor filesystem/terminal RPC implementation.
      frame.error = {code:-32601,message:"Method not supported by this client."};
    }
    if (!failure) write(frame);
  }
  function line(text) {
    let frame;
    try { frame=JSON.parse(redact(text)); } catch (_) { return; }
    if (frame?.jsonrpc !== "2.0" || failure) return;
    received = true;
    if (frame.method) {
      if (frame.id != null) {
        const decision = frame.method==="elicitation/create" || frame.method==="session/request_permission";
        // Concurrent requests require distinct cards and answers. Reject historic
        // requests immediately so they cannot become eligible on a later prompt.
        if (decision && active && frame.params?.sessionId===active && current()) {
          const owner = epoch;
          decisions = decisions.then(()=>failure || owner !== epoch ? undefined : respond(frame)).catch(()=>finish(stopped()));
        } else respond(frame).catch(()=>finish(stopped()));
      }
      else if (active && frame.method === "session/update" && frame.params?.sessionId === active && current()) {
        update(frame.params.update);
      }
      return;
    }
    const req = pending.get(frame.id);
    if (!req) return;
    pending.delete(frame.id);
    clearTimeout(req.timer);
    if (req.method === "session/prompt") { active = ""; epoch++; }
    if (frame.error) {
      const {code} = frame.error;
      const error = Error(code === -32000 ? tr("Sign in to the local CLI first.", "请先在本机 CLI 登录。") :
        "ACP "+req.method+" ("+code+")");
      // Only a missing protocol, never auth, refusal, or a failed prompt.
      error.rpcCode = code;
      if (req.method === "initialize" && code === -32601) error.unsupported = true;
      req.reject(error);
    } else if ("result" in frame) req.resolve(frame.result);
    else req.reject(Error("Invalid ACP response."));
  }
  child.stderr.on("data", chunk => { if (errors.length<4096) errors += chunk.slice(0,4096-errors.length); });
  consumeLines(child,line,finish,code=>{
    if (failure) return;
    const err=Error("ACP process closed ("+code+").");
    if (!received && code && pending.get(1)?.method === "initialize" &&
        /(?:unknown (?:sub)?command|unrecognized (?:sub)?command|invalid choice|no such command)[^\r\n]{0,32}\bacp\b/i.test(errors)) {
      err.unsupported = true;
    }
    finish(err);
  });
  if (signal.aborted) cancel();
  else signal.addEventListener("abort",cancel,{once:true});
  return { send, close:cancel };
}

module.exports = { acpClient };
