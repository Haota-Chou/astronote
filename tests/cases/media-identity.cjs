"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {recordMedia,markChanged,evidenceOf} = require("../../src/core/study/coverage.js");
const {locationObserved} = require("../../src/core/study/citations.js");
const row = () => ({type:"media",pages:{},generation:1});
test("speech evidence observes decoded cue spans only, never the silence or private entries in a sampled window",()=>{
 const item=row();
 recordMedia(item,{evidence:"speech",start:10,end:28,cues:[
  {start:9.5,end:12,text:"one"},{start:14,end:15,text:"[private]"},{start:15,end:16,text:""},
  {start:17,end:18,text:"two"},{start:21,end:31,text:"three"}
 ]});
 assert.deepEqual(item.speech,[[10,12],[17,18],[21,28]]);
 for (const time of [9.5,12,14,14.9,15.1,16.8,18,28,29])assert.equal(locationObserved(item,{time,generation:1}),false,String(time));
 for (const time of [10,17,17.88,26])assert.equal(locationObserved(item,{time,generation:1}),true,String(time));
 const unknown=row();
 recordMedia(unknown,{evidence:"speech",start:2,end:10,cues:[{text:"unlocated"}]});
 assert.deepEqual(unknown.speech,[[2,10]]);
 assert.equal(locationObserved(unknown,{time:5,generation:1}),false);
});
test("a revised video starts with a clean ledger and control metadata never proves playback",()=>{
 const item=row();
 recordMedia(item,{evidence:"captions",cues:[{start:3,end:8,text:"first"}]});
 recordMedia(item,{evidence:"sampled_frames",image:{},frames:[{time:12}]});
 item.reviewed=Date.now();markChanged(item,"revision2");
 recordMedia(item,{evidence:"metadata",duration:10});
 assert.equal(evidenceOf(item).read,"opened");
 assert.deepEqual(evidenceOf(item).stages,["opened"]);
 assert.equal(item.generation,2);
 assert.equal(item.sampled,undefined);
 assert.equal(item.captions,undefined);
 assert.equal(item.previous.stages.includes("reviewed"),true);
 recordMedia(item,{evidence:"playback",start:0,end:3,decodedFrames:4});
 assert.equal(locationObserved(item,{time:3,generation:2}),false);
 assert.equal(locationObserved(item,{time:2.9,generation:2}),true);
 assert.equal(locationObserved(item,{time:4,generation:2}),false);
});

test("chapter markers, concealed text and cue gaps cannot establish lecture coverage",()=>{
 const item=row();
 recordMedia(item,{evidence:"captions",kind:"chapters",cues:[
  {start:12,end:41,text:"Part two"},{start:0,end:12,text:"Part one"},
  {start:12,end:41,text:"Part two"},{start:41,end:60,text:"[private]"}
 ]});
 assert.equal(evidenceOf(item).read,"opened");
 assert.deepEqual(item.chapterStarts,[0,12]);
 assert.equal(item.captions,undefined);
 assert.equal(locationObserved(item,{time:35,generation:1}),false);
 recordMedia(item,{evidence:"captions",kind:"subtitles",cues:[
  {start:17,end:18,text:"first"},{start:18,end:22,text:"[private]"},{start:22,end:25,text:"  "},{start:25,end:29,text:"second"}
 ]});
 assert.deepEqual(item.captions,[[17,18],[25,29]]);
 assert.equal(locationObserved(item,{time:25,generation:1}),true);
 for(const time of [12,16,18,21,22,29,33])assert.equal(locationObserved(item,{time,generation:1}),false);
});

test("Bilibili timestamp links resume one source, not other parts, other sites or private URLs",()=>{
 const {mediaLocation,publicLocation}=require("../../src/core/viewer.js");
 const page="https://www.bilibili.com/video/BV1owrpYKEtP/?p=3";
 const link=page+"&t=42";
 assert.equal(mediaLocation(link),page);
 assert.equal(publicLocation(link),link);
 assert.notEqual(mediaLocation(link),mediaLocation(page.replace("p=3","p=2")));
 assert.equal(mediaLocation(page+"&signature=ignorable#t=20.2"),page);
 assert.equal(mediaLocation("https://media.test/unit#t=20"),"https://media.test/unit");
 for(const raw of ["https://bilibili.com.example.org/?t=12","https://notbilibili.com/?t=2",page+"&t=word",page+"&t=1&t=2"])
   assert.equal(mediaLocation(raw),raw);
 assert.equal(mediaLocation("javascript:void(0)"),"");
 assert.equal(mediaLocation("https://user@example.org/"),"");
});
