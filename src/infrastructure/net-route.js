"use strict";

const { randomBytes } = require("crypto");
const { publicHost, bare, pinned, v4Bytes, v6Bytes } = require("./net-address.js");
const { failure, systemProxy, nodeProxy, tunnel } = require("./net-proxy.js");

let partition, resolver;
function nativeNetwork() {
  if (!process.versions?.electron) return null;
  const remote=require("electron").remote;
  if (!remote?.session?.fromPartition || !remote.net?.request) throw failure();
  return remote;
}

function isolated(name) {
  if (!partition) partition="astronote-ephemeral-"+randomBytes(12).toString("hex")+"-";
  return nativeNetwork().session.fromPartition(partition+name,{cache:false});
}

// Timeout includes queued work, PAC resolution, DNS and the entire body.
// PAC/DNS themselves have no abort API. Never connect from a late result.
function bounded(signal,timeout,work) {
  return new Promise((resolve,reject)=>{
    if (signal?.aborted) return reject(failure("stopped"));
    const control=new AbortController();
    const stop=()=>finish(null,failure("stopped"));
    const timer=setTimeout(()=>finish(null,failure("network_timeout")),timeout);
    let done=false;
    function finish(value,error) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener("abort",stop);
      if (error) {control.abort();reject(error);}
      else resolve(value);
    }
    signal?.addEventListener("abort",stop,{once:true});
    try {
      Promise.resolve(work(control.signal)).then(v=>finish(v),e=>finish(null,e || failure()));
    } catch (e) {finish(null,e);}
  });
}

function nodeAddresses(host) {
  return new Promise((resolve,reject)=>{
    require("dns").lookup(host,{all:true,verbatim:true},(error,list)=>{
      if (error) reject(failure());
      else resolve(list);
    });
  });
}

function nodeLookup(host,options,callback) {
  // Test-only non-Electron transport. Keep the same connection-time policy.
  const checked=host==="localhost" ? Promise.resolve([{address:"::1",family:6},{address:"127.0.0.1",family:4}]) :
    nodeAddresses(host).then(list=>pinned(host,list));
  checked.then(items=>{
    if (!items) return callback(failure("restricted"));
    if (options.all) callback(null,items);
    else callback(null,items[0].address,items[0].family);
  },()=>callback(failure()));
}

async function route(host,port,signal) {
  if (signal.aborted || !publicHost(host)) throw failure("restricted");
  const name=bare(host);
  const number=v4Bytes(name) || v6Bytes(name);
  let proxy,list;
  if (nativeNetwork()) {
    // A distinct, never reconfigured session owns the system PAC resolver.
    // Do not send media query strings or provider keys to a PAC script.
    resolver ||= isolated("system");
    const origin="https://"+(name.includes(":") ? "["+name+"]" : name)+":"+port+"/";
    proxy=systemProxy(await resolver.resolveProxy(origin));
    if (signal.aborted) throw failure("stopped");
    if (!number) list=(await resolver.resolveHost(name,{cacheUsage:"disallowed"})).endpoints;
  } else {
    proxy=nodeProxy(host,port);
    if (!number) list=await nodeAddresses(name);
  }
  const addresses=pinned(name,number ? [{address:name}] : list);
  if (!addresses) throw failure("restricted");
  if (signal.aborted) throw failure("stopped");
  return tunnel(proxy,addresses,name,port,signal);
}

async function connectTarget(host,signal,port) {
  if (!Number.isInteger(port) || port<1 || port>65535) throw failure("restricted");
  let socket;
  try {
    socket=await bounded(signal,15000,inner=>route(host,port,inner));
  } catch (e) {
    const code=["restricted","stopped","network_timeout"].includes(e?.code) ? e.code : "media_error";
    throw failure(code);
  }
  const stop=()=>socket.destroy();
  if (signal?.aborted || socket.destroyed) {
    stop();
    throw failure(signal?.aborted ? "stopped":"media_error");
  }
  signal?.addEventListener("abort",stop,{once:true});
  socket.once("close",()=>signal?.removeEventListener("abort",stop));
  return socket;
}

module.exports={nativeNetwork,isolated,bounded,nodeLookup,connectTarget};
