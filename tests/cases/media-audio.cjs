"use strict";

const {test,assert}=require("../fixture.cjs");
const {audioSegment,wavFromSegment}=require("../../src/infrastructure/media-audio.js");
const {parseSpeech,transcribe}=require("../../src/infrastructure/media-asr.js");
const {audioPlan,audioRoute,asrEndpoint,mediaSettings}=require("../../src/core/media-policy.js");
const {mediaBlocks,pictureLabel}=require("../../src/core/media-blocks.js");
const {fitMcpResult}=require("../../src/infrastructure/cli/result-size.js");
const {toolFlow}=require("../../src/core/tool-progress.js");
const {captureRect,localChange,cueOnly,detailChanged}=require("../../src/infrastructure/media-frames.js");

const route={endpoint:"https://transcribe.example.org/v1/audio/transcriptions",secret:"saved",model:"whisper-1"};
const wave=wavFromSegment(Buffer.alloc(96000,37).toString("base64"));
const clip={data:wave.toString("base64"),mimeType:"audio/wav",start:259,end:262};

// Invoke the actual guest player in a separate realm with a synthetic
// element. The only clock we drive here is the challenge watchdog.
function recordingHarness() {
  const vm=require("node:vm"),fs=require("node:fs");
  const module={exports:{}},doc={visibilityState:"visible",defaultView:{performance}},
    v={localName:"video",isConnected:true,ownerDocument:doc,closest:()=>null,
      getAttribute:()=>"",textTracks:[],src:"blob:fixture",currentTime:44.5};
  const f={id:"f0",doc,allowed:true};
  let tick,issue="",stops=0;
  const tree={entries:[{el:v,f}],frames:[f],visible:()=>true,privateNode:()=>false,
    epoch:7,id:()=>12,clean:()=>"",secret:/^secret$/,challenge:()=>issue};
  const deps={"./viewer-frames.js":{cleanupSignal:()=>new AbortController().signal},
    "./viewer-guest.js":{runGuest:async(_,signal,fn,a,ms,task)=>fn(a.abort ? null : tree,a,task)}};
  const hooks={setInterval:fn=>(tick=fn,1),clearInterval:()=>{tick=null;stops++;}};
  vm.runInNewContext(fs.readFileSync(require.resolve("../../src/infrastructure/viewer-player.js"),"utf8"),
    {module,require:n=>deps[n],document:doc,AbortController,setTimeout,clearTimeout,...hooks});
  const controller=new AbortController();
  const run=async task=>{
    const {runPlayer}=module.exports,signal=controller.signal;
    const {players}=await runPlayer({},signal,{});
    return runPlayer({},signal,{token:players[0].token,action:"audio"},task);
  };
  return {run,challenge(code){issue=code;tick();},stop(){controller.abort();},get stops(){return stops;}};
}

test("a challenge interrupts a live clip even if a recorder returns buffered audio",async()=>{
  for (const code of ["captcha","login_required"]) {
    const h=recordingHarness();
    let restored=false;
    const result=await h.run((v,a,signal,until,fresh)=>{
      h.challenge(code);
      restored=signal.aborted && fresh();
      return {pcm:"must not escape"};
    });
    assert.equal(restored,true);assert.equal(result.code,code);
    assert.equal(result.pcm,undefined);assert.equal(h.stops,1);
  }
});

test("a stop signal can cancel a guest recording without reading a blocked tree",async()=>{
  const h=recordingHarness();
  const result=await h.run((v,a,signal)=>{
    h.stop();
    return {code:signal.aborted?"stopped":"still_running"};
  });
  assert.equal(result.code,"stopped");assert.equal(h.stops,1);
});

test("long segments have continuous bounded windows, including beyond minute four",()=>{
  assert.deepEqual(audioPlan({start:259,end:492},{duration:409}),{start:259,end:349,through:409});
  assert.deepEqual(audioPlan({start:349,end:492},{duration:409}),{start:349,end:409,through:409});
  assert.equal(audioPlan({start:409},{duration:409}).code,"out_of_range");
  assert.equal(wavFromSegment(Buffer.alloc(32000*90).toString("base64")).length,44+32000*90);
  assert.equal(wavFromSegment(Buffer.alloc(32000*90+2).toString("base64")),null);
  assert.doesNotMatch(audioSegment.toString(),/getUserMedia|getDisplayMedia|credentials:"include"/);
});

test("audio follows a negotiated capability or an explicit service, never inherited credentials",()=>{
  const config=mediaSettings({asrBase:"https://transcribe.example.org/v1",apiKeySecret:"saved",asrTarget:route.endpoint});
  assert.deepEqual(audioRoute({acpAudio:()=>{}},config),{native:"acp"});
  for(const native of ["gemini","openai"])assert.deepEqual(audioRoute({nativeAudio:native},config),{native});
  assert.deepEqual(audioRoute({},config),route);
  assert.equal(audioRoute({},{...config,asrBase:"https://changed.example.org"}).code,"asr_secret");
  assert.equal(audioRoute({nativeAudio:"unsupported"},mediaSettings({apiKey:"discard"})).code,"audio_unavailable");
  assert.equal(mediaSettings({...config,asrBase:"https://changed.example.org"}).apiKeySecret,"");
  assert.equal(asrEndpoint("http://127.0.0.1:9011"),"http://127.0.0.1:9011/v1/audio/transcriptions");
  assert.equal(asrEndpoint(route.endpoint),route.endpoint);
  for(const raw of ["https://user:p@unknown.org/v1","http://whisper.example.org","file:///tmp/post","https://x.com/v1?key=x",
    "http://localhost.evil.test/v1","http://192.168.0.1","https://x.com/delete","https://x.com/../?token=read","http://127.1:42","javascript:1"])assert.equal(asrEndpoint(raw),null);
});

test("timestamped multipart uploads carry only the selected secret, locale and WAV",async()=>{
  let calls=0;
  const app={secretStorage:{getSecret(name){assert.equal(name,"saved");return "fixture-only";}}};
  const text=JSON.stringify({segments:[{start:.2,end:1.3,text:" Red "},{start:1.4,end:3.1,text:"blue"}]});
  const result=await transcribe(app,route,clip,"zh-CN",new AbortController().signal,async request=>{
    calls++;
    assert.equal(request.url,route.endpoint);
    assert.equal(request.headers.Authorization,"Bearer fixture-only");
    assert.equal(request.headers.Cookie,undefined);
    assert.equal(request.body.includes(Buffer.from("name=\"language\"\r\n\r\nzh\r\n")),true);
    assert.equal(request.body.includes(wave),true);
    assert.equal(request.body.includes("fixture-only"),false);
    return {status:200,text};
  });
  assert.equal(calls,1);
  assert.deepEqual(result.cues,[{start:259.2,end:260.3,text:"Red"},{start:260.4,end:262,text:"blue"}]);
  assert.equal(result.approximate,false);
  assert.doesNotMatch(JSON.stringify(result),/fixture-only|RIFF/);
  assert.equal(parseSpeech('{"text":"only transcript"}',clip).timing,"clip_only");
});

test("speech failures, missing secrets and aborts never replay or expose service output",async()=>{
  const ctl=new AbortController();
  let calls=0;
  const send=async (status,text,stop=false)=>{
    const post=async()=>{calls++;if (stop) ctl.abort();return {status,text};};
    return transcribe({}, {...route,secret:""},clip,"",ctl.signal,post);
  };
  const unreachable=async()=>{assert.fail("not authorized");};
  assert.equal((await transcribe({},route,clip,"",ctl.signal,unreachable)).code,"asr_secret");
  assert.equal((await send(303,"sensitive")).code,"asr_rejected");
  assert.equal((await send(500,"private")).code,"asr_rejected");
  assert.equal((await send(200,"private")).code,"asr_invalid");
  assert.equal((await send(200,'{"segments":[{"start":-3,"end":-2,"text":"X"}]}')).code,"asr_invalid");
  assert.equal((await send(200,'{"text":"output"}',true)).code,"stopped");
  assert.equal((await send(200,'{"text":"late"}')).code,"stopped");
  assert.equal(calls,5);
});

test("raster sequences and audio remain outside tool JSON and count against image capacity",()=>{
  const pic={mimeType:"image/jpeg",data:"a".repeat(5000)};
  const value={frames:[{time:1},{time:2.3}],image:pic,images:[pic,pic],audio:clip,evidence:"sampled_frames"};
  const {body,pictures,audio}=mediaBlocks(value);
  assert.equal(pictures.length,2);assert.equal(audio,clip);
  assert.equal(pictureLabel(body,1),"Frame 2 · 2.300 s");
  assert.ok(JSON.stringify(body).length<100);
  const flow=toolFlow({});
  const before=flow.remainingImages;
  flow.record("obsidian_browser",{action:"video_frames"},value);
  assert.equal(flow.remainingImages,before-2);
  assert.equal(fitMcpResult(value,1024,"obsidian_browser",{action:"video_frames"}).images.length,2);
});

test("deduplicate a centred native subtitle only with evidence of a changed cue",()=>{
  const plain=new Uint8ClampedArray(96*54*4),text=plain.slice();
  const hold={track:2,cue:15,controls:true},blank={...hold,cue:0};
  for(let y=36;y<40;y++)for(let x=31;x<65;x++)text.fill(100,4*(y*96+x),4*(y*96+x)+3);
  assert.equal(cueOnly(plain,text,hold,blank),true);
  assert.equal(cueOnly(plain,text,blank,hold),true);
  for(const next of [hold,null,{...blank,track:20},{...blank,controls:false}])
    assert.equal(cueOnly(plain,text,hold,next),false);
  assert.equal(cueOnly(plain,plain,hold,blank),false);
  assert.equal(detailChanged(plain,text),true);
  for(const [x,y]of [[18,28],[18,37],[75,48]]){
    const changed=text.slice();
    changed.fill(242,4*(y*96+x),4*(y*96+x+1));
    assert.equal(cueOnly(plain,changed,hold,blank),false);
  }
});

test("a small change to one formula survives the whole-slide similarity test",()=>{
  const bg=new Uint8ClampedArray(96*54*4),formula=bg.slice();
  assert.equal(detailChanged(bg,bg),false);
  formula.fill(232,(96*18+36)*4,(96*18+39)*4);
  assert.ok(localChange(bg,formula)<.068);
  assert.equal(detailChanged(bg,formula),true);
  assert.equal(cueOnly(bg,formula,{track:1,cue:1},{track:1,cue:0}),false);
});

test("compositor crops round inward at fractional zoom and detect small localized slide changes",()=>{
  assert.deepEqual(captureRect({x:1.1,y:4.7,width:100,height:50},1.5),{x:2,y:8,width:149,height:74});
  assert.equal(captureRect({x:1,y:1,width:0,height:0},1),null);
  const flat=new Uint8Array(96*54*4),small=flat.slice();
  for(let y=12;y<20;y++)for(let x=4;x<14;x++)small.fill(255,(96*y+x)*4,(96*y+x)*4+4);
  assert.equal(localChange(flat,flat),0);
  assert.ok(localChange(flat,small)>.068);
});

test("only a single unattended paused player may hide its native bar, with immediate cleanup on takeover",async()=>{
  const {compileFunction}=require("node:vm");
  const {readFileSync}=require("node:fs");
  const source=readFileSync(require.resolve("../../src/infrastructure/media-sampling.js"),"utf8");
  const module={exports:{}};
  const handlers={}, placeholder={};
  const win={
    CSSStyleSheet:class {replaceSync(s){this.content=s;}},
    addEventListener:(type,fn)=>{handlers[type]=fn;}, removeEventListener:type=>{delete handlers[type];}
  };
  let count=1,focus=false,expected;
  const doc={defaultView:win,adoptedStyleSheets:[placeholder],querySelectorAll:()=>({length:count})};
  const video={ownerDocument:doc,getRootNode:()=>doc,matches:()=>focus,controls:true,
    readyState:4,videoWidth:640,videoHeight:360,currentTime:4,paused:true,playbackRate:1,
    seekable:{length:1,start:()=>0,end:()=>30},textTracks:[],getBoundingClientRect:()=>({x:0,y:0})};
  const signal=new AbortController().signal;
  const invoke=(a,step)=>step(video,a,signal,fn=>fn(),()=>true,{});
  const deps={"./viewer-frames.js":{cleanupSignal:()=>signal},
    "./viewer-player.js":{runPlayer:(page,signal,a,step)=>invoke(a,step)}};
  compileFunction(source,["module","require"])(module,name=>deps[name]);
  const context={player:{},signal,current:()=>true,run:(action,data,step)=>invoke({...data,action},step)};
  for (const mode of ["plain","focus","several","live","failed","takeover"]) {
    count=mode==="several" ? 2 : 1;
    focus=mode==="focus";
    let visible,after,rule;
    expected=["plain","failed","takeover"].includes(mode);
    const result=await module.exports.sampleFrames(context,[4],mode==="live",async()=>{
      visible=doc.adoptedStyleSheets.length;
      rule=doc.adoptedStyleSheets[1]?.content;
      if (mode==="failed") throw Error("capture unavailable");
      if (mode==="takeover") {
        handlers.pointerdown({isTrusted:true});
        after=doc.adoptedStyleSheets.length;
      }
      return {url:"image"};
    });
    assert.equal(visible,expected?2:1,mode);
    if (expected) assert.match(rule,/::-webkit-media-controls-panel/);
    if (mode==="takeover") {
      assert.equal(after,1);
      assert.equal(result.code,"playback_interrupted");
      assert.equal(result.restoration.manual,true);
    } else if (mode==="failed") assert.equal(result.code,"sampling_unavailable");
    else assert.ok(result.restoration.restored);
    assert.equal(video.controls,true);
    assert.deepEqual(doc.adoptedStyleSheets,[placeholder]);
    assert.deepEqual(handlers,{});
  }
});
