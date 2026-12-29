"use strict";

const { test, assert } = require("../fixture.cjs");
const { beginContextPress, retainContextPress, finishContextPress } = require("../../src/ui/sidebar/context-press.js");

function setup() {
  const win = Object.assign(new EventTarget(), { AbortController });
  const doc = Object.assign(new EventTarget(), { defaultView: win });
  const button = {ownerDocument:doc,isConnected:true};
  const container = { ownerDocument:doc, isConnected:true, getClientRects:()=>[{}] };
  const guest = Object.assign(new EventTarget(), {
    isConnected:true, getClientRects:()=>[{}], executeJavaScript() {},
    url:"https://example.org/read", getURL() { return this.url; }
  });
  container.querySelector = () => guest;
  const leaf = {view:{getViewType:()=>"webviewer",containerEl:container}};
  const settings = {activeVendor:"v", permissionMode:"read-only", vendors:{v:{mode:"api",baseUrl:"http://example.invalid"}}};
  const view = {
    app:{workspace:{getMostRecentLeaf:()=>leaf}}, rootEl:{ownerDocument:doc},
    contextRowEl:{contains:b=>b===button}, inputEl:{value:""},pendingAttachments:[],
    plugin:{settings}, owner:{}, _webChoice:{page:"pending"},
    getCurrentConversation(){return this.owner;}, renders:0,
    renderContextRow() {this.renders++;button.isConnected=false;}
  };
  const begin = (fields={}) => beginContextPress(view,button,{isPrimary:true,isTrusted:true,button:0,pointerId:7,...fields});
  const end = (name="pointerup",pointerId=7) => doc.dispatchEvent(Object.assign(new Event(name),{pointerId}));
  return {view,settings,guest,doc,button,win,leaf,begin,end};
}

test("a stable page preserves the pressed element until native release without activating it",()=>{
  const {begin,end,view,guest}=setup();
  assert.equal(retainContextPress(view),false);
  begin();
  const choice=view._webChoice;
  assert.equal(retainContextPress(view),true);
  end("pointerup",8);
  assert.equal(retainContextPress(view),true);
  guest.dispatchEvent(Object.assign(new Event("did-start-navigation"),{isMainFrame:false}));
  assert.equal(retainContextPress(view),true);
  end();
  assert.equal(retainContextPress(view),false);
  assert.equal(view._webChoice,choice);
  guest.dispatchEvent(new Event("did-start-navigation"));
  assert.equal(view.renders,0);
});

test("stale offers are not kept for another page, request, grant, mode or conversation",()=>{
  for (const change of [
    x=>x.guest.url+="#changed", x=>x.view.owner={}, x=>x.view._webAccessEpoch=Symbol(),
    x=>x.view._webPaused=new Set([x.view.owner]), x=>x.settings.activeWorkspace="new",
    x=>x.settings.enhancedActions=true, x=>x.settings.windowActions=true, x=>x.settings.autoBrowseWeb=true,
    x=>x.settings.permissionMode="chat-only", x=>x.settings.vendors.v.mode="cli",
    x=>x.settings.vendors.v.baseUrl+="/changed",x=>x.view.plugin._changingWebAccess=true,
    x=>x.settings.activeVendor="other", x=>x.view.inputEl.value="another request",
    x=>x.view.pendingAttachments.push({}),x=>x.view._closed=true,x=>x.view._webRead={},
    x=>x.view._browseLink={},x=>x.button.isConnected=false,x=>x.leaf.view.getViewType=()=>"markdown"
  ]){
    const x=setup();
    x.begin();
    assert.equal(retainContextPress(x.view),true);
    change(x);
    assert.equal(retainContextPress(x.view),false,String(change));
    assert.equal(x.view._webChoice,null);
    x.end();
    assert.equal(x.view.renders,0);
  }
});

test("reload, cancellation, blur or late withdrawal clear only the original choice",()=>{
  for (const stop of [
    x=>x.guest.dispatchEvent(new Event("did-start-navigation")),
    x=>x.guest.dispatchEvent(new Event("did-navigate-in-page")),
    x=>x.guest.dispatchEvent(new Event("destroyed")),
    x=>x.guest.dispatchEvent(new Event("render-process-gone")),
    x=>x.win.dispatchEvent(new Event("blur")),
    x=>x.end("pointercancel"),x=>{x.settings.permissionMode="chat-only";x.end();}
  ]) {
    const x=setup();x.begin();stop(x);x.end();
    assert.equal(x.view.renders,1);
    assert.equal(x.view._webChoice,null);
    assert.equal(retainContextPress(x.view),false);
  }
  const x=setup();x.begin();
  const next=x.view._webChoice={page:"next"};
  x.end("pointercancel");
  assert.equal(x.view._webChoice,next);
});

test("secondary and synthetic presses do not retain the row, closing releases listeners",()=>{
  const x=setup();
  for (const fields of [{button:2},{isPrimary:false},{isTrusted:false}]){
    x.begin(fields);
    assert.equal(retainContextPress(x.view),false);
  }
  x.begin();
  finishContextPress(x.view);
  assert.equal(retainContextPress(x.view),false);
  x.end("pointercancel");x.win.dispatchEvent(new Event("blur"));
  assert.equal(x.view.renders,0);
});

test("Markdown context survives a focus event but never a file or attachment replacement",()=>{
  for (const change of [
    x=>x.leaf.view.file={path:"A.md"}, x=>x.leaf.view.file.path="B.md",
    x=>x.view.pendingAttachments.reverse(), x=>x.view.pendingAttachments[0]={id:"same"},
    x=>x.settings.includeActiveNote=false
  ]) {
    const x=setup();
    x.leaf.view.getViewType=()=>"markdown";
    x.leaf.view.file={path:"A.md"};
    x.settings.includeActiveNote=true;
    x.view.pendingAttachments=[{id:"same"},{id:"other"}];
    x.begin();
    x.view.app.workspace.activeLeaf={view:x.view};
    assert.equal(retainContextPress(x.view),true);
    change(x);
    x.end();
    assert.equal(x.view.renders,1,String(change));
    assert.equal(retainContextPress(x.view),false);
  }
});

test("multiple gestures clean up old listeners and never hold an unmounted viewer",()=>{
  const x=setup();
  x.guest.isConnected=false;
  x.begin();
  assert.equal(retainContextPress(x.view),false);
  x.guest.isConnected=true;
  for(let i=1;i<=25;i++) {
    x.begin({pointerId:i});
    assert.equal(retainContextPress(x.view),true);
    x.end("pointercancel",i-1);
    assert.equal(x.view.renders,0);
  }
  x.end("pointercancel",25);
  assert.equal(x.view.renders,1);
  x.guest.dispatchEvent(new Event("destroyed"));
  assert.equal(x.view.renders,1);
});
