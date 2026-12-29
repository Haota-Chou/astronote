"use strict";

const { runGuest } = require("./viewer-guest.js");
const { entryUrl, listEntries } = require("../core/web-entry.js");
const { problem } = require("../core/viewer.js");

// Use the same guest tree for links, materials, page indicators and controls.
// No raw HTML, input values, model-supplied selectors or network requests.
function materialsInView(tree,a) {
  if (tree.error) return {code:tree.error};
  if (a.frameId && !tree.frame(a.frameId)) return {code:"restricted"};
  const result = [], pages = [], query = String(a.query || "").toLowerCase();
  const skip = el => !tree.visible(el) || tree.privateNode(el) || tree.blockedForm(el) || a.links && el.closest("form") || el.closest("dialog,[aria-modal=true],[aria-disabled=true],template,[disabled],[inert],[data-private]");
  const privateText = t => tree.confidential(t) || /(?:password|cookie|token|authorization|secret|验证码|密码|口令)\s*[:=：]\s*\S+|\bbearer\s+\S+|(?:\d[ -]?){15,19}\b/i.test(t);
  const pageInfo = (el,f) => {
    if (pages.length >= 12 || el.matches("input,textarea,[contenteditable]")) return;
    const r = tree.rect(el,f);
    if (r.y+r.height <= 0 || r.y >= innerHeight || r.x+r.width <= 0 || r.x >= innerWidth) return;
    const number = el.getAttribute("data-page-number") || el.getAttribute("data-page") || el.getAttribute("aria-valuenow");
    const text = tree.clean(el.getAttribute("aria-label") || el.innerText,90);
    const match = /(?:page|slide|第)\s*(\d{1,6})\s*(?:页|張|张|頁|of\s*(\d{1,6})|\/\s*(\d{1,6}))?/i.exec(text)
      || /^(\d{1,6})\s*\/\s*(\d{1,6})$/.exec(text);
    const n = Number(number || match?.[1]);
    if (Number.isSafeInteger(n) && n>0 && n<1000000)
      pages.push({frameId:f.id,page:n,total:Number(match?.[2] || match?.[3]) || undefined,
        evidence:number ? "visible_page_attribute" : "visible_page_indicator",
        area:Math.max(0,Math.min(innerHeight,r.y+r.height)-Math.max(0,r.y))*Math.max(0,Math.min(innerWidth,r.x+r.width)-Math.max(0,r.x))});
  };
  let total = 0, partial = tree.partial;
  for (const {el,f} of tree.entries) {
    if (a.frameId && a.frameId !== f.id) continue;
    if (a.links) {
      if (el.localName !== "a" || !el.href || typeof el.href !== "string" || el.href.length > 2048 || el.hasAttribute("ping") ||
          skip(el) || el.closest(".b_ad,.b_adTop,.b_adBottom") || el.hasAttribute("download") && !/\.(?:pdf|docx|pptx|xlsx|csv)$/i.test(el.pathname)) continue;
      const title = tree.clean(el.innerText || el.getAttribute("aria-label") || el.title,181);
      if (!title || title.length > 180 || privateText(title) || /^\w+:\/\//.test(title)) continue;
      if (a.match && (tree.id(el) !== a.match.node || f.id !== a.match.frameId || a.match.epoch !== tree.epoch)) continue;
      result.push({title,url:el.href,frameId:f.id,node:tree.id(el),epoch:tree.epoch});
      if (result.length >= 3000) { partial = true; break; }
      continue;
    }
    if (el.matches("[data-page],[data-page-number],[aria-valuenow][aria-label*=page i],.page-number,.pageNumber,.page-info,[role=status],[aria-current=page],.slide-number,[aria-label^=Page i]") &&
        !skip(el)) pageInfo(el,f);
    let kind;
    if (el.matches("table")) kind = "table";
    else if (el.matches("pre,code") && !el.parentElement?.closest("pre")) kind = "code";
    else if (el.matches("math,.katex,.MathJax,mjx-container,[role=math],.math-block,.math-inline,[data-latex],[data-tex]")) kind = "formula";
    else if (el.matches("img,canvas,svg,[role=img]")) kind = el.localName === "img" ? "image" : "figure";
    else continue;
    if (skip(el) || el.parentElement?.closest("math,.katex,.MathJax,mjx-container,[role=math],.math-block,.math-inline,[data-latex],[data-tex]") ||
        el.querySelector("textarea,input,select,iframe,object,embed,[contenteditable],[role=textbox],[data-private],[data-sensitive]")) continue;
    if (a.node && (tree.id(el) !== a.node || tree.epoch !== a.epoch || f.id !== a.frameId)) continue;
    const rect = tree.rect(el,f);
    if (rect.width < 2 || rect.height < 2 || kind === "figure" && (rect.width < 28 || rect.height < 24)) continue;
    if (tree.aggregatesPrivate(el)) continue;
    const label = tree.clean(el.getAttribute("alt") || el.getAttribute("aria-label") || el.title ||
      el.querySelector("caption,figcaption,title")?.textContent || (!tree.aggregatesPrivate(el.closest("figure")?.querySelector("figcaption")) && el.closest("figure")?.querySelector("figcaption")?.innerText) ||
      (kind === "code" || kind === "formula" ? el.innerText : ""),150);
    if (tree.secret.test(label) || privateText(label) || el.closest("button,[role=button],nav")) continue;
    const title = tree.clean(f.doc.title,150);
    const row = {node:tree.id(el),frameId:f.id,kind,label,rect,epoch:tree.epoch,
      visible:rect.x+rect.width>0 && rect.y+rect.height>0 && rect.x<innerWidth && rect.y<innerHeight};
    if (a.node) {
      if (row.kind !== a.kind || row.label !== a.label) return {code:"stale_element"};
      let text = "", rows, image;
      if (kind === "table" || kind === "code" || kind === "formula") {
        if (Array.from(el.querySelectorAll("*")).some(c => tree.privateNode(c))) return {code:"protected"};
        if (kind === "formula") {
          const tex = el.getAttribute("data-latex") || el.getAttribute("data-tex") || el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
          text = tex || el.innerText || el.getAttribute("aria-label") || (el.localName === "math" ? el.textContent : "");
        } else if (kind === "table") {
          rows = Array.from(el.rows).filter(r => tree.visible(r)).map(r => Array.from(r.cells).filter(c => tree.visible(c)).map(c => c.innerText));
          text = rows.map(r => r.join("\t")).join("\n");
        } else text = el.innerText;
        if (privateText(text)) return {code:"protected"};
        if (text.length > 4000000) return {code:"material_too_large"};
      }
      if (a.visual && (el.localName === "img" || el.localName === "canvas")) {
        const width = el.naturalWidth || el.width, height = el.naturalHeight || el.height;
        const scale = Math.min(1,1800/width,2200/height,Math.sqrt(3500000/(width*height)));
        if (Number.isFinite(scale) && scale > 0 && (el.localName !== "img" || el.complete && el.naturalWidth)) {
          try {
            const dst = f.doc.createElement("canvas");
            dst.width = Math.max(1,Math.round(width*scale)); dst.height = Math.max(1,Math.round(height*scale));
            const ctx = dst.getContext("2d");
            ctx.fillStyle = "#ffffff"; ctx.fillRect(0,0,dst.width,dst.height);
            ctx.drawImage(el,0,0,dst.width,dst.height);
            const data = dst.toDataURL("image/jpeg",.9).split(",")[1];
            if (data && data.length < 2800000) image = {data,mimeType:"image/jpeg"};
          } catch (_) { /* Origin-restricted image. Only the masked viewport can be used. */ }
        }
      }
      return {row,title:privateText(title) ? "" : title,text,rows,image};
    }
    if (query && !(kind+" "+label).toLowerCase().includes(query)) continue;
    if (total++ < (a.offset || 0) || result.length >= 40) continue;
    result.push(row);
  }
  if (a.node) return {code:"stale_element"};
  return {rows:result,total,partial,pages:pages.sort((a,b)=>b.area-a.area)};
}

function materialProbe(page,signal,args) {
  return runGuest(page,signal,materialsInView,args,7000);
}

async function viewerLinks(page,signal,a,match) {
  const check = match && {node:match.node,frameId:match.frameId,epoch:match.epoch};
  const data = await materialProbe(page,signal,{links:true,frameId:a.frameId,match:check});
  if (!data || data.code) return problem(data?.code || "unavailable");
  const origin = new URL(page.url).origin, offset = a.offset || 0;
  const rows = data.rows.filter(r => r.url !== page.url && entryUrl(r.url,true,true) &&
    (new URL(r.url).origin === origin || entryUrl(r.url,false,true))).map(r => ({...r,page,source:"link"}));
  const selected = listEntries(rows,a.query,true,offset,33);
  return {rows:selected.slice(0,32),partial:data.partial || selected.length > 32,
    ...(selected.length > 32 ? {next:{...a,offset:offset+32}} : {})};
}

module.exports = { materialProbe, viewerLinks };
