"use strict";

const { all, attr, child, first, relations, strings } = require("./package.js");
const { figure, drawFigure } = require("./figures.js");
const { label, raster } = require("./canvas.js");

const theme = {dk1:"#000000",lt1:"#ffffff",dk2:"#1f497d",lt2:"#eeece1",tx1:"#111111",bg1:"#ffffff",
  accent1:"#4472c4",accent2:"#ed7d31",accent3:"#a5a5a5",accent4:"#ffc000",accent5:"#5b9bd5",accent6:"#70ad47"};

function color(node) {
  const rgb=attr(first(node,"srgbClr"),"val");
  if (/^[a-f0-9]{6}$/i.test(rgb)) return "#"+rgb;
  const key = attr(first(node,"schemeClr"),"val");
  if (Object.hasOwn(theme,key)) return theme[key];
}

function position(node,frame) {
  const tx=child(child(node,"spPr") || child(node,"grpSpPr") || node,"xfrm");
  const off=child(tx,"off"), ext=child(tx,"ext");
  if (!off || !ext) return null;
  const x=frame.x+Number(attr(off,"x"))*frame.sx, y=frame.y+Number(attr(off,"y"))*frame.sy;
  const w=Number(attr(ext,"cx"))*frame.sx, h=Number(attr(ext,"cy"))*frame.sy;
  if (![x,y,w,h].every(Number.isFinite)) return null;
  const inner=child(tx,"chOff"), range=child(tx,"chExt");
  const sx=w/Number(attr(range,"cx")) || frame.sx, sy=h/Number(attr(range,"cy")) || frame.sy;
  return {x,y,w,h,rot:Number(attr(tx,"rot") || 0)/60000,
    frame:inner ? {x:x-sx*Number(attr(inner,"x")),y:y-sy*Number(attr(inner,"y")),sx,sy} : frame};
}

function paintShape(ctx,node,box) {
  const {x,y,w,h}=box;
  const props = child(node,"spPr");
  const type=attr(child(props,"prstGeom"),"prst");
  const fill=color(child(props,"solidFill"));
  const pen=color(child(props,"ln"));
  if (!fill && !pen) return;
  ctx.beginPath();
  if (type==="ellipse") ctx.ellipse(x+w/2,y+h/2,Math.max(0,w/2),Math.max(0,h/2),0,0,2*Math.PI);
  else if (type==="line" || node.localName==="cxnSp") {ctx.moveTo(x,y);ctx.lineTo(x+w,y+h);}
  else if (type==="triangle") {ctx.moveTo(x+w/2,y);ctx.lineTo(x+w,y+h);ctx.lineTo(x,y+h);ctx.closePath();}
  else ctx.rect(x,y,w,h);
  if (fill) {ctx.fillStyle=fill;ctx.fill();}
  if (pen) {ctx.strokeStyle=pen;ctx.lineWidth=2;ctx.stroke();}
}

function table(ctx,node,box) {
  const rows=all(node,"tr");
  const h=box.h/rows.length;
  let clipped=false;
  rows.forEach((r,i)=>{
    const cells=all(r,"tc");
    const w=box.w/cells.length;
    cells.forEach((c,j)=>{
      const x=box.x+j*w,y=box.y+i*h;
      ctx.fillStyle=color(first(child(c,"tcPr"),"solidFill")) || (i ? "#f1f5f9" : "#cadbee");
      ctx.fillRect(x,y,w,h);ctx.strokeStyle="#a3b7ce";ctx.strokeRect(x,y,w,h);
      const text=strings(c);
      if (label(ctx,text,{x:x+4,y:y+4,w:w-8,h:h-8},{size:Math.max(9,Math.min(20,h*.42)),bold:!i,center:true})<text.length) clipped=true;
    });
  });
  return clipped;
}

async function slide(pkg,part,dimensions,current) {
  const doc = await pkg.xml(part), refs = await relations(pkg,part);
  const tree=first(doc,"spTree");
  if (!tree || doc.documentElement.localName!=="sld") throw Error();
  const {width,height,scale} = dimensions;
  const placements = [];
  async function collect(group,frame,depth) {
    if (depth>48) throw Error();
    for (const node of group.children) {
      if (!current()) throw Error();
      if (!["sp","pic","cxnSp","grpSp","graphicFrame"].includes(node.localName) ||
          /^(1|true)$/i.test(attr(first(node,"cNvPr"),"hidden"))) continue;
      const box = position(node,frame);
      if (node.localName==="grpSp") { await collect(node,box?.frame || frame,depth+1);continue; }
      const art=await figure(pkg,node,refs);
      const words=all(node,"p").map(strings).join("\n");
      const text=[words,art?.caption].filter(Boolean).join("\n");
      placements.push({node,box,art,text});
    }
  }
  await collect(tree,{x:0,y:0,sx:scale,sy:scale},0);
  const unplaced=placements.filter(p=>!p.box && (p.text || p.art));
  return {
    text:placements.map(p=>p.text).filter(Boolean).join("\n"),
    render:() => raster(width,height,current,async ctx=>{
      const bg=first(doc,"bg");
      const bgColor=color(first(bg,"solidFill"));
      if (bgColor) {ctx.fillStyle=bgColor;ctx.fillRect(0,0,width,height);}
      const backdrop=bg && await figure(pkg,bg,refs);
      let omitted=0,clipped=0;
      if (backdrop) try { await drawFigure(ctx,pkg,backdrop,{x:0,y:0,w:width,h:height},false); } catch (_) {omitted++;}
      let index=0;
      for (const item of placements) {
        if (!current()) throw Error();
        const {node,text,art}=item;
        if (!item.box && !text && !art) continue;
        const box=item.box || {x:64,y:45+index++*(height-90)/unplaced.length,w:width-128,h:(height-90)/unplaced.length};
        const {x,y,w,h,rot}=box;
        ctx.save();
        if (rot) {ctx.translate(x+w/2,y+h/2);ctx.rotate(rot*Math.PI/180);ctx.translate(-x-w/2,-y-h/2);}
        paintShape(ctx,node,box);
        if (art) {
          try { if (!await drawFigure(ctx,pkg,art,box,false)) omitted++; }
          catch (_) { omitted++; }
        } else if (first(node,"tbl")) {
          if (table(ctx,node,box)) clipped++;
        } else if (text) {
          const props=first(node,"rPr");
          const size=Math.max(10,Math.min(160,Number(attr(props,"sz") || 2000)*127*scale));
          const style={size,bold:attr(props,"b")==="1",color:color(first(props,"solidFill")),
            align:attr(first(node,"pPr"),"algn"),center:attr(first(node,"bodyPr"),"anchor")==="ctr"};
          if (label(ctx,text,{x:x+6,y:y+4,w:Math.max(1,w-12),h:Math.max(1,h-8)},style)<text.length) clipped++;
        } else if (node.localName==="pic" || node.localName==="graphicFrame") omitted++;
        ctx.restore();
      }
      return {...(omitted?{omittedDrawings:omitted}:{}),...(clipped?{clippedShapes:clipped}:{}),
        ...(unplaced.length?{estimatedPositions:unplaced.length}:{})};
    })
  };
}

module.exports = { slide };
