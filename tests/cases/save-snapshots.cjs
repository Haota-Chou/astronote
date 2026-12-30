"use strict";

const { test, assert, getView, ctx, noop } = require("../fixture.cjs");
const { settingsSnapshot } = require("../../src/infrastructure/storage/settings-snapshot.js");
const { savePreferences, saveViewState } = ctx.bundledModules["infrastructure/storage/settings.js"];

test("a settings write isolates the in-memory copy and the host payload from its readback witness", async () => {
  const v=getView(), p=v.plugin, conv=v.getCurrentConversation();
  conv.messages=[{role:"user", content:"original", attachments:[{kind:"quote",source:{path:"A.md"}}]}];
  let disk;
  p.saveData=async data=>{
    const message=data.conversationsByVendor.ollama[0].messages[0];
    message.attachments[0].source.path="Tampered.md";
    conv.messages[0].content="new text";
    disk=JSON.stringify(data);
  };
  p.loadData=async()=>JSON.parse(disk);
  await assert.rejects(p.saveSettings(),/verification failed/);
  assert.equal(conv.messages[0].attachments[0].source.path,"A.md");
  assert.equal(JSON.parse(disk).conversationsByVendor.ollama[0].messages[0].content,"original");
  assert.equal(p._saveUnverified,true);
});

test("fast snapshots retain JSON semantics, including uncommon keys, custom serializers, sparse arrays and shared values", () => {
  const branch={content:"汉字\n🧭",missing:undefined,locale:"fr"};
  const deep={};
  let node=deep;
  for(let i=0;i<55;i++) node=node.entry={};
  node.text="tail";
  const samples=[
    {a:branch,b:branch,flags:[true,0,-0,NaN,Infinity,-Infinity,undefined,,false,null],deep:null},
    JSON.parse('{"__proto__":{"safe":true},"constructor":42,"":12}'),
    {custom:{toJSON(){return {saved:1};}},bytes:Buffer.from("image"),date:new Date(12)},
    {deep}, {nil:Object.assign(Object.create(null),{x:1})}
  ];
  for (const source of samples) {
    const text=JSON.stringify(source);
    const snap=settingsSnapshot(source);
    assert.equal(JSON.stringify(snap.payload),text);
    assert.equal(snap.matches(JSON.parse(text)),true);
    assert.equal(snap.matches({...JSON.parse(text),surplus:1}),false);
    assert.equal(snap.matches(null),false);
  }
  assert.equal(Object.prototype.safe,undefined);
  const circular={};circular.self=circular;
  assert.throws(()=>settingsSnapshot(circular));
  assert.throws(()=>settingsSnapshot({x:1n}));
});

test("readback checks ordered keys, array shape, nested deletions and every byte of a large inline image", () => {
  const image="data:image/png;base64,"+"x".repeat(2000000);
  const snap=settingsSnapshot({a:[{image}],b:true});
  assert.ok(snap.matches({a:[{image}],b:true}));
  for (const disk of [{a:[{image:image.slice(0,-1)+"z"}],b:true}, {a:[{}],b:true}, {a:{0:{image}},b:true},
    {a:[{image},null],b:true}, {b:true,a:[{image}]}, {a:[{image}],b:1}]) assert.equal(snap.matches(disk),false);
});

test("unchanged view preferences skip writes, while retry and critical saves still verify", async () => {
  const p=getView().plugin, cfg=p.settings.vendors.ollama;
  let writes=0, reads=0;
  const write=p.saveData, read=p.loadData;
  p.saveData=async x=>{writes++;return write(x);};
  p.loadData=async()=>{reads++;return read();};
  assert.ok(await savePreferences(p,cfg,{model:"new-spec"}));
  for(let i=0;i<12;i++) assert.ok(await savePreferences(p,cfg,{model:"new-spec"}));
  assert.deepEqual([writes,reads],[1,1]);
  await saveViewState(p);
  await p.saveSettings({draft:true});
  assert.deepEqual([writes,reads],[3,3]);
  p._saveUnverified=true;
  await savePreferences(p,cfg,{model:"new-spec"});
  assert.deepEqual([writes,reads],[4,4]);
  assert.equal(p._saveUnverified,false);
});

test("reopening a saved conversation does not write again, including a search, but an actual context switch does",async()=>{
  const v=getView(), p=v.plugin, conv=v.getCurrentConversation(), target="local:"+conv.id;
  let writes=0,renders=0;
  p.beforeWrite=async()=>{writes++;};
  v.renderMessages=async()=>{renders++;};
  v.syncActiveConversationFromDisk=noop;
  await v.selectConversation(target);
  assert.equal(writes,1,"the initial placeholder still has to be persisted");
  await v.selectConversation(target);
  await v.selectConversation(target,null,{conversation:conv});
  assert.equal(writes,1);
  assert.equal(renders,3);
  await v.selectConversation(target,null,null,true);
  assert.equal(writes,2);
  p._saveUnverified=true;
  await v.selectConversation(target);
  assert.equal(writes,3);
  assert.equal(p._saveUnverified,false);
});
