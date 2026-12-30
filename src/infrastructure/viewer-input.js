"use strict";

const { contentsFor } = require("./viewer-runtime.js");
const { currentInspector } = require("./viewer-bridge.js");
const { delay, within } = require("./viewer-time.js");

// This driver can address one live webContents only. Never fall back to the
// system pointer, dispatchEvent, script setters or a global keyboard hook.
function inputFor(guest,wc,valid,signal) {
  if (!wc?.sendInputEvent || !valid()) return null;
  const zoom=wc.getZoomFactor?.() || 1;
  const live=()=>!signal.aborted && valid() && !wc.isDestroyed() && guest.isConnected &&
    wc.id===guest.getWebContentsId() && !guest.isLoadingMainFrame?.() && (wc.getZoomFactor?.() || 1)===zoom;
  const send=event=>{
    if (!live()) return false;
    wc.sendInputEvent(event);
    return true;
  };
  function focus() {
    if (!live()) return false;
    guest.focus?.({preventScroll:true});
    wc.focus?.();
    return live();
  }
  const point=(x,y)=>({x:Math.max(0,Math.round(x*zoom)),y:Math.max(0,Math.round(y*zoom))});
  const move=(x,y,drag=false)=>send({type:"mouseMove",...point(x,y),...(drag ? {button:"left",modifiers:["leftButtonDown"]} : {})});
  async function pointer(a,recheck) {
    let {x,y}=a;
    if (![x,y].every(n=>Number.isFinite(n) && n>=0)) return false;
    // sendInputEvent addresses the main render widget. Chromium's Input
    // router also hit-tests out-of-process child widgets.
    const cdp=a.embedded && currentInspector(guest);
    const route=async(type,params={})=>{
      if (!live()) return false;
      return !!await within(signal,2300,async()=>{
        await cdp.command("Input.dispatchMouseEvent",{type,...point(x,y),...params});
        return live();
      });
    };
    if (!(cdp ? await route("mouseMoved") : move(x,y))) return false;
    if (!await delay(signal,32) || !live()) return false;
    if (a.action==="hover") return true;
    if (recheck && !await recheck()) return false;
    if (a.action==="drag") {
      let released=false;
      try {
        if (cdp ? !await route("mousePressed",{button:"left",buttons:1,clickCount:1}) :
          !send({type:"mouseDown",...point(x,y),button:"left",clickCount:1})) return false;
        for (let i=1;i<=16;i++) {
          x=a.x+(a.toX-a.x)*i/16;
          y=a.y+(a.toY-a.y)*i/16;
          const moved=cdp ? await route("mouseMoved",{button:"left",buttons:1}):move(x,y,true);
          if (!moved || !await delay(signal,12)) return false;
        }
        released=cdp ? await route("mouseReleased",{button:"left",buttons:0,clickCount:1}) :
          send({type:"mouseUp",...point(x,y),button:"left",clickCount:1});
        return released;
      } finally {
        // Cancel a drag first, never complete a drop on a changed document.
        if (!released && !wc.isDestroyed() && wc.id===guest.getWebContentsId()) {
          wc.sendInputEvent({type:"keyDown",keyCode:"Escape"});
          wc.sendInputEvent({type:"keyUp",keyCode:"Escape"});
          wc.sendInputEvent({type:"mouseUp",x:0,y:0,button:"left",clickCount:1});
        }
      }
    }
    if (cdp) {
      if (a.action==="scroll") return route("mouseWheel",{deltaX:(a.dx||0)*zoom,deltaY:(a.dy||0)*zoom});
      for (let n=1;n<=(a.action==="double_click" ? 2 : 1);n++) {
        if (n===2 && (!await delay(signal,42) || recheck && !await recheck())) return false;
        if (!await route("mousePressed",{button:"left",buttons:1,clickCount:n})) return false;
        if (!await route("mouseReleased",{button:"left",buttons:0,clickCount:n})) return false;
      }
      return true;
    }
    if (a.action==="scroll") {
      return send({type:"mouseWheel",...point(x,y),deltaX:-Math.round((a.dx || 0)*zoom),
        deltaY:-Math.round((a.dy || 0)*zoom),canScroll:true,hasPreciseScrollingDeltas:true});
    }
    const press=(type,count)=>send({type,...point(x,y),button:"left",clickCount:count});
    if (!press("mouseDown",1)) return false;
    if (!press("mouseUp",1)) return false;
    if (a.action==="double_click") {
      if (!await delay(signal,42) || !live() || recheck && !await recheck()) return false;
      return press("mouseDown",2) && press("mouseUp",2);
    }
    return true;
  }
  function key(name) {
    const modifiers=name.startsWith("Control+") ? ["control"] : name.startsWith("Shift+") ? ["shift"] : [];
    const key=name.split("+").pop();
    const keyCode=key.replace(/^Arrow/,"");
    if (!send({type:"keyDown",keyCode,modifiers})) return false;
    if (key==="Enter" || key==="Space") send({type:"char",keyCode:key==="Enter" ? "\r" : " ",modifiers});
    return send({type:"keyUp",keyCode,modifiers});
  }
  async function insert(text,embedded=false) {
    if (!live()) return false;
    const cdp=embedded && currentInspector(guest);
    return !!await within(signal,2500,async()=>{
      if (cdp) await cdp.command("Input.insertText",{text});
      else await wc.insertText(text);
      return live();
    });
  }
  return {live,focus,pointer,key,insert};
}

function nativeInput(page,signal,valid) {
  return inputFor(page.guest,contentsFor(page.guest),valid,signal);
}

module.exports={nativeInput,inputFor};
