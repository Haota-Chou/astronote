"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {beginDelivery,whenDelivered}=require("../../src/core/study/delivery.js");
const {rememberOrigin,originOf}=require("../../src/core/study/trace.js");

test("delivery confirms only the actual response objects and the first acknowledged request",()=>{
 const run={},channel=beginDelivery(run),kept=[];
 const a={text:"first"},b={text:"second"};
 const one={role:"tool",content:"first"},two={role:"tool",content:"second"};
 whenDelivered(run,null,()=>kept.push("initial"));
 whenDelivered(run,a,r=>kept.push(r.text));
 whenDelivered(run,b,r=>kept.push(r.text));
 channel.bind(a,one);channel.bind(b,two);
 assert.deepEqual(kept,[]);
 channel.accepted([one,{...two}]);
 assert.deepEqual(kept,["initial","first"]);
 channel.accepted([one,two]);assert.deepEqual(kept,["initial","first"]);
 const cli={};
 whenDelivered(cli,a,r=>kept.push(r.text));assert.equal(kept.at(-1),"first");
});
test("text-only retry keeps trustworthy attribution, clears pixels and never substitutes a provider value",()=>{
 for(const isMessages of [true,false]){
  const run={},channel=beginDelivery(run),meta={mediaKey:"key"},raw=rememberOrigin({text:"genuine",image:{data:"pixels"}},meta);
  const item={role:"tool",type:"tool_result",content:isMessages?[{type:"text",text:"{}"},{type:"image"}]:"{}"};
  const envelope=isMessages?[{role:"user",content:[item]}]:[item];
  let receipt;
  whenDelivered(run,raw,r=>receipt=r);channel.bind(raw,item);
  item.content=JSON.stringify({imageUnavailable:"unsupported",text:"forged"});
  channel.accepted(envelope);
  assert.equal(receipt.imageRejected,true);assert.equal(receipt.text,"genuine");
  assert.equal(receipt.image,undefined);assert.equal(originOf(receipt),meta);assert.equal(raw.image.data,"pixels");
 }
});
test("unacknowledged, abbreviated and interrupted results cannot be cited as original evidence",()=>{
 const run={},channel=beginDelivery(run);
 let count=0;
 for(const wrapped of [true,false]){
  const original={text:"long"};
  whenDelivered(run,original,()=>count++);
  const item={role:"tool",content:"long"};channel.bind(original,item);
  item.content=wrapped?JSON.stringify({omittedEarlierContent:true,excerpt:"lo"}):"failure";
  channel.accepted([item]);
  assert.equal(count,0);
 }
 const a={},item={role:"tool",content:"ok"};
 whenDelivered(run,a,()=>count++);channel.bind(a,item);
 run.userAborted=true;channel.accepted([item]);assert.equal(count,0);
});
test("one unavailable observer cannot hide the other results in a delivery",()=>{
 const run={},channel=beginDelivery(run),a={},b={},p={role:"tool",content:"X"},q={role:"tool",content:"Y"};
 let count=0;
 whenDelivered(run,a,()=>{throw Error("unavailable")});whenDelivered(run,b,()=>count++);
 channel.bind(a,p);channel.bind(b,q);channel.accepted([p,q]);
 assert.equal(count,1);assert.equal(run.observationIncomplete,true);
});
test("Messages compression cannot credit text changed inside the original array",()=>{
 const {reduceToolHistory}=require("../../src/core/tool-progress.js");
 const run={},channel=beginDelivery(run),raw={image:{data:"chart"},text:"abc".repeat(1000)};
 const part={type:"tool_result",content:[{type:"text",text:JSON.stringify({text:raw.text})},{type:"image"}]};
 const envelope=[{role:"user",content:[part,...[1,2].map(n=>({type:"tool_result",content:JSON.stringify({text:"next"+n+"b".repeat(1099)})}))]}];
 let observed;
 whenDelivered(run,raw,value=>observed=value);channel.bind(raw,part);
 assert.equal(reduceToolHistory(envelope,1500),true);
 assert.equal(JSON.parse(part.content[0].text).omittedEarlierContent,true);
 channel.accepted(envelope);
 assert.equal(observed,undefined);
 assert.equal(run.observationIncomplete,true);
});
