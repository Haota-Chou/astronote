"use strict";

const { documentKind, documentLimit } = require("../../core/document.js");
const { entryUrl } = require("../../core/web-entry.js");
const { guardedRead } = require("../web-viewer.js");

// Resolve once per connection. Pass the checked address directly to TLS,
// retaining the original public hostname for certificate verification.
function publicAddress(ip) {
  if (typeof ip !== "string" || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || /(?:^|\.)0\d/.test(ip)) return false;
  const parts = ip.split(".").map(Number);
  const [a,b,c] = parts;
  return parts.every(n => n <= 255) && a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || b === 0 || b === 88 && c === 99)) &&
    !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113);
}

function publicBytes(url, signal, current) {
  if (!entryUrl(url,false,true) || !current()) return null;
  const https = require("https");
  const dns = require("dns");
  return new Promise(resolve => {
    const chunks = [];
    let received = 0, done = false, request;
    const stop = () => finish(null);
    const timer = setTimeout(stop,14000);
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort",stop);
      request?.destroy();
      resolve(result);
    }
    signal.addEventListener("abort",stop,{once:true});
    request = https.get(url, { agent:false, family:4, autoSelectFamily:false, rejectUnauthorized:true,
      headers:{"Accept-Encoding":"identity"},
      lookup(host, _, callback) {
        dns.lookup(host,{family:4},(err,ip) => {
          if (err || done || !current() || !publicAddress(ip)) return callback(new Error("Unavailable"));
          callback(null,ip,4);
        });
      }
    }, res => {
      res.on("error",stop);
      if (res.statusCode !== 200 || /html|javascript|json|^(?:application|text)\/xml/i.test(res.headers["content-type"] || "") ||
          Number(res.headers["content-length"]) > documentLimit) return stop();
      res.on("data",chunk => {
        if (done || !current() || (received += chunk.length) > documentLimit) return stop();
        chunks.push(chunk);
      });
      res.on("end",() => finish(res.complete && current() ? Buffer.concat(chunks) : null));
    });
    request.on("error",stop);
  });
}

// The Web viewer can read a document with its own same-origin session.
// Credentials, redirects and response headers never cross the guest bridge.
async function linkedFile(url, limit) {
  if (new URL(url).origin !== location.origin || !document.body ||
      Array.from(document.querySelectorAll('input[type=password],input[autocomplete="one-time-code"]')).some(el => el.getClientRects().length)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),11000);
  try {
    const res = await fetch(url,{method:"GET",credentials:"same-origin",mode:"same-origin",redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal});
    if (!res.ok || res.status !== 200 || !res.body || /html|javascript|json/i.test(res.headers.get("content-type") || "") || Number(res.headers.get("content-length")) > limit) return null;
    const reader = res.body.getReader(), chunks = [];
    let size = 0;
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) return null;
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
    return bytes.buffer;
  } finally { clearTimeout(timer); controller.abort(); }
}

async function remoteBytes(view, url, source, signal, current) {
  if (signal.aborted || !current() || !documentKind(url) || !entryUrl(url,true,true)) return null;
  if (source && new URL(source.url).origin === new URL(url).origin) {
    if (!entryUrl(source.url,true,true)) return null;
    const code = "(" + linkedFile.toString() + ")(" + JSON.stringify(url) + "," + documentLimit + ")";
    const {result} = await guardedRead(view,source,signal,guest => guest.executeJavaScript(code,false),12500);
    if (!current() || !result || !(result instanceof ArrayBuffer) || result.byteLength > documentLimit) return null;
    return new Uint8Array(result);
  }
  return publicBytes(url,signal,current);
}

module.exports = { publicAddress, remoteBytes };
