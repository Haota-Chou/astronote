"use strict";

// Only a validated, cropped raster can leave this module. The original pixels
// live in the renderer for the duration of the operation, never on disk.
function surfaceCanvas(doc,w,h,maxW = 1664,maxH = 2304,maxPixels = 3700000) {
  if (![w,h,maxW,maxH,maxPixels].every(n => Number.isFinite(n) && n > 0)) throw Error("Invalid geometry");
  const scale = Math.min(1,maxW/w,maxH/h,Math.sqrt(maxPixels/(w*h)));
  const canvas = doc.createElement("canvas");
  canvas.width = Math.max(1,Math.round(w*scale));
  canvas.height = Math.max(1,Math.round(h*scale));
  return canvas;
}
async function decodeRaster(doc,src) {
  if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(src) || src.length > 48000000) throw Error("Not a bounded raster");
  const image = doc.createElement("img");
  image.src = src;
  await image.decode();
  if (!image.naturalWidth || image.naturalWidth*image.naturalHeight > 48000000) throw Error("Image too large");
  return image;
}
function encodeCanvas(canvas,maximum = 2100000) {
  for (const quality of [.9,.8,.68,.54]) {
    const data = canvas.toDataURL("image/jpeg",quality).split(",")[1];
    if (data && data.length * .75 <= maximum) return {mimeType:"image/jpeg",data};
  }
  return null;
}

function drawMasked(canvas,image,src,dest,masks) {
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image,src.x,src.y,src.width,src.height,dest.x,dest.y,dest.width,dest.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(dest.x,dest.y,dest.width,dest.height);
  ctx.clip();
  ctx.fillStyle = "#343a40";
  for (const r of masks) {
    const x = dest.x + (r.x - src.x)*dest.width/src.width, y = dest.y + (r.y - src.y)*dest.height/src.height;
    const w = r.width*dest.width/src.width, h = r.height*dest.height/src.height;
    ctx.fillRect(Math.floor(x)-5,Math.floor(y)-5,Math.ceil(w)+11,Math.ceil(h)+11);
  }
  ctx.restore();
}

module.exports = { surfaceCanvas, decodeRaster, encodeCanvas, drawMasked };
