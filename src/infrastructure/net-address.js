"use strict";

const reserved=/(?:^|\.)(?:local|lan|localdomain|internal|intranet|localhost|home|arpa|onion|invalid|nip\.io|sslip\.io)$/i;
const ipv4=/^\d{1,3}(?:\.\d{1,3}){3}$/;
const fake=/^198\.(?:18|19)\./;

function v4Bytes(ip) {
  if (!ipv4.test(ip) || /(?:^|\.)0\d/.test(ip)) return;
  const bytes=ip.split(".").map(Number);
  if (bytes.every(x=>x<256)) return bytes;
}

// WHATWG URL supplies strict bracketed IPv6 parsing, including embedded
// IPv4 and zero compression. Expand only a fully validated literal.
function v6Bytes(ip) {
  if (!ip.includes(":") || !/^[a-f0-9:.]+$/i.test(ip) || ip.length>45) return;
  try {
    const normalized=new URL("https://["+ip+"]/").hostname.slice(1,-1);
    const [a,b]=normalized.split("::");
    const left=a?a.split(":"):[], right=b?b.split(":"):[];
    const words=[...left,...Array(8-left.length-right.length).fill("0"),...right];
    return words.flatMap(word=>{const n=parseInt(word,16);return [n>>8,n&255]});
  } catch (_) {return;}
}

function global4([a,b,c]) {
  return a>0 && a<224 && a!==10 && a!==127 && !(a===100 && b>=64 && b<=127) &&
    !(a===169 && b===254) && !(a===172 && b>=16 && b<=31) &&
    !(a===192 && (b===168 || b===0 && (c===0 || c===2) || b===88 && c===99)) &&
    !(a===198 && (b===18 || b===19 || b===51 && c===100)) && !(a===203 && b===0 && c===113);
}

function publicAddress(ip) {
  if (typeof ip!=="string") return false;
  const v4=v4Bytes(ip);
  if (v4) return global4(v4);
  const v=v6Bytes(ip);
  if (!v) return false;
  const [a,b,c,d]=v;
  // IPv4-mapped and the well-known NAT64 /96 prefix inherit IPv4 restrictions.
  if (v.slice(0,10).every(n=>!n) && v[10]===255 && v[11]===255 ||
      !a && b===100 && c===255 && d===155 && v.slice(4,12).every(n=>!n)) return global4(v.slice(12));
  // Global unicast, excluding protocol assignments, 6to4 and documentation.
  return a>=0x20 && a<0x40 && !(a===0x20 && (b===2 || b===1 && (c<2 || c===13 && d===184))) &&
    !(a===0x3f && b===255 && c<16);
}

function domain(host) {
  return host.length<=253 && !reserved.test(host) && /^[a-z0-9.-]+\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i.test(host) &&
    host.split(".").every(s=>s.length>0 && s.length<=63 && !s.startsWith("-") && !s.endsWith("-"));
}
function bare(host) { return host.startsWith("[") && host.endsWith("]") ? host.slice(1,-1) : host; }
function publicHost(host) {
  return typeof host==="string" && (domain(host) || publicAddress(host.includes(":") ? bare(host) : host));
}

function pinned(host, list) {
  if (!publicHost(host) || !Array.isArray(list) || !list.length) return null;
  // Some TUN resolvers pair 198.18/15 with the IPv6 benchmarking prefix.
  // Ignore that companion only in a confirmed pair, never dial it.
  const paired=domain(host) && list.some(x=>typeof x?.address==="string" && fake.test(x.address) && v4Bytes(x.address));
  const result=[];
  const seen=new Set();
  for (const item of list) {
    const address=item?.address;
    if (typeof address!=="string") return null;
    if (!publicAddress(address)) {
      if (!paired) return null;
      const v6=v6Bytes(address);
      if (v6 && [0x20,1,0,2,0,0].every((n,i)=>v6[i]===n)) continue;
      if (!fake.test(address) || !v4Bytes(address)) return null;
    }
    if (!seen.has(address)) result.push({address,family:address.includes(":") ? 6:4});
    seen.add(address);
  }
  return result;
}

module.exports={publicAddress,publicHost,pinned,bare,v4Bytes,v6Bytes};
