"use strict";

const { guardedRead, currentPage, samePage } = require("./web-viewer.js");
const { externalFrame } = require("./viewer-frames.js");
const { runGuest } = require("./viewer-guest.js");
const { nativeInput } = require("./viewer-input.js");
const { delay } = require("./viewer-time.js");

// This fixed isolated program can identify, focus, and recheck a target. It
// cannot synthesize a click, assign a form value, or dispatch a submission.
function guestControls(tree,command) {
  if (tree.error) return {code:tree.error};
  if (!document.body || document.readyState==="loading" || location.href!==command.url) return null;
  const {clean,visible}=tree;
  const protect=tree.sensitiveField;
  if (command.frameId && !tree.frame(command.frameId)) return {code:"restricted"};
  const key=Symbol.for("astronote.viewer.identities.17");
  if (!document[key]) {
    const ids=new WeakMap();
    let last=0,revision=0;
    const identify=el=>{
      if (!el) return 0;
      if (!ids.has(el)) ids.set(el,++last);
      return ids.get(el);
    };
    for (const name of ["input","change","reset"]) document.addEventListener(name,()=>revision++,true);
    Object.defineProperty(document,key,{value:Object.freeze({identify,revision:()=>revision})});
  }
  const {identify,revision}=document[key];
  const controls=[], rows=[];
  const rich='[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[role=combobox]';
  const editable="input:not([type=hidden]),textarea,select,"+rich;
  const query="button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=option],[role=checkbox],[role=radio],[aria-expanded],a[href],details > summary,"+editable;
  const usable=(el,owner)=>el && !el.closest('[inert],[aria-disabled=true],[aria-hidden=true],[data-private],[data-sensitive],[data-confidential],[data-redact]') &&
    !el.matches(':disabled,[readonly],[disabled],[aria-readonly=true]') && !protect(el) && (!tree.privateNode(el.parentElement) ||
      owner && owner!==el && owner.matches(rich) && !protect(owner) && owner.contains(el) && !tree.privateNode(owner.parentElement));
  const typeOf=el=>el.matches("input,select,textarea,button") ? el.type : "";
  const optionsFor=el=>Array.from(el.options).filter(o=>!o.matches(":disabled,[hidden]") && !tree.aggregatesPrivate(o));
  let scanned=0;
  for (const {el,f} of tree.entries) {
    if (!el.matches(query) || command.frameId && f.id!==command.frameId) continue;
    if (++scanned>4500) break;
    const anchor=el.matches("a[href]");
    if (anchor && (el.hasAttribute("ping") || !/^https?:$/.test(el.protocol) || tree.confidential(el.href))) continue;
    if (!anchor && el.closest("a[href]") || !usable(el) || !visible(el)) continue;
    const form=el.form || el.closest("form"), type=typeOf(el), role=el.getAttribute("role");
    const field=el.matches(editable) && !["button","submit","radio","checkbox"].includes(type);
    if (el.matches("input,textarea,select") && !["text","search","textarea","url","email","tel","number","date","checkbox","radio","button","submit","select-one"].includes(type)) continue;
    if (!field && tree.aggregatesPrivate(el) || el.matches("[formtarget]:not([formtarget='_self']),button[type=reset]")) continue;
    if (field && el.matches(rich) && [...el.querySelectorAll(editable)].some(protect)) continue;
    let destination="", fields=[], unsafeForm=false, method="";
    if (form) {
      // A private sibling prevents sending a form, not editing a benign
      // draft or using its filters. Do not read existing values.
      if (form.localName!=="form" || form.target && form.target!=="_self" || !form.elements?.item) continue;
      const url=new URL(el.hasAttribute("formaction") ? el.formAction : form.action || location.href,location.href);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
      destination=url.origin;
      fields=Array.from(form.elements);
      method=String(el.getAttribute("formmethod") || form.method || "get").toLowerCase();
      unsafeForm=fields.some(e=>!e.matches("[type=hidden]") && protect(e)) ||
        [...form.querySelectorAll(rich)].some(protect) || tree.confidential(url.href) ||
        /\/(?:login|signin|password|payment|checkout|sso)(?:[/.]|$)/i.test(url.pathname);
      if (type==="submit" && unsafeForm) continue;
    }
    const labels=(el.getAttribute("aria-labelledby") || "").split(/\s+/).map(k=>el.getRootNode().getElementById?.(k)).filter(Boolean);
    const labelNode=el.labels?.[0];
    if (labels.some(x=>tree.privateNode(x) || tree.aggregatesPrivate(x)) || labelNode && tree.aggregatesPrivate(labelNode)) continue;
    const labelled=labels.map(x=>x.innerText || "").join(" ").trim();
    const searchBox=type==="search" || role==="searchbox" || type==="text" && /(?:^|-|_)(?:search|keyword)(?:[-_ ]|$)/i.test(el.className+" "+el.id);
    const label=clean(el.getAttribute("aria-label") || labelled || labelNode?.innerText ||
      (field ? el.placeholder || el.getAttribute("aria-placeholder") || el.getAttribute("data-placeholder") || el.title || el.name :
        el.innerText || el.title || el.querySelector("img[alt]")?.alt) || (searchBox && "Search") || el.id || (field && (role || "Editor")));
    if (!label || tree.confidential(label)) continue;
    const search=searchBox || type==="text" && (/^(?:q|s|search|keyword|query)$/i.test(el.name) || /搜索|检索|查找|\bsearch\b/i.test(label));
    const kind=anchor ? "link" : search ? "search" : type==="select-one" ? "select" : ["checkbox","radio"].includes(type) ? type :
      field ? "field" : type==="submit" && form ? "submit" : el.matches("details > summary") ? "details" :
      role==="tab" ? "tab" : role==="checkbox" || role==="radio" ? role : "button";
    const options=kind==="select" ? optionsFor(el).slice(0,80).map(o=>clean(o.textContent)) : undefined;
    // Structural identity is independent of scroll, caret, input events,
    // expanded state and DOM mutations outside this control. Replacements,
    // labels, routing and sensitive fields invalidate the old handle.
    const signature=JSON.stringify([f.id,anchor && el.href,el.id,el.name,role,type,label,kind,
      options,identify(form),method,form?.action,form?.target,form?.enctype,unsafeForm,el.getAttribute("formaction"),
      el.getAttribute("formtarget"),el.getAttribute("contenteditable")]);
    if (signature.length>30000) continue;
    const stamp=Symbol.for("astronote.viewer.state.17");
    if (!el[stamp] || el[stamp].signature!==signature) {
      Object.defineProperty(el,stamp,{configurable:true,value:{signature,id:identify({})}});
    }
    controls.push(el);
    rows.push({id:el[stamp].id,kind,label,options,optionsPartial:kind==="select" && el.options.length>80,
      node:tree.id(el),frameId:f.id,rect:tree.absolute(tree.rect(el,f)),expanded:el.getAttribute("aria-expanded"),
      ...(anchor ? {href:el.href,download:el.hasAttribute("download")} : {}),destination,method,unsafeForm,form:identify(form),
      ...(kind==="checkbox" || kind==="radio" ? {checked:el.checked} : {})});
  }
  if (command.op==="inspect") {
    const term=command.query?.trim().toLowerCase(), start=command.offset || 0;
    const matches=term ? rows.filter(r=>r.label.toLowerCase().includes(term)) : rows;
    return {rows:matches.slice(start,start+160),epoch:tree.epoch,version:tree.version,total:matches.length,
      limited:scanned>4500 || tree.partial};
  }
  if (command.epoch!==tree.epoch || tree.partial || window.visualViewport?.scale!==1) return null;
  const match=item=>rows.findIndex(r=>r.id===item.id && r.kind===item.kind && r.label===item.label &&
    r.destination===item.destination && r.form===item.form && r.frameId===item.frameId && r.node===item.node);
  const index=match(command.target);
  if (index<0) return null;
  const target=controls[index], row=rows[index];
  if (row.kind==="link" && (command.target.href!==row.href || row.download!==command.target.download)) return null;
  if (row.unsafeForm && (command.action==="submit" || row.kind==="submit")) return null;
  const edits=[];
  for (const entry of command.fields) {
    const i=match(entry.target);
    const el=controls[i], kind=rows[i]?.kind;
    if (!el || !["field","select","search"].includes(kind) ||
        el!==target && (!row.form || rows[i].form!==row.form)) return null;
    let option;
    if (kind==="select") {
      const options=optionsFor(el);
      if (options.length>80 || options.filter(o=>clean(o.textContent)===entry.text).length!==1) return null;
      option=options.findIndex(o=>clean(o.textContent)===entry.text);
    }
    edits.push({el,text:entry.text,option});
  }
  // Compare the same form membership throughout an approved multi-field
  // operation. Only opaque identities leave this world, never field values.
  const owner=target.form || target.closest("form");
  let shape=0;
  if (owner) {
    const marker=Symbol.for("astronote.viewer.form.17");
    const members=JSON.stringify(Array.from(owner.elements,f=>[identify(f),f.name,f.type,
      !!f.disabled,f.matches(":disabled"),f.getAttribute("formaction"),f.getAttribute("formmethod"),f.getAttribute("formtarget")]));
    if (!owner[marker] || owner[marker].members!==members) Object.defineProperty(owner,marker,
      {configurable:true,value:{members,id:identify({})}});
    shape=owner[marker].id;
  }
  if (command.shape!=null && shape!==command.shape) return null;
  if (command.op==="check") return {ok:true,shape,stamp:JSON.stringify([revision(),tree.revision(),shape])};
  const edit=edits[command.index];
  const el=edit?.el || target;
  const frame=tree.frame(row.frameId);
  const root=el.getRootNode();
  const focused=()=>{
    let active=root.activeElement;
    while (active?.shadowRoot?.activeElement) active=active.shadowRoot.activeElement;
    if (!tree.receiverMatches(el,active)) return;
    if (!usable(active,el) || !active.ownerDocument.hasFocus() || active.matches("[type=file],[type=password]")) return;
    return active;
  };
  const point=()=>{
    const r=tree.rect(el,frame);
    const x=r.x+r.width/2, y=r.y+r.height/2;
    if (x<0 || y<0 || x>=innerWidth || y>=innerHeight || tree.embedded && !tree.embedded.box.clear) return;
    const hit=root.elementFromPoint((x-frame.x)/frame.sx,(y-frame.y)/frame.sy);
    if (!tree.receiverMatches(el,hit) || protect(hit)) return;
    if (frame.element && document.elementFromPoint(x,y)!==frame.element) return;
    return tree.absolute({x,y});
  };
  if (command.op==="reveal") {
    if (!point()) el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
    return {ok:true};
  }
  if (command.op==="point") return point();
  if (command.op==="focus") {
    const location=point();
    if (!location) return null;
    const inner=el.matches(rich) && !el.isContentEditable && el.querySelector(editable);
    if (inner && (!usable(inner,el) || !tree.receiverMatches(el,inner))) return null;
    (inner || el).focus({preventScroll:true});
    return {ok:true,...location};
  }
  if (edit && command.op==="match") {
    const node=el.matches(rich) && !el.isContentEditable && el.querySelector(editable) || el;
    if (!usable(node,el)) return null;
    return {ok:edit.option!=null ? optionsFor(el)[edit.option]===el.selectedOptions[0] :
      node.matches("input,textarea") ? node.value===edit.text : node.isContentEditable && node.innerText.trim()===edit.text.trim()};
  }
  const receiver=focused();
  if (!receiver) return null;
  if (command.op==="key") return {ok:true};
  if (!edit) return null;
  if (edit.option!=null) return {ok:command.op!=="verify" || optionsFor(el)[edit.option]===el.selectedOptions[0],option:edit.option};
  if (command.op==="prepare") {
    if (receiver.matches("input,textarea")) receiver.select();
    else if (receiver.isContentEditable) {
      const range=receiver.ownerDocument.createRange(),sel=receiver.ownerDocument.getSelection();
      range.selectNodeContents(receiver);
      sel.removeAllRanges();sel.addRange(range);
    } else if (!receiver.matches(rich)) return null;
    return {ok:true};
  }
  if (command.op==="verify") {
    // Compare only the new text. Never return old contents to the host.
    const accepted=receiver.matches("input,textarea") ? receiver.value===edit.text :
      receiver.isContentEditable ? receiver.innerText.trim()===edit.text.trim() : false;
    return {ok:accepted};
  }
  return null;
}

async function controlProbe(view,page,signal,op,args,boundPage) {
  const command={op,url:page.url,...args};
  if (op!=="inspect" && args.target?.frameId || externalFrame(args.frameId)) {
    const current=op==="inspect" && boundPage ? boundPage : ()=>currentPage(view);
    if (!samePage(page,current())) return null;
    const value=await runGuest(page,signal,guestControls,command,4200);
    return samePage(page,current()) ? value : null;
  }
  const {result}=await guardedRead(view,page,signal,()=>runGuest(page,signal,guestControls,command,4200),4500,boundPage);
  return result;
}

async function controlDispatch(view,page,signal,args,permit) {
  const valid=()=>samePage(page,currentPage(view));
  const input=nativeInput(page,signal,valid);
  if (!input?.focus()) return false;
  const ask=(op,index)=>controlProbe(view,page,signal,op,{...args,index});
  async function focus(index) {
    if (!(await ask("reveal",index))?.ok || !await delay(signal,30) || !(await ask("focus",index))?.ok) return null;
    if (!await delay(signal,30)) return null;
    return ask(index===undefined ? "key" : "prepare",index);
  }
  for (const [i,edit] of args.fields.entries()) {
    const ready=await focus(i);
    if (!ready?.ok || !input.live()) return false;
    if (ready.option!=null) {
      if (!input.key("Home")) return false;
      for (let n=0;n<ready.option;n++) {
        if (!await delay(signal,12) || !(await ask("key",i))?.ok || !input.key("ArrowDown")) return false;
      }
    } else if (!await input.insert(edit.text,args.target.frameId!=="f0")) return false;
    if (!await delay(signal,60) || !(await ask("verify",i))?.ok) return false;
  }
  if (args.action==="fill" || args.action==="select") return true;
  if (args.action==="submit" && args.target.kind==="search") {
    return !!(await focus())?.ok && permit() && input.key("Enter");
  }
  for (const [i] of args.fields.entries()) {
    if (!(await ask("match",i))?.ok) return false;
  }
  if (!(await ask("reveal"))?.ok || !await delay(signal,32)) return false;
  const point=await ask("point");
  if (!point || point.code) return false;
  return input.pointer({...point,action:"click",embedded:args.target.frameId!=="f0"},async()=>{
    const current=await ask("point");
    return current?.x===point.x && current.y===point.y && permit();
  });
}

module.exports={ controlDispatch, controlProbe };
