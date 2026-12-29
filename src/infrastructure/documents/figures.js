"use strict";

const { all, attr, first, rid, picture } = require("./package.js");
const { bitmap, drawPicture, label } = require("./canvas.js");

function cache(node,values) {
  if (!node) return [];
  const ref = first(node,"f")?.textContent;
  if (ref && values) return values(ref);
  return all(node,"pt").map(pt => first(pt,"v")?.textContent || "");
}

async function figure(pkg,node,refs,resolveCells) {
  const image = picture(node,refs);
  if (image) return {image};
  const part = refs.get(rid(first(node,"chart")));
  if (!part || !/^(?:ppt|word|xl)\/charts\/chart\d+\.xml$/i.test(part)) return;
  const doc = await pkg.xml(part);
  const title = first(doc,"title");
  const heading = title ? all(title,"t").map(t => t.textContent).join("") : "";
  const series = [];
  for (const ser of all(doc,"ser")) {
    const type = ser.parentElement.localName;
    const tx = first(ser,"tx");
    const name = resolveCells && first(tx,"f") ? cache(tx,resolveCells)[0] || "" : first(tx,"v")?.textContent || "";
    const cats = cache(first(ser,"cat") || first(ser,"xVal"),resolveCells);
    const values = cache(first(ser,"val") || first(ser,"yVal"),resolveCells);
    if (!values.length) continue;
    series.push({type,name,cats,values});
  }
  const caption = [heading,...series.map(s => [s.name,...s.values.map((v,i) =>
    (s.cats[i] ? s.cats[i]+"=" : "") + v)].join("\t"))].filter(Boolean).join("\n");
  return {chart:{heading,series},caption};
}

// Plot only cached values or visible cells in this sheet. Never refresh an embedded
// workbook or execute formulas. The renderer labels its reconstruction.
function drawChart(ctx,chart,box) {
  const {x,y,w,h} = box;
  const {heading,series} = chart;
  const colors = ["#4472c4","#ed7d31","#70ad47","#a5a5a5","#ffc000","#5b9bd5"];
  if (!series.length || series.length > 6) return false;
  const n = Math.max(0,...series.map(s => s.values.length));
  const values = series.flatMap(s => s.values.map(Number));
  if (!n || n > 80 || w < 100 || h < 70 || !values.every(Number.isFinite)) return false;
  const bar = series.every(s => s.type === "barChart");
  if (!bar && !series.every(s => s.type === "lineChart")) return false;
  const min = Math.min(0,...values), max = Math.max(0,...values);
  const size = Math.max(10,Math.min(19,h/15,w/18));
  const width = w-4*size, height = h-5*size;
  if (height < 20 || width < 30) return false;
  const left = x+3.5*size, top = y+2*size;
  const point = v => top + (max-v)/(max-min || 1)*height;
  ctx.save();
  ctx.fillStyle="#fff";ctx.fillRect(x,y,w,h);
  label(ctx,heading,{x,y,w,h:2*size},{size,bold:true,align:"ctr"});
  for (let j=0;j<=4;j++) {
    const v = min + (max-min)*j/4;
    const Y = point(v);
    ctx.fillStyle="#e0e4eb";ctx.fillRect(left,Y,width,1);
    label(ctx,String(Number(v.toPrecision(4))),{x,y:Y-size/2,w:3*size,h:2*size},{size:size*.78,align:"r"});
  }
  const step = width/n;
  const every = Math.max(1,Math.ceil(size*3/step));
  for (let i=0;i<n;i+=every) {
    label(ctx,series[0].cats[i] || String(i+1),{x:left+i*step,y:top+height+3,w:step*every,h:1.2*size},{size:size*.75,align:"ctr"});
  }
  series.forEach((s,i) => {
    const color = colors[i], k = width/series.length;
    ctx.fillStyle=color;ctx.strokeStyle=color;ctx.lineWidth=2.4;
    ctx.fillRect(left+i*k,y+h-size,size*.75,size*.75);
    label(ctx,s.name,{x:left+i*k+size,y:y+h-size,w:k-size,h:size},{size:size*.72});
    if (!bar) ctx.beginPath();
    for (const [j,v] of s.values.entries()) {
      const X = left+j*step;
      if (bar) ctx.fillRect(X+step*(.1+.8*i/series.length),point(0),step*.8/series.length,point(Number(v))-point(0));
      else if (!j) ctx.moveTo(X+step*.5,point(Number(v)));
      else ctx.lineTo(X+step*.5,point(Number(v)));
    }
    if (!bar) ctx.stroke();
  });
  ctx.restore();
  return true;
}

async function drawFigure(ctx,pkg,item,box,fit=true) {
  if (item?.image) {
    const {path,crop} = item.image;
    await bitmap(await pkg.read(path),img => drawPicture(ctx,img,box,fit,crop));
    return true;
  }
  if (item?.chart) {
    if (drawChart(ctx,item.chart,box)) return true;
    if (item.caption) label(ctx,item.caption,box,{size:16});
  }
  return false;
}

module.exports = { figure, drawFigure };
