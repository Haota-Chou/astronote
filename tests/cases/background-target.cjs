"use strict";
const {test,assert,getView,noop}=require("../fixture.cjs");
const {browserTicket,connectTab,connectedTab}=require("../../src/application/web-link.js");
const {prepareBrowser}=require("../fixture.cjs").ctx.bundledModules["application/web-browse.js"];
const {currentPage}=require("../../src/infrastructure/web-viewer.js");
const {tabId}=require("../../src/infrastructure/viewer-tabs.js");
const {requestedFile}=require("../../src/core/action-policy.js");

function lab(enhanced) {
  const view=getView(),w=view.app.workspace;
  const doc={defaultView:{setTimeout,clearTimeout}};
  const root=w.rootSplit={containerEl:{ownerDocument:doc}};
  let active;
  function tab(name) {
    const visible={ownerDocument:doc,isConnected:true,getClientRects:()=>active===leaf?[{}]:[]};
    const guest=Object.assign(new EventTarget(),visible,{
      getURL:()=>"https://docs.test/"+name,
      getTitle:()=>name,
      executeJavaScript:async code=>{
        guest.count++;
        if(code.endsWith('("title")'))return name;
        if(code.endsWith('("selection")'))return "selection-"+name;
        const part=JSON.parse(code.slice(code.lastIndexOf(")({")+2,-1));
        const offset=part.offset||0;
        return {title:name,text:name+offset,epoch:4,controls:[],offset,nextOffset:offset+5000};
      },count:0
    });
    const containerEl={...visible,querySelector:key=>key==="webview"?guest:null};
    const leaf={view:{getViewType:()=>"webviewer",containerEl},getRoot:()=>root,
      getViewState:()=>({state:{url:guest.getURL()}})};
    return {leaf,guest};
  }
  const a=tab("original"),b=tab("other");
  const note={view:{file:{path:"B.md"},getViewType:()=>"markdown"},getRoot:()=>root};
  active=a.leaf;
  w.getMostRecentLeaf=()=>active;
  w.getLeavesOfType=()=>[a.leaf,b.leaf].filter(l=>l.view.containerEl.querySelector("webview").isConnected);
  view.rootEl={ownerDocument:doc};
  Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:enhanced,permissionMode:"read-only"});
  const runCtx={vendorId:"ollama",context:{cfg:{mode:"api"},permissionMode:"read-only"}};
  const hooks={runCtx,isCurrent:()=>true,setStatus:noop};
  const ticket=browserTicket(view);
  async function start(){
    await prepareBrowser(view,ticket,"官网",hooks);
    return runCtx.browser;
  }
  function focus(leaf=note) { active=leaf;runCtx.browser?.observe?.();connectedTab(view); }
  return {a,b,note,view,runCtx,focus,start,ticket,hooks};
}

for (const enhanced of [false,true]) {
  test("send and dispatch can straddle a focus change, enhanced="+enhanced,async t=>{
    const {a,b,focus,start}=lab(enhanced);
    focus(b.leaf);
    const session=await start(); t.after(()=>session.close());
    assert.equal((await session.call({action:"title"})).title,"original");
    assert.equal((await session.call({action:"selection"})).text,"selection-original");
    assert.equal((await session.call({action:"read"})).text,"original0");
    focus();
    for(let n=1;n<=20;n++){
      const result=await session.call({action:"more"});
      assert.equal(result.text,"original"+n*5000,JSON.stringify(result));
    }
    assert.equal(a.guest.count,23);assert.equal(b.guest.count,0);
    assert.equal(session.current(),true);
  });
  test("switch during a pending read retains the guest and its cursor, enhanced="+enhanced,async t=>{
    const {a,b,focus,start}=lab(enhanced);
    const session=await start(); t.after(()=>session.close());
    const execute=a.guest.executeJavaScript;
    let release,started;
    const begun=new Promise(r=>{started=r;});
    a.guest.executeJavaScript=code=>new Promise(r=>{release=()=>r(execute(code));started();});
    const pending=session.call({action:"read"});
    await begun; focus(b.leaf);
    release();assert.equal((await pending).text,"original0");
    a.guest.executeJavaScript=execute;
    assert.equal((await session.call({action:"more"})).text,"original5000");
    assert.equal(b.guest.count,0);
    assert.equal(session.current(),true);
  });
  test("closing the target cannot feed a different page to a live transport, enhanced="+enhanced,async t=>{
    const {a,b,focus,start}=lab(enhanced);
    const session=await start();t.after(()=>session.close());
    let closed=0;
    session.transport={close:()=>closed++};
    assert.equal((await session.call({action:"read"})).text,"original0");
    focus(b.leaf);a.guest.isConnected=false;a.guest.dispatchEvent(new Event("destroyed"));session.observe();
    assert.equal((await session.call({action:"read"})).code,"disconnected");
    assert.equal(b.guest.count,0);
    assert.equal(session.current(),true);assert.equal(closed,0);
    session.close();assert.equal(closed,1);
  });
  test("stop and pause cancel in-flight background evidence, enhanced="+enhanced,async()=>{
    for(const reason of ["pause","permission","stop"]){
      const {view,a,focus,start}=lab(enhanced);
      const session=await start();
      let started;
      const begun=new Promise(r=>{started=r;});
      a.guest.executeJavaScript=()=>new Promise(()=>started());
      const pending=session.call({action:"read"});
      await begun;focus();
      if(reason==="stop")session.close();
      if(reason==="permission")view.plugin.settings.permissionMode="chat-only";
      if(reason==="pause")view._webPaused=new WeakSet([view.getCurrentConversation()]);
      session.observe();
      assert.ok((await pending).error);
      assert.equal(session.current(),false);
      assert.equal(session.signal.aborted,true);
    }
  });
}
test("a manual connection follows one original webview, never its successor",async t=>{
  const {view,b,a,focus}=lab(false);
  view.plugin.settings.autoBrowseWeb=false;
  const link=connectTab(view,currentPage(view));t.after(()=>link.disconnect());
  focus(b.leaf);assert.equal(connectedTab(view),link);
  const id=tabId(a.leaf);
  a.leaf.view.containerEl.querySelector=()=>b.guest;
  assert.notEqual(tabId(a.leaf),id);
  assert.equal(connectedTab(view),null);
});
test("a focused web action on another tab fails in isolation and can resume on the original guest",async t=>{
  const {a,b,focus,start}=lab(true);
  const session=await start();t.after(()=>session.close());
  focus(b.leaf);
  assert.equal((await session.call({action:"capture"})).code,"changed_tab");
  assert.equal(b.guest.count,0);assert.equal(a.guest.count,0);
  focus(a.leaf);
  assert.equal((await session.call({action:"read"})).text,"original0");
});
test("only the unchanged original file can supply an implicit read path",()=>{
  const file={path:"Folder/A.md"},initial={file,path:file.path},vault={getAbstractFileByPath:()=>file};
  for(const action of ["read","outline","links"]) {
    assert.deepEqual(requestedFile({action},initial,vault),{action,path:file.path});
    assert.equal(requestedFile({action},initial,{getAbstractFileByPath:()=>({...file})}),null);
    assert.equal(requestedFile({action},null,vault),null);
    assert.equal(requestedFile({action,path:"B.md"},initial,vault).path,"B.md");
  }
  file.path="Renamed.md";
  assert.equal(requestedFile({action:"read"},initial,vault),null);
});


for(const stop of [false,true]){
 test("new Web viewer does not steal focus at construction or after a later user switch, stop="+stop,async()=>{
  const {showEntry}=require("../../src/infrastructure/web-open.js");
  const {view,focus,note,a,b}=lab(false);
  const w=view.app.workspace,ctrl=new AbortController();
  const wait=Promise.withResolvers(),changes=[];
  focus(note);
  const tabs=[a.leaf];
  w.getLeavesOfType=()=>tabs;
  w.getLeaf=type=>{
   assert.equal(type,"tab");
   tabs.push(b.leaf);focus(b.leaf);
   return b.leaf;
  };
  w.setActiveLeaf=(leaf,opt)=>{assert.equal(opt.focus,false);changes.push(leaf);focus(leaf);};
  b.leaf.setViewState=async state=>{assert.equal(state.active,false);await wait.promise;};
  const session={signal:ctrl.signal,current:()=>!ctrl.signal.aborted,focused:()=>false};
  const request=showEntry(view,{url:b.guest.getURL()},session);
  assert.equal(w.getMostRecentLeaf(),note);
  assert.deepEqual(changes,[note]);
  focus(a.leaf);
  if(stop)ctrl.abort();
  wait.resolve();
  const page=await request;
  if(stop)assert.equal(page,null);
  else assert.equal(page.guest,b.guest);
  assert.deepEqual(changes,[note]);
  assert.equal(w.getMostRecentLeaf(),a.leaf);
 });
}

for(const enhanced of [false,true]) for(const diverted of [false,true]) {
  test("hidden guest navigation keeps its target and verifies the actual route, enhanced="+enhanced+", diverted="+diverted,async t=>{
    const {a,b,focus,start}=lab(enhanced);
    const g=a.guest;
    const old=g.getURL(),next="https://docs.test/chapter(2)?code=42";
    let url=old,loads=0;
    g.getURL=()=>url;
    g.loadURL=async requested=>{
      assert.equal(requested,next);
      loads++;
      url=diverted?"https://docs.test/changed":requested;
      g.dispatchEvent(Object.assign(new Event("did-start-navigation"),{isMainFrame:true,url}));
    };
    g.executeJavaScript=async code=>{
      g.count++;
      const arg=JSON.parse(code.slice(code.lastIndexOf(")({")+2,-1));
      if(url===old)return {title:"A",text:"index",controls:[{href:next,label:"Next chapter",rel:"next"}],epoch:17};
      return {title:"B",text:url===next?(arg.offset?"tail":"head"):"diverted",controls:[],epoch:19,offset:arg.offset||0,nextOffset:arg.offset?0:4};
    };
    const session=await start(); t.after(()=>session.close());
    const index=await session.call({action:"read"});assert.equal(index.text,"index");
    focus(b.leaf);
    const result=await session.call({action:"next"});
    assert.equal(loads,1);
    if(diverted){
      assert.equal(result.code,"unexpected_navigation",JSON.stringify(result));
      assert.equal(result.retryable,false);
      const seen=g.count;
      assert.equal((await session.call({action:"read"})).code,"unexpected_navigation");
      if(enhanced)assert.equal((await session.call({action:"read",tabId:index.tabId})).code,"unexpected_navigation");
      assert.equal(g.count,seen);
    } else {
      assert.equal(result.text,"head",JSON.stringify(result));
      if(enhanced){assert.equal(result.tabId,index.tabId);assert.equal(result.background,true);}
      assert.equal((await session.call({action:"more"})).text,"tail");
    }
    assert.ok(session.current());
    assert.equal(b.guest.count,0);
  });
}

test("a named background Web viewer is rechecked before dispatch and after its guest is replaced",async t=>{
  const {a,b,focus,start}=lab(true);
  const session=await start();t.after(()=>session.close());
  const first=await session.call({action:"read"});
  const path="https://docs.test/destination";
  a.guest.loadURL=async()=>{a.guest.isConnected=false;};
  focus(b.leaf);
  const res=await session.call({action:"navigate",tabId:first.tabId,url:path});
  assert.equal(res.code,"disconnected",JSON.stringify(res));
  assert.ok(session.current());assert.equal(b.guest.count,0);
});
