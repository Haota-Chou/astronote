"use strict";

const {assert,test}=require("../fixture.cjs");
const {validEnhancedAction}=require("../../src/core/action-tools.js");
const {inputFor}=require("../../src/infrastructure/viewer-input.js");
const {consequential}=require("../../src/infrastructure/input-boundary.js");
const {runBatch,installBatch}=require("../../src/application/web-batch.js");
const {privacyRules}=require("../../src/infrastructure/viewer-runtime.js");
const {secret}=require("../../src/core/private-text.js");

test("validate every batch step, including visual grant and untrusted trailing properties",()=>{
  const capture={action:"capture"},read={action:"read"},click={action:"click",ref:"a1-2"};
  const valid=(steps,visual=true)=>validEnhancedAction({action:"batch",steps},"",visual);
  assert.ok(valid([click,{action:"fill",ref:"a1-3",text:"draft"},capture,read]));
  assert.ok(valid(Array(16).fill(read),false));
  assert.ok(!valid([click,capture],false));
  for (const steps of [null,[],[read,null],[read,{...click,approved:true}],[read,{action:"batch",steps:[read]}],
      [read,{action:"run",ref:"c1-1"}],Array(17).fill(read)]) assert.equal(valid(steps),false);
});

test("batches serialize, stop immediately on refusal and never inline pixel payloads",async()=>{
  const actions=[],session={current:()=>true};
  const steps=["capture","read","capture","inspect","read"].map(action=>({action}));
  const value=await runBatch(steps,async({action})=>{
    actions.push(action);
    if(action==="capture")return {image:{data:"base64-opaque"}};
    return action==="inspect" ? {error:"Access refused",code:"denied"}:{text:"abc"};
  },session);
  assert.equal(value.completed,3);
  assert.equal(value.stoppedAt,4);
  assert.equal(value.images.length,2);
  assert.deepEqual(actions,["capture","read","capture","inspect"]);
  assert.doesNotMatch(JSON.stringify(value.results),/base64-opaque/);
  assert.equal(value.results[2].picture,2);
  let release;
  session.call=async()=>new Promise(done=>release=done);
  installBatch(session,()=>true);
  const task=session.call({action:"batch",steps:[{action:"read"}]});
  assert.match((await session.call({action:"read"})).error,/Wait/);
  session.current=()=>false;
  release({text:"must not escape"});
  const stopped=await task;
  assert.equal(stopped.code,"stopped");
  assert.deepEqual(stopped.results,[]);
});

test("native pointer scales to the active guest and refuses a replaced target before mouseDown",async()=>{
  const controller=new AbortController(),events=[];
  const wc={id:27,sendInputEvent:e=>events.push(e),getZoomFactor:()=>1.5,
    isDestroyed:()=>false,insertText:t=>events.push(t)};
  const guest={getWebContentsId:()=>27,isConnected:true};
  const input=inputFor(guest,wc,()=>true,controller.signal);
  assert.equal(await input.pointer({action:"click",x:51,y:10},()=>false),false);
  assert.deepEqual(events,[{type:"mouseMove",x:77,y:15}]);
  assert.ok(await input.insert("中文 🚀"));
  assert.equal(events.at(-1),"中文 🚀");
  controller.abort();
  assert.equal(input.key("Enter"),false);
  assert.equal(await input.insert("stopped"),false);
  assert.equal(events.length,2);
});

test("consequential boundaries do not use a small positive dictionary",()=>{
  for(const label of ["Search tokens","Next","Apply choices","New topic","View purchased titles","Switch sections","Details"])assert.equal(consequential(label),false,label);
  for(const label of ["删除资料","Permanently delete","退订","Buy now","Log out","Submit exam","转账","取消订阅","撤销并清空"])assert.ok(consequential(label),label);
});

test("hosted source exceptions require a rendered static code surface, never a draft",()=>{
  const rules=privacyRules(secret.source);
  const el={closest:()=>null,getAttribute:k=>k==="aria-readonly"?"true":null,autocomplete:"off",hasAttribute:()=>false,
    getClientRects:()=>[{}],checkVisibility:()=>true,get value(){throw Error("forbidden");}};
  const doc={querySelector:()=>el,location:new URL("https://github.com/p/u/blob/main/index.js")};
  assert.equal(rules.sourceView(doc),el);
  el.form={};
  assert.equal(rules.sourceView(doc),null);
  el.form=null;
  doc.location=new URL("https://site.example/p/u/blob/main/index.js");
  assert.equal(rules.sourceView(doc),null);
});
