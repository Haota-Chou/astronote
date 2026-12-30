"use strict";

const { randomBytes,timingSafeEqual } = require("crypto");
const { webAddress,sideEffectUrl } = require("../core/web-address.js");
const { unsafeTransmission } = require("../core/private-text.js");
const { publicAddress } = require("./documents/remote.js");

const youtube=["www.youtube.com","youtube.com","m.youtube.com","www.youtube-nocookie.com","youtu.be"];
const bilibili=["www.bilibili.com","bilibili.com","m.bilibili.com","player.bilibili.com"];
const plainName=/^(?!.*\.\.)[a-z0-9.-]+\.[a-z]{2,}$/i;

function localMediaCandidate(raw) {
  if (typeof raw!=="string" || !webAddress(raw,false,true) || unsafeTransmission(raw)) return null;
  try {
    const u=new URL(raw),h=u.hostname;
    if (u.protocol!=="https:" || u.port || !plainName.test(h) || sideEffectUrl(u) ||
        /[?&#](?:auth|token|session|code|password|key|access_key|auth_key|apikey|sign|nonce|bearer|jwt|csrf)=/i.test(raw)) return null;
    if (youtube.includes(h)) {
      const id=h==="youtu.be" ? /^\/([^/]+)\/?$/.exec(u.pathname)?.[1] :
        /^\/(?:embed|shorts|live)\/([^/]+)\/?$/.exec(u.pathname)?.[1] || u.pathname==="/watch" && u.searchParams.get("v");
      return typeof id==="string" && /^[A-Za-z0-9_-]{11}$/.test(id) ? "https://www.youtube.com/watch?v="+id : null;
    }
    if (bilibili.includes(h)) {
      const id=h==="player.bilibili.com" && u.pathname==="/player.html" ? u.searchParams.get("bvid") :
        /^\/video\/(BV[A-Za-z0-9]{10}|av\d{1,16})\/?$/.exec(u.pathname)?.[1];
      if (!id || !/^(?:BV[A-Za-z0-9]{10}|av\d{1,16})$/.test(id)) return null;
      const part=u.searchParams.get("p") || u.searchParams.get("page");
      if (part && !/^[1-9]\d{0,5}$/.test(part)) return null;
      return "https://www.bilibili.com/video/"+id+(part ? "?p="+part : "");
    }
    // Only forward a conventional public page if the extractor can stay on
    // the same host. Never forward arbitrary query strings or fragments.
    if (u.hash || /[a-z0-9_-]{48,}/i.test(decodeURIComponent(u.pathname))) return null;
    for (const [key,value] of u.searchParams) {
      if (!/^(?:id|v|videoId|lessonId|unit|part|chapter|p|page)$/.test(key) ||
          !/^[a-z0-9_-]{1,32}$/i.test(value) || u.searchParams.getAll(key).length!==1) return null;
    }
    return u.href;
  } catch (_) { return null; }
}

function destination(page,host) {
  if (!plainName.test(host)) return false;
  const root=page.hostname;
  if (host===root) return true;
  if (youtube.includes(root)) return youtube.includes(host) || host==="youtubei.googleapis.com" ||
    /^(?:[a-z0-9-]+\.)*googlevideo\.com$/.test(host);
  if (bilibili.includes(root)) return bilibili.includes(host) || host==="api.bilibili.com" ||
    /^(?:[a-z0-9-]+\.)*(?:bilivideo\.com|bilivideo\.cn|hdslb\.com)$/.test(host);
  return false;
}

// These URLs come from an anonymous extraction, never from browser storage.
// Permit only the specific provider or its media CDN. Keep transient CDN
// locators entirely in memory and out of argv, logs and model-facing data.
function resourceURL(page,raw) {
  if (typeof raw!=="string" || raw.length>16384 || !/^https:\/\//i.test(raw) ||
      /[\s\\\u0000-\u001f\u007f]/.test(raw) || unsafeTransmission(raw)) return null;
  try {
    const u=new URL(raw);
    if (u.port || u.username || u.password || u.hash || !destination(page,u.hostname) || sideEffectUrl(u) ||
        /(?:^|\/)(?:login|logout|captcha|signin|verify|auth|authorize|checkout)(?:\/|$)/i.test(decodeURIComponent(u.pathname))) return null;
    return u;
  } catch (_) {return null;}
}

function address(host,callback) {
  const dns = require("dns");
  dns.lookup(host,{family:4},(error,ip)=>{
    if (error || !publicAddress(ip)) return callback(new Error("No public address"));
    callback(null,ip,4);
  });
}

// A fresh, authenticated CONNECT-only tunnel is scoped to a single extractor
// invocation. It sees no TLS plaintext or browser state. Each new connection,
// including redirects, must resolve to a permitted public IPv4 address.
async function withRelay(page,signal,fn) {
  if (signal?.aborted) return {code:"stopped"};
  const key=randomBytes(32).toString("hex");
  const proof=Buffer.from("Basic "+Buffer.from("tool:"+key).toString("base64"));
  const peers=new Set();
  const http = require("http");
  const agent=new http.Agent();
  let closed=false,issue,sent=0,received=0,count=0;
  const server=http.createServer({maxHeaderSize:4096},(req,res)=>res.writeHead(403).end());
  const add=socket=>{
    peers.add(socket);
    socket.on("error",()=>socket.destroy());
    socket.once("close",()=>peers.delete(socket));
    socket.setTimeout(12000,()=>socket.destroy());
  };
  server.on("connection",socket=>{
    if (closed || socket.remoteAddress!=="127.0.0.1" || peers.size>=32) socket.destroy();
    else add(socket);
  });
  server.on("clientError",(_,socket)=>socket.destroy());
  server.on("connect",(req,client,head)=>{
    const supplied=Buffer.from(req.headers["proxy-authorization"] || "");
    if (closed || req.headers.origin || supplied.length!==proof.length || !timingSafeEqual(proof,supplied)) {
      client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nConnection: close\r\n\r\n");
      return;
    }
    const host=/^([A-Za-z0-9.-]+):443$/.exec(req.url)?.[1]?.toLowerCase();
    if (!host || !destination(page,host) || ++count>90 || head.length>32768 || issue) {
      issue ||= "restricted";
      client.destroy();return;
    }
    address(host,(err,ip)=>{
      if (closed || client.destroyed) return;
      if (err || signal?.aborted) {
        issue ||= signal?.aborted ? "stopped" : "restricted";
        client.destroy();return;
      }
      const remote=agent.createConnection({host:ip,family:4,port:443});
      add(remote);
      client.once("close",()=>remote.destroy());
      remote.once("close",()=>client.destroy());
      remote.once("connect",()=>{
        if (closed || client.destroyed) return remote.destroy();
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) remote.write(head);
        client.on("data",block=>{
          if ((sent+=block.length)>4194304) { issue="local_limit";client.destroy(); }
        });
        remote.on("data",block=>{
          if ((received+=block.length)>33554432) { issue="local_limit";remote.destroy(); }
        });
        client.pipe(remote);remote.pipe(client);
      });
    });
  });
  const close=()=>{
    if (closed) return;
    closed=true;
    for (const p of peers) p.destroy();
    agent.destroy();
    server.close();
  };
  try {
    await new Promise((resolve,reject)=>{
      server.on("error",reject);
      server.listen(0,"127.0.0.1",resolve);
    });
    if (signal?.aborted) return {code:"stopped"};
    signal?.addEventListener("abort",close,{once:true});
    const result=await fn("http://tool:"+key+"@127.0.0.1:"+server.address().port);
    return signal?.aborted ? {code:"stopped"} : issue ? {code:issue} : result;
  } catch (_) { return {code:signal?.aborted ? "stopped":"tools_unavailable"}; }
  finally {
    signal?.removeEventListener("abort",close);
    close();
  }
}

// No redirects, session sharing, cookies, referer, extractor headers or TLS
// exceptions. The checked address is pinned to this request. No second lookup.
function readResource(page,raw,signal,limit,caption=false) {
  const u=resourceURL(page,raw);
  if (!u) return Promise.resolve({code:"restricted"});
  return new Promise(resolve=>{
    if (signal?.aborted) return resolve({code:"stopped"});
    let req,done=false,size=0;
    const chunks=[];
    const cancel=()=>finish({code:"stopped"});
    const fail=()=>finish({code:"media_error"});
    const timer=setTimeout(()=>finish({code:"network_timeout"}),caption ? 14000:120000);
    function finish(result) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      signal?.removeEventListener("abort",cancel);
      req?.destroy();
      resolve(result);
    }
    signal?.addEventListener("abort",cancel,{once:true});
    try {
      const https = require("https");
      req=https.get(u,{agent:false,family:4,autoSelectFamily:false,rejectUnauthorized:true,
        headers:{"Accept-Encoding":"identity"},lookup(host,_,cb) {
          address(host,(err,ip,family)=>{
            if (err) finish({code:"restricted"});
            cb(err || (done ? new Error("Canceled") : null),ip,family);
          });
        }},res=>{
        res.on("error",fail);
        const mime=res.headers["content-type"] || "";
        const status=res.statusCode;
        if (status===401) return finish({code:"login_required"});
        if (status===429) return finish({code:"captcha"});
        if (status===403 || status>=300 && status<400 || /html|javascript|xml/i.test(mime)) return finish({code:"restricted"});
        if (status!==200 || !caption && !/^(?:audio\/|video\/|application\/octet-stream)/i.test(mime)) return fail();
        const length=Number(res.headers["content-length"]);
        if (length>limit) return finish({code:"local_limit"});
        res.on("data",part=>{
          if (done) return;
          if ((size+=part.length)>limit) return finish({code:"local_limit"});
          chunks.push(part);
        });
        res.on("end",()=>res.complete && size && (!length || length===size) ? finish({bytes:Buffer.concat(chunks)}) : fail());
      });
      req.on("error",fail);
    } catch (_) { fail(); }
  });
}

module.exports={localMediaCandidate,resourceURL,withRelay,readResource};
