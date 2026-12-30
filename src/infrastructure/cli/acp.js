"use strict";

const { tr } = require("../../i18n/index.js");

// ACP v1 JSON-RPC over the stdio of a single local child. The transport is
// bidirectional; neither stdout nor stderr from the client is a user prompt.

function acpClient(child, { current, signal, update, permission, form, redact, dispatched }) {
  let seq = 0, failure, received = false, errors = "", buffer = "", active = "";
  const pending = new Map();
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
    try { child.stdin.end(); }
    catch (e) {
      if (e?.code!=="EPIPE" && !child.stdin.destroyed) console.warn("Astronote: unable to close ACP input.");
    }
    if (child.exitCode == null && !child.killed) {
      try {
        if (child.kill()===false && child.exitCode==null) console.warn("Astronote: ACP client did not acknowledge stop.");
      } catch (e) {
        if (e?.code!=="ESRCH") console.warn("Astronote: ACP client stop failed.");
      }
    }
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
      if (method === "session/prompt") active = params.sessionId;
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
          decisions = decisions.then(()=>failure ? undefined : respond(frame)).catch(()=>finish(stopped()));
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
    if (req.method === "session/prompt") active = "";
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
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    if (failure) return;
    try {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      if (buffer.length > 32*1024*1024) throw Error("Oversized ACP frame.");
      for (const text of lines) {
        if (text.length > 32*1024*1024) throw Error("Oversized ACP frame.");
        if (text.trim()) line(text);
      }
    } catch (err) { finish(err); }
  });
  child.stderr.on("data", chunk => { if (errors.length<4096) errors += chunk.slice(0,4096-errors.length); });
  child.stdin.on("error",finish);
  child.on("error",finish);
  child.on("close", code => {
    if (failure) return;
    if (buffer.trim()) {
      try { line(buffer); }
      catch (_) { return finish(Error("Invalid final ACP frame.")); }
    }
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
