"use strict";

const { bare } = require("./net-address.js");
const { failure, nodeProxy } = require("./net-proxy.js");
const { connectTarget, nativeNetwork, nodeLookup } = require("./net-route.js");
const { withSession } = require("./net-electron.js");

function nodeOptions(url,local,signal,current) {
  const options={agent:false,autoSelectFamily:true,rejectUnauthorized:true,lookup(host,opts,cb) {
    nodeLookup(host,opts,(e,...args)=>signal.aborted || !current() ? cb(failure("stopped")) : cb(e,...args));
  }};
  if (local || !nodeProxy(url.hostname,url.port || 443)) return options;
  const agent=new (require("https").Agent)({keepAlive:false});
  agent.createConnection=(_,callback)=>{
    connectTarget(url.hostname,signal,Number(url.port || 443)).then(socket=>{
      const host=bare(url.hostname);
      const servername=require("net").isIP(host) ? undefined : host;
      callback(null,require("tls").connect({socket,host,servername,rejectUnauthorized:true}));
    }).catch(()=>callback(failure()));
  };
  options.agent=agent;
  return options;
}

function exchange(url,params,remote,session) {
  const {body,headers,signal,accept,limit,current,local}=params;
  const submit=body!==undefined;
  return new Promise((resolve,reject)=>{
    let req,res,done=false,size=0;
    const chunks=[];
    const stop=()=>fail("stopped");
    const error=()=>fail();
    function fail(code) {finish(null,failure(code));}
    function finish(value,reason) {
      if (done) return;
      done=true;
      signal.removeEventListener("abort",stop);
      try {
        if (!remote) {res?.destroy?.();req?.destroy();}
        else if (reason || value.location) req?.abort();
      } catch (_) { /* A finished remote stream may already have gone away. */ }
      if (reason) reject(reason);
      else resolve(value);
    }
    function response(reply) {
      res=reply;
      res.on("error",error);
      res.on("aborted",error);
      if (done || signal.aborted || !current()) return stop();
      const status=res.statusCode;
      const h=res.headers;
      if (!submit && String(h["cf-mitigated"]).toLowerCase()==="challenge") return fail("captcha");
      if (status>=300 && status<400) return finish({status,location:h.location || ""});
      try {
        const code=accept(status,String(h["content-type"] || "").toLowerCase());
        if (code) return fail(code);
      } catch (_) {return fail();}
      const length=h["content-length"]===undefined ? null : Number(h["content-length"]);
      if (length!==null && (!Number.isSafeInteger(length) || length<0)) return fail();
      if (length>limit) return fail("local_limit");
      const encoded=h["content-encoding"] && String(h["content-encoding"]).toLowerCase()!=="identity";
      if (!remote && encoded) return fail();
      // Register termination before data: Electron's remote stream may
      // finish a buffered response as soon as flowing mode begins.
      res.on("end",()=>{
        if (done || !current()) return stop();
        if (!remote && !res.complete || !encoded && length!==null && size!==length) return fail();
        finish({status,bytes:Buffer.concat(chunks,size)});
      });
      res.on("data",part=>{
        if (done || !current()) return stop();
        if ((size+=part.length)>limit) return fail("local_limit");
        chunks.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
      });
    }
    if (signal.aborted || !current()) return stop();
    signal.addEventListener("abort",stop,{once:true});
    try {
      if (remote) {
        req=remote.net.request({url:url.href,session,method:submit ? "POST":"GET",headers,
          credentials:"omit",useSessionCookies:false,redirect:"manual",referrerPolicy:"origin"});
        req.on("response",response);
        req.on("redirect",(status,method,location)=>finish({status,location}));
        req.on("login",error);
      } else {
        const options=nodeOptions(url,local,signal,current);
        options.headers={...headers,"Accept-Encoding":"identity"};
        if (submit) {
          options.method="POST";
          options.headers["Content-Length"]=Buffer.byteLength(body);
          const transport=url.protocol==="https:" ? require("https") : require("http");
          req=transport.request(url,options,response);
        } else req=require("https").get(url.href,options,response);
      }
      req.on("error",e=>fail(e?.code==="restricted" ? "restricted" : undefined));
      if (submit) req.end(body);
      else if (remote) req.end();
    } catch (_) { fail(); }
  });
}

function transfer(url,params) {
  const remote=nativeNetwork();
  return remote ? withSession(url,params,s=>exchange(url,params,remote,s)) :
    exchange(url,params,null,null);
}

module.exports={transfer};
