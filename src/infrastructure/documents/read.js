"use strict";

const { loadPdfJs } = require("obsidian");
const { documentLimit, documentPage } = require("../../core/document.js");
const { officeSource } = require("./office.js");

function csvSource(bytes) {
  const text = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  if (text.length > 4000000 || /[\u0000-\u0008\u000b\u000e-\u001f]|^\s*<(?:\?xml|!doctype|html|head|body|script|form|svg|div|title)\b/i.test(text)) throw Error();
  return {kind:"csv", count:1, text:() => text};
}

async function renderSheet(doc,index,current,signal) {
  const page = await doc.getPage(index);
  const canvas = document.createElement("canvas");
  let task;
  const stop = () => task?.cancel();
  try {
    if (!current()) throw Error();
    const natural = page.getViewport({scale:1});
    const longest = Math.max(natural.width,natural.height);
    if (!Number.isFinite(longest) || longest <= 0) throw Error();
    const viewport = page.getViewport({scale:Math.min(3,1680/longest)});
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    if (!canvas.width || !canvas.height) throw Error();
    task = page.render({canvas,canvasContext:canvas.getContext("2d"),viewport,annotationMode:0});
    signal.addEventListener("abort",stop,{once:true});
    await task.promise;
    if (!current()) throw Error();
    const jpeg = canvas.toDataURL("image/jpeg",0.86).split(",")[1];
    if (!jpeg || jpeg.length > 2800000) throw Error();
    return {mimeType:"image/jpeg",data:jpeg};
  } finally {
    signal.removeEventListener("abort",stop);
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

async function pdfSource(bytes, current, signal) {
  if (String.fromCharCode(...bytes.subarray(0,5)) !== "%PDF-") throw Error();
  const pdf = await loadPdfJs();
  if (!current()) throw Error();
  const task = pdf.getDocument({data:new Uint8Array(bytes), isEvalSupported:false, disableFontFace:true, useSystemFonts:false,
    maxImageSize:24000000, disableAutoFetch:true, disableStream:true, stopAtErrors:true, enableXfa:false });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort",close);
    Promise.resolve(task.destroy()).catch(() => {});
  };
  signal?.addEventListener("abort",close,{once:true});
  try {
    const doc = await task.promise;
    return {kind:"pdf", count:doc.numPages, close, render:i => renderSheet(doc,i,current,signal), async text(i) {
      const page = await doc.getPage(i);
      try {
        if (!current()) throw Error();
        const {items} = await page.getTextContent();
        const parts = [];
        let size = 0;
        for (const item of items) {
          if (typeof item.str !== "string") continue;
          if ((size += item.str.length + 1) > 4000000) throw Error();
          parts.push(item.str, item.hasEOL ? "\n" : " ");
        }
        return parts.join("").replace(/ +\n/g,"\n").replace(/([\p{Script=Han}]) +(?=\p{Script=Han})/gu,"$1").trim();
      } finally { page.cleanup(); }
    }};
  } catch (error) { close(); throw error; }
}

async function readDocument(kind, data, args, current, signal) {
  if (args.visual && kind !== "pdf") return {error:"Page images are available for PDFs."};
  return withSource(kind,data,current,signal,async (source,valid) => {
    const result = await documentPage(source,args,valid);
    if (args.visual && result.page && !result.error && valid()) {
      result.image = await source.render(result.page);
      result.contentType = "pdf_page_image";
    }
    return result;
  });
}

// Manually selected attachments are independent of automatic access. Parse
// once for all pages. A single image-only PDF is shown as an image draft.
async function documentAttachment(kind,data,current) {
  return withSource(kind,data,current,null,async (source,valid) => {
    const count = source.count, limit = 16000;
    let text = "", truncated = false, found = false;
    for (let i = 1; i <= count; i++) {
      if (i > 48 || text.length >= limit) { truncated = true; break; }
      if (!valid()) throw Error();
      const page = (await source.text(i)).trim();
      if (page) found = true;
      const part = source.names ? " · " + source.names[i-1] : "";
      const marker = count === 1 && !part ? "" : "[" + kind.toUpperCase() + " " + i + "/" + count + part + "]\n";
      text += (i > 1 ? "\n\n" : "") + marker + (page || "[No text layer]");
    }
    if (!found) {
      if (valid() && kind === "pdf" && count === 1) return {image:await source.render(1)};
      return {error:"No text layer."};
    }
    return {text:text.slice(0,limit).replace(/[\uD800-\uDBFF]$/,""),truncated:truncated || text.length > limit};
  });
}

async function withSource(kind,data,current,signal,read) {
  if (signal?.aborted || !current() || !data?.byteLength || data.byteLength > documentLimit) return {error:"Document unavailable, empty or larger than 24 MiB."};
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop,20000);
  const valid = () => !controller.signal.aborted && current();
  signal?.addEventListener("abort",stop,{once:true});
  let source;
  try {
    source = kind === "pdf" ? await pdfSource(bytes,valid,controller.signal) : kind === "csv" ? csvSource(bytes) :
      await officeSource(kind,bytes,valid);
    const result = await read(source,valid);
    return valid() ? result : {error:"Document read timed out or stopped."};
  } catch (_) {
    return {error:current() ? "Could not read this document. It may be invalid, encrypted, oversized or unsupported." : "Stopped."};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",stop);
    source?.close?.();
  }
}

module.exports = { documentAttachment, readDocument };
