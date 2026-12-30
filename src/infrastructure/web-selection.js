"use strict";

const { randomUUID } = require("crypto");
const { webAddress } = require("../core/web-address.js");
const { readWebFragment, samePage } = require("./web-viewer.js");
const { isolated, viewerSource } = require("./viewer-runtime.js");

// Web Viewer has its own document. Keep the event listeners in an isolated
// world, scoped to a single visible page. The passive signal has geometry
// only. Text is read separately after a click on the host's own toolbar.
function install(id) {
  const slot=Symbol.for("astronote.selection");
  window[slot]?.stop();
  const controller=new AbortController();
  let deliver, waiting, revision=0, marker, timer, down=false;
  const send=value=>{
    if (deliver) {
      const fn=deliver;
      deliver=null;
      fn(value);
    } else waiting=value;
  };
  const clear=()=>{
    clearTimeout(timer);
    changed.disconnect();
    if (marker) {
      marker=null;
      send({hide:true});
    }
  };
  // An editor or a live page may change text without moving either endpoint.
  const changed=new MutationObserver(clear);
  const stop=()=>{
    clearTimeout(timer);
    changed.disconnect();
    controller.abort();
    marker=null;
    deliver?.(null);
    delete window[slot];
  };
  const same=()=>{
    if (!marker || document.hidden || changed.takeRecords().length) return false;
    const s=getSelection();
    if (!s || s.isCollapsed || s.rangeCount!==1) return false;
    const r=s.getRangeAt(0);
    return r.startContainer===marker.a && r.endContainer===marker.b &&
      r.startOffset===marker.i && r.endOffset===marker.j;
  };
  const task=window[slot]={
    id, stop,
    matches:n=>n===revision && same(),
    next:()=>new Promise(resolve=>{
      if (!waiting) deliver=resolve;
      else {const value=waiting;waiting=null;resolve(value);}
    })
  };
  const excluded="input,textarea,select,button,[contenteditable]:not([contenteditable=false]),[role=textbox],"+
    "iframe,[data-sensitive],[data-private],[data-redact],[data-confidential],[hidden],[aria-hidden=true],[inert]";
  const place=(range,reposition=false)=>{
    const box=range.getBoundingClientRect();
    const x=Math.max(0,box.left),y=Math.max(0,box.top);
    const x2=Math.min(innerWidth,box.right),y2=Math.min(innerHeight,box.bottom);
    if (!(x2>x && y2>y)) return clear();
    send({revision,reposition,left:x/innerWidth,right:x2/innerWidth,top:y/innerHeight,bottom:y2/innerHeight});
  };
  const offer=()=>{
    if (document.hidden || !document.hasFocus() || document.activeElement?.closest(excluded)) return;
    const sel=getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount!==1) return;
    const range=sel.getRangeAt(0);
    const a=range.startContainer,b=range.endContainer;
    const blocked=node=>{
      const el=node.nodeType===1 ? node:node.parentElement;
      return !el || el.closest(excluded) || privacy.blockedForm(el) || privacy.protectedBlock(el);
    };
    if (blocked(a) || blocked(b) || privacy.challenge(document)) return;
    marker={a,b,i:range.startOffset,j:range.endOffset};
    revision++;
    changed.observe(range.commonAncestorContainer,{characterData:true,childList:true,subtree:true});
    place(range);
  };
  const schedule=()=>{
    clear();
    timer=setTimeout(offer,65);
  };
  const listen=(event,fn)=>window.addEventListener(event,fn,{capture:true,passive:true,signal:controller.signal});
  listen("pagehide",stop);
  listen("resize",()=>{if (same()) place(getSelection().getRangeAt(0),true); else if (marker) clear();});
  listen("scroll",clear);
  listen("visibilitychange",clear);
  listen("selectionchange",()=>{if(marker && !same())clear();});
  listen("mousedown",e=>{
    if (!e.isTrusted) return;
    down=e.button===0 && !e.target?.closest?.(excluded);
    clear();
  });
  listen("mouseup",e=>{
    if (!e.isTrusted) return;
    if (down && e.button===0) schedule();
    down=false;
  });
  listen("keyup",e=>{
    if (!e.isTrusted || e.isComposing) return;
    if (e.key==="Escape") clear();
    else if (e.key==="Shift" || e.shiftKey || (e.ctrlKey || e.metaKey) && e.key==="a") schedule();
  });
  return task.next();
}

function toolbarRect(guest,box) {
  const {left,top,right,bottom}=box;
  if (![left,top,right,bottom].every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
      left>=right || top>=bottom) return null;
  const r=guest.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {left:r.left+left*r.width,right:r.left+right*r.width,top:r.top+top*r.height,bottom:r.top+bottom*r.height};
}

function watchPageSelection(view,page,resolve,update) {
  if (!page || !webAddress(page.url,true,true)) return;
  const id=randomUUID();
  const gate='window[Symbol.for("astronote.selection")]';
  const run=code=>isolated(page.guest,code);
  let closed=false;
  const current=()=>!closed && samePage(page,resolve());
  const invoke=action=>'(()=>{const s='+gate+';return s?.id==='+JSON.stringify(id)+'?s.'+action+':null;})()';
  const wait=async()=>{
    let signal=await run(viewerSource(install)+"("+JSON.stringify(id)+")");
    while(signal && current()){
      const rev=signal.revision;
      const rect=Number.isSafeInteger(rev) && rev>0 && toolbarRect(page.guest,signal);
      if (rect) {
        const read=async()=>{
          if (!current()) return;
          const {text,truncated}=await readWebFragment(view,page,null,"selection",resolve,{id,rev});
          if (current() && text) return {text,truncated,web:{host:page.host,title:"",selection:true}};
        };
        update({rect,read,revision:rev,reposition:signal.reposition===true});
      } else update(null);
      if (!current()) break;
      signal=await run(invoke("next()"));
    }
  };
  const stop=()=>{
    if (closed) return;
    closed=true;
    try {Promise.resolve(run(invoke("stop()"))).catch(()=>{});} catch (_) { /* guest closed */ }
  };
  void wait().catch(()=>{if (!closed) update(null);}).finally(stop);
  return stop;
}

module.exports={watchPageSelection,toolbarRect};
