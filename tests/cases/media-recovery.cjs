"use strict";

const { test, assert } = require("../fixture.cjs");
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { runInNewContext } = require("node:vm");

function load(relative,devices,settings={}) {
  const file=join(__dirname,"../../src",relative);
  const plain=createRequire(file);
  const target={exports:{}};
  runInNewContext(readFileSync(file,"utf8"),{
    module:target,require:key=>Object.hasOwn(devices,key)?devices[key]:plain(key),
    AbortController,Buffer,setTimeout,clearTimeout,...settings
  },{filename:file});
  return target.exports;
}

function session(storage={}) {
  const page={url:"https://example.org/chapter"};
  const player={ordinal:0,token:"media-1",duration:216,width:1200,height:800,paused:true,currentTime:1};
  const stop=new AbortController();
  const session={signal:stop.signal,current:()=>!stop.signal.aborted};
  const op={before:()=>{},position:null};
  const api=load("application/web-media.js",{
    "../core/study/trace.js":{rememberOrigin:value=>value},
    "../core/viewer.js":{mediaLocation:s=>s,publicLocation:s=>s,problem:code=>({code})},
    "../i18n/index.js":{tr:s=>s},
    "../infrastructure/web-viewer.js":{currentPage:()=>page,samePage:(a,b)=>a===b},
    "../infrastructure/viewer-time.js":{},
    "../infrastructure/media-frames.js":{},
    "./web-audio.js":{},
    "./web-accelerator.js":{},
    "../infrastructure/viewer-player.js":{async findPlayers(){ op.before();return {players:[{...player}]}; },async runPlayer(p,signal,args){
      assert.equal(args.action,"video_seek");
      op.position=player.currentTime=args.time;
      return {player:{...player}};
    }}
  });
  const controller=api.mediaController({app:storage},session,()=>{});
  const call=(action,time)=>controller.call({action:"video_"+action,time});
  return {call,op,stop,player};
}

function vault() {
  const storage={
    state:{},writes:0,
    loadLocalStorage(){if(this.readFail)throw Error("mock private path");return structuredClone(this.state);},
    saveLocalStorage(name,value){
      assert.equal(name,"astronote-media-v1");
      if(this.writeFail)throw Error("mock secret");
      this.writes++;
      this.state=structuredClone(value);
    }
  };
  return storage;
}

test("video progress keeps the latest task position when a vault write fails",async ()=>{
  const store=vault(), {call}=session(store);
  assert.equal((await call("seek",11)).checkpointScope,"vault_local");
  store.writeFail=true;
  assert.equal((await call("seek",49)).checkpointScope,"task");
  const info=await call("info");
  assert.equal(info.checkpoint.position,49);
  assert.equal(info.checkpointScope,"task");
  assert.equal((await call("resume")).currentTime,49);
  assert.equal(store.writes,1);
  assert.equal(Object.values(store.state)[0].position,11);
  store.writeFail=false;
  assert.equal((await call("seek",68)).checkpointScope,"vault_local");
  assert.equal((await session(store).call("resume")).currentTime,68);
});

test("unreadable or malformed progress does not replace an unrelated record",async ()=>{
  for(const mode of ["throws","malformed","missing"]) {
    const store=vault();
    await session(store).call("seek",23);
    if(mode==="throws")store.readFail=true;
    if(mode==="malformed")store.loadLocalStorage=()=>["broken"];
    if(mode==="missing")delete store.loadLocalStorage;
    const {call,player}=session(store);
    player.token="media-2";
    const status=await call("seek",19);
    assert.equal(store.writes,1);
    assert.equal(status.checkpointScope,"task");
    assert.equal((await call("resume")).currentTime,19);
    assert.equal(Object.values(store.state)[0].position,23);
    assert.doesNotMatch(JSON.stringify(status),/private path|mock secret/);
  }
});

test("forget distinguishes a temporary clear from removal in persistent storage",async ()=>{
  const store=vault(),{call}=session(store);
  await call("seek",17);
  store.writeFail=true;
  const attempted=await call("forget");
  assert.equal(attempted.code,"checkpoint_unavailable");
  assert.equal(attempted.scope,"task");
  assert.notEqual(attempted.status,"cleared");
  assert.equal((await call("resume")).code,"no_checkpoint");
  assert.equal((await session(store).call("resume")).currentTime,17);
  store.writeFail=false;
  assert.equal((await call("forget")).status,"cleared");
  assert.equal((await session(store).call("resume")).code,"no_checkpoint");
});

test("stopping while discovering a player cannot erase its checkpoint",async ()=>{
  const store=vault(),{call,op,stop}=session(store);
  await call("seek",49);
  op.before=()=>stop.abort();
  const result=await call("forget");
  assert.equal(result.code,"changed_tab");
  assert.equal(store.writes,1);
  assert.equal(Object.values(store.state)[0].position,49);
});

test("an unavailable stored position is different from a known empty one",async ()=>{
  const store=vault(),{call}=session(store);
  assert.equal((await call("resume")).code,"no_checkpoint");
  store.readFail=true;
  const info=await call("info");
  assert.equal(info.checkpointScope,"unavailable");
  assert.equal((await call("resume")).code,"checkpoint_unavailable");
});

test("progress keys and stored fields exclude titles and unknown data",async ()=>{
  const store=vault(),{call}=session(store);
  await call("seek",25);
  const [id]=Object.keys(store.state);
  assert.match(id,/^[a-f0-9]{64}$/);
  const other="a".repeat(64),expired="b".repeat(64);
  store.state[other]={updated:Date.now()-5000,position:13,nextSample:19,secret:"mock secret"};
  store.state[expired]={updated:Date.now()-31*86400000,position:93};
  await call("seek",57);
  assert.equal(store.state[id].position,57);
  assert.equal(store.state[other].nextSample,19);
  assert.equal(store.state[expired],undefined);
  assert.doesNotMatch(JSON.stringify(store.state),/private|secret|example.org|chapter|media-1/);
});

test("a failed worksheet graphic falls back to its caption and marks the missing drawing",async ()=>{
  const labels=[];
  const canvas={save(){},restore(){},clearRect(){},fillRect(){}};
  const api=load("infrastructure/documents/sheets.js",{
    "./figures.js":{drawFigure:async()=>{throw Error("mock secret");}},
    "./canvas.js":{label:(ctx,v)=>labels.push(v),raster:(w,h,current,fn)=>fn(canvas),visualCursor:()=>({})},
    "./package.js":{},"../../core/document.js":{}
  });
  for(const caption of ["North 12 South 8",""]) {
    const r=await api.gridPage("ABCD","xlsx",{offset:0},()=>true,[{start:0,end:3,art:{caption}}],{});
    assert.equal(r.omittedDrawings,1);
    assert.equal(labels.at(-1),caption || "Drawing unavailable");
    assert.match(r.layout,/unavailable/);
    assert.doesNotMatch(JSON.stringify(r),/mock secret/);
  }
});


test("a silently discarded save cannot be reported as durable",async ()=>{
  const store=vault(),{call}=session(store);
  await call("seek",2);
  store.saveLocalStorage=()=>{};
  const r=await call("seek",67);
  assert.equal(r.checkpointScope,"task");
  assert.equal((await call("resume")).currentTime,67);
  assert.equal(Object.values(store.state)[0].position,2);
});

test("a full vault retains this checkpoint, removes expired items and stays bounded",async ()=>{
  const store=vault(),{call}=session(store);
  for (let i=0;i<200;i++)store.state[String(i).padStart(64,"0")]={updated:Date.now()-i,position:i};
  assert.equal((await call("seek",15)).checkpointScope,"vault_local");
  assert.equal(Object.keys(store.state).length,200);
  assert.equal((await session(store).call("resume")).currentTime,15);
});
