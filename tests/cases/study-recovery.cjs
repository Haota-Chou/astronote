"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {openDraft,clearRecord,nameOf}=require("../../src/infrastructure/storage/draft-records.js");
const {recordStore}=require("../../src/infrastructure/storage/local-records.js");
const {bootstrap}=require("../../src/infrastructure/storage/windows-profile.js");
const {emptyState}=require("../../src/core/study/state.js");
function area(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"astronote-draft-"));
  t.after(()=>{if(path.dirname(dir)===os.tmpdir() && /^astronote-draft-[\w-]{6}$/.test(path.basename(dir)))fs.rmSync(dir,{recursive:true,force:true});});
  const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>Buffer.from(b).reverse().toString()};
  const store=recordStore(dir,"scope",safe),name=nameOf("ws","thread"),policy=emptyState();
  const codec={selection:()=>({bytes:Buffer.from("OPAQUE: full binary"),meta:{kind:"docx"}}),rebind:(a,m,b)=>{a.rebound=b.toString()}};
  const open=()=>openDraft(store,name,codec,policy);
  return {dir,safe,open,store,name,policy};
}
function sample(){
  return {text:"private test",start:3,end:6,attachments:[
    {id:"a",kind:"file",name:"Notes.docx",textContent:"Excerpt",forbidden:"do not persist"},
    {id:"b",kind:"image",name:"sample.png",mediaType:"image/png",base64:Buffer.from("OPAQUE: pixels").toString("base64")},
    {id:"c",kind:"quote",text:"Selected paragraph",sourcePath:"Work/Details.md",source:{path:"Work/Details.md",ch:5,line:12}},
  ],webTicket:{grant:"forbidden"},context:{cfg:{apiKey:"redact"}}};
}
test("an encrypted local draft keeps the original attachment, never stores grants, and reuses bytes after a keystroke",t=>{
  const {dir,open,store,name}=area(t);
  const record=open(),value=sample();
  record.write(value,[{text:"Wait",attachments:[]}]);
  const ref=store.read(name);
  assert.doesNotMatch(JSON.stringify(ref),/do not persist|apiKey|redact|grant|webTicket|OPAQUE/);
  value.text+="...";
  record.write(value,[]);
  const after=store.read(name);
  assert.deepEqual(after.edit.files[0].blob,ref.edit.files[0].blob);
  assert.deepEqual(after.edit.files[1].blob,ref.edit.files[1].blob);
  const data=open().restore();
  assert.equal(data.edit.text,value.text);assert.equal(data.edit.attachments[0].rebound,"OPAQUE: full binary");
  assert.equal(data.edit.attachments[1].base64,value.attachments[1].base64);
  assert.equal(data.edit.attachments[2].source.ch,5);
  for(const f of fs.readdirSync(dir,{recursive:true}).filter(f=>f.endsWith(".bin")))
    assert.doesNotMatch(fs.readFileSync(path.join(dir,f)).toString(),/OPAQUE:|private test/);
  clearRecord(store,name);
  assert.equal(store.exists(name),false);
  for(const part of ref.edit.files.filter(a=>a.blob))assert.equal(store.exists(part.blob.name),false);
});
test("failed replacement and a stale writer cannot destroy the prior draft",t=>{
  const {open,store,name}=area(t);
  const first=open(),also=open();
  first.write(sample(),[]);
  assert.throws(()=>also.write(sample(),[]),/changed_record/);
  const real=store.save;store.save=()=>{throw Error("out of space")};
  assert.throws(()=>first.write({...sample(),text:"unguarded"},[]),/out of space/);
  store.save=real;
  assert.equal(open().restore().edit.text,"private test");
  const blob=store.read(name).edit.files[0].blob;
  assert.throws(()=>store.readBlob(name+"other",blob));
});
test("partial file loss preserves text and other attachments, and prevents a silent overwrite",t=>{
  const {open,store,name}=area(t);
  open().write(sample(),[]);
  const record=store.read(name);
  store.removeBlob(name,record.edit.files[0].blob);
  const db=open(),data=db.restore();
  assert.ok(data.broken);assert.equal(data.edit.text,"private test");
  assert.deepEqual(data.edit.attachments.map(a=>a.kind),["image","quote"]);
  assert.throws(()=>db.write(null,[]),/incomplete_draft/);
  assert.ok(store.exists(name));
});
test("private input and excluded notes are not persisted and exclusion purges only affected parts",t=>{
  const {open,store,name,policy}=area(t);
  const db=open();
  db.write(sample(),[{text:"unrelated",attachments:[]}]);
  policy.excluded.push("Work");
  clearRecord(store,name,policy);
  const v=open().restore();
  assert.equal(v.edit,null);assert.equal(v.held[0].text,"unrelated");
  const secret={text:"password: synthetic",attachments:[]};
  assert.ok(open().write(secret,[sample()]).filtered);assert.equal(store.read(name),null);
});
test("a fresh profile survives a lost native first-run key while an established profile uses its native backend only",async t=>{
  const {dir,safe}=area(t);
  const simulate=async b=>b.length===32?Buffer.concat([Buffer.from("only test"),b]):b.subarray(9);
  const initial=await bootstrap(dir,safe,simulate);const value=initial.encryptString("private work");
  const unavailable={...safe,decryptString:()=>{throw Error("first run")}};
  const next=await bootstrap(dir,unavailable,simulate);assert.equal(next.decryptString(value),"private work");
  const stable=area(t);
  fs.writeFileSync(path.join(stable.dir,"Local State"),"{}");
  assert.equal(await bootstrap(stable.dir,safe,()=>assert.fail()),safe);
});
