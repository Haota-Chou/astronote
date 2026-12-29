"use strict";

const { loadPdfJs } = require("obsidian");
const { privateText } = require("../../core/private-text.js");
const { documentLimit, documentPage, imageKinds } = require("../../core/document.js");
const { officeSource } = require("./office.js");
const { officePdf } = require("./convert.js");
const { openDocument } = require("./opendocument.js");
const { signature, textSource } = require("./text.js");
const { imagePage, imageInfo, reflow, jpeg } = require("./canvas.js");
const { gridPage } = require("./sheets.js");
const { compound } = require("./compound.js");
const { legacyWord } = require("./binary-word.js");
const { legacySlides } = require("./binary-slides.js");
const { legacySheets } = require("./biff.js");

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
    return {image:jpeg(canvas)};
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
    return {kind:"pdf", count:doc.numPages, close, layout:"PDF page", render:r => renderSheet(doc,r.page,current,signal), async text(i) {
      const page = await doc.getPage(i);
      try {
        if (!current()) throw Error();
        const {items} = await page.getTextContent();
        const parts = [];
        let size = 0;
        for (const item of items) {
          if (typeof item.str !== "string") continue;
          if ((size += item.str.length + 1) > 16000000) throw Error();
          parts.push(item.str, item.hasEOL ? "\n" : " ");
        }
        return parts.join("").replace(/ {2,}/g," ").replace(/ +\n/g,"\n").replace(/([\p{Script=Han}]) +(?=\p{Script=Han})/gu,"$1").trim();
      } finally { page.cleanup(); }
    }};
  } catch (error) { close(); throw error; }
}

async function sourceFor(kind,bytes,current,signal) {
  if (kind === "pdf") return pdfSource(bytes,current,signal);
  if (["txt","csv","tsv"].includes(kind)) return textSource(kind,bytes);
  if (imageKinds.includes(kind)) {
    if (imageInfo(bytes).kind !== kind.replace(/^jpg$/,"jpeg")) throw Error();
    return {kind, count:1, layout:"raster image", text:()=>"", emptyWarning:"Image only. Use visual:true to read it.",
      render:()=>imagePage(bytes,current)};
  }
  if (["odt","odp","ods"].includes(kind)) return openDocument(kind,bytes,current);
  if (["doc","xls","ppt"].includes(kind)) {
    const pkg=compound(bytes,current);
    return kind==="doc" ? legacyWord(pkg,current) : kind==="ppt" ? legacySlides(pkg,current) : legacySheets(pkg,current);
  }
  if (signature(bytes) !== "zip") throw Error();
  return officeSource(kind,bytes,current);
}

// PDF pages from an installed, isolated exporter provide the page order and
// image. Spreadsheets retain searchable cell addresses and visible-sheet
// order. Do not guess the mapping when a converter inserts or drops sheets.
async function renderedOffice(kind,bytes,source,current,signal,owner) {
  let pages;
  try {
    const pdf = await officePdf(kind,bytes,current,signal,owner);
    if (!pdf || !current()) return;
    pages = await pdfSource(pdf,current,signal);
    if (kind !== "docx" && source.count !== pages.count) {
      pages.close();
      return;
    }
    return {...(kind==="docx" ? pages : source),kind,render:pages.render,close:pages.close,
      renderedText:kind==="docx" ? null : i=>pages.text(i),
      layout:"LibreOffice PDF export (may differ from Microsoft Office)"};
  } catch (_) { pages?.close(); }
}

async function readDocument(kind,data,args,current,signal) {
  return withSource(kind,data,current,signal,async (source,valid,bytes,abort) => {
    // In Word the rendered page boundary also determines where to find text.
    // For other formats a visual request alone needs the native converter.
    const native = kind==="docx" && args.cursor!=="preview" || args.visual && (kind==="pptx" || kind==="xlsx" && !args.query && !args.offset);
    const rendered = native ? await renderedOffice(kind,bytes,source,valid,abort,signal) : null;
    try {
      const active = rendered || source;
      const result = await documentPage(active,args,valid);
      if (!args.visual || !result.page || result.error || !valid()) return result;
      try {
        const visual = kind === "xlsx" && result.truncated ? source : active;
        // Native pages may also contain a header, footer or master slide
        // that is absent from the searchable body/cell representation.
        if (visual.renderedText && privateText(await visual.renderedText(result.page))) return {error:"Protected text on this page."};
        const image = visual.render ? await visual.render(result) :
          ["csv","tsv"].includes(kind) ? await gridPage(await visual.text(result.page),kind,result,valid) :
            await reflow(await visual.text(result.page),result,valid);
        if (!image.image) throw Error();
        Object.assign(result,{layout:visual.layout,...image,contentType:kind+"_page_image"});
      } catch (_) {
        result.imageUnavailable = "Could not render this view. Use the returned text only.";
      }
      return result;
    } finally { rendered?.close(); }
  });
}

// The initial chat excerpt is bounded. Preserve the actual cursor in the
// untrimmed source, without counting headings or separators as page text.
async function documentAttachment(kind,data,current) {
  return withSource(kind,data,current,null,async (source,valid) => {
    const count=source.count,limit=16000;
    let text="",found=false,next,omitted=0;
    for (let i=1;i<=count;i++) {
      if (!valid()) throw Error();
      if (i>48 || text.length>=limit) {next={page:i};break;}
      const raw=await source.text(i);
      const blocked=privateText(raw);
      if (blocked) omitted++;
      const page=blocked ? "[Protected page omitted]" : raw;
      const name=source.names ? " · "+source.names[i-1] : "";
      const header=(i>1?"\n\n":"") + (count===1 && !name ? "" : "["+kind.toUpperCase()+" "+i+"/"+count+name+"]\n");
      const room=limit-text.length-header.length;
      if (room<=0) {next={page:i};break;}
      const shown=page.trim() ? page : "[No text layer]";
      const part=shown.slice(0,room).replace(/[\uD800-\uDBFF]$/,"");
      if (!blocked && page.trim()) found=true;
      text+=header+part;
      if (shown.length>part.length) {
        next={page:i,offset:page.trim() ? part.length : 0};
        break;
      }
    }
    if (omitted && !found && !next) return {error:"Protected text on this page."};
    const metadata={pages:count,layout:source.layout,encoding:source.encoding,...(next?{next}:{})};
    if (!omitted && !found && valid() && kind==="pdf" && count===1) return {...metadata,...await source.render({page:1})};
    return {...metadata,text,truncated:!!next,...(!found ? {imageOnly:true} : {})};
  });
}

async function withSource(kind,data,current,signal,read) {
  if (signal?.aborted || !current()) return {error:"Stopped."};
  if (!data?.byteLength || data.byteLength>documentLimit) return {error:"Document empty or larger than "+documentLimit/1048576+" MiB."};
  const bytes=data instanceof Uint8Array ? data : new Uint8Array(data);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const timer=setTimeout(stop,35000);
  const valid=()=>!controller.signal.aborted && current();
  signal?.addEventListener("abort",stop,{once:true});
  let source;
  try {
    source=await sourceFor(kind,bytes,valid,controller.signal);
    if (!valid()) throw Error();
    if (source.names?.some(privateText)) return {error:"Protected worksheet name."};
    const result=await read(source,valid,bytes,controller.signal);
    return valid() ? result : {error:signal?.aborted || !current() ? "Stopped." : "Document read timed out."};
  } catch (_) {
    if (!current() || signal?.aborted) return {error:"Stopped."};
    if (controller.signal.aborted) return {error:"Document read timed out."};
    return {error:"Could not read this document. It may be invalid, encrypted, oversized or unsupported."};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",stop);
    source?.close?.();
  }
}

module.exports = { documentAttachment, readDocument, pdfSource };
