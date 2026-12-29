"use strict";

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
        tree.privateNode(el.parentElement) || el.matches("[contenteditable],[data-sensitive],[data-private]")) continue;
    let role = el.getAttribute("role") || roles[el.tagName.toUpperCase()];
    if (el.tagName === "INPUT" && !role) role = ({search:"searchbox",checkbox:"checkbox",radio:"radio",range:"slider",submit:"button"})[el.type] || "textbox";
    if (!role || !/^[a-zA-Z-]+$/.test(role) || !tree.visible(el)) continue;
    const labels = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map(k => el.getRootNode().getElementById?.(k)).filter(e => e && !tree.privateNode(e) && !tree.aggregatesPrivate(e) && tree.visible(e));
    const label = tree.clean(labels.map(e => e.innerText).join(" ") || el.getAttribute("aria-label") ||
      el.getAttribute("alt") || (!tree.aggregatesPrivate(el.labels?.[0]) && el.labels?.[0]?.innerText) || el.placeholder || el.title ||
      (!el.querySelector("input,textarea,[contenteditable],[data-private]") && !tree.privateNode(el) && !["main","navigation","article","group","banner","form"].includes(role) && !tree.aggregatesPrivate(el) && el.innerText));
    if (tree.confidential(label)) continue;
    const id = tree.id(el);
    let parent = el.parentElement || el.getRootNode()?.host;
    while (parent && !nodes.has(parent)) parent = parent.parentElement || parent.getRootNode()?.host;
    nodes.set(el,id);
    if (term && !(label+" "+role).toLowerCase().includes(term) || found++ < offset) continue;
    const region = rect(tree.rect(el,f));
    const state = {visible:true,enabled:!el.matches(":disabled,[readonly],[aria-disabled=true]"),
      inView:region.x < innerWidth && region.y < innerHeight && region.x + region.width > 0 && region.y + region.height > 0};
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
  const linear = a.action === "scroll";
  const resolved = a.target ? tree.entries.find(i => i.f === frame && tree.id(i.el) === a.target.node) :
    a.version ? hit(a.x,a.y) : {el:linear ? frame.doc.scrollingElement : frame.doc.activeElement,f:frame};
  const {el,f} = resolved || {};
  if (!el || tree.privateNode(el) || !tree.visible(el) || tree.sensitiveField(el) ||
      el.closest("[disabled],[aria-disabled=true],[inert],[aria-hidden=true],[role=textbox],form,[contenteditable],input,textarea,select,[draggable=true][href]")) return {code:"protected"};
  if (linear) {
    let node = el;
    while (node !== f.doc.scrollingElement && node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)
      node = node.parentElement || f.doc.scrollingElement;
    const x = a.x ?? node.scrollLeft + (a.dx || 0), y = a.y ?? node.scrollTop + (a.dy || 0);
    node.scrollTo({left:x,top:y,behavior:"instant"});
    return {status:"scrolled",frameId:f.id,x:node.scrollLeft,y:node.scrollTop,maxY:node.scrollHeight-node.clientHeight};
  }
  const point = tree.rect(el,f);
  const x = a.x ?? point.x+point.width/2, y = a.y ?? point.y+point.height/2;
  const recipient = el.closest("button,summary,[role=button],[role=tab],a,[aria-expanded]") || el;
  if (tree.aggregatesPrivate(recipient)) return {code:"protected"};
  const label = tree.clean(recipient.getAttribute("aria-label") || recipient.title || recipient.innerText || recipient.localName);
  if (tree.confidential(label) || /(?:login|log in|sign in|登录|注册|付款|支付|验证码|授权)/i.test(label) ||
      recipient.closest("a[href],iframe,frame,object,embed") || recipient.matches("[type=submit]") || recipient.form) return {code:"protected"};
  const node = tree.id(el);
  if (a.action === "drag") {
    const end = hit(a.toX,a.toY);
    if (!end || end.f !== f || !end.el || tree.privateNode(end.el) || end.el.closest("form,a,input,button,[role=button],[contenteditable]")) return {code:"protected"};
    for (let i=1;i<=12;i++) if (!hit(x+(a.toX-x)*i/12,y+(a.toY-y)*i/12)) return {code:"protected"};
  }
  if (!a.apply) return {node,label,version:tree.version,frameId:f.id,role:recipient.getAttribute("role") || recipient.localName,
    x,y,expanded:recipient.hasAttribute("aria-expanded")};
  if (a.node !== node || a.label !== label || a.checkedVersion !== tree.version) return {code:"stale_element"};
  const mouse = (type,x0,y0,buttons = 0,detail = 0) => {
    const win = f.doc.defaultView;
    const event = {view:win,bubbles:true,cancelable:true,composed:true,clientX:(x0-f.x)/f.sx,clientY:(y0-f.y)/f.sy,buttons,detail};
    el.dispatchEvent(new win.MouseEvent(type,event));
  };
  if (a.action === "press") {
    const key = a.key.split("+").pop(), ctrlKey = a.key.startsWith("Control+"), shiftKey = a.key.startsWith("Shift+");
    const win = f.doc.defaultView;
    const dispatch = type => el.dispatchEvent(new win.KeyboardEvent(type,{key:key === "Space" ? " " : key,code:key,ctrlKey,shiftKey,bubbles:true,cancelable:true,composed:true}));
    if (dispatch("keydown") && el.isConnected) {
      if (key === "Enter" || key === "Space") el.click();
      else if (key === "Tab") {
        const list = tree.entries.filter(k => k.f === f && k.el.tabIndex >= 0 && tree.visible(k.el) &&
          !tree.privateNode(k.el) && !tree.sensitiveField(k.el) && !k.el.matches(":disabled"));
        const i = list.findIndex(k => k.el === el);
        list[(i+(shiftKey ? -1 : 1)+list.length)%list.length]?.el.focus();
      } else if (key === "Escape") el.closest("dialog[open]")?.close();
      else if (["End","Home"].includes(key)) win.scrollTo({top:key === "End" ? f.doc.scrollingElement.scrollHeight : 0,behavior:"instant"});
      else if (key.includes("Page") || key.includes("Arrow")) win.scrollBy({left:key.endsWith("Right") ? 48 : key.endsWith("Left") ? -48 : 0,
        top:(key.endsWith("Down") ? 1 : key.endsWith("Up") ? -1 : 0)*(key.includes("Page") ? win.innerHeight*.8 : 48),behavior:"instant"});
    }
    dispatch("keyup");
  } else if (a.action === "hover") { mouse("mouseover",x,y); mouse("mouseenter",x,y); mouse("mousemove",x,y); }
  else if (a.action === "drag") {
    mouse("mousedown",x,y,1);
    for (let i=1;i<=12;i++) mouse("mousemove",x+(a.toX-x)*i/12,y+(a.toY-y)*i/12,1);
    mouse("mouseup",a.toX,a.toY);
  } else mouse(a.action === "click" ? "click" : "dblclick",x,y,0,a.action === "click" ? 1 : 2);
  return {status:"dispatched"};
}

async function surfaceProbe(view,page,signal,arg,boundPage) {
  const resolve = boundPage && ["tree","frames"].includes(arg.action) ? boundPage : () => currentPage(view);
  if (!samePage(page,resolve())) return problem("changed_tab");
  const fn = ["tree","frames"].includes(arg.action) ? semanticTree : gesture;
  const result = await runGuest(page,signal,fn,arg);
  if (!samePage(page,resolve())) return problem("changed_tab");
  return result && !result.code ? result : problem(result?.code || "stale_element");
}

module.exports = { surfaceProbe };
