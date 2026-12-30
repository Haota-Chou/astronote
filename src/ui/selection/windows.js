"use strict";

// Enabling a plugin from Settings can make activeDocument a temporary modal.
// The workspace outlives that dialog. Obtain documents from the actual leaves.
function mainDocument(plugin) {
  const ws=plugin.app?.workspace;
  return ws?.rootSplit?.containerEl?.ownerDocument || ws?.containerEl?.ownerDocument || document;
}

function selectionDocument(plugin,ctx=plugin.selPayload) {
  return ctx?.containerEl?.ownerDocument || ctx?.doc || activeDocument;
}

function bindSelectionWindows(plugin,attach) {
  const ws=plugin.app.workspace;
  const primary=mainDocument(plugin);
  const bindings=new Map();
  const release=doc=>{
    const off=bindings.get(doc);
    if (!off) return;
    bindings.delete(doc);
    off();
    if (plugin.selPayload && selectionDocument(plugin)===doc) plugin.hideSelectionUi({immediate:true});
  };
  const add=doc=>{
    if (!doc?.defaultView || doc.defaultView.closed || bindings.has(doc) ||
        doc.body?.classList.contains("is-popout-modal") || plugin._unloading) return;
    const close=()=>release(doc);
    const undo=attach(doc);
    doc.defaultView.addEventListener("pagehide",close);
    bindings.set(doc,()=>{
      doc.defaultView?.removeEventListener("pagehide",close);
      undo();
    });
  };
  const scan=()=>{
    add(primary);
    ws.iterateAllLeaves?.(leaf=>add(leaf.view?.containerEl?.ownerDocument));
  };
  scan();
  ws.onLayoutReady(scan);
  const owner=(container,win)=>container?.doc || win?.document || container?.win?.document;
  plugin.registerEvent(ws.on("window-open",(container,win)=>add(owner(container,win))));
  plugin.registerEvent(ws.on("window-close",(container,win)=>release(owner(container,win))));
  plugin.register(()=>{for(const doc of bindings.keys()) release(doc);});
}

module.exports = { mainDocument, selectionDocument, bindSelectionWindows };
