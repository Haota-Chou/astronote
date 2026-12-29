"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { request } = require("node:http");
const { getEventListeners } = require("node:events");
const { startBrowserTransport } = require("../../src/infrastructure/cli/browser-mcp.js");
const { connectTab, connectedTab, browserTicket } = require("../../src/application/web-link.js");
const { omissions } = require("../../src/application/turn-options.js");
function mockTab() {
  const doc = {};
  const guest = Object.assign(new EventTarget(), {
    isConnected: true, url: "https://lesson.example.edu/s1?private=hidden",
    getURL: () => guest.url, executeJavaScript: () => assert.fail("no reads before send"),
    getClientRects: () => [{}]
  });
  const containerEl = { ownerDocument: doc, isConnected: true, getClientRects: () => [{}], querySelector: () => guest };
  const conv = { id:"course" };
  const cfg = { mode:"cli",cliPath:"demo" };
  const view = {
    rootEl: { ownerDocument:doc }, renderContextRow() {}, getCurrentConversation: () => conv,
    plugin: { settings:{ activeVendor:"codex", vendors:{codex:cfg} } },
    app: { workspace: { getMostRecentLeaf: () => ({view:{getViewType:()=>"webviewer",containerEl}}) } }
  };
  const page = { guest, url:guest.url };
  return { doc, guest, view, cfg, page };
}

test("a web permission stays in memory, is scoped to one site and cannot reopen from a queued token", () => {
  const {view,guest,page}=mockTab();
  const key=connectTab(view,page);
  const ticket=browserTicket(view,"read next",[]);
  assert.equal(ticket.key,key.key);
  assert.ok(!JSON.stringify(ticket).includes("hidden"));
  assert.equal(browserTicket(view,"不要读取当前网页",[]).key,key.key);
  assert.equal(browserTicket(view,"manual",[{web:{}}]).key,key.key);
  omissions(view.getCurrentConversation()).add("web");
  assert.equal(browserTicket(view,"",[]),undefined);
  omissions(view.getCurrentConversation()).clear();
  const event=new Event("did-navigate-in-page");
  guest.url="https://lesson.example.edu/s2";
  guest.dispatchEvent(Object.assign(event,{url:guest.url,isMainFrame:true}));
  assert.equal(connectedTab(view),key);
  assert.notEqual(ticket.revision,key.revision);
  key.disconnect();
  assert.equal(getEventListeners(guest,"did-start-navigation").length,0);
  assert.equal(connectedTab(view),null);
  assert.equal(connectTab(view,page),null);
  const later=connectTab(view,{guest,url:guest.url});
  assert.notEqual(later.key,ticket.key);
  later.disconnect();
});

test("a grant cannot follow an alternate session, tab, endpoint, view or origin", () => {
  for (const change of [
    x=>x.view.getCurrentConversation=()=>({id:"course"}),
    x=>x.view.plugin.settings.activeVendor="other",
    x=>x.cfg.cliPath="changed",x=>x.cfg.baseUrl="https://other.example",
    x=>x.cfg.mode="api",x=>x.guest.isConnected=false,x=>x.view._closed=true,
    x=>x.guest.url="https://lesson.example.edu:8888/next",x=>x.guest.url="http://lesson.example.edu/next",
    x=>x.guest.url="https://other.lesson.example.edu/next",
    x=>x.guest.dispatchEvent(Object.assign(new Event("did-start-navigation"),{url:"https://other.example/",isMainFrame:true})),
    x=>x.guest.dispatchEvent(new Event("destroyed"))
  ]){
    const x=mockTab();
    let stopped=0;
    const permission=connectTab(x.view,x.page);
    permission.run={close(){stopped++}};
    change(x);
    assert.equal(connectedTab(x.view),null);
    assert.equal(stopped,1);
    assert.equal(getEventListeners(x.guest,"destroyed").length,0);
  }
});

function post(url, payload, token, transform=()=>{}) {
  const body=typeof payload==="string" ? payload : JSON.stringify(payload);
  const req={ method:"POST",agent:false,headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"} };
  if (token) req.headers.Authorization="Bearer "+token;
  transform(req);
  return new Promise((resolve,reject)=>{
    const r=request(url,req,res=>{
      let text="";
      res.setEncoding("utf8");
      res.on("data",c=>text+=c);
      res.on("end",()=>resolve({status:res.statusCode,value:text&&JSON.parse(text)}));
    });
    r.on("error",reject);
    r.setTimeout(2400,()=>r.destroy(new Error("timeout")));
    r.end(body);
  });
}

async function setup(t) {
  const signal=new AbortController(), calls=[];
  const app={signal:signal.signal,current:()=>!signal.signal.aborted,call:async arg=>{
    calls.push(arg.action);
    return {page:1,text:"Reference sample"};
  }};
  const channel=await startBrowserTransport(app);
  t.after(()=>channel.close());
  const env={};channel.grant(env);
  const token=env.ASTRONOTE_WEB_TOKEN;
  assert.ok(token.length>=32);
  assert.ok(!channel.config.includes(token));
  assert.match(channel.config,/tools=\{obsidian_browser=\{approval_mode="approve"\}\}/);
  assert.doesNotMatch(channel.config,/approval_policy|sandbox_mode/);
  return {app,signal,channel,calls,token,url:channel.url};
}
const call={jsonrpc:"2.0",id:"turn-1",method:"tools/call",params:{name:"obsidian_browser",arguments:{action:"read"}}};

test("browser MCP rejects remote origins, forged hosts, missing or stale tokens and non-JSON requests", async t=>{
  const {url,token,calls}=await setup(t);
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  for (const [status,modify] of [
    [403,r=>r.headers.Origin="https://unrelated.example"],
    [403,r=>r.headers.Origin="null"],
    [403,r=>r.headers.Host="another.example"],
    [403,r=>r.headers["sec-fetch-site"]="cross-site"],
    [401,r=>delete r.headers.Authorization],
    [401,r=>r.headers.Authorization="Bearer "+"0".repeat(64)],
    [415,r=>r.headers["Content-Type"]="text/plain"],
    [405,r=>r.method="GET"]
  ])assert.equal((await post(url,call,token,modify)).status,status);
  assert.equal((await post(url+"?extra",call,token)).status,403);
  assert.equal((await post(url,"bad",token)).status,400);
  assert.equal((await post(url,{...call,id:undefined},token)).status,400);
  assert.equal((await post(url,{...call,method:"tools/nosuch"},token)).value.error.code,-32601);
  assert.equal((await post(url,{...call,params:{name:"run_command"}},token)).value.result.isError,true);
  assert.equal((await post(url,"x".repeat(20000),token,r=>r.headers["Content-Length"]=20000)).status,413);
  assert.deepEqual(calls,[]);
});

test("two running CLI turns cannot exchange browser credentials and disconnect closes the listener",async t=>{
  const a=await setup(t),b=await setup(t);
  assert.notEqual(a.url,b.url);
  assert.equal((await post(a.url,call,b.token)).status,401);
  assert.equal((await post(b.url,call,a.token)).status,401);
  const init=await post(a.url,{...call,method:"initialize",params:{protocolVersion:"2025-06-18"}},a.token);
  assert.equal(init.value.result.protocolVersion,"2025-06-18");
  const tools=(await post(a.url,{...call,method:"tools/list"},a.token)).value.result.tools;
  assert.deepEqual(tools.map(x=>x.name),["obsidian_browser"]);
  assert.equal((await post(a.url,{jsonrpc:"2.0",method:"notifications/initialized"},a.token)).status,202);
  const result=await post(a.url,call,a.token);
  assert.equal(JSON.parse(result.value.result.content[0].text).text,"Reference sample");
  assert.deepEqual(a.calls,["read"]);
  assert.deepEqual(b.calls,[]);
  a.signal.abort();
  await assert.rejects(post(a.url,call,a.token),e=>e.code==="ECONNREFUSED"||e.code==="ECONNRESET");
  assert.equal((await post(b.url,call,b.token)).status,200);
  b.channel.close();b.channel.close();
  assert.equal(getEventListeners(b.signal.signal,"abort").length,0);
});

test("the wire shape of a queued automatic request excludes the in-memory action scope", () => {
  for (const enhanced of [false,true]) {
    const {view,guest}=mockTab();
    const leaf=view.app.workspace.getMostRecentLeaf();
    view.app.workspace.getMostRecentLeaf=()=>leaf;
    Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:enhanced,activeWorkspace:"vault-private",permissionMode:"read-only"});
    const ticket=browserTicket(view,"访问一个网页",[]);
    assert.equal(ticket.valid(true),true);
    assert.equal(JSON.stringify(ticket),'{"auto":true}');
    assert.deepEqual(ticket.scope(),{enhanced,localOnly:false});
    view.plugin.settings.enhancedActions=!enhanced;
    assert.equal(ticket.valid(),false);
    assert.equal(guest.url,"https://lesson.example.edu/s1?private=hidden");
  }
});

test("local-only queued access is immutable and cannot survive serialization or changes of workspace", () => {
  const {view}=mockTab();
  const leaf=view.app.workspace.getMostRecentLeaf();
  view.app.workspace.getMostRecentLeaf=()=>leaf;
  Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:true,activeWorkspace:"private",permissionMode:"workspace-write"});
  omissions(view.getCurrentConversation()).add("web");
  const ticket=browserTicket(view,"只用本地资料，查阅笔记",[]);
  assert.equal(ticket.valid(true),true);
  assert.deepEqual(ticket.scope(),{enhanced:true,localOnly:true});
  assert.ok(Object.isFrozen(ticket.scope()));
  assert.equal(({...ticket}).scope().localOnly,true);
  const restored=JSON.parse(JSON.stringify(ticket));
  assert.deepEqual(restored,{auto:true});
  assert.equal(restored.valid,undefined);
  assert.equal(restored.scope,undefined);
  view.plugin.settings.activeWorkspace="other";
  assert.equal(ticket.valid(),false);
});

test("a queued ticket exposes the same grant for title, selection, attachments and clarification",()=>{
  for(const mode of ["chat-only","read-only","full-access"]) {
    const {view}=mockTab(),w=view.app.workspace,leaf=w.getMostRecentLeaf();
    w.getMostRecentLeaf=()=>leaf;
    Object.assign(view.plugin.settings,{autoBrowseWeb:true,enhancedActions:true,permissionMode:mode});
    const t=browserTicket(view,"阅读当前网页，只要标题。",[]);
    assert.equal(t.valid(true),true);
    assert.deepEqual(t.scope(),{enhanced:true,localOnly:false});
    assert.ok(Object.isFrozen(t.scope()));
    assert.equal(JSON.stringify(t),'{"auto":true}');
    const other=browserTicket(view,"请阅读当前网页，只看选区。",[{kind:"image"}]);
    assert.deepEqual(other.scope(),t.scope());
    const held=browserTicket(view,"请阅读当前网页，等我确认再读。",[]);
    assert.deepEqual(held.scope(),t.scope());
    view.plugin.settings.permissionMode="workspace-ask";
    assert.equal(t.valid(),false);
  }
});

test("a local window grant never privileges the browser or survives pause, revocation, permission or scope changes",()=>{
  const {view}=mockTab(),w=view.app.workspace,leaf=w.getMostRecentLeaf();
  w.getMostRecentLeaf=()=>leaf;
  const cfg=view.plugin.settings;
  Object.assign(cfg,{autoBrowseWeb:false,enhancedActions:false,windowActions:true,permissionMode:"read-only"});
  const local=browserTicket(view,"整理当前笔记",[]);
  assert.deepEqual(local.scope(),{enhanced:false,localOnly:true,localWindow:true});
  assert.equal(local.valid(true),true);
  assert.equal(local.separate,undefined);
  assert.equal(browserTicket(view,"只读网页标题",[]).scope().fragment,undefined);
  assert.equal(JSON.stringify(local),'{"auto":true}');
  view._webPaused=new WeakSet([view.getCurrentConversation()]);
  assert.equal(local.valid(),false);
  assert.equal(browserTicket(view,"笔记",[]),undefined);
  view._webPaused=null;
  cfg.permissionMode="chat-only";
  assert.equal(local.valid(),false);
  assert.equal(browserTicket(view,"笔记",[]),undefined);
  cfg.permissionMode="read-only";
  cfg.autoBrowseWeb=true;
  assert.equal(local.valid(),false);
  const mixed=browserTicket(view,"整理笔记",[]);
  assert.deepEqual(mixed.scope(),{enhanced:false,localOnly:false,localWindow:true});
  assert.equal(mixed.valid(true),true);
  cfg.windowActions=false;
  assert.equal(mixed.valid(),false);
  assert.deepEqual(browserTicket(view,"整理笔记",[]).scope(),{enhanced:false,localOnly:false});
});


const {policyFor,toolBudget}=require("../../src/providers/codex/tool-budget.js");
const {fitMcpResult}=require("../../src/infrastructure/cli/result-size.js");
const {rememberOrigin,originOf}=require("../../src/core/study/trace.js");
const bytes=value=>Buffer.byteLength(JSON.stringify(value),"utf8");
test("CLI output policy respects explicit, ambiguous and project budgets without changing settings",()=>{
 const {mkdtempDisposableSync,mkdirSync,writeFileSync,readFileSync}=require("node:fs");
 const path=require("node:path"),temp=mkdtempDisposableSync(path.join(require("node:os").tmpdir(),"astronote-budget-"));
 const root=temp.path;
 try {
   const file=path.join(root,"config.toml"),cwd=path.join(root,"demo");
   const config='# tool_output_token_limit = 900\n"tool_output_token_limit" = 3_000 # reader\n';
   mkdirSync(cwd);writeFileSync(file,config);
   assert.equal(policyFor(config).bytes,11232);
   assert.equal(policyFor(config).config,undefined);
   assert.equal(policyFor("model='demo'").config,"tool_output_token_limit=49152");
   assert.equal(policyFor(config+config).config,undefined);
   assert.equal(policyFor("tool_output_token_limit = broken").config,undefined);
   assert.equal(toolBudget(cwd,root).config,undefined);
   writeFileSync(file,"[features]\n");
   mkdirSync(path.join(cwd,".codex"));
   const project=path.join(cwd,".codex","config.toml");writeFileSync(project,config);
   assert.equal(toolBudget(cwd,root).config,undefined);
   assert.equal(readFileSync(file,"utf8"),"[features]\n");
   assert.equal(readFileSync(project,"utf8"),config);
   assert.equal(toolBudget(cwd,"relative").config,undefined);
 } finally {temp.remove();}
});
test("CLI pages multibyte vault text without counting clipped ranges as delivered",()=>{
 const body=("长文🌿\n\t\\\"").repeat(600);
 const row={page:3,offset:2000,path:"讲义.md",revision:"v3",text:body,next:{page:4}};
 const meta={url:"https://example.org/demo"};
 rememberOrigin(row,meta);
 for(const cap of [1536,2900,6150]) {
  const part=fitMcpResult(row,cap,"obsidian_vault",{action:"read"});
  assert.ok(bytes(part)<=cap && part.truncated && part.text && body.startsWith(part.text));
  assert.doesNotMatch(part.text,/[\uD800-\uDBFF]$/);
  assert.deepEqual(part.next,{page:3,offset:2000+part.text.length,revision:"v3"});
  assert.equal(originOf(part),meta);
  const attachment=fitMcpResult(row,cap,"read_attachment",{cursor:"preview"});
  assert.deepEqual(attachment.next,{page:3,offset:2000+attachment.text.length,cursor:"preview"});
 }
 assert.equal(row.text,body);
 assert.deepEqual(row.next,{page:4});
 assert.equal(fitMcpResult(row,100000,"obsidian_vault",{action:"read"}),row);
 const files=[row,{...row,path:"备份.md"}];
 const batch=fitMcpResult({files},4700,"obsidian_vault",{action:"read_many"});
 assert.ok(bytes(batch)<=4700 && batch.files.length===2);
 for (const file of batch.files) assert.equal(file.next.offset,2000+file.text.length);
});
test("CLI link previews can shrink without changing text, cursor or provenance",()=>{
 const page={links:Array.from({length:48},(_,n)=>({ref:"p1-"+n,label:"入口".repeat(44)})),text:"页".repeat(1000),
  sourceRange:{start:20,end:1020},more:true,partialText:true};
 const meta={passage:{}};rememberOrigin(page,meta);
 const fitted=fitMcpResult({pages:[{alreadyRead:true,...page,text:""},page]},4096,"obsidian_browser",{action:"full"});
 const [out]=fitted.pages;
 assert.ok(fitted.pages.length===1&&bytes(fitted)<=4096);
 assert.equal(out.text,page.text);assert.equal(out.more,true);
 assert.ok(out.partialLinks && out.links.length<48 && page.links.length===48);
 assert.equal(originOf(out),meta);
 assert.deepEqual(out.sourceRange,page.sourceRange);
 const error=fitMcpResult({transaction:"tx1",report:page.text},720,"obsidian_vault",{action:"apply"});
 assert.equal(error.transaction,"tx1");
 assert.equal(error.code,"tool_output_limit");assert.match(error.error,/Do not repeat/);
});
