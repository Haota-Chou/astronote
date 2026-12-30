"use strict";

const { surfaceCanvas, decodeRaster, encodeCanvas,drawMasked } = require("./pixels.js");
const { frameDelta,maxSamples } = require("../core/media.js");
const { contentsFor } = require("./viewer-runtime.js");
const { locateSurface,imageCrop } = require("./viewer-image.js");
const { within,delay } = require("./viewer-time.js");
const { sampleFrames } = require("./media-sampling.js");

// Convert CSS pixels to device-independent compositor coordinates. Crop
// inwards. Mask in the host renderer before retaining any output bytes.
function captureRect(r,zoom) {
  const x=Math.ceil(r.x*zoom),y=Math.ceil(r.y*zoom);
  const width=Math.floor((r.x+r.width)*zoom)-x,height=Math.floor((r.y+r.height)*zoom)-y;
  if (![x,y,width,height].every(Number.isSafeInteger) || width<8 || height<8 || width*height>24000000) return null;
  return {x,y,width,height};
}

async function compositor(context) {
  const {page,signal,player,doc,current}=context;
  const wc=contentsFor(page.guest);
  if (!wc?.capturePage || !await delay(signal,50) || !current()) return {code:"sampling_unavailable"};
  const {node,frameId,epoch}=player;
  const locate=()=>locateSurface(page,signal,{video:true,node,frameId,epoch});
  const before=await locate();
  if (!before?.region || before.code) return {code:before?.code || "stale_element"};
  const rect=imageCrop(before,{}),zoom=wc.getZoomFactor();
  const box=rect && captureRect(rect,zoom);
  if (!box || !current()) return {code:"sampling_unavailable"};
  const raw=await within(signal,4200,async()=>{
    const image=await wc.capturePage(box);
    if (!current() || !image || image.isEmpty()) return null;
    return image.toDataURL();
  });
  if (!raw || !current()) return {code:"sampling_unavailable"};
  const after=await locate();
  const stamp=s=>JSON.stringify([s.epoch,s.region,s.viewport,s.masks]);
  if (!after || after.code || !current() || stamp(before)!==stamp(after) || wc.getZoomFactor()!==zoom)
    return {code:after?.code || "stale_element"};
  const image=await decodeRaster(doc,raw);
  const width=image.naturalWidth,height=image.naturalHeight;
  const sx=width/box.width,sy=height/box.height;
  if (Math.abs(sx/sy-1)>.035 || !current()) return {code:"stale_element"};
  const masks=after.masks.map(m=>({x:(m.x*zoom-box.x)*sx,y:(m.y*zoom-box.y)*sy,width:m.width*zoom*sx,height:m.height*zoom*sy}))
    .filter(m=>m.x+m.width>=-5 && m.y+m.height>=-5 && m.x<width+5 && m.y<height+5);
  const canvas=surfaceCanvas(doc,width,height,1920,1440,2350000);
  try {
    drawMasked(canvas,image,{x:0,y:0,width,height},{x:0,y:0,width:canvas.width,height:canvas.height},masks);
    const out=encodeCanvas(canvas,680000);
    return out ? {url:"data:image/jpeg;base64,"+out.data,masked:masks.length,clipped:rect.clipped} : {code:"frame_budget"};
  } finally { canvas.width=canvas.height=0; }
}

function signature(doc,image) {
  const small=doc.createElement("canvas");
  small.width=96;small.height=54;
  const ctx=small.getContext("2d",{willReadFrequently:true});
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(image,0,0,96,54);
  const data=ctx.getImageData(0,0,96,54).data;
  small.width=small.height=0;
  return data;
}

// Compare with the last KEPT slide. The second check preserves small
// formula and code changes which a full-page average often swallows.
function localChange(a,b) {
  let peak=0;
  for (let y=0;y<48;y+=8) for (let x=0;x<96;x+=12) {
    let total=0;
    for (let i=0;i<8;i++) for(let j=0;j<12;j++) {
      const k=((y+i)*96+x+j)*4;
      for(let c=0;c<3;c++) total+=Math.abs(a[k+c]-b[k+c]);
    }
    peak=Math.max(peak,total/(8*12*3*255));
  }
  return peak;
}

function grid(doc,frames,sources) {
  const cols=frames.length>8 ? 4 : 2, rows=Math.ceil(frames.length/cols),width=cols===4 ? 435:712;
  const height=Math.min(492,Math.round(width*sources[0].naturalHeight/sources[0].naturalWidth));
  const canvas=surfaceCanvas(doc,cols*width,rows*(height+36),1920,2560,4400000),ctx=canvas.getContext("2d");
  try {
    ctx.fillStyle="#171c20";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.scale(canvas.width/(cols*width),canvas.height/(rows*(height+36)));
    ctx.font="500 19px system-ui";ctx.fillStyle="#eeefef";
    sources.forEach((source,i)=>{
      const x=(i%cols)*width,y=Math.floor(i/cols)*(height+36);
      const scale=Math.min((width-4)/source.naturalWidth,height/source.naturalHeight);
      const w=source.naturalWidth*scale,h=source.naturalHeight*scale;
      ctx.drawImage(source,x+(width-w)/2,y+(height-h)/2,w,h);
      ctx.fillText(frames[i].time.toFixed(3)+" s",x+13,y+height+24);
    });
    return encodeCanvas(canvas);
  } finally {canvas.width=canvas.height=0;}
}

async function composeFrames(doc,items,retain,layout="sequence",capacity=maxSamples) {
  if (!Array.isArray(items) || !items.length || items.length>maxSamples || capacity<1) return {};
  const frames=[],sources=[],changes=[],pictures=[],skipped=[];
  let last,more,bytes=0;
  for (const {time,requested,clock,url,clipped,masked} of items) {
    if (!Number.isFinite(time) || !Number.isFinite(requested) || !["player","presentation","decoder"].includes(clock) ||
        !/^data:image\/jpeg;base64,/.test(url)) throw Error("Invalid frame");
    const source=await decodeRaster(doc,url),s=signature(doc,source);
    const delta=frameDelta(last,s);
    if (last && delta<.009 && localChange(last,s)<.068) {
      skipped.push({time,like:frames.length,delta});
      continue;
    }
    if (layout!=="grid" && (pictures.length>=capacity || bytes+url.length>12500000)) {more=requested;break;}
    if (last) changes.push({after:frames.at(-1).time,by:time,delta});
    const img={mimeType:"image/jpeg",data:url.split(",")[1]};
    pictures.push(img);
    frames.push({time,requested,clock,delta,width:source.naturalWidth,height:source.naturalHeight,
      ...(clipped ? {clipped:true}:{}),...(masked ? {masked}:{}),...retain?.(img,time)});
    if (layout==="grid") sources.push(source);
    last=s;bytes+=url.length;
  }
  if (!pictures.length) return {};
  const image=layout==="grid" && frames.length>1 ? grid(doc,frames,sources) : pictures[0];
  return {frames,changes,skipped,layout,image,
    ...(layout==="sequence" && frames.length>1 ? {images:pictures}:{}),...(more!=null ? {more}:{} )};
}

function captureFrames(context,times,live) {
  return sampleFrames(context,times,live,compositor);
}

module.exports={ captureFrames,composeFrames,captureRect,localChange };
