"use strict";

const { nativeInput } = require("./viewer-input.js");
const { runGuest } = require("./viewer-guest.js");
const { currentPage, samePage } = require("./web-viewer.js");
const { problem } = require("../core/viewer.js");

function semanticTree(tree,a) {
  if (tree.error) return {code:tree.error};
  const rect = r => r && Object.fromEntries(Object.entries(r).map(([k,v]) => [k,Math.round(v)]));
  if (a.action === "frames") {
    return {version:tree.version,frames:tree.frames.slice(0,100).map(f => ({
      frameId:f.id,parent:f.parent,accessible:f.allowed,
      ...(f.allowed ? {title:tree.clean(f.doc.title)} : {reason:f.reason}),rect:rect(f.rect)
    })),partial:tree.partial || tree.frames.length > 100};
  }
  if (a.frameId && !tree.frame(a.frameId)) return {code:"restricted"};
  const roles = {
    H1:"heading",H2:"heading",H3:"heading",H4:"heading",H5:"heading",H6:"heading",
    IMG:"img",A:"link",IFRAME:"iframe",BUTTON:"button",TEXTAREA:"textbox",NAV:"navigation",
    ASIDE:"complementary",HEADER:"banner",FOOTER:"contentinfo",MAIN:"main",ARTICLE:"article",
    SUMMARY:"button",TABLE:"table",TH:"columnheader",TR:"row",VIDEO:"video",LABEL:"label",
    CANVAS:"canvas",SVG:"img",MATH:"math",SELECT:"combobox",DETAILS:"group",DIALOG:"dialog",
    PRE:"code",P:"paragraph",LI:"listitem",FORM:"form",FIGURE:"figure"
  };
  const result = [], term = a.query?.trim().toLowerCase(), offset = a.offset || 0;
  const nodes = new WeakMap();
  let found = 0;
  for (const {el,f} of tree.entries) {
    if (a.frameId && a.frameId !== f.id || el.matches("[type=hidden]") || tree.sensitiveField(el) ||
        tree.privateNode(el.parentElement) || el.matches("[data-sensitive],[data-private]")) continue;
    let role = el.getAttribute("role") || roles[el.tagName.toUpperCase()];
    if (!role && el.isContentEditable && !el.parentElement?.isContentEditable) role="textbox";
    if (el.tagName === "INPUT" && !role) role = ({search:"searchbox",checkbox:"checkbox",radio:"radio",range:"slider",submit:"button"})[el.type] || "textbox";
    if (!role || !/^[a-zA-Z-]+$/.test(role) || !tree.visible(el)) continue;
    const labels = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map(k => el.getRootNode().getElementById?.(k)).filter(e => e && !tree.privateNode(e) && !tree.aggregatesPrivate(e) && tree.visible(e));
    const label = tree.clean(labels.map(e => e.innerText).join(" ") || el.getAttribute("aria-label") ||
      el.getAttribute("alt") || (!tree.aggregatesPrivate(el.labels?.[0]) && el.labels?.[0]?.innerText) || el.placeholder || el.getAttribute("aria-placeholder") || el.getAttribute("data-placeholder") || el.title ||
      (!el.querySelector("input,textarea,[contenteditable],[data-private]") && !tree.privateNode(el) && !["main","navigation","article","group","banner","form"].includes(role) && !tree.aggregatesPrivate(el) && el.innerText));
    if (tree.confidential(label)) continue;
    const id = tree.id(el);
    let parent = el.parentElement || el.getRootNode()?.host;
    while (parent && !nodes.has(parent)) parent = parent.parentElement || parent.getRootNode()?.host;
    nodes.set(el,id);
    if (term && !(label+" "+role).toLowerCase().includes(term) || found++ < offset) continue;
    const region = rect(tree.absolute(tree.rect(el,f)));
    const state = {visible:true,enabled:!el.matches(":disabled,[readonly],[aria-disabled=true]"),
      inView:tree.rect(el,f).x < innerWidth && tree.rect(el,f).y < innerHeight && region.x + region.width > 0 && region.y + region.height > 0};
    for (const prop of ["expanded","selected","checked","pressed","level"]) {
      const v = el.getAttribute("aria-"+prop);
      if (v && /^(true|false|mixed|[1-9])$/.test(v)) state[prop] = v;
    }
    if (/^H[1-6]$/.test(el.tagName)) state.level = +el.tagName.slice(1);
    result.push({id,parent:nodes.get(parent) || null,role,label,frameId:f.id,rect:region,...state});
    if (result.length > 100) break;
  }
  return {type:"dom_aria_tree",version:tree.version,viewport:tree.viewport,nodes:result.slice(0,100),partial:tree.partial,
    ...(result.length > 100 ? {next:{...a,offset:offset+100}} : {})};
}

function gesture(tree,a) {
  if (tree.error) return {code:tree.error};
  if (a.version && a.version !== tree.version || a.target && a.target.epoch !== tree.epoch) return {code:"stale_element"};
  const frame = tree.frame(a.frameId || a.target?.frameId);
  if (!frame) return {code:"restricted"};
  const hit = (x,y) => {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || tree.partial ||
        tree.masks.some(r => x >= r.x-3 && y >= r.y-3 && x <= r.x+r.width+3 && y <= r.y+r.height+3)) return null;
    let root = document, f = tree.frames[0], element;
    for (let i=0;i<18;i++) {
      const e = root.elementFromPoint((x-f.x)/f.sx,(y-f.y)/f.sy);
      if (!e || e === element) break;
      element = e;
      if (e.shadowRoot) root = e.shadowRoot;
      else if (e.matches("iframe,frame")) {
        f = tree.frames.find(k => k.element === e && k.allowed);
        if (!f) return null;
        root = f.doc;
      } else break;
    }
    return {el:element,f};
  };
  const linear=a.action==="scroll";
  const resolved=a.target ? tree.entries.find(i=>i.f===frame && tree.id(i.el)===a.target.node) :
    a.version ? hit(a.x,a.y) : {el:linear ? frame.doc.scrollingElement : frame.doc.activeElement,f:frame};
  const {el,f}=resolved || {};
  if (!el || el.closest("[disabled],[aria-disabled=true],[inert],[aria-hidden=true],[draggable=true][href],[data-private],[data-sensitive]") ||
      tree.sensitiveField(el) || tree.privateNode(el) && !(a.target && ["field","search","select"].includes(a.target.kind)) ||
      !tree.visible(el)) return {code:"protected"};
  if (linear) {
    let node=el;
    while (node!==f.doc.scrollingElement && node.scrollHeight<=node.clientHeight && node.scrollWidth<=node.clientWidth)
      node=node.parentElement || f.doc.scrollingElement;
    const dx=a.x!=null ? a.x-node.scrollLeft : a.dx || 0;
    const dy=a.y!=null ? a.y-node.scrollTop : a.dy || 0;
    const box=node===f.doc.scrollingElement ? {x:f.x,y:f.y,width:f.doc.documentElement.clientWidth,height:f.doc.documentElement.clientHeight} :
      tree.rect(node,f);
    const point=tree.absolute({x:box.x+box.width/2,y:box.y+box.height/2});
    return {status:"scroll",frameId:f.id,node:tree.id(node),...point,dx,dy,
      left:node.scrollLeft,top:node.scrollTop,maxY:node.scrollHeight-node.clientHeight};
  }
  const point=tree.rect(el,f);
  const x=a.x ?? point.x+point.width/2, y=a.y ?? point.y+point.height/2;
  const recipient=el.closest("button,summary,[role=button],[role=tab],a,[aria-expanded]") || el;
  if (!a.target && tree.aggregatesPrivate(recipient) && recipient!==f.doc.body) return {code:"protected"};
  const label=a.target?.label || tree.clean(recipient.getAttribute("aria-label") || recipient.title ||
    (recipient===f.doc.body ? "Page" : recipient.innerText || recipient.localName));
  if (!label || tree.confidential(label) || recipient.closest("a[href],iframe,frame,object,embed") ||
      !a.target && (recipient.matches("[type=submit]") || recipient.closest("form") || recipient.form)) return {code:"protected"};
  const node=tree.id(el);
  if (a.action==="drag") {
    const end=hit(a.toX,a.toY);
    if (!end || end.f!==f || !end.el || tree.privateNode(end.el) || end.el.closest("form,a,input,button,[role=button],[contenteditable]")) return {code:"protected"};
    for (let i=1;i<=16;i++) if (!hit(x+(a.toX-x)*i/16,y+(a.toY-y)*i/16)) return {code:"protected"};
  }
  if (a.action!=="press") {
    const local=el.getRootNode().elementFromPoint((x-f.x)/f.sx,(y-f.y)/f.sy);
    if (!tree.receiverMatches(el,local) || f.element && document.elementFromPoint(x,y)!==f.element ||
        tree.embedded && !tree.embedded.box.clear) return {code:"stale_element"};
  }
  if (a.action==="press" && a.focus) {
    let active=el.getRootNode().activeElement;
    if (a.target && active!==el && !el.contains(active)) {
      el.focus({preventScroll:true});
      active=el.getRootNode().activeElement;
    }
    if (!active || !el.ownerDocument.hasFocus() || a.target && !tree.receiverMatches(el,active) ||
        tree.sensitiveField(active)) return {code:"protected"};
  }
  return {node,label,version:tree.version,frameId:f.id,role:recipient.getAttribute("role") || recipient.localName,
    ...tree.absolute({x,y}),expanded:recipient.hasAttribute("aria-expanded")};
}

async function dispatchGesture(view,page,signal,arg,before,permit) {
  const valid=()=>samePage(page,currentPage(view));
  const input=nativeInput(page,signal,valid);
  if (!input?.focus()) return false;
  const check=async focus=>{
    const probe=await surfaceProbe(view,page,signal,{...arg,focus});
    return !probe.error && probe.node===before.node && probe.label===before.label &&
      probe.x===before.x && probe.y===before.y && (!arg.version || probe.version===arg.version);
  };
  if (arg.action==="press") return await check(true) && await permit() && input.key(arg.key);
  if (!await check(false)) return false;
  return input.pointer({...arg,...before,embedded:before.frameId!=="f0"},async()=>await check(false) && permit());
}

async function surfaceProbe(view,page,signal,arg,boundPage) {
  const resolve = boundPage && ["tree","frames"].includes(arg.action) ? boundPage : () => currentPage(view);
  if (!samePage(page,resolve())) return problem("changed_tab");
  const fn = ["tree","frames"].includes(arg.action) ? semanticTree : gesture;
  const result = await runGuest(page,signal,fn,arg);
  if (!samePage(page,resolve())) return problem("changed_tab");
  return result && !result.code ? result : problem(result?.code || "stale_element");
}

module.exports = { surfaceProbe, dispatchGesture };
