"use strict";

const { documentKind, documentLimit } = require("../../core/document.js");
const { entryUrl } = require("../../core/web-entry.js");
const { guardedRead } = require("../web-viewer.js");
const { runGuest } = require("../viewer-guest.js");
const { signature } = require("./text.js");
const { publicAddress, readPublic } = require("../net-public.js");

// A public download never borrows the viewer session or follows redirects.
async function publicBytes(url,signal,current) {
  const result=await readPublic(url,{signal,current,limit:documentLimit,
    validate:target=>!!entryUrl(target.href,false,true) &&
      ![...target.searchParams.keys()].some(k=>/^(?:token|auth|session|password)$/i.test(k)),
    accept:(status,mime)=>status===200 && !/html|javascript|json|^(?:application|text)\/xml/i.test(mime) ? "" : "restricted"
  });
  return result.bytes || null;
}

// A viewer may name its file as an explicit URL parameter. Match that file
// exactly before treating it as a pagination hint. Do not follow the value.
function viewerFile(page,url) {
  const view = new URL(page), target = new URL(url);
  const params = view.searchParams.getAll("file");
  if (params.length!==1 || !params[0] || documentKind(url)!=="pdf") return false;
  try {
    const file = new URL(params[0],view);
    view.searchParams.delete("file");
    if (file.hash || file.origin!==view.origin || !entryUrl(view.href,true,true)) return false;
    target.hash="";
    return file.href===target.href;
  } catch (_) { return false; }
}

// Runs in the isolated guest. Only a bounded integer leaves the DOM. Use the
// visible area of a PDF.js page, never an input value, title or arbitrary URL.
function visiblePdfPage(tree,url,bound) {
  if (tree.error || tree.partial) return;
  const target=new URL(url);
  target.hash="";
  let best=0, page, owner;
  for (const {el,f} of tree.entries) {
    if (f.id!=="f0" || !el.matches(".pdfViewer .page[data-page-number]") || tree.privateNode(el) || !tree.visible(el)) continue;
    const viewer=el.closest(".pdfViewer");
    const file=viewer.getAttribute("data-document-url") || viewer.getAttribute("data-file");
    if (file) {
      try { if (new URL(file,location.href).href!==target.href) continue; }
      catch (_) { continue; }
    } else if (!bound) continue;
    if (owner && owner!==viewer) return;
    owner=viewer;
    const n=Number(el.getAttribute("data-page-number"));
    if (!Number.isInteger(n) || n<1 || n>100000) continue;
    const box=el.getBoundingClientRect(), clip=(viewer.parentElement || viewer).getBoundingClientRect();
    const w=Math.min(innerWidth,box.right,clip.right)-Math.max(0,box.left,clip.left);
    const h=Math.min(innerHeight,box.bottom,clip.bottom)-Math.max(0,box.top,clip.top);
    if (w>0 && h>0 && w*h>best) {best=w*h;page=n;}
  }
  return page;
}

// The Web viewer can read a document with its own same-origin session.
// Credentials, redirects and response headers never cross the guest bridge.
async function linkedFile(tree, {url,limit,bound}, readPage) {
  if (tree.error || new URL(url).origin !== location.origin) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),11000);
  try {
    const res = await fetch(url,{method:"GET",credentials:"same-origin",mode:"same-origin",redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal});
    if (!res.ok || res.status !== 200 || !res.body || /html|javascript|json|^(?:application|text)\/xml/i.test(res.headers.get("content-type") || "") || Number(res.headers.get("content-length")) > limit) return null;
    const reader = res.body.getReader(), chunks = [];
    let size = 0;
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) return null;
      chunks.push(value);
    }
    const length = res.headers.get("content-length");
    if (!size || length && !res.headers.get("content-encoding") && size !== Number(length)) return null;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
    return {bytes:bytes.buffer,page:readPage?.(tree,url,bound)};
  } finally { clearTimeout(timer); controller.abort(); }
}

function expected(bytes,kind) {
  if (!bytes?.length || bytes.length > documentLimit) return null;
  const type = signature(bytes);
  if (kind === "pdf" ? type === "pdf" : kind === "csv" ? !type : type === "zip") return bytes;
  return null;
}

async function remoteBytes(view, url, source, signal, current, preview) {
  if (signal.aborted || !current() || !documentKind(url) || !entryUrl(url,true,true)) return null;
  if (source && new URL(source.url).origin === new URL(url).origin) {
    const bound=viewerFile(source.url,url);
    const args = new URL(source.url).searchParams;
    if (args.has("file") && !bound || [...args.keys()].some(k => /^(?:token|auth|session|password)$/i.test(k)) ||
        !bound && !entryUrl(source.url,true,true)) return null;
    const pageReader=preview && documentKind(url)==="pdf" ? visiblePdfPage : null;
    const {result} = await guardedRead(view,source,signal,() =>
      runGuest(source,signal,linkedFile,{url,limit:documentLimit,bound},12000,pageReader),12500);
    if (!current() || !result || signal.aborted) return null;
    // Use the built-in brand check for cross-world ArrayBuffers.
    try {
      const length = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,"byteLength").get.call(result.bytes);
      if (!length || length>documentLimit) return null;
      if (pageReader && Number.isSafeInteger(result.page) && result.page>=1 && result.page<=100000) preview.page=result.page;
      return expected(new Uint8Array(result.bytes),documentKind(url));
    } catch (_) { return null; }
  }
  return expected(await publicBytes(url,signal,current),documentKind(url));
}

module.exports = { publicAddress, remoteBytes };
