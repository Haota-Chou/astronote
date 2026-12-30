"use strict";

const { randomBytes,timingSafeEqual } = require("crypto");
const { webAddress,sideEffectUrl } = require("../core/web-address.js");
const { unsafeTransmission } = require("../core/private-text.js");
const { publicHost,connectPublic,readPublic } = require("./net-public.js");

const youtube=["www.youtube.com","youtube.com","m.youtube.com","www.youtube-nocookie.com","youtu.be"];
const bilibili=["www.bilibili.com","bilibili.com","m.bilibili.com","player.bilibili.com"];
const sensitive=/^(?:auth|token|session|code|password|key|access_key|auth_key|apikey|sign|nonce|bearer|jwt|csrf|sid|ticket|cookie|authorization|sessionid|xsrf|otp|signature|sig|client_secret|secret|access_token|refresh_token|id_token)$/i;
const account=/(?:^|\.)(?:login|signin|idp|passport|sso|accounts|wallet|bank)\./i;
const accountPath=/(?:^|\/)(?:login|logout|captcha|signin|verify|auth|authorize|checkout|password|sso|account|private)(?:[./]|$)/i;
const agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const languages="en-US,en;q=0.9";

function localMediaCandidate(raw) {
  if (typeof raw!=="string" || !webAddress(raw,false,true) || unsafeTransmission(raw)) return null;
  try {
    const u=new URL(raw),h=u.hostname;
    if (u.protocol!=="https:" || u.port || !publicHost(h) || sideEffectUrl(u) || accountPath.test(decodeURIComponent(u.pathname))) return null;
    const pairs=Array.from(u.searchParams);
    if (pairs.some(([key])=>sensitive.test(key)) ||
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
    // Keep ordinary lesson selectors. Discard tracking, never forward an
    // embedded URL, credential, opaque fragment or arbitrary free text in argv.
    if (u.hash && !/^#(?:t=)?[0-9hms.:,]+$/i.test(u.hash) ||
        /[a-z0-9_]{48,}/i.test(decodeURIComponent(u.pathname))) return null;
    u.hash="";
    for (const [key,value] of pairs) {
      if (/^(?:utm_\w+|vd_source|spm_id_from|fbclid|gclid|msclkid|ref_src)$/i.test(key)) {
        u.searchParams.delete(key);
        continue;
      }
      if (!/^[a-z][a-z0-9_.-]{0,39}$/i.test(key) || !/^[\p{L}\p{N}_.-]{0,48}$/u.test(value) ||
          /(?:auth|token|passw|session|secret|cookie|signature|email|phone|user_?name|(?:^|[-_.])(?:key|sign|sig|sid|hash|jwt|h|code)$)/i.test(key) ||
          u.searchParams.getAll(key).length!==1) return null;
    }
    return u.href;
  } catch (_) { return null; }
}

function destination(page,host) {
  return page.protocol==="https:" && publicHost(page.hostname) && publicHost(host) && !account.test(host);
}

// A public extractor can legitimately use third-party CDNs. Only fresh,
// anonymous locators qualify here. Never put them in argv or model output.
function resourceURL(page,raw) {
  if (typeof raw!=="string" || raw.length>16384 || !/^https:\/\//i.test(raw) ||
      /[\s\\\u0000-\u001f\u007f]/.test(raw) || unsafeTransmission(raw)) return null;
  try {
    const u=new URL(raw);
    if (u.port || u.username || u.password || u.hash || !destination(page,u.hostname) || sideEffectUrl(u) ||
        accountPath.test(decodeURIComponent(u.pathname))) return null;
    for (const [key,value] of u.searchParams) {
      // Some public CDN locators include a short signing-key identifier.
      // Never accept an arbitrary key, token or browser session parameter.
      if (/^key$/i.test(key) && /(?:^|\.)googlevideo\.com$/.test(u.hostname) && /^yt\d{1,2}$/.test(value)) continue;
      if (sensitive.test(key) && !/^(?:signature|sig|sign)$/i.test(key)) return null;
    }
    return u;
  } catch (_) {return null;}
}

// yt-dlp can project individual Accept and Referer names. Hyphenated field
// names are not portable in print templates, so use matching client defaults.
function mediaHeaders(page,source={}) {
  const headers={"User-Agent":agent,"Accept-Language":languages,Referer:page.origin+"/",Accept:"*/*"};
  for (const key of Object.keys(headers)) {
    const value=source?.["http_headers."+key] ?? source?.http_headers?.[key] ?? source?.[key];
    if (typeof value!=="string" || value.length>512 || /[^\x20-\x7e]/.test(value) ||
        unsafeTransmission(value) || /cookie|authorization|bearer|password|token/i.test(value)) continue;
    if (key==="Referer") {
      if (!webAddress(value,false,true)) continue;
      const ref=new URL(value);
      if (destination(page,ref.hostname)) headers[key]=ref.origin+"/";
    } else if (key==="User-Agent") {
      if (/^[a-z0-9._-]+\/[\d.]+[a-z0-9 _.,;()\/+-]*$/i.test(value)) headers[key]=value;
    } else {
      const item=key==="Accept" ? /^[a-z0-9.*+-]+\/[a-z0-9.*+-]+(?:\s*;q=(?:[01]|0\.\d{1,3}))?$/i :
        /^(?:[a-z]{2,8}(?:-[a-z0-9]{1,8})*|\*)(?:\s*;q=(?:[01]|0\.\d{1,3}))?$/i;
      if (value.split(",").every(part=>item.test(part.trim()))) headers[key]=value;
    }
  }
  return headers;
}

// A fresh authenticated CONNECT-only tunnel belongs to one extractor run.
// Every connection uses the same public routing policy, including redirects.
// The relay never sees TLS plaintext or credentials from the browser.
async function withRelay(page,signal,fn) {
  if (signal?.aborted) return {code:"stopped"};
  const key=randomBytes(32).toString("hex");
  const proof=Buffer.from("Basic "+Buffer.from("tool:"+key).toString("base64"));
  const peers=new Set();
  const http = require("http");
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
  server.on("connect",async(req,client,head)=>{
    const supplied=Buffer.from(req.headers["proxy-authorization"] || "");
    if (closed || req.headers.origin || supplied.length!==proof.length || !timingSafeEqual(proof,supplied)) {
      client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nConnection: close\r\n\r\n");
      return;
    }
    const host=/^([A-Za-z0-9.-]+|\[[A-Fa-f0-9:]+\]):443$/.exec(req.url)?.[1]?.toLowerCase();
    if (!host || !destination(page,host) || ++count>90 || head.length>32768 || (sent+=head.length)>4194304 || issue) {
      issue ||= "restricted";
      client.destroy();return;
    }
    const job=new AbortController();
    client.once("close",()=>job.abort());
    try {
      const remote=await connectPublic(host,job.signal);
      add(remote);
      if (closed || client.destroyed || signal?.aborted || issue) {
        remote.destroy();client.destroy();return;
      }
      client.once("close",()=>remote.destroy());
      remote.once("close",()=>client.destroy());
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) remote.write(head);
      client.on("data",block=>{
        if ((sent+=block.length)>4194304) { issue="local_limit";client.destroy(); }
      });
      remote.on("data",block=>{
        if ((received+=block.length)>33554432) { issue="local_limit";remote.destroy(); }
      });
      client.pipe(remote);remote.pipe(client);
    } catch (err) {
      if (!closed && !job.signal.aborted) issue ||= ["restricted","network_timeout"].includes(err?.code) ? err.code:"media_error";
      client.destroy();
    }
  });
  const close=()=>{
    if (closed) return;
    closed=true;
    for (const p of peers) p.destroy();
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

// Keep one deadline and byte budget across all hops. The network layer
// validates and connects each new origin and never shares a cookie jar.
async function readResource(page,raw,signal,limit,{caption=false,source,timeout=120000,current}={}) {
  if (signal?.aborted || current && !current()) return {code:"stopped"};
  const u=resourceURL(page,raw);
  if (!u) return {code:"restricted"};
  return readPublic(u,{signal,current,limit,timeout:caption ? 14000:timeout,redirects:5,headers:mediaHeaders(page,source),
    validate:url=>!!resourceURL(page,url.href),
    accept(status,mime) {
      if (status===401) return "login_required";
      if (status===403 || status>=300 && status<400) return "restricted";
      if (status!==200) return "media_error";
      if (/html|javascript/i.test(mime) || caption && /^(?:audio|image|video)\//i.test(mime)) return "restricted";
      if (!caption && !/^(?:audio\/|video\/|application\/octet-stream(?:;|$))/i.test(mime)) return "media_error";
      return "";
    }});
}

module.exports={localMediaCandidate,resourceURL,mediaHeaders,withRelay,readResource};
