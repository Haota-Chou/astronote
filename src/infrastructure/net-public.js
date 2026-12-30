"use strict";

const { publicAddress, publicHost } = require("./net-address.js");
const { bounded, connectTarget } = require("./net-route.js");
const { transfer } = require("./net-transfer.js");

function connectPublic(host,signal) {
  return connectTarget(host,signal,443);
}

function safeHeaders(input) {
  const out={};
  for (const [key,value] of Object.entries(input || {})) {
    if (!/^(?:Accept|Accept-Language|User-Agent|Referer)$/i.test(key) || typeof value!=="string" ||
        value.length>1024 || /[^\x20-\x7e]/.test(value)) continue;
    if (key.toLowerCase()==="referer") {
      try {
        const url=new URL(value);
        if (url.protocol==="https:" && publicHost(url.hostname) && !url.port && !url.username && !url.password)
          out.Referer=url.origin+"/";
      } catch (_) { /* No safe referring origin. */ }
    } else out[key]=value;
  }
  return out;
}

function acceptStatus(status) {
  if (status===200) return "";
  if (status===401) return "login_required";
  return status===403 ? "restricted" : "media_error";
}

async function readPublic(raw,{signal,limit,timeout=14000,headers,redirects=0,validate=()=>true,
  current=()=>true,accept=acceptStatus}) {
  const denied={code:"restricted"};
  if (!Number.isSafeInteger(limit) || limit<1 || !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647 ||
      !Number.isInteger(redirects) || redirects<0 || redirects>5) return denied;
  try {
    const safe=safeHeaders(headers);
    return await bounded(signal,timeout,async inner=>{
      let next=String(raw),base;
      const visited=new Set();
      for (let hop=0;hop<=redirects;hop++) {
        if (inner.aborted || !current()) return {code:"stopped"};
        if (!next || next.length>16384 || /[\\\x00-\x20\x7f]/.test(next)) return denied;
        let url;
        try {url=new URL(next,base);} catch (_) {return denied;}
        if (url.protocol!=="https:" || url.port || url.username || url.password ||
            !publicHost(url.hostname) || !validate(url)) return denied;
        url.hash="";
        if (visited.has(url.href)) return denied;
        visited.add(url.href);
        const result=await transfer(url,{signal:inner,headers:safe,current,accept,limit});
        if ([301,302,303,307,308].includes(result.status)) {
          next=result.location;
          base=url.href;
          continue;
        }
        if (result.status!==200 || !result.bytes?.length) return {code:"media_error"};
        return {bytes:result.bytes};
      }
      return denied;
    });
  } catch (e) {
    const known=["restricted","login_required","local_limit","network_timeout","stopped","captcha"];
    return {code:known.includes(e?.code) ? e.code : "media_error"};
  }
}

module.exports={publicHost,publicAddress,connectPublic,readPublic};
