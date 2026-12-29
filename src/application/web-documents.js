"use strict";

const { rememberOrigin } = require("../core/study/trace.js");
const { documentKind } = require("../core/document.js");
const { remoteBytes } = require("../infrastructure/documents/remote.js");
const { readDocument } = require("../infrastructure/documents/read.js");
const { tr } = require("../i18n/index.js");

function webDocuments(view,session,report) {
  let cached, sequence = 0;
  function clear() { cached = null; }
  async function read(arg,entry) {
    if (arg.visual && !session.reserveImage()) return {error:"Use the existing images or read text."};
    const preview = {};
    if (entry) {
      const {url,page} = entry;
      const kind = documentKind(url);
      if (!kind || !session.current()) return {error:"Choose a PDF, DOCX, PPTX, XLSX or CSV file."};
      const refusal = await session.navigation.authorize(url);
      if (refusal) return refusal;
      const bytes = await remoteBytes(view,url,page,session.signal,session.current,preview);
      if (!bytes || !session.current()) return {error:"Document unavailable. Use a direct document link, without redirects or sign-in."};
      cached = {bytes,kind,url,host:new URL(url).host,ref:"d" + ++sequence};
    } else if (!cached || cached.ref !== arg.ref) return {error:"Use the most recent document ref."};
    const {kind,bytes,host,ref} = cached;
    const requested = entry && kind === "pdf" && /^#page=(\d{1,5})\b/.exec(new URL(entry.url).hash);
    const initial = requested ? Number(requested[1]) : preview.page;
    const cursor = initial && !arg.page && !arg.query && arg.offset===undefined ? {...arg,page:initial} : arg;
    const result = await readDocument(kind,bytes,cursor,session.current,session.signal);
    if (!session.current() || cached?.ref !== ref) return {error:"Access ended."};
    if (result.error) return {ref,host,...result};
    if (result.page===initial && cursor!==arg) result.pageSource=requested ? "PDF link fragment" : "visible PDF.js page";
    Object.assign(result,session.rememberDocument?.({bytes,kind,url:cached.url,host,ref},result) || {});
    report(tr("Read {0} · {1}","读取 {0} · {1}",kind.toUpperCase(),host),!!result.image,result.text?.length || 0);
    return rememberOrigin({ref,host,...result},{url:cached.url,remote:true});
  }
  return {read,clear};
}

module.exports = { webDocuments };
