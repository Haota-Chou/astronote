"use strict";

const { surfaceCanvas, decodeRaster, encodeCanvas, drawMasked } = require("./pixels.js");
const { currentPage, mainLeaf, samePage } = require("./web-viewer.js");
const { tabId } = require("./viewer-tabs.js");
const { runGuest } = require("./viewer-guest.js");
const { externalFrame, near } = require("./viewer-frames.js");
const { delay, within } = require("./viewer-time.js");
const { problem } = require("../core/viewer.js");

function locateImage(tree,a) {
  if (tree.error) return {code:tree.error};
  if (a.epoch && tree.epoch !== a.epoch) return {code:"stale_element"};
  if (a.scroll) {
    window.scrollTo({left:a.scroll.x,top:a.scroll.y,behavior:"instant"});
    return {moved:true};
  }
  if (tree.partial || tree.masks.length > 1200 || window.visualViewport?.scale !== 1) return {code:"protected"};
  let region;
  if (a.node) {
    const item = tree.entries.find(i => i.f.id === a.frameId && tree.id(i.el) === a.node);
    if (!item || !tree.visible(item.el)) return {code:"stale_element"};
    if (a.video && item.el.localName!=="video") return {code:"stale_element"};
    if (a.video && (item.el.mediaKeys || item.el.webkitKeys)) return {code:"protected_media"};
    if (tree.privateNode(item.el)) return {code:"protected"};
    region = tree.rect(item.el,item.f);
  } else if (a.frameId && a.frameId !== "f0") {
    const frame = tree.frame(a.frameId);
    if (!frame) return {code:"restricted"};
    region = frame.rect;
  }
  return {viewport:tree.viewport,epoch:tree.epoch,version:tree.version,region,masks:tree.masks,box:tree.embedded?.box};
}

function imageCrop(info,requested) {
  const {width,height} = info.viewport;
  const r = info.region || (requested.width ? requested : {x:0,y:0,width,height});
  const left = Math.max(0,r.x), top = Math.max(0,r.y);
  const w = Math.min(width,r.x+r.width)-left, h = Math.min(height,r.y+r.height)-top;
  if (!(w >= 1 && h >= 1)) return null;
  return {x:left,y:top,width:w,height:h,clipped:h < r.height || w < r.width};
}

async function locateSurface(page,signal,args) {
  const data=await runGuest(page,signal,locateImage,args);
  if (!externalFrame(args.frameId) || !data || data.code) return data;
  const outer=await runGuest(page,signal,locateImage,{});
  const box=data.box;
  if (!box?.clear || !outer?.masks || !near({x:0,y:0,width:box.width,height:box.height},
      {x:0,y:0,width:data.viewport.width,height:data.viewport.height})) return {code:"protected"};
  const match=outer.masks.filter(m=>m.reason==="cross_origin" && near(m,box.outer));
  if (match.length!==1) return {code:"protected"};
  const project=r=>({...r,x:r.x+box.x,y:r.y+box.y});
  const local=data.region || {x:0,y:0,width:box.width,height:box.height};
  const region=project({x:Math.max(0,local.x),y:Math.max(0,local.y),
    width:Math.min(local.x+local.width,box.width)-Math.max(0,local.x),
    height:Math.min(local.y+local.height,box.height)-Math.max(0,local.y)});
  return {...data,region,viewport:outer.viewport,
    masks:outer.masks.filter(m=>m!==match[0]).concat(data.masks.map(project))};
}

async function captureViewer(view,page,signal,arg,target) {
  const valid = () => !signal.aborted && samePage(page,currentPage(view));
  const doc = view.rootEl.ownerDocument, guest = page.guest;
  const locate = args => locateSurface(page,signal,args);
  const request = target ? {node:target.node,frameId:target.frameId,epoch:target.epoch} : {frameId:arg.frameId};
  let initial = await locate(request);
  if (!valid() || !initial || initial.code) return problem(initial?.code || "stale_element");
  const vp = initial.viewport, long = arg.mode === "full";
  const origin = {x:vp.scrollX,y:vp.scrollY};
  const head = long ? (arg.offset || 0) : 0;
  if (head >= vp.pageHeight) return problem("unavailable");
  const width = Math.min(vp.width,vp.clientWidth || vp.width), height = Math.min(vp.height,vp.clientHeight || vp.height);
  const right = Math.min(vp.pageWidth,width*6), columns = Math.max(1,Math.ceil(right/width));
  const cap = Math.min(16,Math.floor(24/columns));
  const stop = long ? Math.min(vp.pageHeight,head+Math.min(14000,height*cap)) : vp.height;
  let left = 0, rowHeight = 0;
  let canvas, seen = head, first, warning, ratio;
  const kinds = new Set();
  let count = 0, tiles = 0;
  const zoom = guest.getZoomFactor?.() || 1;
  const move = async (x,y) => {
    const result = await locate({epoch:initial.epoch,scroll:{x,y}});
    return result?.moved && await delay(signal,125);
  };
  try {
    do {
      if (long && !await move(left,seen)) return problem("stale_element");
      const before = long ? await locate(request) : initial;
      if (!valid() || !before || before.code) return problem(before?.code || "stale_element");
      const v = before.viewport;
      if (initial.epoch !== before.epoch || v.width !== vp.width || v.height !== vp.height || v.dpr !== vp.dpr ||
          long && (v.scrollY > seen+1 || seen >= v.scrollY+height || v.scrollX > left+1 || left >= v.scrollX+width)) return problem("stale_element");
      const clip = long ? {x:left-v.scrollX,y:seen-v.scrollY,width:Math.min(width-left+v.scrollX,right-left),height:Math.min(height-seen+v.scrollY,stop-seen)} : imageCrop(before,arg);
      if (!clip) return { ...problem("unavailable"),hint:"Target outside the viewport. Scroll to the element and inspect again." };
      const captured = await within(signal,3500,async () => {
        const frame = await guest.capturePage();
        if (!frame || frame.isEmpty()) return null;
        return frame.toDataURL();
      });
      if (!captured || !valid()) return problem("unavailable");
      const after = await locate(request);
      if (!after || after.code || before.epoch !== after.epoch ||
          JSON.stringify(v) !== JSON.stringify(after.viewport) || JSON.stringify(before.masks) !== JSON.stringify(after.masks) ||
          JSON.stringify(before.region) !== JSON.stringify(after.region) || !valid()) return problem("stale_element");
      const image = await decodeRaster(doc,captured);
      const sx = image.naturalWidth/v.width, sy = image.naturalHeight/v.height;
      if (!(sx > 0 && sy > 0) || Math.abs(sx/sy-1) > .025 || guest.getZoomFactor?.() !== zoom) return problem("stale_element");
      ratio = {x:sx,y:sy};
      const scale = r => ({x:r.x*sx,y:r.y*sy,width:r.width*sx,height:r.height*sy});
      if (!canvas) {
        canvas = surfaceCanvas(doc,(long ? right : clip.width)*sx,(long ? stop-head : clip.height)*sy,1800,long ? 9000 : 2400,long ? 5800000 : 3700000);
        first = {clip,version:before.version};
      }
      const y1 = long ? Math.round(canvas.height*(seen-head)/(stop-head)) : 0;
      const y2 = long ? Math.round(canvas.height*(seen-head+clip.height)/(stop-head)) : canvas.height;
      const masks = before.masks.map(r => {
        kinds.add(r.reason); count++;
        return scale({x:r.x-6,y:r.y-6,width:r.width+12,height:r.height+12});
      });
      const x1 = long ? Math.round(canvas.width*left/right) : 0;
      const x2 = long ? Math.round(canvas.width*(left+clip.width)/right) : canvas.width;
      drawMasked(canvas,image,scale(clip),{x:x1,y:y1,width:x2-x1,height:y2-y1},masks);
      tiles++; left += clip.width;
      if (rowHeight && rowHeight !== clip.height) return problem("stale_element");
      rowHeight = clip.height;
      if (left >= right) { seen += rowHeight; left = rowHeight = 0; }
      if (!long) break;
      if (v.pageHeight !== vp.pageHeight) warning = "Page height changed. Check the next offset for lazy content.";
    } while (seen < stop && tiles < 24 && valid());
    if (!valid()) return problem("changed_tab");
    const image = encodeCanvas(canvas);
    if (!image) return problem("unavailable");
    const full = long ? {tiles,columns,offset:head,through:seen,partial:seen < vp.pageHeight || !!warning || vp.pageWidth > right || left > 0,
      ...(seen < vp.pageHeight || warning ? {next:{action:"capture",mode:"full",offset:seen}} : {}),...(warning ? {warning} : {})} : {};
    return {host:page.host,tabId:tabId(mainLeaf(view)),time:new Date().toISOString(),
      contentType:long ? "page_strip" : arg.ref || arg.frameId || arg.width ? "page_region" : "visible_page_image",
      viewport:vp,zoom,pixelsPerCss:ratio,version:first.version,region:long ? {x:0,y:head,width:right,height:seen-head} : first.clip,
      pixels:{width:canvas.width,height:canvas.height},masked:{count,reasons:[...kinds]},...full,image};
  } finally {
    if (long && valid()) await move(origin.x,origin.y);
    if (canvas) canvas.width = canvas.height = 0;
  }
}

module.exports = { captureViewer, imageCrop, locateSurface };
