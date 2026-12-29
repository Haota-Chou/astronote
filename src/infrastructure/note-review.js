"use strict";

const { boxOf, noteLayout, scrollArea, viewEntries } = require("./window-view.js");
const { intersect } = require("../core/window-tools.js");

// Only count geometry in an already rendered, authorized reading pane. Do not
// change the theme, activate tabs, scroll, or serialize DOM text and images.
function evaluateLayout(view,file,review) {
  const entries=viewEntries(view,true).filter(e=>e.item.visible && e.leaf.view?.file===file &&
    e.leaf.view.getMode?.()==="preview");
  if(!entries.length)return;
  const entry=entries.find(e=>e.item.active) || entries[0],pane=scrollArea(entry);
  const box=boxOf(pane);
  if(!box || !pane.querySelector(".markdown-preview-sizer"))return;
  const {marginNotes}=noteLayout(entry);
  const result={scope:"viewport",theme:pane.ownerDocument.body.classList.contains("theme-dark")?"dark":"light",
    width:box.width,height:box.height,marginNotes:marginNotes.visibleCount,overlaps:marginNotes.overlaps.length,
    tables:0,formulas:0,images:0,partial:marginNotes.partial};
  const warn=code=>review.warn(code,0);
  if(result.overlaps)warn("sidenote_overlap");
  const seen=new Set();
  for(const el of pane.querySelectorAll("img,table,.math,.math-block,.MathJax")) {
    if(el.parentElement?.closest(".math,.math-block,.MathJax"))continue;
    const b=boxOf(el);
    if(!b || !intersect(box,b))continue;
    if(seen.size===300){result.partial=true;break;}
    seen.add(el);
    if(el.localName==="img") {
      result.images++;
      if(!el.complete || !el.naturalWidth)review.pending.add("images");
      else if(b.width<96 && el.naturalWidth>b.width*2.5)warn("small_image");
      continue;
    }
    const table=el.localName==="table";
    if(table)result.tables++;else result.formulas++;
    const math=table?null:el.querySelector("mjx-container,mjx-math,.MathJax") || el;
    // MathJax can scroll within an inline wrapper. A span has zero scrollWidth
    // even when a wide inner expression is visibly cut off.
    const ink=math?.querySelector("mjx-math,svg");
    const width=Math.max(b.width,el.scrollWidth,math?.scrollWidth || 0,boxOf(ink)?.width || 0);
    let available=Math.min(box.width,math?.clientWidth || box.width);
    for(let ancestor=el.parentElement;ancestor && ancestor!==pane;ancestor=ancestor.parentElement) {
      if(ancestor.clientWidth && ancestor.ownerDocument.defaultView.getComputedStyle(ancestor).overflowX!=="visible")
        available=Math.min(available,ancestor.clientWidth);
    }
    if(width>available+2 || b.x<box.x-2 || b.x+b.width>box.x+box.width+2)
      warn(table?"wide_table":"wide_formula");
  }
  return result;
}

module.exports = { evaluateLayout };
