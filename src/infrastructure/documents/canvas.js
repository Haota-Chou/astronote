"use strict";

const { signature } = require("./text.js");

// Canvas is the sole output surface. Never load an Office file in a browser
// frame or native app. Only validated, in-package raster bytes enter a decoder.
function imageInfo(bytes) {
  const kind = signature(bytes);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16 = (i,le = true) => view.getUint16(i,le);
  const u32 = (i,le = true) => view.getUint32(i,le);
  let width, height;
  if (kind === "png") {
    width = u32(16,false); height = u32(20,false);
  } else if (kind === "gif") {
    width = u16(6); height = u16(8);
  } else if (kind === "bmp") {
    width = u32(18); height = Math.abs(view.getInt32(22,true));
  } else if (kind === "jpeg") {
    let p = 2;
    while (p < bytes.length && bytes[p++] === 255) {
      while (bytes[p] === 255) p++;
      const tag = bytes[p++], n = u16(p,false);
      if (n < 2 || n + p > bytes.length) break;
      if (tag >= 192 && tag <= 207 && ![196,200,204].includes(tag)) {
        height = u16(p+3,false); width = u16(p+5,false);
        break;
      }
      p += n;
    }
  } else if (kind === "webp") {
    const type = String.fromCharCode(...bytes.subarray(12,16));
    if (type === "VP8X") {
      width = 1 + (u32(24) & 0xffffff); height = 1 + (u32(27) & 0xffffff);
    } else if (type === "VP8L") {
      width = (u16(21) & 16383) + 1; height = (u32(21) >> 14 & 16383) + 1;
    } else if (type === "VP8 ") {
      width = u16(26) & 16383; height = u16(28) & 16383;
    }
  } else if (kind === "avif") {
    for (let i = 8; i < Math.min(bytes.length-12,1048576); i++)
      if (u32(i,false) === 0x69737065) { width = u32(i+8,false); height = u32(i+12,false); break; }
  }
  if (!width || !height || width > 32768 || height > 32768 || width * height > 40000000) throw Error();
  return {kind,width,height};
}

async function bitmap(bytes,draw) {
  const {kind} = imageInfo(bytes);
  const img = await createImageBitmap(new Blob([bytes],{type:"image/" + kind}));
  try { draw(img); } finally { img.close(); }
}

function jpeg(canvas) {
  for (const quality of [.9,.78,.6]) {
    const data = canvas.toDataURL("image/jpeg",quality).split(",")[1];
    if (data && data.length <= 2800000) return {mimeType:"image/jpeg",data};
  }
  throw Error();
}

async function raster(width,height,current,draw) {
  if (![width,height].every(n => Number.isFinite(n) && n > 0)) throw Error();
  const canvas = document.createElement("canvas");
  const scale = Math.min(3,1920/Math.max(width,height));
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext("2d",{alpha:false});
  try {
    if (!current()) throw Error();
    ctx.scale(scale,scale);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,width,height);
    ctx.imageSmoothingQuality = "high";
    const details = await draw(ctx) || {};
    if (!current()) throw Error();
    return { image:jpeg(canvas), ...details };
  } finally { canvas.width = canvas.height = 0; }
}

async function imagePage(bytes,current) {
  const {width,height} = imageInfo(bytes);
  return raster(width,height,current,async ctx => {
    await bitmap(bytes,img => ctx.drawImage(img,0,0,width,height));
    return {pixels:[width,height]};
  });
}

function drawPicture(ctx,img,box,fit = true,crop = {}) {
  const {x,y,w,h} = box;
  const l = crop.l || 0, t = crop.t || 0;
  const iw = img.width * (1-l-(crop.r || 0)), ih = img.height * (1-t-(crop.b || 0));
  if (iw <= 0 || ih <= 0) return;
  const k = Math.min(w/iw,h/ih);
  const dw = fit ? iw*k : w, dh = fit ? ih*k : h;
  ctx.drawImage(img,img.width*l,img.height*t,iw,ih,x+(w-dw)/2,y+(h-dh)/2,dw,dh);
}

function font(ctx,size,bold = false) {
  ctx.font = (bold ? "600 " : "") + size + 'px "Segoe UI","Microsoft YaHei",sans-serif';
  ctx.textBaseline = "top";
}

// Return a UTF-16 boundary for the first undisplayed character. Measure a
// bounded run even if the document contains a single multi-megabyte line.
function lines(ctx,text,width,limit) {
  const parts = [];
  let pos = 0;
  while (pos < text.length && parts.length < limit) {
    const chunk = text.slice(pos,pos+1024);
    const end = chunk.indexOf("\n");
    let k = end < 0 ? chunk.length : end;
    if (k && ctx.measureText(chunk.slice(0,k)).width > width) {
      let a = 1, b = k;
      while (a < b) {
        const n = Math.ceil((a+b)/2);
        if (ctx.measureText(chunk.slice(0,n)).width <= width) a = n;
        else b = n-1;
      }
      k = a;
    }
    if (k && /[\uD800-\uDBFF]/.test(chunk[k-1])) k += k === 1 ? 1 : -1;
    parts.push(text.slice(pos,pos+k).replace(/\r$/,""));
    pos += k + (end === k ? 1 : 0);
  }
  return {parts,length:pos};
}

function label(ctx,text,box,{size=18,bold=false,color="#1d2533",align="l",center=false} = {}) {
  font(ctx,size,bold);
  const {x,y,w,h} = box, step = size * 1.28;
  const rows = lines(ctx,text,w,Math.max(1,Math.floor(h/step)));
  ctx.save();
  ctx.beginPath(); ctx.rect(x,y,w,h); ctx.clip();
  ctx.fillStyle = color;
  ctx.textAlign = align === "ctr" ? "center" : align === "r" ? "right" : "left";
  const left = x + (align === "ctr" ? w/2 : align === "r" ? w : 0);
  const top = y + (center ? Math.max(0,(h-rows.parts.length * step)/2) : 0);
  rows.parts.forEach((s,i) => ctx.fillText(s,left,top+i*step,w));
  ctx.restore();
  return rows.length;
}

function visualCursor(result,from,to,total) {
  return {
    visualRange:{offset:from,end:to},
    ...(to < total ? {nextVisual:{page:result.page,offset:to}} :
      result.page < result.pages ? {nextVisual:{page:result.page+1}} : {})
  };
}

async function reflow(text,result,current) {
  const start = result.match ?? result.offset;
  return raster(1050,1360,current,ctx => {
    const n = label(ctx,text.slice(start,start+60000),{x:58,y:55,w:934,h:1250},{size:20});
    return visualCursor(result,start,start+n,text.length);
  });
}

module.exports = { imageInfo, imagePage, raster, bitmap, drawPicture, font, lines, label, visualCursor, reflow, jpeg };
