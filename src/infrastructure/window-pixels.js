"use strict";

const { privateText } = require("../core/private-text.js");
const { intersect } = require("../core/window-tools.js");
const { problem } = require("../core/viewer.js");
const { surfaceCanvas, decodeRaster, drawMasked, encodeCanvas } = require("./pixels.js");
const { boxOf } = require("./window-view.js");
const { within } = require("./web-navigation.js");

const sensitive = /(?:bearer|password|passwd|passcode|token|session[_-]?id|cookie|api[ _-]?key|private[ _-]?key|secret|验证码|密码|密钥|身份证号|银行卡号)\s*[:=： ]\s*\S+|(?:sk|ghp|gho|github_pat|xoxb|AKIA)[-_][\w-]{9,}|eyJ[a-zA-Z0-9_-]{12,}\.|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:\d[ -]?){15,19}\b/i;
const maskSelector = "input,textarea,select,iframe,webview,object,embed,video,[data-private],[data-sensitive],[autocomplete],[role=textbox]:not(.cm-content),[contenteditable=true]:not(.cm-content,.inline-title),.workspace-sidedock,.workspace-ribbon,.popover,.mais-popover,.tooltip,.menu,.suggestion-container,.modal-container,.notice-container,.mais-messages,.mais-composer-card,.mais-context-row,.mais-action-check,.mais-question-card,.workspace-leaf-content:not([data-type=markdown]):not([data-type=multi-ai-sidebar-view]),.workspace-tab-header-status-container";

function maskRegions(doc,active,area) {
  const masks = [], masked = new Set();
  const cover = el => {
    if (!el || masked.has(el)) return;
    const r = boxOf(el);
    if (r && intersect(r,area)) { masks.push(r); masked.add(el); }
  };
  for (const el of doc.querySelectorAll(maskSelector)) cover(el);
  for (const leaf of doc.querySelectorAll(".workspace-leaf-content")) {
    if (leaf !== active?.leaf?.view?.containerEl && !leaf.matches("[data-type=multi-ai-sidebar-view]") &&
        !leaf.contains(active?.body || null)) cover(leaf);
  }
  for (const el of doc.querySelectorAll(".workspace-tab-header-inner-title,.view-header-title-container,.nav-files-container,.search-results-container,.backlink-pane,.outgoing-link-pane,.status-bar,.titlebar")) cover(el);
  if (active?.body && active.item.type === "markdown") {
    const all = active.body.querySelectorAll(".cm-line,p,li,h1,h2,h3,h4,h5,h6,dt,dd,tr,blockquote,figcaption,summary,details,code,pre,td,th,.callout-title,.inline-title,span.math,.frontmatter-container,.metadata-container");
    if (all.length > 40000) return null;
    for (const el of all) if (privateText(el.textContent) || sensitive.test(el.textContent || "") || el.matches(".metadata-container,.frontmatter-container")) cover(el);
  }
  return masks.length <= 2000 ? masks : null;
}

function blockedSurface(doc) {
  return [...doc.querySelectorAll(".modal-container,.prompt,.modal,.setting-item-control input[type=password],.mais-action-check,.mais-question-card")]
    .some(el => !!boxOf(el));
}

async function windowPixels(owner,active,arg,signal,valid) {
  const {doc,win,meta} = owner;
  const viewport = {x:0,y:0,width:meta.width,height:meta.height};
  const region = arg.scope === "window" ? viewport : active?.item.type === "markdown" &&
    active.item.area && intersect(active.item.area,viewport);
  if (!region || blockedSurface(doc)) return problem("protected");
  const area = arg.width ? intersect({x:region.x+arg.x,y:region.y+arg.y,width:arg.width,height:arg.height},region) : region;
  if (!area || area.width < 2 || area.height < 2 || !valid()) return problem("stale_element");
  const masks = maskRegions(doc,active,area);
  if (!masks) return problem("protected");
  const raw = await within(signal,4000,async () => {
    const frame = await win.webContents.capturePage();
    return !frame.isEmpty() && frame.toDataURL();
  });
  if (!raw || !valid() || blockedSurface(doc) || JSON.stringify(masks) !== JSON.stringify(maskRegions(doc,active,area))) return problem("stale_element");
  const bitmap = await decodeRaster(doc,raw);
  const sx = bitmap.naturalWidth/meta.width, sy = bitmap.naturalHeight/meta.height;
  if (!sx || !sy || Math.abs(sx/sy-1) > .025) return problem("unavailable");
  const scale = r => ({x:r.x*sx,y:r.y*sy,width:r.width*sx,height:r.height*sy});
  const canvas = surfaceCanvas(doc,area.width*sx,area.height*sy,2160,2160,4300000);
  const pixels = {width:canvas.width,height:canvas.height};
  try {
    drawMasked(canvas,bitmap,scale(area),{x:0,y:0,...pixels},
      masks.map(r => scale({x:r.x-5,y:r.y-5,width:r.width+10,height:r.height+10})));
    const image = encodeCanvas(canvas);
    if (!image || !valid()) return problem("stale_element");
    return {contentType:"obsidian_render",image,region:area,pixels,pixelsPerCss:{x:sx,y:sy},geometry:meta,masked:masks.length,at:new Date().toISOString()};
  } finally { canvas.width = canvas.height = 0; }
}

module.exports = { windowPixels, blockedSurface };
