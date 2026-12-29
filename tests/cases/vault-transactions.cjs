"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const os = require("node:os");
const { mockObs } = require("../fixture.cjs");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
const asset = {path:"Figures/观测.png",kind:".PNG",bytes:new Uint8Array(png),source:"Page 3 https://example.org/source?id=3&token=private#location"};

// Real disk, synthetic vault index and private home. Never touch the runner's
// own application data. Load the same source modules as the built plugin.
function fixture(t) {
  const box = fs.mkdtempSync(path.join(os.tmpdir(),"astronote-vault-"));
  const root = path.join(box,"Vault"), home = path.join(box,"Local"), bin = path.join(root,".trash");
  for (const dir of [root,home,bin]) fs.mkdirSync(dir);
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(box)),fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(box),/^astronote-vault-[\w-]{6}$/);
    fs.rmSync(box,{recursive:true,force:true,maxRetries:5});
  });
  const disk = Object.create(fs.promises);
  const host = vm.createContext({
    Buffer,URL,URLSearchParams,setTimeout,clearTimeout,AbortController,TextDecoder,TextEncoder,console,
    process:{platform:process.platform,env:{LOCALAPPDATA:home}}
  });
  const cache = new Map();
  const load = file => {
    if (cache.has(file)) return cache.get(file);
    const instance = {exports:{}};
    const local = name => name.startsWith(".") ? load(path.resolve(path.dirname(file),name)) :
      name === "obsidian" ? mockObs : name === "os" ? {homedir:()=>home} :
      name === "fs" ? {...fs,promises:disk} : require(name);
    vm.runInContext("(function(module,require){\n"+fs.readFileSync(file,"utf8")+"\n})",host,{filename:file})(instance,local);
    cache.set(file,instance.exports);
    return instance.exports;
  };
  const abs = name => path.join(root,name);
  const files = new Map();
  function find(name) {
    const p = abs(name);
    if (!fs.existsSync(p)) return null;
    if (!files.has(name)) files.set(name,{path:name,extension:path.extname(name).slice(1),...(fs.statSync(p).isDirectory()?{children:[]}:{})});
    const f = files.get(name);
    f.stat = fs.statSync(p);
    return f;
  }
  const vault = {
    adapter:{getBasePath:()=>root},configDir:".settings",getAbstractFileByPath:find,getMarkdownFiles:()=>[],
    read:f=>fs.promises.readFile(abs(f.path),"utf8"),readBinary:f=>fs.promises.readFile(abs(f.path)),
    createFolder:name=>fs.promises.mkdir(abs(name)),
    async process(file,fn) { const next=fn(await vault.read(file)); await fs.promises.writeFile(abs(file.path),next); },
    async trash(f) {
      await fs.promises.rename(abs(f.path),path.join(bin,files.size+"-"+path.basename(f.path)));
      files.delete(f.path);
    },
    async rename(f,to) {
      await fs.promises.rename(abs(f.path),abs(to));
      files.delete(f.path);
      f.path=to;
      files.set(to,f);
    }
  };
  const app = {vault,workspace:{getLeavesOfType:()=>[]},metadataCache:{}};
  const plugin = {app,settings:{permissionMode:"workspace-write"}};
  const view = {app,plugin,getVaultBasePath:()=>root,getActiveWorkspacePath:()=>root};
  const approvals = [];
  function turn(mode="workspace-write",approve=true) {
    const context = {workspacePath:root,useObsidianVault:true,permissionMode:mode};
    const session = {current:()=>!session.stopped,enhanced:true,signal:new AbortController().signal,
      async confirm(spec){approvals.push(spec);return typeof approve==="function" ? approve(spec) : approve;}};
    const runCtx = {context,browser:session};
    view.requestWriteConfirmation=()=>session.confirm({type:"single"});
    plugin.settings.permissionMode=mode;
    const api = load(path.resolve(__dirname,"../../src/application/vault-actions.js")).vaultActions(view,{runCtx},session);
    return {api,session,runCtx,call:(action,arg)=>api.call({action,...arg})};
  }
  const base = path.join(home,process.platform === "win32" ? "Astronote" : ".astronote","history-v1");
  const records = () => path.join(base,fs.readdirSync(base)[0]);
  const ui = name => load(path.resolve(__dirname,"../../src/ui/"+name+".js"));
  const undo = () => ui("review/undo").undoAstralEdit(plugin);
  const dialog = handler => {
    ui("modal/approval").WriteApprovalModal.prototype.open = function() { handler(this.opts); };
  };
  return {turn,view,abs,base,records,disk,app,approvals,box,undo,dialog};
}

test("asset publication is exclusive, keeps source metadata clean and can be undone and restored after reload",async t=>{
  const {turn,abs,approvals,records,view}=fixture(t);
  const {api}=turn();
  const result=await api.saveAsset(asset);
  assert.equal(result.status,"created");
  assert.equal(result.kind,"png");
  assert.equal(result.bytes,png.length);
  assert.doesNotMatch(result.source,/token|private|location/);
  assert.deepEqual(fs.readFileSync(abs(asset.path)),png);
  assert.equal(approvals.length,0);
  assert.equal((await api.saveAsset(asset)).suggestedPath,"Figures/观测 (2).png");
  assert.deepEqual(fs.readFileSync(abs(asset.path)),png);
  assert.equal(fs.readdirSync(records()).length,1);
  assert.ok(!JSON.stringify(view.plugin.settings).includes(result.transaction));
  const {call}=turn();
  const list=await call("history",{path:asset.path});
  assert.equal(list.transactions[0].transaction,result.transaction);
  const undo=await call("rollback",{transaction:result.transaction});
  assert.equal(undo.status,"rolled_back");
  assert.ok(!fs.existsSync(abs(asset.path)));
  assert.equal(approvals.length,1);
  assert.equal(approvals[0].danger,true);
  assert.match(approvals[0].detail,/观测\.png/);
  assert.equal((await call("rollback",{transaction:undo.transaction})).status,"rolled_back");
  assert.deepEqual(fs.readFileSync(abs(asset.path)),png);
  assert.equal((await call("rollback",{transaction:result.transaction})).code,"conflict");
  assert.equal(approvals.length,2);
});

test("saveAsset rejects mismatched kinds, protected paths, links and live permission loss",async t=>{
  const {turn,abs,box,approvals,base,view}=fixture(t);
  const {api}=turn();
  fs.symlinkSync(box,abs("Linked"),process.platform==="win32"?"junction":"dir");
  for (const extra of [{kind:"pdf"},{kind:"exe",path:"run.exe"},{bytes:new Uint8Array()},
    {path:"../outside.png"},{path:"Linked/secret.png"},{path:".settings/settings.png"},
    {path:".obsidian/settings.png"},{path:"a/NUL.png"},{path:"sub/.hidden.png"},{path:"a.png:ads"}])
    assert.ok((await api.saveAsset({...asset,...extra})).error);
  assert.ok(!fs.existsSync(path.join(box,"secret.png")));
  assert.ok(!fs.existsSync(base));
  assert.ok((await turn("read-only").api.saveAsset(asset)).error);
  assert.ok((await turn("workspace-ask",()=>{view.plugin.settings.permissionMode="read-only";return true;}).api.saveAsset(asset)).error);
  assert.equal(approvals.length,1);
  assert.ok(!fs.existsSync(abs(asset.path)));
  assert.ok(!fs.existsSync(base));
  const denied=turn("workspace-ask",false);
  assert.equal((await denied.api.saveAsset(asset)).code,"denied");
  assert.ok((await denied.call("create",{path:"retry.md",text:"no"})).error);
  assert.ok((await denied.api.saveAsset(asset)).error);
  assert.equal(approvals.length,2);
  assert.ok(!fs.existsSync(abs("retry.md")));
  assert.ok(!fs.existsSync(base));
});

test("a manual disk creation in the publication window wins over incoming asset bytes",async t=>{
  const {turn,disk,abs}=fixture(t);
  let writes=0;
  disk.link=async (from,to)=>{
    if(to===abs(asset.path)) { writes++;fs.writeFileSync(to,"mine",{flag:"wx"}); }
    return fs.promises.link(from,to);
  };
  const result=await turn().api.saveAsset(asset);
  assert.ok(result.error);
  assert.equal(result.code,"conflict");
  assert.equal(writes,1);
  assert.equal(fs.readFileSync(abs(asset.path),"utf8"),"mine");
  assert.deepEqual(fs.readdirSync(path.dirname(abs(asset.path))),["观测.png"]);
});

test("snapshot failure precedes every publication and corrupt history cannot authorize rollback",async t=>{
  const {turn,disk,abs,records,approvals}=fixture(t);
  const {call}=turn();
  disk.writeFile=async(file,...args)=>{
    if(path.basename(file)==="data.json")throw Object.assign(new Error("disk full"),{code:"ENOSPC"});
    return fs.promises.writeFile(file,...args);
  };
  const arg={path:"new.md",text:"private-local-only"};
  assert.equal((await call("create",arg)).code,"snapshot");
  assert.ok(!fs.existsSync(abs("new.md")));
  assert.deepEqual(fs.readdirSync(records()),[]);
  delete disk.writeFile;
  const made=await call("create",arg);
  assert.equal(made.status,"created");
  const data=path.join(records(),made.transaction,"data.json");
  fs.writeFileSync(data,JSON.stringify([{path:"../x.md",before:null,after:"private-local-only"}]));
  assert.ok((await call("diff",{transaction:made.transaction})).error);
  assert.ok((await call("rollback",{transaction:made.transaction})).error);
  assert.equal(fs.readFileSync(abs("new.md"),"utf8"),arg.text);
  assert.equal(approvals.length,0);
});

test("multi-file writes roll back on failure, including in-memory editor state, without losing the unsaved original",async t=>{
  const {turn,abs,app}=fixture(t);
  fs.writeFileSync(abs("A.md"),"disk");
  fs.writeFileSync(abs("B.md"),"other");
  const live=app.vault.getAbstractFileByPath("A.md");
  let current="unsaved", edits=0;
  const leaves=[{view:{file:live,editor:{
    getValue:()=>current,offsetToPos:offset=>offset,replaceRange:(text,start,end)=>{
      assert.equal(start.line,0);assert.equal(end,current.length);current=text;edits++;
    }
  }}}];
  app.workspace.getLeavesOfType=()=>leaves;
  const {call}=turn();
  const changes=[{action:"append",path:"A.md",text:"!"},{action:"append",path:"B.md",text:"?"}];
  const preview=await call("preview",{changes});
  assert.equal(preview.items[0].lines[0].text,"unsaved");
  assert.equal(current,"unsaved");
  app.vault.process=async()=>{throw new Error("fault");};
  const result=await call("batch",{ref:preview.ref});
  assert.equal(result.status,"aborted");
  assert.equal(result.restored,true);
  assert.equal(edits,2);
  assert.equal(current,"unsaved");
  assert.equal(fs.readFileSync(abs("A.md"),"utf8"),"disk");
  assert.equal(fs.readFileSync(abs("B.md"),"utf8"),"other");
  assert.equal((await call("batch",{ref:preview.ref})).code,"stale");
});

test("note continuation verifies the version, returns late text and withholds private lines and disguised binaries",async t=>{
  const {turn,abs}=fixture(t);
  const {call}=turn("read-only");
  const text="A".repeat(4000500)+"\nMARKER-502 🧭";
  fs.writeFileSync(abs("Huge.md"),text);
  fs.writeFileSync(abs("Notes.md"),"visible\npassword: withheld-value\nstill visible");
  fs.writeFileSync(abs("Pretend.md"),png);
  const first=await call("read",{path:"Huge.md"});
  assert.equal(first.text.length,12000);
  const found=await call("read",{path:"Huge.md",offset:4000001,query:"MARKER-502",revision:first.revision});
  assert.equal(found.match,text.indexOf("MARKER-502"));
  assert.equal(found.line,2);
  fs.appendFileSync(abs("Huge.md"),"extra");
  assert.equal((await call("read",{path:"Huge.md",...first.next})).code,"changed_file");
  const batch=await call("read_many",{paths:["Notes.md","Pretend.md"]});
  assert.ok(batch.files[0].redacted);
  assert.match(batch.files[0].text,/still visible/);
  assert.ok(batch.files[1].error);
  assert.doesNotMatch(JSON.stringify(batch),/withheld-value/);
  for(let i=0;i<70;i++) assert.equal((await call("read",{path:"Notes.md"})).redacted,true);
});

test("preview continuation is single-use, workspace-ask confirms once for the exact group, history stays scoped",async t=>{
  const {turn,abs,approvals}=fixture(t);
  const {call}=turn("workspace-ask");
  const changes=Array.from({length:6},(_,i)=>({action:"create",path:"group/"+i+".md",text:"content "+i+"\n"+"x".repeat(10000)}));
  const page=await call("preview",{changes});assert.ok(page.next);
  let seen=0,part=page;
  while (part) {
    seen+=part.items.length;
    part=part.next&&await call("preview",part.next);
  }
  assert.equal(seen,6);
  assert.equal(approvals.length,0);
  const wrote=await call("batch",{ref:page.ref});
  assert.equal(wrote.status,"committed");
  assert.equal(approvals.length,1);
  for(const c of changes) {
    assert.ok(approvals[0].detail.includes(c.path));
    assert.equal(fs.readFileSync(abs(c.path),"utf8"),c.text);
  }
  assert.equal((await call("batch",{ref:page.ref})).code,"stale");
  assert.equal(approvals.length,1);
  assert.equal((await call("history",{path:"Other.md"})).count,0);
  const filtered=await call("diff",{path:changes[0].path,transaction:wrote.transaction});
  assert.equal(filtered.count,1);assert.equal(filtered.items[0].path,changes[0].path);
});

test("sidebar undo tracks whole groups, retains the prior edit on cancellation, drift and lost permissions",async t=>{
  const {turn,view,abs,undo,dialog}=fixture(t);
  const {call}=turn();
  const first=await call("create",{path:"Earlier.md",text:"first"});
  const changes=[{action:"append",path:"Earlier.md",text:"!"},{action:"create",path:"Group.md",text:"second"}];
  const batch=await call("batch",{changes});
  const stack=view.plugin.recentEdits;
  assert.equal(stack.length,2);
  assert.equal(stack.at(-1).transaction,batch.transaction);
  let captured;
  const entered=Promise.withResolvers();
  dialog(opts=>{assert.ok(!captured);captured=opts;entered.resolve();});
  const one=undo();
  await entered.promise;
  await undo();
  assert.equal(captured.undo,true);
  assert.match(captured.overview,/Earlier\.md/);
  assert.match(captured.overview,/Group\.md/);
  captured.onResolve(false);
  await one;
  assert.equal(stack.length,2);
  dialog(opts=>{view.plugin.settings.permissionMode="read-only";opts.onResolve(true);});
  await assert.rejects(undo());
  view.plugin.settings.permissionMode="workspace-write";
  assert.equal(fs.readFileSync(abs("Earlier.md"),"utf8"),"first!");
  dialog(opts=>{fs.writeFileSync(abs("Earlier.md"),"manual");opts.onResolve(true);});
  await assert.rejects(undo());
  assert.equal(stack.length,2);
  assert.equal(fs.readFileSync(abs("Earlier.md"),"utf8"),"manual");
  assert.equal(fs.readFileSync(abs("Group.md"),"utf8"),"second");
  fs.writeFileSync(abs("Earlier.md"),"first!");
  dialog(opts=>opts.onResolve(true));
  await undo();
  assert.equal(stack.length,1);
  assert.equal(stack[0].transaction,first.transaction);
  assert.equal(fs.readFileSync(abs("Earlier.md"),"utf8"),"first");
  assert.ok(!fs.existsSync(abs("Group.md")));
  assert.equal((await call("rollback",{transaction:batch.transaction})).code,"conflict");
  dialog(opts=>{
    assert.equal(opts.remove,true);
    assert.equal(opts.before,"first");
    assert.equal(opts.contentPreview,"");
    opts.onResolve(true);
  });
  await undo();
  assert.equal(stack.length,0);
  assert.ok(!fs.existsSync(abs("Earlier.md")));
  assert.equal((await call("history",{})).transactions.filter(x=>x.status==="rolled_back").length,2);
});

test("tool rollback removes its exact undo record and the native asset undo cannot repeat it",async t=>{
  const {turn,view,abs,undo,dialog}=fixture(t);
  const {call,api}=turn();
  const first=await call("create",{path:"First.md",text:"earlier"});
  const saved=await api.saveAsset(asset);
  const stack=view.plugin.recentEdits;
  assert.equal(stack.length,2);
  assert.equal((await call("rollback",{transaction:first.transaction})).status,"rolled_back");
  assert.equal(stack,view.plugin.recentEdits);
  assert.equal(stack.length,1);
  assert.equal(stack[0].transaction,saved.transaction);
  dialog(opts=>{assert.match(opts.overview,/观测\.png/);opts.onResolve(true);});
  await undo();
  assert.equal(stack.length,0);
  assert.ok(!fs.existsSync(abs(asset.path)));
  assert.equal((await call("rollback",{transaction:saved.transaction})).code,"conflict");
});

test("failed journal preparation leaves neither attachment snapshots nor misleading recovery records",async t=>{
  const {turn,abs,disk,records,view}=fixture(t);
  const {call}=turn();
  fs.writeFileSync(abs("Archive.png"),png);
  let staged=false;
  disk.rename=async(from,to)=>{
    if(path.basename(to)==="meta.json") {
      staged=fs.readdirSync(path.dirname(from)).some(f=>f.endsWith(".bin"));
      throw Object.assign(new Error("disk full"),{code:"ENOSPC"});
    }
    return fs.promises.rename(from,to);
  };
  const result=await call("trash",{path:"Archive.png"});
  assert.equal(result.code,"snapshot");
  assert.ok(staged);
  assert.deepEqual(fs.readdirSync(records()),[]);
  assert.deepEqual(fs.readFileSync(abs("Archive.png")),png);
  assert.equal((await call("history",{})).count,0);
  assert.ok(!view.plugin.recentEdits?.length);
});

test("corrupt or consumed rollback records cannot be replayed after a pending confirmation",async t=>{
  const {turn,abs,records,view}=fixture(t);
  const made=await turn().call("create",{path:"Once.md",text:"one"});
  const dir=path.join(records(),made.transaction);
  const file=path.join(dir,"meta.json");
  const prior=JSON.parse(fs.readFileSync(file,"utf8"));
  const {call}=turn("workspace-write",()=>{
    fs.writeFileSync(file,JSON.stringify({...prior,status:"rolled_back"}));
    return true;
  });
  assert.equal((await call("rollback",{transaction:made.transaction})).code,"conflict");
  assert.equal(view.plugin.recentEdits.length,1);
  assert.equal(fs.readFileSync(abs("Once.md"),"utf8"),"one");
  prior.items[0].extra="unexpected-local-content";
  fs.writeFileSync(file,JSON.stringify(prior));
  const list=await call("history",{});
  assert.doesNotMatch(JSON.stringify(list),/unexpected-local-content/);
  assert.equal(list.count,0);
});

test("text validation runs before approval and uses the actual UTF-8 snapshot size",async t=>{
  const {turn,abs,approvals,view}=fixture(t);
  const {call}=turn("workspace-ask");
  const path="Limit.md",old="汉".repeat(1333332);
  fs.writeFileSync(abs(path),old);
  const result=await call("append",{path,text:"新增"});
  assert.equal(result.code,"limit");
  assert.equal(fs.readFileSync(abs(path),"utf8"),old);
  assert.equal((await call("create",{path:"Secret.md",text:"password: do-not-display"})).code,"protected");
  assert.equal(approvals.length,0);
  assert.ok(!view.plugin.recentEdits?.length);
  assert.ok(!fs.existsSync(abs("Secret.md")));
});
