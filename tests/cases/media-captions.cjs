"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {runInNewContext}=require("node:vm");
const {secret}=require("../../src/core/private-text.js");
const {privacyRules}=require("../../src/infrastructure/viewer-runtime.js");
const {parseCaptionResource}=require("../../src/core/media-captions.js");
const {readCaptions}=require("../../src/infrastructure/media-captions.js");

const vtt="\ufeffWEBVTT\n\nNOTE skip this\nmetadata\n\ncue 1\n00:01.200 --> 00:04.300 align:left\n<b>VTT</b> One\nline two\n\n00:04.300 --> 00:07.000\nSecond";
const srt="1\r\n00:00:12,432 --> 00:00:18,539\r\n字幕一\r\n\r\n2\r\n01:00:19,210 --> 01:00:21,123\r\n字幕二";
const json=JSON.stringify({body:[{from:11.3,to:12,content:"提取字幕"},{from:"21.5",to:"26.2",content:"下一条"}]});
const json3=JSON.stringify({events:[{tStartMs:1500,dDurationMs:1200,segs:[{utf8:"Intro "},{utf8:"track"}]}]});

test("strict caption parsing preserves WebVTT, SRT, Bilibili and JSON3 times",()=>{
  assert.deepEqual(parseCaptionResource(vtt,".VTT"),[
    {start:1.2,end:4.3,text:"<b>VTT</b> One line two"},{start:4.3,end:7,text:"Second"}]);
  assert.deepEqual(parseCaptionResource(srt,"srt").at(-1),{start:3619.21,end:3621.123,text:"字幕二"});
  assert.deepEqual(parseCaptionResource(json,"json").at(-1),{start:21.5,end:26.2,text:"下一条"});
  assert.deepEqual(parseCaptionResource(json3,"json3"),[{start:1.5,end:2.7,text:"Intro track"}]);
  for(const bad of ["not-json","{}",JSON.stringify([{from:-1,to:2,content:"X"},{start:1,end:1,text:"Y"}]),
      '{"events":[{"segs":[{"utf8":"X"}]}]}',null])assert.deepEqual(parseCaptionResource(bad,"json"),[]);
  assert.deepEqual(parseCaptionResource("10:08 --> 09:01\nnegative duration","vtt"),[]);
  assert.deepEqual(parseCaptionResource(vtt,"html"),[]);
});

const origin="https://course.example.org";
function observed(path,more={}) {
  return {name:new URL(path,origin).href,initiatorType:"fetch",responseStatus:200,decodedBodySize:193,...more};
}

function element(name,innerText,options={}) {
  const {children=[],privateArea=false,hidden=false,attrs={}}=options;
  return {name,innerText,hidden,privateArea,children,localName:name,
    closest:selector=>privateArea && selector.includes("[data-private]")?{}:null,
    getAttribute:key=>attrs[key] || null,
    querySelector:selector=>children.find(el=>selector.split(",").includes(el.name))};
}

// Mirror runGuest's serialization. Neither module variables nor test helpers
// are in scope for the detached program.
function fixture(options={}) {
  const controller=new AbortController(),requests=[],privacy=privacyRules(secret.source);
  const {elements=[],tracks=[],trackElements=[],entries=[]}=options;
  const win={setTimeout:()=>{},location:new URL(options.origin || origin),performance:{getEntriesByType:k=>k==="resource" ? entries:[]},
    fetch:async(url,config)=>{
      requests.push({url,config});
      if (options.reject) throw new TypeError("redirect policy");
      const response=new Response(options.raw || vtt,{status:options.status || 200,
        headers:{"content-type":options.mime || "text/vtt",...(options.headers || {})}});
      Object.defineProperty(response,"url",{value:options.relocated || url});
      return response;
    }};
  const doc={visibilityState:"visible",defaultView:win,
    querySelectorAll:selector=>elements.filter(e=>selector.split(",").includes(e.name))};
  const video={ownerDocument:doc,querySelectorAll:()=>trackElements,textTracks:tracks,closest:()=>null,
    localName:"video",currentTime:8.25,duration:500,...options.video};
  const f={doc,roots:[doc]},row={f,el:video};
  const tree={entries:options.multi?[row,{f,el:{localName:"video"}}]:[row],visible:el=>!el.hidden,
    privateNode:el=>el.privateArea,aggregatesPrivate:el=>privacy.unsafe(el.innerText),blockedForm:()=>false,
    confidential:privacy.unsafe,clean:privacy.text};
  let op=0;
  const run=async(action,args,program)=>{
    if (action==="probe") return options.probe || {player:{currentTime:video.currentTime}};
    const execute=runInNewContext("("+program.toString()+")",{URL,TextDecoder});
    if (args.check) options.beforeFetch?.(video);
    const out=await execute(video,{...args,action,op:++op},controller.signal,async condition=>condition(),()=>true,tree,row);
    return JSON.parse(JSON.stringify(out));
  };
  return {controller,requests,call:args=>readCaptions(run,{action:"video_subtitles",...args},options.navigation)};
}

test("an already-loaded disabled native track is read, filtered and restored; an unloaded URL is not enabled",async()=>{
  const active={kind:"captions",language:"en",mode:"showing",cues:[{startTime:0,endTime:2,text:"Original"}]};
  const translated={kind:"subtitles",language:"zh-Hans",mode:"disabled",
    get cues(){return this.mode==="disabled" ? null:[
      {startTime:0,endTime:2,text:"中文字幕"},{startTime:12,endTime:14,text:"验证码是123456"}];}};
  const c=fixture({tracks:[active,translated],trackElements:[{track:translated,readyState:2}]});
  const result=await c.call({language:"zh-CN"});
  assert.equal(result.source,"textTracks");assert.equal(result.track,2);
  assert.deepEqual(result.cues.map(x=>x.text),["中文字幕","[private]"]);
  assert.equal(translated.mode,"disabled");
  assert.equal((await c.call({track:1})).cues[0].text,"Original");
  assert.equal((await c.call({track:2,start:2,end:12})).code,"no_captions");
  assert.equal((await fixture({tracks:[translated],trackElements:[{track:translated,readyState:0}]}).call()).code,"no_captions");
  assert.equal(c.requests.length,0);
});

test("native track pagination and choice are stable across a long chapter",async()=>{
  const cues=Array.from({length:174},(_,i)=>({startTime:i,endTime:i+1,text:"Slide "+i}));
  const tracks=[{kind:"captions",language:"en",mode:"hidden",cues}];
  const {call}=fixture({tracks});
  const first=await call({track:1});
  assert.equal(first.cues.length,160);assert.equal(first.next,160);assert.ok(first.partial);
  const next=await call({track:first.track,offset:first.next});
  assert.equal(next.cues.length,14);assert.equal(next.cues[0].text,"Slide 160");
  assert.equal((await call({track:2})).code,"no_captions");
  tracks[0].kind="chapters";
  assert.equal((await call({action:"video_playlist"})).chapters[0].title,"Slide 0");
});

test("a user's new caption mode wins over restoration and track requests have no side effects when loading",async()=>{
  const text={kind:"captions",mode:"disabled",language:"en",get cues(){
    if(this.mode==="disabled")return null;
    this.mode="showing";
    return [{text:"Read safely",startTime:0,endTime:3}];
  }};
  const first=fixture({tracks:[text],trackElements:[{track:text,readyState:2}]});
  assert.equal((await first.call()).cues[0].text,"Read safely");
  assert.equal(text.mode,"showing");
  text.mode="disabled";
  const next=fixture({tracks:[text],trackElements:[{track:text,readyState:1}]});
  assert.equal((await next.call()).code,"no_captions");
  assert.equal(text.mode,"disabled");
  assert.equal(next.requests.length,0);
});

test("a single observed caption resource is read without credentials or redirects and never returned as a URL",async()=>{
  for (const [path,raw,mime,first] of [["/unit.vtt",vtt,"text/vtt","VTT One line two"],
      ["/unit.zh.srt",srt,"application/x-subrip","字幕一"],
      ["https://media.example.org/captions.json?lang=zh",json,"application/json","提取字幕"],
      ["/timedtext.json",json3,"application/json","Intro track"]]) {
    const entry=observed(path);
    const f=fixture({entries:[entry,entry],raw,mime});
    const result=await f.call({action:"video_transcript"});
    assert.equal(result.cues[0].text,first);
    assert.equal(f.requests.length,1);
    const [{url,config}]=f.requests;
    assert.equal(url,entry.name);
    assert.equal(config.credentials,"omit");assert.equal(config.method,"GET");
    assert.equal(config.referrerPolicy,"no-referrer");assert.equal(config.redirect,"error");assert.ok(!config.headers);
    assert.equal(config.mode,path.startsWith("/")?"same-origin":"cors");
    assert.ok(!JSON.stringify(result).includes(entry.name));
  }
});

test("unrelated JSON, signed or ambiguous assets, ungranted services and private routes are never fetched",async()=>{
  const entries=["/analytics.json","/captions.json?token=test","/subtitle.vtt?signature=fixture","/remove/captions.srt",
    "https://127.0.0.1/unit.vtt","https://localhost:2998/unit.vtt","https://media.test:6001/unit.srt",
    "http://media.example.org/file.srt","https://private.local/file.srt","https://user:secret@course.example.org/subtitles.json",
    "/%64elete/lesson.srt","/lecture.vtt#ref","/track.xml","/profile.json","/captions/account.json",
    "/subtitles/telemetry.json","/transcript/preferences.json","/analysis.json?format=vtt","/token/abc/lecture.srt",
    "/lecture.vtt?lang=BadCandidate","/unit.vtt?fmt=post","/subtitle-auth.json","/session/1234/unit.srt"].map(path=>observed(path));
  entries.push(observed("/lesson.srt",{responseStatus:403}));
  for (const options of [...entries.map(entry=>({entries:[entry]})),{entries},{entries:[observed("/lecture.vtt"),observed("/other.vtt")]},
    {multi:true,entries:[observed("/lesson.vtt")]},{entries:[]}]) {
    const f=fixture(options),out=await f.call();
    assert.equal(f.requests.length,0);assert.equal(out.code,"no_captions");
  }
});

test("caption resource size, stale identity, challenges and EME are enforced before disclosure",async()=>{
  const entries=[observed("/lesson.vtt")];
  for(const [input,code] of [[{headers:{"Content-Length":"99999999"}},"no_captions"],[{mime:"text/html"},"restricted"],
    [{headers:{"cf-mitigated":"challenge"}},"captcha"],[{status:302},"restricted"],[{status:429},"restricted"],
    [{status:401},"login_required"],[{status:403},"restricted"],[{probe:{code:"captcha"}},"captcha"],
    [{probe:{code:"stale_element"}},"stale_element"],[{video:{mediaKeys:{}}},"protected_media"]]) {
    const f=fixture({entries,...input});
    const out=await f.call();assert.equal(out.code,code);assert.ok(!out.cues);
    if(input.video)assert.equal(f.requests.length,0);
  }
  const stopped=fixture({entries});
  stopped.controller.abort();
  assert.equal((await stopped.call()).code,"stopped");assert.ok(!stopped.requests.length);
});

test("resource requests check previous denials, current-origin service grants and exact resource identity",async()=>{
  const blocked=fixture({entries:[observed("/lecture.vtt")],navigation:{blocked:()=>true}});
  assert.equal((await blocked.call()).code,"denied");
  assert.equal(blocked.requests.length,0);
  const local="http://127.0.0.1:43821";
  for(const granted of [false,true]) {
    const f=fixture({entries:[observed(local+"/lecture.vtt")],origin:local,
      navigation:{blocked:()=>false,granted:o=>granted&&o===local}});
    const out=await f.call();
    assert.equal(f.requests.length,granted?1:0);
    if(granted)assert.equal(out.source,"resource_vtt");
    else assert.equal(out.code,"address");
  }
  const entries=[observed("/lecture.vtt")];
  const replaced=fixture({entries,beforeFetch:()=>{entries[0]=observed("/next.srt");}});
  assert.equal((await replaced.call()).code,"stale_element");assert.equal(replaced.requests.length,0);
  const locked=fixture({entries,beforeFetch:video=>{video.mediaKeys={};}});
  assert.equal((await locked.call()).code,"protected_media");assert.equal(locked.requests.length,0);
  for(const option of [{reject:true},{relocated:"https://other.example.org/moved.vtt"}]) {
    const f=fixture({entries,...option,elements:[element(".dplayer-subtitle","OMIT")]});
    const out=await f.call();
    assert.equal(out.code,"restricted");assert.ok(!out.cues);assert.equal(f.requests.length,1);
  }
});

test("an earlier SPA lesson and opaque unsuccessful entries cannot supply cues for the active player",async()=>{
  const video={currentSrc:origin+"/review.mp4"};
  const entries=[observed(video.currentSrc,{startTime:11000,initiatorType:"video"}),
    observed("/lecture.vtt",{startTime:100}),observed("/captions.json",{startTime:2300}),
    observed("/subject.srt",{startTime:11200}),observed("/review.vtt",{responseStatus:0,decodedBodySize:0})];
  const f=fixture({video,entries});assert.equal((await f.call()).code,"no_captions");assert.equal(f.requests.length,0);
  entries.push(observed("/review.zh.vtt",{startTime:11500}));
  const response=await f.call();assert.equal(response.source,"resource_vtt");
  assert.equal(f.requests.length,1);assert.equal(f.requests[0].url,origin+"/review.zh.vtt");
});

test("an opaque player switch cannot adopt stale captions or a stale matching stem",async()=>{
 const entries=[observed("/lecture.vtt",{startTime:100})];
 for(const attrs of [{currentSrc:"blob:"+origin+"/stream"},{srcObject:{}},{currentSrc:origin+"/lecture.mp4"}]){
   const video={...attrs,[Symbol.for("astronote.media.load.17")]:1190};
   const resources=[...entries,observed("/lecture.mp4",{startTime:900,initiatorType:"video"})];
   const f=fixture({video,entries:resources,elements:[element(".dplayer-subtitle","Current player")]});
   const result=await f.call();
   assert.equal(result.source,"visible_caption");assert.equal(f.requests.length,0);
   resources.push(observed("/lecture.vtt",{startTime:1230}));
   assert.equal((await f.call()).source,"resource_vtt");assert.equal(f.requests.length,1);
 }
 const old=fixture({entries,video:{currentSrc:"blob:"+origin+"/new"}});
 assert.equal((await old.call()).code,"no_captions");assert.equal(old.requests.length,0);
});

test("custom player overlays return only the observed instant, skipping private and hidden content",async()=>{
  for(const selector of [".bili-subtitle-x-subtitle",".ytp-caption-segment",".vjs-text-track-cue",".dplayer-subtitle",".art-subtitle",".xgplayer-subtitles"]) {
    const f=fixture({elements:[element(selector,"测试字幕"),element(selector,"OMIT",{privateArea:true}),element(selector,"HIDDEN",{hidden:true}),element(selector,"Cookie: MOCK")]});
    const result=await f.call();assert.equal(result.source,"visible_caption",selector);
    assert.ok(result.partial&&result.approximate);assert.equal(result.observedAt,8.25);
    assert.deepEqual(result.cues.map(c=>c.text),["测试字幕"]);
    assert.equal((await f.call({start:9})).code,"no_captions");
  }
});

test("transcript times and episode lists remain separate and have no control authority",async()=>{
  const segment=(time,title)=>element("ytd-transcript-segment-renderer",time+" "+title,{children:[
    element(".segment-timestamp",time),element(".segment-text",title)]});
  const f=fixture({elements:[segment("1:05","Rendering"),segment("1:22","Review"),
    element("#multi_page .cur-list li","Lecture 1 20:00",{children:[element(".part","Lecture 1")]}),
    element("ytd-macro-markers-list-item-renderer","Lecture 2",{attrs:{"data-start-ms":"98000"}})]});
  const out=await f.call({action:"video_transcript"});assert.ok(out.partial&&out.approximate);
  assert.deepEqual(out.cues[0],{start:65,end:82,text:"Rendering"});
  const list=await f.call({action:"video_playlist"});
  assert.deepEqual(list.chapters,[{title:"Lecture 1"},{title:"Lecture 2",start:98}]);
  assert.ok(!JSON.stringify(list).includes("href"));
});
