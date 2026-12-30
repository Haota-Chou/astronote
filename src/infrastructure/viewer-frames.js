"use strict";

const { viewerSource } = require("./viewer-runtime.js");
const { withInspector } = require("./viewer-bridge.js");
const { webAddress, loopbackOrigin, sideEffectUrl } = require("../core/web-address.js");
const { delay, within } = require("./viewer-time.js");

const policies=new WeakMap(), ids=new WeakMap();
const worldName="astronote-embedded-17";
function framePolicy(signal,policy) { policies.set(signal,policy); }
function cleanupSignal(signal) {
  const fresh=new AbortController().signal;
  const access=policies.get(signal);
  if (access) framePolicy(fresh,{blocked:access.blocked,granted:access.granted,authorize:async()=>({code:"denied"})});
  return fresh;
}
function externalFrame(id) { return typeof id==="string" && /^f9\d{8}$/.test(id); }

function identifier(guest,frame,rootId) {
  let cache=ids.get(guest);
  if (!cache) ids.set(guest,cache={serial:900000000,items:new Map()});
  const key=[rootId,frame.id,frame.loaderId,frame.url,frame.urlFragment].join("/");
  if (!cache.items.has(key)) {
    if (cache.items.size>=256) cache.items.delete(cache.items.keys().next().value);
    cache.items.set(key,"f"+(++cache.serial));
  }
  return cache.items.get(key);
}

// Resolve the owner in an isolated parent realm. Match neither page-supplied
// frame names nor src strings. A transform or obscured target is not clickable.
function ownerInfo(point) {
  if (!this.matches("iframe,frame") || !this.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
      this.closest("[inert],[hidden],[aria-hidden=true],[data-private],[data-sensitive],[data-redact],[data-confidential]")) return null;
  for (let p=this;p;p=p.parentElement || p.getRootNode()?.host) {
    const s=getComputedStyle(p);
    if (s.transform!=="none" || s.rotate && s.rotate!=="none" || s.scale && s.scale!=="none" ||
        s.clipPath!=="none" || s.filter!=="none") return null;
  }
  const r=this.getBoundingClientRect();
  if (Math.abs(r.width-this.offsetWidth)>1 || Math.abs(r.height-this.offsetHeight)>1 ||
      this.clientWidth<1 || this.clientHeight<1) return null;
  const x=r.x+this.clientLeft, y=r.y+this.clientTop, width=this.clientWidth, height=this.clientHeight;
  const visible=(u,v)=>{
    let el=document.elementFromPoint(u,v);
    while (el?.shadowRoot) {
      const inner=el.shadowRoot.elementFromPoint(u,v);
      if (!inner || inner===el) break;
      el=inner;
    }
    return el===this;
  };
  return {x,y,width,height,outer:{x:r.x,y:r.y,width:r.width,height:r.height},
    clear:point ? visible(point.x,point.y) : visible(x+width/2,y+height/2),
    complete:x>=0 && y>=0 && x+width<=innerWidth && y+height<=innerHeight};
}

async function isolatedContext(bridge,f) {
  if (!f.contextId) {
    const result=await bridge.command("Page.createIsolatedWorld",{frameId:f.id,worldName},f.sid);
    f.contextId=result.executionContextId;
    if (!Number.isSafeInteger(f.contextId)) throw Error("No isolated context.");
  }
  return f.contextId;
}

async function owner(bridge,f,info,point) {
  const parent=f.parent;
  const {backendNodeId}=await bridge.command("DOM.getFrameOwner",{frameId:f.id},parent.sid);
  const {object}=await bridge.command("DOM.resolveNode",{
    backendNodeId,executionContextId:await isolatedContext(bridge,parent)
  },parent.sid);
  if (!object?.objectId) return null;
  try {
    const {result,exceptionDetails}=await bridge.command("Runtime.callFunctionOn",{
      objectId:object.objectId,functionDeclaration:info.toString(),returnByValue:true,arguments:point ? [{value:point}]:[]
    },parent.sid);
    return !exceptionDetails && result?.value;
  } finally {
    await bridge.command("Runtime.releaseObject",{objectId:object.objectId},parent.sid).catch(()=>{});
  }
}

async function catalog(bridge,page,signal) {
  const {command,wc}=bridge;
  const main=wc.mainFrame;
  const native=main.framesInSubtree;
  if (native.length<2) return [];
  const crossProcess=native.filter(f=>f.processId!==main.processId).length;
  const targets=bridge.subtargets ||= new Map(), items=new Map();
  const walk=(tree,sid,parent)=>{
    const r=tree?.frame;
    if (!r || !r.loaderId || items.size>48) return;
    items.set(r.id,{id:r.id,sid,parentId:r.parentId || parent,loaderId:r.loaderId,
      url:r.url,urlFragment:r.urlFragment || "",origin:r.securityOrigin});
    for (const child of tree.childFrames || []) walk(child,sid,r.id);
  };
  const attach={autoAttach:true,waitForDebuggerOnStart:false,flatten:true,
    filter:[{type:"iframe",exclude:false},{exclude:true}]};
  const off=bridge.listen((name,p)=>{
    if (name==="Target.attachedToTarget" && p.targetInfo.type==="iframe") targets.set(p.targetInfo.targetId,p.sessionId);
  });
  try {
    if (crossProcess) await command("Target.setAutoAttach",attach);
    const top=(await command("Page.getFrameTree")).frameTree;
    walk(top);
    for (let i=0;crossProcess && i<5 && items.size<native.length && !signal.aborted;i++) {
      if (!targets.size || i) await delay(signal,22);
      for (const [target,sid] of targets) {
        if (items.has(target) || items.size>48 || signal.aborted) continue;
        try {
          const tree=(await command("Page.getFrameTree",{},sid)).frameTree;
          if (tree.frame.id!==target || !tree.frame.parentId) continue;
          walk(tree,sid);
          if (items.size<native.length) await command("Target.setAutoAttach",attach,sid);
        } catch (_) { /* A detached target stays masked. */ }
      }
    }
    const root=items.get(top.frame.id);
    if (!root || root.url+root.urlFragment!==page.url) return [];
    root.frameId="f0";
    root.box={x:0,y:0,clear:true,complete:true};
    const result=[];
    for (const f of items.values()) {
      if (f===root || signal.aborted) continue;
      const parent=items.get(f.parentId);
      if (!parent?.box) continue;
      f.parent=parent;
      const url=webAddress(f.url+f.urlFragment,true,true);
      if (!url || sideEffectUrl(url) || f.origin!==new URL(url).origin) continue;
      const same=parent.origin===f.origin;
      if (same && !parent.foreign && native.length===2) continue;
      let box;
      try { box=await owner(bridge,f,ownerInfo); }
      catch (_) { continue; }
      if (!box) continue;
      box.x+=parent.box.x; box.y+=parent.box.y;
      box.outer.x+=parent.box.x; box.outer.y+=parent.box.y;
      box.clear &&= parent.box.clear; box.complete &&= parent.box.complete;
      f.box=box;
      f.foreign=!same || parent.foreign;
      if (!f.foreign) continue;
      f.frameId=identifier(page.guest,f,root.loaderId);
      result.push(f);
    }
    return result;
  } finally { off(); }
}

// A secondary non-standard origin has its own grant even inside a page.
// Enumeration never prompts. Only an explicit request may ask for access.
async function allowed(frame,page,signal,prompt) {
  const policy=policies.get(signal);
  for (let f=frame;f?.parent;f=f.parent) {
    const url=new URL(f.url);
    if (policy?.blocked(url)) return "denied";
    if (url.origin===new URL(page.url).origin || !loopbackOrigin(url) && url.protocol==="https:" && !url.port) continue;
    if (policy?.granted(url.origin)) continue;
    if (!prompt || !policy) return "address";
    const reason=await policy.authorize(url.origin);
    if (reason) return reason.code || "denied";
  }
  return "";
}

// Neither an old frame ID nor an old grant is a challenge exemption.
function inspectParent(url) {
  if (location.href!==url || !document.body || document.readyState==="loading") return "stale_element";
  return privacy.challenge(document);
}

async function ancestors(bridge,frame,signal) {
  const parents=[];
  for (let f=frame.parent;f;f=f.parent) parents.unshift(f);
  for (const f of parents) {
    if (signal.aborted) return "stopped";
    const reply=await within(signal,1500,async()=>bridge.command("Runtime.evaluate",{
      contextId:await isolatedContext(bridge,f),
      expression:viewerSource(inspectParent)+"("+JSON.stringify(f.url+f.urlFragment)+")",
      returnByValue:true,awaitPromise:false,userGesture:false,includeCommandLineAPI:false
    },f.sid));
    if (reply?.exceptionDetails || typeof reply?.result?.value!=="string") return "stale_element";
    if (reply.result.value) return reply.result.value;
  }
  return "";
}

// Monitor only during a long-running capture. A parent challenge must
// stop the recorder in the already-bound, isolated child context.
async function evaluateChild(bridge,f,signal,contextId,expression,ms,interrupt) {
  const evaluate=code=>bridge.command("Runtime.evaluate",{
    contextId,expression:code,returnByValue:true,awaitPromise:true,userGesture:false,
    includeCommandLineAPI:false
  },f.sid);
  let finished=false, timer, stopped="";
  async function guard() {
    if (finished || signal.aborted) return;
    const reason=await ancestors(bridge,f,signal).catch(()=>"stale_element");
    if (finished || signal.aborted) return;
    if (!reason) {timer=setTimeout(guard,200);return;}
    stopped=reason;
    await within(signal,1200,()=>evaluate(interrupt));
  }
  if (interrupt) timer=setTimeout(guard,200);
  try {
    const reply=await within(signal,ms,()=>evaluate(expression));
    return {reply,stopped};
  } finally {finished=true;clearTimeout(timer);}
}

async function inFrame(page,signal,id,source,ms,cleanup=false,interrupt=null) {
  return withInspector(page.guest,async bridge=>{
    if (!bridge || signal.aborted) return {code:"restricted"};
    const items=await catalog(bridge,page,signal);
    const f=items.find(f=>f.frameId===id);
    if (!f) return {code:"stale_element"};
    if (!cleanup && await allowed(f,page,signal,false)==="address") {
      // Check the already-authorized top document before asking for a
      // new origin. No child document is read to obtain that permission.
      let root=f;
      while (root.parent) root=root.parent;
      const blocked=await ancestors(bridge,{parent:root},signal);
      if (blocked) return {code:blocked};
    }
    const problem=await allowed(f,page,signal,!cleanup);
    if (problem) return {code:problem};
    if (signal.aborted || page.guest.getURL()!==page.url) return {code:"stopped"};
    const challenge=!cleanup && await ancestors(bridge,f,signal);
    if (challenge) return {code:challenge};
    const current=await owner(bridge,f,ownerInfo);
    if (!current || Math.abs(current.x+f.parent.box.x-f.box.x)>.1 ||
        Math.abs(current.y+f.parent.box.y-f.box.y)>.1) return {code:"stale_element"};
    const contextId=await isolatedContext(bridge,f);
    const expression=source(f.url+f.urlFragment,{id:f.frameId,box:f.box});
    const {reply,stopped}=await evaluateChild(bridge,f,signal,contextId,expression,ms,interrupt);
    if (stopped) return {code:stopped};
    if (!reply) return {code:signal.aborted ? "stopped":"network_timeout"};
    const {result,exceptionDetails}=reply;
    if (exceptionDetails || signal.aborted || page.guest.getURL()!==page.url) return {code:"stale_element"};
    // The parent can cover only the target while leaving the iframe centre
    // exposed. Recheck that exact projected point up the frame chain.
    const after=!cleanup && await ancestors(bridge,f,signal);
    if (after) return {code:after};
    const value=result?.value;
    if (Number.isFinite(value?.x) && Number.isFinite(value.y)) {
      for (let node=f;node?.parent;node=node.parent) {
        const {x,y}=node.parent.box;
        const physical=await owner(bridge,node,ownerInfo,{x:value.x-x,y:value.y-y});
        if (!physical?.clear || !near({...physical,x:physical.x+x,y:physical.y+y},node.box)) return {code:"stale_element"};
      }
    }
    return value;
  });
}

const near=(a,b)=>a && b && ["x","y","width","height"].every(k=>Math.abs(a[k]-b[k])<1);
async function enrichFrames(page,signal,value) {
  if (!value?.frames?.some(f=>f.reason==="cross_origin")) return value;
  value={...value,frames:value.frames.map(row=>({...row}))};
  try {
    await withInspector(page.guest,async bridge=>{
      if (!bridge) return;
      const items=await catalog(bridge,page,signal);
      for (const f of items) {
        const parent=f.parent.frameId;
        const matches=value.frames.filter(v=>v.reason==="cross_origin" && near(v.rect,f.box.outer));
        if (matches.length!==1 && !f.parent.foreign) continue;
        const reason=await allowed(f,page,signal,false);
        const {x,y,width,height}=f.box;
        const entry={frameId:f.frameId,parent:parent || matches[0]?.parent,
          rect:{x,y,width,height},accessible:!reason,origin:f.origin,
          ...(reason ? {reason} : {}),embedded:true};
        if (matches.length===1) Object.assign(matches[0],entry,{reason:reason || undefined});
        else value.frames.push(entry);
      }
    });
  } catch (_) { value.partial=true; }
  return value;
}

module.exports={ cleanupSignal, externalFrame, framePolicy, inFrame, enrichFrames, near };
