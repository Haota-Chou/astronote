"use strict";

const { isolated, connectTarget } = require("./net-route.js");
const { failure } = require("./net-proxy.js");

// Electron keeps partition objects until app exit. Reuse a bounded set of
// isolated lanes, never reconfiguring a session while another request owns it.
const idle=[1,2,3,4], pending=[];
function acquire(signal) {
  return new Promise((resolve,reject)=>{
    if (signal.aborted) return reject(failure("stopped"));
    if (idle.length) return resolve(idle.pop());
    const stop=()=>{
      pending.splice(pending.indexOf(start),1);
      reject(failure("stopped"));
    };
    function start(id) {
      signal.removeEventListener("abort",stop);
      resolve(id);
    }
    pending.push(start);
    signal.addEventListener("abort",stop,{once:true});
  });
}

function release(id) {
  if (pending.length) pending.shift()(id);
  else idle.push(id);
}

// Chromium's public Session API cannot bind a request to an already checked
// address. A one-target, single-use local CONNECT hop pins the actual socket.
// The original URL, certificate checks, SNI and HTTP stay entirely in net.
function bridge(url,signal,current) {
  const service=require("http").createServer((req,res)=>res.destroy());
  const port=Number(url.port || 443);
  const controller=new AbortController();
  const clients=new Set();
  let used=false,issue;
  function close() {
    signal.removeEventListener("abort",close);
    controller.abort();
    service.close();
    for (const client of clients) client.destroy();
  }
  service.on("connection",client=>{
    clients.add(client);
    client.on("error",()=>client.destroy());
    client.once("close",()=>clients.delete(client));
  });
  service.on("connect",async(req,client,head)=>{
    if (used || req.url!==url.hostname+":"+port || head.length || signal.aborted) return client.destroy();
    used=true;
    service.close();
    client.once("close",()=>controller.abort());
    try {
      if (!current()) throw failure("stopped");
      const stream=await connectTarget(url.hostname,controller.signal,port);
      stream.on("error",()=>client.destroy());
      stream.once("close",()=>{if (!stream.readableEnded) client.destroy();});
      if (client.destroyed || signal.aborted || !current()) {
        stream.destroy();
        throw failure("stopped");
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.pipe(stream).pipe(client);
    } catch (e) { issue=e;client.destroy(); }
  });
  return new Promise((resolve,reject)=>{
    service.on("error",()=>{close();reject(failure());});
    service.listen(0,"127.0.0.1",()=>{
      if (signal.aborted) {close();return reject(failure("stopped"));}
      signal.addEventListener("abort",close,{once:true});
      resolve({address:"127.0.0.1:"+service.address().port,close,get issue(){return issue;}});
    });
  });
}

async function withSession(url,{local,signal,current},send) {
  const id=await acquire(signal);
  let hop;
  try {
    if (signal.aborted || !current()) throw failure("stopped");
    const session=isolated("transfer-"+id);
    if (!local) hop=await bridge(url,signal,current);
    await session.setProxy(hop ?
      {mode:"fixed_servers",proxyRules:"http://"+hop.address,proxyBypassRules:"<-loopback>"} : {mode:"direct"});
    await session.closeAllConnections();
    const route=await session.resolveProxy(url.origin+"/");
    if (route!==(hop ? "PROXY "+hop.address : "DIRECT") || signal.aborted) throw failure();
    return await send(session);
  } catch (e) {
    throw hop?.issue || e;
  } finally {
    hop?.close();
    release(id);
  }
}

module.exports={withSession};
