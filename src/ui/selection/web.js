"use strict";

const { currentPage, foregroundWebView, samePage } = require("../../infrastructure/web-viewer.js");
const { watchPageSelection } = require("../../infrastructure/web-selection.js");
const { mainDocument } = require("./windows.js");

// Only the foreground Web Viewer in the workspace can offer a selection.
// A DOM change can replace the guest inside the same Obsidian leaf.
function bindViewerSelection(plugin) {
  const ws=plugin.app.workspace;
  const view={app:plugin.app,rootEl:mainDocument(plugin).body};
  let bound,guest,pane,stop,timer,observer;
  const clear=()=>{
    if (plugin.selPayload?.read) plugin.hideSelectionUi({immediate:true});
  };
  const detach=()=>{
    bound=null;
    stop?.();
    stop=null;
    clear();
  };
  const resolve=()=>view._closed ? null:currentPage(view);
  const update=(page,value)=>{
    if (page!==bound || !samePage(page,resolve())) return;
    if (!value) return clear();
    if (plugin.selAskBoxEl || guest.ownerDocument!==activeDocument) return;
    if (plugin.selPayload?.read && plugin.selPayload.containerEl===guest && plugin.selPayload.revision===value.revision) {
      plugin.selPayload.rect=value.rect;
      plugin.repositionActiveSelectionUi();
    } else if (!value.reposition) plugin.showSelectionToolbar({...value,containerEl:guest});
  };
  const refresh=()=>{
    timer=null;
    if (view._closed) return;
    const container=foregroundWebView(view);
    if (container!==pane) {
      observer?.disconnect();
      pane=container;
      if (pane) {
        observer=new MutationObserver(schedule);
        observer.observe(pane,{childList:true,subtree:true});
      }
    }
    const next=pane?.querySelector("webview");
    if (next!==guest) {
      detach();
      listen(false);
      guest=next;
      listen(true);
    }
    if (!guest) return;
    const page=resolve();
    if (samePage(page,bound)) return;
    detach();
    if (!page || page.guest!==guest) return;
    try {if (guest.isLoadingMainFrame?.()) return;} catch (_) {return;}
    bound=page;
    stop=watchPageSelection(view,page,resolve,value=>update(page,value));
  };
  function schedule() {
    if (!timer && !view._closed) timer=window.setTimeout(refresh,0);
  }
  const leaving=e=>{if (e.isMainFrame!==false) detach();};
  const ready=e=>{if (e.isMainFrame!==false) schedule();};
  function listen(on) {
    if (!guest) return;
    const name=on?"addEventListener":"removeEventListener";
    for (const event of ["dom-ready","did-stop-loading","did-navigate-in-page","focus"]) guest[name](event,ready);
    for (const event of ["did-start-navigation","destroyed"]) guest[name](event,leaving);
  }
  plugin.registerEvent(ws.on("active-leaf-change",schedule));
  plugin.registerEvent(ws.on("layout-change",schedule));
  ws.onLayoutReady(schedule);
  plugin.register(()=>{
    view._closed=true;
    window.clearTimeout(timer);
    observer?.disconnect();
    listen(false);
    detach();
    guest=pane=null;
  });
}

module.exports={bindViewerSelection};
