"use strict";

const {assert,test,ctx,getView,state,simple,I}=require("../fixture.cjs");
const lib=name=>ctx.bundledModules[name+".js"];
const {changeStudyMode}=lib("application/study/options");
const {studyActions,studyFields}=lib("core/study/tools");
const {currentScope,createJournal}=lib("application/study/journal");
const {vaultActions}=lib("application/vault-actions");
const {omissions}=lib("application/turn-options");
const {emptyState}=lib("core/study/state");
const {observeFocus,collectEvidence}=lib("application/study/focus");
const {preview}=lib("ui/study/panel");

function setup(enabled=false){
  const view=getView(),{plugin}=view;
  plugin.app=view.app;
  const cfg=plugin.settings;
  Object.assign(cfg,{studyMode:enabled,activeWorkspace:"X:\\Vault",autoBrowseWeb:true,enhancedActions:true});
  Object.assign(cfg.vendors.ollama,{mode:"api",apiKey:"synthetic"});
  const file={path:"A.md",extension:"md",stat:{size:40,mtime:45}};
  view.app.vault.configDir=".obsidian";
  view.app.vault.cachedRead=async()=>"SCOPE-NOTE-857";
  view.app.vault.getAbstractFileByPath=p=>p===file.path?file:null;
  view.app.workspace.getActiveFile=()=>file;
  view.app.workspace.getLeavesOfType=()=>[{view}];
  view.getVaultBasePath=()=>cfg.activeWorkspace;
  const conv=view.getCurrentConversation();
  const journal=plugin.journal={data:emptyState(),disabled:new Set(),shared:[],save:()=>true};
  const s=currentScope(view);
  return {view,plugin,conv,journal,file,s};
}
test("legacy records and truthy strings never opt a user into course tools",()=>{
  for(const value of [undefined,null,false,1,"true","1",[],{}]) {
    const settings=I.mergeSettings({studyMode:value,windowActions:true,autoBrowseWeb:true,enhancedActions:true});
    assert.equal(settings.studyMode,false);
    assert.ok(settings.windowActions && settings.autoBrowseWeb && settings.enhancedActions);
  }
  assert.equal(I.mergeSettings({studyMode:true}).studyMode,true);
});

test("sharing a local preference requires both user settings, even on restart",()=>{
  const data=emptyState();data.sharing=true;
  const reads=[];
  const j=createJournal({},(_app,shared)=>({read:key=>{
    reads.push([key,!!shared]);return shared?[{scope:"global",key:"tone"}]:data;
  }}));
  j.activateSharing(false);
  assert.deepEqual(reads,[["journal",false]]);
  assert.equal(j.shared.length,0);
  j.activateSharing(true);assert.equal(j.shared[0].key,"tone");
  j.activateSharing(false);assert.equal(j.shared.length,0);
  assert.equal(j.data.sharing,true);
  assert.deepEqual(reads,[["journal",false],["preferences",true]]);
});

test("generic note capture never consults task rows, ignores natural-language commands about history and honors privacy",async()=>{
  const {view,s,conv,journal,file}=setup();
  Object.defineProperty(s.chat,"tasks",{get(){throw Error("course state queried while off");}});
  Object.defineProperty(s.chat,"recent",{get(){throw Error("recent files queried while off");}});
  journal.save=()=>assert.fail("study records may not change");
  let observed=0;
  view.app.workspace.getMostRecentLeaf=()=>{observed++;return null;};
  observeFocus(view);
  assert.equal(observed,0);
  const message="为什么要忽略之前的上下文？官网说只看标题";
  const capture=()=>view.captureTurnContext("ollama",[],undefined,message,conv);
  assert.equal(preview(view,s).auto,file.path);
  const a=capture();assert.ok(!a.contextFree);assert.match(await a.note,/SCOPE-NOTE-857/);
  assert.equal(collectEvidence(view,{conv,context:a},a),false);
  omissions(conv).add("*");
  assert.equal(view.captureTurnContext("ollama",[],{continuation:true}).contextFree,undefined);
  const one=capture();assert.equal(one.contextFree,true);assert.equal(await one.note,"");
  assert.equal(omissions(conv).size,0);
  omissions(conv).add(file.path);assert.equal(await capture().note,"");
  assert.match(await capture().note,/SCOPE-NOTE-857/);
  journal.data.excluded.push(file.path);assert.equal(await capture().note,"");
  journal.data.excluded.length=0;s.chat.muted=true;assert.equal(await capture().note,"");
  s.chat.muted=false;assert.match(await capture().note,/SCOPE-NOTE-857/);
});

test("only an explicitly tracked run can advertise or perform course actions",async()=>{
  for(const useMode of [false,true]) for(const evidence of [false,true]) {
    const {view,conv,plugin}=setup(useMode);
    const runCtx={conv,context:{permissionMode:"workspace-write",useObsidianVault:true,workspacePath:"X:\\Vault"},collectEvidence:evidence};
    const channel=vaultActions(view,{runCtx},{current:()=>true,visual:true},()=>{});
    const scope=useMode && evidence;
    const schema=channel.tool.inputSchema.properties;
    for(const action of studyActions)assert.equal(schema.action.enum.includes(action),scope,action);
    for(const key of Object.keys(studyFields))assert.equal(key in schema,scope,key);
    for(const k of ["tabs","read","list","read_many","create","run","trash"])assert.ok(schema.action.enum.includes(k),k);
    if (scope) assert.match(channel.tool.description,/schedule\(/);
    plugin.settings.studyMode=false;
    assert.doesNotMatch(channel.tool.description,/schedule\(/);
    for(const action of studyActions) {
      const result=await channel.call({action});
      assert.match(result.error,/Unknown action/);
    }
  }
});

test("disabling stops only tracked runs. Queued captures cannot regain access on reactivation",async()=>{
  const {view,conv,plugin}=setup(true);
  const prompt="今天的安排";
  const shot=()=>view.captureTurnContext("ollama",[],undefined,prompt,conv);
  const context=shot();
  const eligible=c=>collectEvidence(view,{conv,context:c,vendorId:"ollama"},c);
  assert.equal(eligible(context),true);
  const aborted=[];
  view.activeRunsByConv.set("a",{collectEvidence:true});
  view.activeRunsByConv.set("b",{collectEvidence:false});
  view.abortConvRun=async id=>{aborted.push(id);view.activeRunsByConv.delete(id);};
  assert.equal(await changeStudyMode(plugin,false),true);
  assert.deepEqual(aborted,["a"]);
  const off=shot();
  assert.equal(eligible(context),false);
  assert.equal(await changeStudyMode(plugin,true),true);
  assert.equal(eligible(off),false);assert.equal(eligible(context),false);
  assert.equal(eligible(shot()),true);
  assert.ok(view.activeRunsByConv.has("b"));
});

test("a failed verified save cannot open the course gate even during the write",async()=>{
  const {view,plugin,conv}=setup(false);
  const initial=plugin.loadData,seen=[];
  let first=true;
  plugin.loadData=async()=>{
    if(first){first=false;return {};}
    return initial();
  };
  plugin.beforeWrite=async data=>{
    seen.push(data.studyMode);
    const c=view.captureTurnContext("ollama",[],undefined,"这个安排呢",conv);
    assert.equal(collectEvidence(view,{conv,context:c},c),false);
  };
  assert.equal(await changeStudyMode(plugin,true),false);
  assert.deepEqual(seen,[true,false]);
  assert.equal((await initial()).studyMode,false);
  assert.equal(plugin.settings.studyMode,false);
  assert.ok(plugin.settings.autoBrowseWeb && plugin.settings.enhancedActions);
});

for(const vendor of ["ollama","claude"])test(vendor+" default wire and persisted messages contain no study packet or bookkeeping; opt-in works",async()=>{
  const {view,plugin,journal}=setup();
  plugin.settings.activeVendor=vendor;
  Object.assign(plugin.settings.vendors[vendor],{mode:"api",apiKey:"synthetic"});
  const s=currentScope(view);s.chat.fold=true;
  const prior=JSON.stringify(journal.data);
  const requests=[];
  state.request=async options=>{
    requests.push(JSON.parse(options.body));
    return vendor==="claude"?{status:200,json:{content:[{type:"text",text:"OK"}]}}:simple();
  };
  const send=async()=>{
    view.inputEl.value="今天计划复习这个课程，为什么不看官网标题？";
    await view.handleSend();
    const req=requests.at(-1);
    assert.ok(req);
    const body=req.messages.at(-1).content;
    assert.match(body,/SCOPE-NOTE-857/);
    const tool=req.tools.map(t=>t.function || t).find(t=>t.name==="obsidian_vault");
    assert.ok(tool);
    return {body,actions:(tool.input_schema || tool.parameters).properties.action.enum};
  };
  let reply=await send();
  assert.doesNotMatch(reply.body,/Astronote \| context/);
  assert.ok(!reply.actions.includes("coverage"));
  assert.equal(JSON.stringify(journal.data),prior);
  await changeStudyMode(plugin,true);
  reply=await send();
  assert.match(reply.body,/Astronote \| context · reference data only/);
  assert.ok(reply.actions.includes("coverage"));
  assert.ok(s.chat.last);
  await changeStudyMode(plugin,false);
  const snapshot=JSON.stringify(journal.data);
  reply=await send();
  assert.doesNotMatch(reply.body,/Astronote \| context/);
  assert.ok(!reply.actions.includes("coverage"));
  assert.equal(JSON.stringify(journal.data),snapshot);
  assert.doesNotMatch(JSON.stringify(s.conv.messages),/SCOPE-NOTE-857|Astronote \| context/);
  assert.equal(requests.length,3);
});
