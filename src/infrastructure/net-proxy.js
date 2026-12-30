"use strict";

const { bare, v4Bytes, v6Bytes } = require("./net-address.js");

function failure(code="media_error") {
  return Object.assign(Error("Network request unavailable."),{code});
}

function proxyURL(value) {
  const u=new URL(value);
  if (!/^(http|https|socks5|socks):$/.test(u.protocol) || !u.hostname || u.username || u.password ||
      u.search || u.hash || u.pathname && u.pathname!=="/") throw failure("restricted");
  const type=u.protocol.slice(0,-1);
  const port=Number(u.port || (type==="https" ? 443 : type==="http" ? 80 : 1080));
  if (!port) throw failure("restricted");
  return {type,host:bare(u.hostname),port};
}

// Honor only the selected route. Never downgrade an unavailable or
// authentication-requiring proxy to a direct connection.
function systemProxy(result) {
  const first=String(result).split(";")[0].trim();
  if (first==="DIRECT") return null;
  const match=/^(PROXY|HTTPS?|SOCKS5)\s+([^/\\@\s]+)$/i.exec(first);
  if (!match) throw failure("restricted");
  return proxyURL((match[1].toUpperCase()==="PROXY" ? "http" : match[1])+"://"+match[2]);
}

function nodeProxy(host,port) {
  const env=process.env;
  const list=env.no_proxy || env.NO_PROXY || "";
  for (const rule of list.toLowerCase().split(/[,\s]+/)) {
    if (rule==="*") return null;
    const suffix=rule.replace(/^\*?\./,"").replace(new RegExp(":"+port+"$"),"");
    if (host===suffix || host.endsWith("."+suffix)) return null;
  }
  const value=env.https_proxy || env.HTTPS_PROXY || env.all_proxy || env.ALL_PROXY || env.http_proxy || env.HTTP_PROXY;
  return value ? proxyURL(value) : null;
}

function trust(host) {
  const tls=require("tls");
  // The CONNECT Host header is the numeric target, not the TLS peer.
  // Node normally derives SNI from Host. Bind it to the HTTPS proxy instead.
  const servername=v4Bytes(host) || v6Bytes(host) ? "" : host;
  if (typeof tls.getCACertificates!=="function") return {servername};
  return {servername,ca:[...tls.getCACertificates("default"),...tls.getCACertificates("system")]};
}

// A gateway can report that its route to one address family is unavailable.
// Only this pre-TLS failure permits one alternate *already checked* address.
// Never switch proxies, resend a body or retry an authentication challenge.
const unreachable=()=>Object.assign(failure(),{alternateFamily:true});

function httpTunnel(proxy,address,port,signal) {
  const secure=proxy.type==="https";
  const transport=secure ? require("https") : require("http");
  const target=(address.includes(":") ? "["+address+"]" : address)+":"+port;
  return new Promise((resolve,reject)=>{
    const req=transport.request({host:proxy.host,port:proxy.port,method:"CONNECT",path:target,
      headers:{Host:target},agent:false,signal,rejectUnauthorized:true,...(secure ? trust(proxy.host) : {})});
    req.on("error",()=>reject(failure()));
    req.once("response",res=>{res.destroy();reject(failure());});
    req.once("connect",(res,socket,head)=>{
      if (signal.aborted || res.statusCode!==200 || head.length) {
        socket.destroy();
        if (!signal.aborted && [502,504].includes(res.statusCode)) reject(unreachable());
        else reject(failure([401,403,407].includes(res.statusCode) ? "restricted":"media_error"));
      } else resolve(socket);
    });
    req.end();
  });
}

function dial(options,signal) {
  return new Promise((resolve,reject)=>{
    const socket=require("net").connect({...options,signal});
    socket.once("connect",()=>resolve(socket));
    socket.on("error",()=>reject(failure()));
  });
}

// SOCKS5, no authentication, and a numeric destination. A second DNS lookup
// by a proxy could otherwise invalidate the original public-address check.
async function socksTunnel(proxy,address,port,signal) {
  const socket=await dial({host:proxy.host,port:proxy.port},signal);
  const read=n=>new Promise((resolve,reject)=>{
    function finish(bytes) {
      socket.off("readable",ready);
      socket.off("close",closed);
      if (bytes) resolve(bytes); else reject(failure());
    }
    function closed() {finish();}
    function ready() {
      const bytes=socket.read(n);
      if (bytes) finish(bytes);
      else if (socket.destroyed || socket.readableEnded) closed();
    }
    socket.once("close",closed);
    socket.on("readable",ready);
    ready();
  });
  try {
    socket.write(Buffer.from([5,1,0]));
    const greeting=await read(2);
    if (greeting[0]!==5 || greeting[1]!==0) throw failure();
    const bytes=v4Bytes(address) || v6Bytes(address);
    socket.write(Buffer.from([5,1,0,bytes.length===4 ? 1:4,...bytes,port>>8,port&255]));
    const reply=await read(4);
    if (reply[0]!==5 || reply[2]!==0) throw failure();
    if ([3,4,8].includes(reply[1])) throw unreachable();
    if (reply[1]!==0) throw failure(reply[1]===2 ? "restricted":"media_error");
    const len=reply[3]===1 ? 4 : reply[3]===4 ? 16 : reply[3]===3 ? (await read(1))[0] : 0;
    if (!len) throw failure();
    await read(len+2);
    return socket;
  } catch (e) {
    socket.destroy();
    throw e;
  }
}

async function tunnel(proxy,addresses,host,port,signal) {
  if (!proxy) {
    return dial({host,port,autoSelectFamily:true,lookup(name,options,callback) {
      if (name!==host) return callback(failure());
      if (options.all) callback(null,addresses);
      else callback(null,addresses[0].address,addresses[0].family);
    }},signal);
  }
  const via=proxy.type.startsWith("socks") ? socksTunnel : httpTunnel;
  const first=addresses[0],alternate=addresses.find(a=>a.family!==first.family);
  try { return await via(proxy,first.address,port,signal); }
  catch (error) {
    if (!alternate || !error?.alternateFamily || signal.aborted) throw error;
    return via(proxy,alternate.address,port,signal);
  }
}

module.exports={failure,systemProxy,nodeProxy,tunnel};
