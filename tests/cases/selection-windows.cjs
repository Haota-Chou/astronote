"use strict";

const {getEventListeners}=require("node:events");
const {test,assert,ctx,Plugin,noop}=require("../fixture.cjs");
const {bindSelectionWindows,mainDocument}=require("../../src/ui/selection/windows.js");

function windowDoc(modal=false) {
  const doc=Object.assign(new EventTarget(),{
    body:{classList:{contains:key=>modal&&key==="is-popout-modal"}},
    defaultView:new EventTarget(),hasFocus:()=>true
  });
  doc.defaultView.document=doc;
  return doc;
}
function appFixture(main,others=[]) {
  const plugin=new Plugin(), events={},ready=[],release=[];
  const leaf=doc=>({view:{containerEl:{ownerDocument:doc}}});
  plugin.register=fn=>release.push(fn);
  plugin.registerEvent=noop;
  plugin.app={workspace:{
    rootSplit:{containerEl:{ownerDocument:main}},
    activeLeaf:leaf(main),getMostRecentLeaf(){return this.activeLeaf;},
    iterateAllLeaves(fn) { for(const d of [main,...others]) fn(leaf(d)); },
    onLayoutReady(fn){ready.push(fn);},
    on(type,fn){events[type]=fn;}
  }};
  return {plugin,events,leaf,run:()=>ready.forEach(fn=>fn()),unload(){
    plugin._unloading=true;
    for(const fn of release)fn();
  }};
}

test("selection binds workspace leaves once even when enabled in a temporary settings document",()=>{
  const primary=windowDoc(),other=windowDoc(),settings=windowDoc(true),fresh=windowDoc();
  const {plugin,run,events,unload}=appFixture(primary,[other,other,settings]);
  const opened=[],closed=[];
  assert.equal(mainDocument(plugin),primary);
  bindSelectionWindows(plugin,doc=>{opened.push(doc);return ()=>closed.push(doc);});
  run();
  events["window-open"]({doc:settings});
  events["window-open"]({win:other.defaultView});
  events["window-open"]({},fresh.defaultView);
  assert.deepEqual(opened,[primary,other,fresh]);
  assert.equal(getEventListeners(settings.defaultView,"pagehide").length,0);
  assert.equal(getEventListeners(fresh.defaultView,"pagehide").length,1);
  plugin.selPayload={containerEl:{ownerDocument:fresh}};
  events["window-close"]({doc:other});
  assert.ok(plugin.selPayload);
  fresh.defaultView.dispatchEvent(new Event("pagehide"));
  events["window-close"]({doc:fresh});
  assert.equal(plugin.selPayload,null);
  unload();run();
  assert.deepEqual(closed,[other,fresh,primary]);
  assert.equal(opened.length,3);
  for(const doc of opened)assert.equal(getEventListeners(doc.defaultView,"pagehide").length,0);
});

test("a late key or mouse event cannot replace a selection in a different note or after unload",t=>{
  const primary=windowDoc(),other=windowDoc(),settings=windowDoc(true);
  const {plugin,run,events,leaf,unload}=appFixture(primary,[other]);
  const active=ctx.activeDocument,win=ctx.window,scheduled=new Set();
  ctx.activeDocument=settings;
  ctx.window={...win,setTimeout(fn){scheduled.add(fn);return fn;},clearTimeout(fn){scheduled.delete(fn);}};
  t.after(()=>{ctx.activeDocument=active;ctx.window=win;});
  const drain=()=>{for(const f of Array.from(scheduled)){scheduled.delete(f);f();}};
  const selected=[];
  plugin.captureCurrentSelectionContext=doc=>({doc});
  plugin.showSelectionToolbar=quote=>selected.push(quote.doc);
  plugin.setupSelectionToolbar();run();drain();
  const up=doc=>doc.dispatchEvent(Object.assign(new Event("mouseup"),{button:0}));
  const key=(doc,props)=>doc.dispatchEvent(Object.assign(new Event("keyup"),props));
  up(settings);drain();
  assert.equal(selected.length,0);
  ctx.activeDocument=primary;
  up(primary);up(primary);drain();
  assert.deepEqual(selected,[primary]);
  up(other);drain();
  assert.equal(selected.length,1);
  plugin.app.workspace.activeLeaf=leaf(other);
  key(other,{key:"Shift",isComposing:true});key(other,{key:"ArrowLeft",shiftKey:true,keyCode:229});
  drain();assert.equal(selected.length,1);
  key(other,{key:"ArrowLeft",shiftKey:true});drain();
  assert.deepEqual(selected,[primary,other]);
  up(other);
  events["window-close"]({doc:other});
  drain();assert.equal(selected.length,2);
  up(primary);up(other);
  unload();run();drain();
  assert.equal(selected.length,2);
  for(const doc of [primary,other])for(const name of ["mouseup","mousedown","keyup","scroll"])
    assert.equal(getEventListeners(doc,name).length,0,name);
});

test("single-character selections stay inside one visible editor or one chat transcript",t=>{
  const prev=ctx.Node;
  ctx.Node={ELEMENT_NODE:1};
  t.after(()=>{ctx.Node=prev;});
  const plugin=new Plugin();
  plugin.app={workspace:{}};
  let privateField=false,chat=false,inside=true;
  const pane={contains:()=>inside};
  const element={nodeType:1,closest(q){
    if(q.includes("[data-private]"))return privateField;
    if(q===".mais-root")return chat?pane:null;
    if(q.includes(".mais-msg-body"))return chat;
    if(q===".workspace-leaf-content" || q.includes(".workspace-split.mod-root"))return pane;
    return null;
  }};
  const selected={anchorNode:element,focusNode:element,rangeCount:1,toString:()=>" λ ",
    getRangeAt:()=>({getBoundingClientRect:()=>({width:14,height:21,left:20,top:100,right:34,bottom:121})})};
  const doc=element.ownerDocument={getSelection:()=>selected};
  const capture=()=>plugin.captureCurrentSelectionContext(doc);
  for(chat of [false,true]) {
    inside=true;privateField=false;
    assert.equal(capture().text,"λ");
    assert.equal(capture().inAstral,chat);
    privateField=true;assert.equal(capture(),null);
    privateField=false;inside=false;assert.equal(capture(),null);
  }
  assert.equal(plugin.captureCurrentSelectionContext({getSelection:()=>selected}),null);
});

test("toolbars avoid neighboring vertical panes and preserve space above the passage",()=>{
  const p=new Plugin();
  const rect={top:210,bottom:520,left:150,right:460,width:310,height:310};
  const doc={defaultView:{innerWidth:1180,innerHeight:880},querySelector:()=>null};
  p.selPayload={containerEl:{isConnected:true,ownerDocument:doc,getBoundingClientRect:()=>rect}};
  p.reconcileEditingToolbar=p.reconcileTranslatorPopup=noop;
  p.getContentColumnBounds=()=>null;
  p.getVisibleEditingToolbars=()=>[];
  const el={ownerDocument:doc,offsetWidth:170,offsetHeight:78,style:{},querySelector:()=>null,classList:{contains:()=>false}};
  p.positionFloatingNode(el,{left:162,right:175,top:222,bottom:249});
  assert.equal(el.style.top,"259px");assert.equal(el.style.left,"158px");assert.equal(el._placement,"bottom");
  p.positionFloatingNode(el,{left:412,right:420,top:484,bottom:508});
  assert.equal(el.style.top,"396px");assert.equal(el.style.left,"282px");assert.equal(el._placement,"top");
});
