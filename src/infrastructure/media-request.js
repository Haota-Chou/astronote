"use strict";

const { publicHost } = require("./net-address.js");
const { bounded } = require("./net-route.js");
const { transfer } = require("./net-transfer.js");

const responseLimit=8*1024*1024;
const loopback=new Set(["localhost","127.0.0.1","[::1]"]);
function mediaEndpoint(raw) {
  if (typeof raw!=="string" || !/^https?:\/\/[^/?#\\]/i.test(raw) || /[\x00-\x20\\#?]/.test(raw)) return null;
  let url;
  try { url=new URL(raw); } catch (_) { return null; }
  if (!url.hostname || url.username || url.password || url.port==="0") return null;
  if (loopback.has(url.hostname))
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:$|\/)/i.test(raw) ? url : null;
  return url.protocol==="https:" && publicHost(url.hostname) ? url : null;
}

// Only the selected API endpoint receives the payload. No ambient session,
// automatic redirects, tracing of raw errors, or retries of submitted bytes.
async function postMedia({url,headers={},body,signal,timeout=120000}) {
  const target=mediaEndpoint(url);
  headers={...headers};
  const allowed=/^(?:accept|authorization|content-type|http-referer|x-title|x-goog-api-key)$/i;
  if (!target || !(typeof body==="string" || Buffer.isBuffer(body)) ||
      Object.entries(headers).some(([key,value])=>!allowed.test(key) || typeof value!=="string" || /[\r\n]/.test(value)) ||
      !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647) throw Error("Invalid media request.");
  try {
    const {status,bytes}=await bounded(signal,timeout,inner=>transfer(target,{
      headers,body,signal:inner,limit:responseLimit,local:loopback.has(target.hostname),accept:()=>"",current:()=>true
    }));
    return {status,text:bytes?.toString("utf8") || ""};
  } catch (e) {
    if (e?.code==="stopped") throw Error("Media request canceled.");
    if (e?.code==="network_timeout") throw Error("Media request timed out.");
    if (e?.code==="local_limit") throw Error("Media response too large.");
    throw Error("Media request failed.");
  }
}

module.exports={mediaEndpoint,postMedia};
