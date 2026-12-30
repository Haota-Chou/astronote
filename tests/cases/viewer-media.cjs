"use strict";

const {assert,test}=require("../fixture.cjs");
const {validEnhancedAction,enhancedBrowserTool}=require("../../src/core/action-tools.js");
const {mediaPlan,frameDelta,normalizeCues}=require("../../src/core/media.js");

test("media calls have precise time boundaries, player references and no arbitrary sources",()=>{
 const schema=enhancedBrowserTool(true).inputSchema.properties;
 for(const a of [{action:"video_list"},{action:"video_info",videoId:"v1"},{action:"video_play"},{action:"video_pause"},
   {action:"video_seek",time:345.2},{action:"video_set_speed",rate:1.5},{action:"video_frame",time:12.5},
   {action:"video_frames",start:90,end:360,interval:8},{action:"video_subtitles",track:2,offset:4},
   {action:"video_audio_segment",start:10,end:7200,language:"zh-CN"},{action:"video_frames",start:10,end:2450,layout:"sequence",engine:"player"},{action:"video_transcript",start:450,end:500},
   {action:"video_resume"},{action:"video_watch",duration:3},{action:"video_playlist",frameId:"f3"}]){
  assert.ok(schema.action.enum.includes(a.action));assert.ok(validEnhancedAction(a,"",true),a.action);
  assert.ok(!validEnhancedAction({...a,src:"https://some.site/raw.webm"},"",true));
 }
 for(const a of [{action:"video_play",url:"https://test.org/"},{action:"video_frame",time:-3},
   {action:"video_frames",start:100,end:30},{action:"video_watch",duration:900},{action:"video_set_speed",rate:50},
   {action:"video_transcript",track:"https://site"},{action:"video_seek",time:Infinity},{action:"video_subtitles",offset:-1},
   {action:"video_info",videoId:"v1;import"},{action:"video_frame",videoId:"v0"},{action:"video_audio_segment",start:8,end:8},{action:"video_frames",engine:"shell"},{action:"video_frames",layout:"html"}])
  assert.ok(!validEnhancedAction(a,"",true),JSON.stringify(a));
 assert.ok(!validEnhancedAction({action:"video_frame"},"",false));
});
test("sample continuation does not claim unseen content or sample an end boundary",()=>{
 const a=mediaPlan({action:"video_frames",start:5,interval:2,end:80},120,0);
 assert.equal(a.times.length,20);assert.equal(a.times[0],5);assert.equal(a.next.start,a.times.at(-1)+2);
 const b=mediaPlan(a.next,120,0);assert.equal(b.times[0],a.next.start);
 assert.deepEqual(mediaPlan({action:"video_frames",start:5,interval:5,end:16},12,0).times,[5,10]);
 assert.equal(mediaPlan({action:"video_frames",start:30},20,0).code,"out_of_range");
 assert.equal(frameDelta([20,20,20],[20,20,20]),0);
 assert.ok(frameDelta([24,24,24],[149,149,149])>.45);
});
test("captions keep source times and avoid special text becoming markup",()=>{
 const cues=normalizeCues([{start:1,end:5,text:"<b>one</b>"},{start:NaN,end:2,text:"bad"},{start:6,end:6,text:"bad"}]);
 assert.deepEqual(cues,[{start:1,end:5,text:"one"}]);
});

test("speech transport accepts only bounded PCM and emits a correctly timed mono wave",()=>{
 const {wavFromSegment}=require("../../src/infrastructure/media-audio.js");
 const pcm=Buffer.alloc(32000);pcm.writeInt16LE(-8000,0);
 const wave=wavFromSegment(pcm.toString("base64"));
 assert.equal(wave.toString("ascii",0,4),"RIFF");
 assert.equal(wave.toString("ascii",8,16),"WAVEfmt ");
 assert.equal(wave.readUInt32LE(24),16000);assert.equal(wave.readUInt32LE(28),32000);
 assert.equal(wave.readUInt16LE(22),1);assert.equal(wave.readUInt16LE(34),16);
 assert.equal(wave.readUInt32LE(40),32000);assert.deepEqual(wave.subarray(44),pcm);
 for(const v of [null,{},"","AA==","data:audio/wav;base64,AAAA","a".repeat(3840008)])assert.equal(wavFromSegment(v),null);
});
