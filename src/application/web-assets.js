"use strict";

const { captureStore, portableText, portableSource } = require("../core/assets.js");
const { publicLocation, problem } = require("../core/viewer.js");
const { documentKind } = require("../core/document.js");
const { currentPage, samePage } = require("../infrastructure/web-viewer.js");
const { captureViewer } = require("../infrastructure/viewer-image.js");
const { materialProbe, viewerLinks } = require("../infrastructure/viewer-materials.js");
const { tr } = require("../i18n/index.js");

function pageMaterials(view,session,report,vault,documents,listed) {
  const store = captureStore(), index = new Map();
  let sequence = 0;
  const writable = () => !!vault?.saveAsset && vault.writable() && vault.current() && !session.refused;
  const clear = () => { store.clear(); index.clear(); };
  const valid = page => session.current() && !session.tabs?.background() && samePage(page,currentPage(view));
  function image(img,source) {
    if (!img?.data || typeof img.data !== "string" || !writable() || !session.visual) return {};
    const kind = ({"image/png":"png","image/jpeg":"jpg","image/webp":"webp"})[img.mimeType];
    if (!kind || img.data.length > 10000000) return {};
    const bytes = Buffer.from(img.data,"base64");
    const imageRef = store.put({size:bytes.length,bytes,kind,source:portableSource(source)});
    return imageRef ? {imageRef,imageExtension:kind} : {};
  }
  function document(entry,result) {
    const url = publicLocation(entry.url);
    const meta = {url,title:result.title || entry.host,page:result.page || result.slide || result.sheet};
    const details = {url,...image(result.image,meta)};
    if (!writable() || result.error || !ArrayBuffer.isView(entry.bytes) || !entry.bytes.length) return details;
    const assetRef = store.put({size:entry.bytes.byteLength,bytes:entry.bytes,kind:entry.kind,document:true,source:portableSource(meta)});
    return {...details,...(assetRef ? {assetRef,extension:entry.kind} : {})};
  }
  async function list(page,a) {
    const data = await materialProbe(page,session.signal,a);
    if (!data || data.code || !valid(page)) return problem(data?.code || "stale_element");
    index.clear();
    const items = data.rows.map(row => {
      const ref = "b"+(++sequence);
      index.set(ref,{page,row});
      const {frameId,kind,label,rect,visible} = row;
      return {ref,frameId,kind,label,rect,visible};
    });
    const offset = (a.offset || 0)+items.length;
    report(tr("Page materials","网页资料"));
    return {items,total:data.total,partial:data.partial || data.total>offset,pageIndicators:data.pages,url:publicLocation(page.url),
      ...(data.total>offset ? {next:{...a,offset}} : {})};
  }
  async function read(page,a) {
    const item = index.get(a.ref);
    if (!item || !samePage(page,item.page)) return problem("stale_element");
    const row = item.row;
    const visual = session.visual && (a.visual ?? ["image","figure"].includes(row.kind));
    if (visual && !session.reserveImage()) return {error:"Image budget reached. Continue in another segment."};
    const data = await materialProbe(page,session.signal,{...row,visual});
    if (!data || data.code || !valid(page)) return problem(data?.code || "stale_element");
    const origin = {title:data.title,url:publicLocation(page.url)};
    const result = {ref:a.ref,...origin,kind:row.kind,label:row.label,frameId:row.frameId};
    if (data.text) {
      const offset = a.offset || 0;
      let end = Math.min(data.text.length,offset+12000);
      if (offset >= data.text.length) return {code:"out_of_range",error:"Offset beyond the end of this material."};
      if (end < data.text.length && /[\ud800-\udbff]/.test(data.text[end-1])) end--;
      result.text = data.text.slice(offset,end);
      result.total = data.text.length;
      if (end<data.text.length) result.next = {action:"material",ref:a.ref,offset:end};
      if (writable()) {
        const source = portableSource(origin), md = portableText({kind:row.kind,text:data.text,rows:data.rows},source);
        result.assetRef = store.put({size:Buffer.byteLength(data.text)+Buffer.byteLength(md),kind:"text",text:data.text,md,source});
        result.extensions = ["txt","md"];
      }
    }
    if (visual) {
      if (data.image) {
        result.image = data.image;
        result.capture = "rendered_raster";
      } else {
        const snap = await captureViewer(view,page,session.signal,{ref:a.ref},row);
        if (!valid(page)) return problem("stale_element");
        if (snap.error) result.visualError = snap.code || "unavailable";
        else {
          result.image = snap.image;
          result.capture = "masked_region";
          result.clipped = snap.region?.clipped;
          result.masked = snap.masked;
        }
      }
      if (result.image) Object.assign(result,image(result.image,origin));
    }
    if (!result.image && !result.text) return {code:result.visualError || "image_needed",error:"No extractable text. Scroll the item into view and request a permitted image."};
    report(tr("Page materials","网页资料"),!!result.image,result.text?.length);
    return result;
  }
  async function save(page,a) {
    if (!writable()) return problem(session.refused ? "denied" : "disabled");
    const ext = a.path.split(".").at(-1).toLowerCase();
    let key = a.ref;
    if (a.action === "download" && key.startsWith("w")) {
      const hit = listed(key);
      if (!hit || hit.source !== "link" || !valid(hit.page) || documentKind(hit.url) !== ext) return problem("stale_element");
      const again = await viewerLinks(hit.page,session.signal,{},hit);
      if (!again.rows?.some(r => r.url === hit.url && r.title === hit.title) || !valid(hit.page) || !writable()) return problem("stale_element");
      const result = await documents.read({action:"document"},hit);
      if (result.error || !result.assetRef) return {error:result.error || "File did not pass document validation.",code:result.code || "invalid_document"};
      key = result.assetRef;
    }
    const asset = store.get(key);
    if (!asset || a.action === "download" && !asset.document) return {code:"stale_asset",error:"This artifact is no longer available. Obtain it again."};
    if (asset.kind === "text" ? !["md","txt"].includes(ext) : !(asset.kind === ext || asset.kind === "jpg" && ext === "jpeg"))
      return {code:"extension_mismatch",error:"Keep the returned file type."};
    if (!writable() || page && !valid(page)) return problem("disabled");
    const bytes = asset.kind === "text" ? Buffer.from(ext === "md" ? asset.md : asset.text,"utf8") : asset.bytes;
    const result = await vault.saveAsset({bytes,kind:ext,path:a.path,source:asset.source});
    if (!result.error) {
      result.source = asset.source;
      if (!/[\[\]|#^]/.test(result.path)) result.embed = "![["+result.path+"]]";
      report(tr("Save material","保存资料"),false,0,"write");
    }
    return result;
  }
  async function call(a) {
    const page = currentPage(view);
    if (a.action === "download" || a.action === "save_asset") return save(page,a);
    if (!page || !valid(page)) return problem("disconnected");
    return a.action === "materials" ? list(page,a) : read(page,a);
  }
  return {call,clear,writable,image,document};
}

module.exports = { pageMaterials };
