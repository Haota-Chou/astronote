"use strict";

const http = require("http");
const https = require("https");

const responseLimit=8*1024*1024;
function mediaEndpoint(raw) {
  if (typeof raw!=="string" || !/^https?:\/\/[^/?#\\]/i.test(raw) || /[\x00-\x20\\#?]/.test(raw)) return null;
  let url;
  try { url=new URL(raw); } catch (_) { return null; }
  if (!url.hostname || url.username || url.password) return null;
  if (url.protocol==="https:" || url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname)) return url;
  return null;
}

// Only the selected API endpoint receives the payload. No ambient session,
// automatic redirects, tracing of raw errors, or retries of submitted bytes.
function postMedia({url,headers={},body,signal,timeout=120000}) {
  return new Promise((resolve,reject)=>{
    const target=mediaEndpoint(url);
    const allowed=/^(?:accept|authorization|content-type|http-referer|x-title|x-goog-api-key)$/i;
    if (!target || !(typeof body==="string" || Buffer.isBuffer(body)) ||
        Object.entries(headers).some(([key,value])=>!allowed.test(key) || typeof value!=="string" || /[\r\n]/.test(value)) ||
        !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647) {
      reject(Error("Invalid media request."));
      return;
    }
    let done=false,request,reply,timer,received=0;
    const chunks=[];
    const stop=()=>fail("Media request canceled.");
    const fail=(message="Media request failed.")=>finish(null,message);
    function finish(value,message) {
      if (done) return;
      done=true;
      signal?.removeEventListener("abort",stop);
      clearTimeout(timer);
      reply?.destroy();
      request?.destroy();
      if (value) resolve(value);
      else reject(Error(message));
    }
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort",stop,{once:true});
    timer=setTimeout(()=>fail("Media request timed out."),timeout);
    try {
      const transport=target.protocol==="https:" ? https : http;
      request=transport.request(target,{
        method:"POST",agent:false,rejectUnauthorized:true,
        headers:{...headers,"Accept-Encoding":"identity","Content-Length":Buffer.byteLength(body)}
      },response=>{
        reply=response;
        reply.on("error",()=>fail());
        reply.on("aborted",()=>fail());
        if (done) { reply.destroy();return; }
        const status=reply.statusCode;
        if (status>=300 && status<400) return finish({status,text:""});
        if (Number(reply.headers["content-length"])>responseLimit) return fail("Media response too large.");
        reply.on("data",chunk=>{
          if (done) return;
          received+=chunk.length;
          if (received>responseLimit) return fail("Media response too large.");
          chunks.push(chunk);
        });
        reply.on("end",()=>{
          if (done) return;
          if (!reply.complete) return fail();
          finish({status,text:Buffer.concat(chunks).toString("utf8")});
        });
      });
      request.on("error",()=>fail());
      request.end(body);
    } catch (_) { fail(); }
  });
}

module.exports={mediaEndpoint,postMedia};
