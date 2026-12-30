"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {join}=require("node:path");
const {createRequire}=require("node:module");
const {webcrypto}=require("node:crypto");
const {readFileSync}=require("node:fs");
const {runInNewContext}=require("node:vm");
const {parseCaptionResource}=require("../../src/core/media-captions.js");
const {readCaptions}=require("../../src/infrastructure/media-captions.js");
const {privacyRules}=require("../../src/infrastructure/viewer-runtime.js");
const {secret}=require("../../src/core/private-text.js");

const srv='<?xml version="1.0"?><timedtext format="3"><head><p t="0" d="60000">OMIT-HEAD</p></head>'+
  '<body><p t="1250" d="1500"><s>形式 &amp; </s><s t="17">内容 &#x4E00;</s></p></body></timedtext>';
const transcript='<transcript><text start="12.5" dur="0.75">&quot;A&quot; &apos;B&#39; &#38; &#x1F33B;</text></transcript>';
const dfxp='<tt:tt xmlns:tt="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ttp:frameRate="25" ttp:tickRate="50">'+
  '<tt:body><tt:div begin="1s"><tt:p begin="00:00:01.750" end="00:00:02:20"><tt:span>场景</tt:span><tt:br/>1</tt:p>'+
  '<tt:p begin="150t" dur="10f">场景 2</tt:p></tt:div></tt:body></tt:tt>';
const json3=JSON.stringify({events:[{tStartMs:2100,dDurationMs:2500,segs:[{utf8:"当前"},{utf8:"讲座"}]}]});
const bilibili=JSON.stringify({body:[{from:11.25,to:12.031,content:"课程章节"}]});
const vtt="WEBVTT\n\n00:01.000 --> 00:02.500\n<b>可读字幕</b>\n\n00:02.500 --> 00:03.000\nOMIT-SIGNATURE";

test("detached XML parser reads complete srv3, YouTube XML, TTML and DFXP bodies without document APIs",()=>{
  const parse=runInNewContext("("+parseCaptionResource.toString()+")",{});
  const read=(s,k)=>JSON.parse(JSON.stringify(parse(s,k)));
  assert.deepEqual(read(srv,"srv3"),[{start:1.25,end:2.75,text:"形式 & 内容 一"}]);
  assert.deepEqual(read(transcript,".XML"),[{start:12.5,end:13.25,text:'"A" \'B\' & 🌻'}]);
  for (const ext of ["ttml","dfxp","xml"]) assert.deepEqual(read(dfxp,ext),[
    {start:2.75,end:3.8,text:"场景 1"},{start:4,end:4.4,text:"场景 2"}]);
  assert.equal(read(srv,"timedtext")[0].start,1.25);
  assert.equal(read(json3,"timedtext")[0].text,"当前讲座");
  const wrapped='<tt><body><div><p begin="00:01:02.500" dur="750ms"><![CDATA[A & B]]></p></div></body></tt>';
  assert.deepEqual(read(wrapped,"ttml"),[{start:62.5,end:63.25,text:"A & B"}]);
});

test("XML parser rejects entity declarations, unsafe/malformed documents, invalid clocks and truncated timelines",()=>{
  for (const xml of [
    '<!DOCTYPE tt [<!ENTITY x SYSTEM "file:///blocked">]>'+dfxp,
    '<html><body><p begin="0s" end="2s">hidden</p></body></html>',
    '<tt><body><p begin="-1s" end="2s">negative</p></body></tt>',
    '<tt><body><p begin="1s" end="1s">zero length</p></body></tt>',
    '<timedtext><p t="1000" d="-1">invalid</p></timedtext>',
    '<tt><body><script><p begin="0s" end="1s">script</p></script></body></tt>',
    '<tt><body><p begin="0s" end="1s" visibility="hidden">hidden</p></body></tt>',
    '<tt><body><p begin="0s" end="1s">a</p><p begin="xx" >',
    '<tt><body><div>'.repeat(80),srv.repeat(2),"x".repeat(4*1024*1024+1)
  ]) assert.deepEqual(parseCaptionResource(xml,"xml"),[]);
});

const origin="https://campus.example.org",videoId="Ux7_sample0",youtube="https://www.youtube.com";
const timing=(name,props)=>({name:new URL(name,origin).href,startTime:100,responseStatus:200,decodedBodySize:1000,initiatorType:"fetch",...props});
const timedUrl=(id=videoId,language="zh-Hans",extra="")=>youtube+"/api/timedtext?v="+id+"&lang="+language+
  "&ei=OMIT-PARAM&caps=asr&opi=112233&xoaf=5&xowf=1&ip=0.0.0.0&expire=23456789&sparams=ip%2Cv%2Cei&signature=OMIT-SIGNATURE&key=yt8"+extra;
const inline=(tracks,id=videoId)=>({textContent:"var ytInitialPlayerResponse = "+JSON.stringify({
  videoDetails:{videoId:id,title:"Braces } are ordinary text {"},playabilityStatus:{status:"OK"},
  captions:{playerCaptionsTracklistRenderer:{captionTracks:tracks}}
}).replace(/&/g,"\\u0026")+"; throw Error('untrusted script must not run');"});

// Exercise the complete guest/host boundary with the same detached program
// that the Web viewer receives. No requests leave this in-memory fixture.
function guest(options={}) {
  const requests=[],messages=[],privacy=privacyRules(secret.source),abort=new AbortController();
  const {entries=[],scripts=[],elements=[],tracks=elements.map(el=>el.track)}=options;
  const win={location:new URL(options.location || origin+"/courses/42"),setTimeout:()=>{},crypto:webcrypto,
    performance:{getEntriesByType:kind=>kind==="resource"?entries:[]},
    fetch:async(url,args)=>{
      requests.push({url,args});
      if (options.cors) throw Error("OMIT-ERROR "+url);
      options.fetched?.(video);
      const response=new Response(options.body || vtt,{status:options.status || 200,
        headers:{"content-type":options.mime || "text/vtt","x-private":"OMIT-HEADER",...options.headers}});
      Object.defineProperty(response,"url",{value:options.redirect || url});
      return response;
    }};
  const doc={defaultView:win,visibilityState:"visible",querySelectorAll:selector=>selector.startsWith("script") ? scripts:[]};
  const video={ownerDocument:doc,currentSrc:origin+"/lecture.mp4",localName:"video",textTracks:tracks,closest:()=>null,
    querySelectorAll:s=>s==="track" ? elements:[],currentTime:10,duration:500,...options.video};
  const row={el:video,f:{roots:[doc]}};
  const tree={entries:options.multiple ? [row,{el:{localName:"video"},f:row.f}]:[row],visible:()=>true,
    challenge:()=>options.challenge,confidential:privacy.unsafe,clean:privacy.text};
  let op=0;
  const run=async(action,args,program)=>{
    if (action==="probe") return options.probe || {player:{token:"current"}};
    if (args.check) options.between?.(video);
    const invoke=runInNewContext("("+program.toString()+")",{URL,TextDecoder,TextEncoder});
    const out=await invoke(video,{...args,action,op:++op,token:"current"},abort.signal,
      async fn=>fn(),()=>!options.stale,tree,row);
    const message=JSON.stringify(out);
    messages.push(message);
    assert.doesNotMatch(message,/OMIT-|auth_key=|signature=|x-amz-|\/api\/timedtext|\.ttml\b|\.vtt\b|\.xml\b/i);
    return JSON.parse(message);
  };
  const call=args=>readCaptions(run,{action:"video_subtitles",...args},options.navigation);
  return {requests,messages,video,call,abort};
}

function anonymous(request,url) {
  assert.equal(request.url,url);
  assert.equal(request.args.method,"GET");
  assert.equal(request.args.credentials,"omit");
  assert.equal(request.args.redirect,"error");
  assert.equal(request.args.referrerPolicy,"no-referrer");
  assert.equal(request.args.headers,undefined);
}

test("observed signed CDN resources stay in the isolated world, including direct XML, JSON and timed text",async()=>{
  const source=timing("/lecture.mp4",{initiatorType:"video",startTime:10});
  const cases=[
    ["https://d3ex.cloudfront.net/lecture.zh.vtt?Expires=21782345&Signature=OMIT-SIGNATURE&Key-Pair-Id=OMIT-PAIR",vtt,"text/vtt","可读字幕"],
    ["https://campus.s3.us-west-2.amazonaws.com/lecture.xml?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=OMIT-ID%2F20300101%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=20300101T000000Z&X-Amz-Expires=300&X-Amz-SignedHeaders=host&X-Amz-Signature=OMIT-SIGNATURE",transcript,"application/xml",'"A" \'B\' & 🌻'],
    ["/lecture.ttml?token=OMIT-SIGNATURE",dfxp,"application/ttml+xml","场景 1"],
    ["/lecture.dfxp?auth_key=OMIT-SIGNATURE",dfxp,"application/xml","场景 1"],
    ["/lecture.srv3?signature=OMIT-SIGNATURE",srv,"text/xml","形式 & 内容 一"],
    ["/lecture.en.srt?Signature=OMIT-SIGNATURE","1\n00:02:03,100 --> 00:02:06,500\nSegment","application/x-subrip","Segment"],
    ["/captions.json?token=OMIT-SIGNATURE",bilibili,"application/json","课程章节"]
  ];
  for (const [path,body,mime,expected] of cases) {
    const item=timing(path),g=guest({entries:[source,item],body,mime});
    const out=await g.call();
    assert.equal(out.cues?.[0]?.text,expected);assert.equal(g.requests.length,1);
    if (body===vtt) assert.equal(out.cues[1].text,"[private]");
    anonymous(g.requests[0],item.name);
    assert.deepEqual(JSON.parse(g.messages[0]),{check:1,origins:[new URL(item.name).origin]});
  }
});

test("YouTube player bindings support JSON3, default XML, srv3 and current-video public inline tracks",async()=>{
  const options={location:youtube+"/watch?v="+videoId,video:{currentSrc:"blob:"+youtube+"/stream"}};
  for (const [fmt,body,mime,expect] of [["json3",json3,"application/json","当前讲座"],["srv3",srv,"text/xml","形式 & 内容 一"],["",transcript,"text/xml",'"A" \'B\' & 🌻']]) {
    const url=timedUrl(videoId,"zh-Hans",fmt ? "&fmt="+fmt:"");
    const g=guest({...options,entries:[timing(timedUrl("otherVideo0")),timing(url)],body,mime});
    assert.equal((await g.call({language:"zh-CN"})).cues[0].text,expect);
    assert.equal(g.requests.length,1);anonymous(g.requests[0],url);
  }
  const active={baseUrl:timedUrl(),languageCode:"zh-Hans"};
  const entries=[];
  const good=guest({...options,entries,fetched:()=>entries.push(timing(active.baseUrl)),body:srv,mime:"text/xml",scripts:[inline([
    {baseUrl:timedUrl("otherVideo0"),languageCode:"zh-Hans"},
    {baseUrl:timedUrl(videoId,"en"),languageCode:"en"},active
  ])]});
  const out=await good.call({language:"zh-CN"});assert.equal(out.association,"player");
  assert.equal(out.cues[0].text,"形式 & 内容 一");assert.equal(good.requests.length,1);
  anonymous(good.requests[0],active.baseUrl);
  for (const invalid of [
    {scripts:[inline([active],"otherVideo0")]},
    {scripts:[inline([{...active,baseUrl:timedUrl("otherVideo0")}])]},
    {scripts:[inline([{...active,baseUrl:active.baseUrl.replace("www.youtube.com","example.org")}])]},
    {scripts:[inline([active])],multiple:true},
    {scripts:[inline([active])],location:origin+"/watch?v="+videoId},
    {scripts:[{textContent:"var ytInitialPlayerResponse = doSomething()"}]},
    {entries:[timing(timedUrl("otherVideo0"))]}
  ]) {
    const denied=guest({...options,...invalid});
    assert.equal((await denied.call()).code,"no_captions");assert.equal(denied.requests.length,0);
  }
});

test("Bilibili's signed subtitle host is tied to the current player, load window and video identity",async()=>{
  const options={location:"https://www.bilibili.com/video/BV1a42b",body:bilibili,mime:"application/json",
    video:{currentSrc:"blob:https://www.bilibili.com/video",[Symbol.for("astronote.media.load.17")]:20}};
  const item=timing("https://aisubtitle.hdslb.com/bfs/ai_subtitle/23173933124954017.json?auth_key=OMIT-SIGNATURE");
  const g=guest({...options,entries:[item]});
  assert.equal((await g.call()).cues[0].text,"课程章节");
  anonymous(g.requests[0],item.name);
  const part={...options,video:{...options.video,getAttribute:key=>key==="data-cid" ? "534":null}};
  const prior={...item,startTime:15};
  const info=timing("https://api.bilibili.com/x/player/wbi/v2?bvid=BV1a42b&cid=534",{startTime:8});
  assert.equal((await guest({...part,entries:[info,prior]}).call()).cues[0].text,"课程章节");
  for (const invalid of [{...info,startTime:18},{...info,name:info.name.replace("534","735")}]) {
    const blocked=guest({...part,entries:[invalid,prior]});
    assert.equal((await blocked.call()).code,"no_captions");assert.equal(blocked.requests.length,0);
  }
  for (const change of [{entries:[{...item,startTime:15}]},{location:origin},{multiple:true},
      {entries:[timing(item.name+"&bvid=BVother")]},{entries:[{...item,responseStatus:0,decodedBodySize:0}]}]) {
    const denied=guest({...options,entries:[item],...change});
    assert.equal((await denied.call()).code,"no_captions");assert.equal(denied.requests.length,0);
  }
});

test("a not-yet-enabled current track can supply 171 cues without enabling CC, sharing login or toggling language",async()=>{
  const track={kind:"subtitles",language:"zh-Hans",mode:"disabled",cues:null};
  const active={kind:"captions",language:"en",mode:"showing",cues:[{startTime:0,endTime:2,text:"English"}]};
  const el={src:"https://cdn.example.org/opaque/a31.ttml?token=OMIT-SIGNATURE",readyState:0,track};
  const body="<tt><body><div>"+Array.from({length:171},(_,i)=>'<p begin="'+i+'s" dur="1s">示例 '+i+'</p>').join("")+"</div></body></tt>";
  const g=guest({tracks:[active,track],elements:[el],body,mime:"application/ttml+xml",multiple:true});
  const first=await g.call({language:"zh-CN"});
  assert.equal(first.track,2);assert.equal(first.association,"player");assert.equal(first.next,160);
  anonymous(g.requests[0],el.src);
  const next=await g.call({track:first.track,offset:first.next,language:"zh-CN"});
  assert.equal(next.cues.length,11);assert.equal(next.cues.at(-1).text,"示例 170");
  assert.equal(g.requests.length,1,"continuation uses sanitized pages, not another signed GET");
  assert.equal(track.mode,"disabled");assert.equal(active.mode,"showing");
  assert.equal((await g.call({track:1})).cues[0].text,"English");
  el.src=el.src.replace("OMIT-SIGNATURE","OMIT-ROTATED");
  await g.call({track:2,offset:first.next,language:"zh-CN"});
  assert.equal(g.requests.length,2,"a replacement resource cannot reuse the previous timeline");
});

test("track replacement, revoked origins and access barriers suppress disclosure across the two guest passes",async()=>{
  const track={kind:"subtitles",language:"en",mode:"disabled",cues:null};
  const url=origin+"/lecture.vtt?Signature=OMIT-SIGNATURE";
  const el={src:url,readyState:0,track};
  const changed=guest({elements:[el],between:v=>{v.querySelectorAll=()=>[{...el}];}});
  assert.equal((await changed.call()).code,"stale_element");assert.equal(changed.requests.length,0);
  const fetched=guest({elements:[el],fetched:v=>{v.querySelectorAll=()=>[];}});
  assert.equal((await fetched.call()).code,"stale_element");assert.equal(fetched.requests.length,1);
  for (const [state,code] of [
    [{challenge:"captcha"},"captcha"],[{video:{mediaKeys:{}}},"protected_media"],
    [{between:v=>{v.webkitKeys={};}},"protected_media"],[{navigation:{blocked:()=>true}},"denied"],
    [{between:v=>{v.ownerDocument.visibilityState="hidden";}},"changed_tab"]
  ]) {
    const g=guest({elements:[el],...state});
    assert.equal((await g.call()).code,code);assert.equal(g.requests.length,0);
  }
  for (const [state,code] of [
    [{cors:true},"restricted"],[{redirect:origin+"/login"},"restricted"],
    [{status:403,headers:{"cf-mitigated":"challenge"}},"captcha"],
    [{probe:{player:{protected:true}}},"protected_media"],[{status:401},"login_required"]
  ]) {
    const g=guest({elements:[el],...state});
    const reply=await g.call();assert.equal(reply.code,code);assert.ok(!reply.cues);assert.equal(g.requests.length,1);
  }
});

test("no signed re-fetch of ambiguous timelines, unrelated data or action URLs; reflected query values stay private",async()=>{
  const current=timing("/lecture.mp4",{initiatorType:"video",startTime:25});
  const observed=timing("/lecture.vtt?Signature=OMIT-SIGNATURE");
  const urls=[
    "/old.vtt?Signature=OMIT-OLD","/other.vtt?Signature=OMIT-SIGNATURE","/profile.xml?token=OMIT-ID","/lecture.json?token=OMIT-ID",
    "/subtitles/preferences.json?token=OMIT-ID","/lecture.vtt?action=delete","/lecture.vtt?redirect_uri=https%3A%2F%2Fexample.org",
    "/delete/captions.vtt?token=OMIT-ID","/lecture.vtt?access_token=OMIT-ID","/lecture.vtt?Cookie=OMIT-ID",
    "/logout/lecture.ttml?token=OMIT-ID","/lecture.vtt?token=OMIT-ID&token=OMIT-SECOND",
    "https://127.0.0.1/lecture.vtt?Signature=OMIT-ID","https://cdn.example.org:8443/lecture.vtt?Signature=OMIT-ID",
    "https://evil.internal/lecture.vtt?Signature=OMIT-ID"
  ];
  for (const entries of [...urls.map(url=>[timing(url)]),[{...observed,startTime:10}],
      [{...observed,responseStatus:403}],[observed,timing("/lecture.srt?token=OMIT-ID")]]) {
    const g=guest({entries:[current,...entries]});
    assert.equal((await g.call()).code,"no_captions");assert.equal(g.requests.length,0);
  }
  const body="WEBVTT\n\n00:00.000 --> 00:01.000\n"+encodeURIComponent(observed.name)+
    "\n\n00:02.000 --> 00:03.500\nOMIT-SIGNATURE\n\n00:04.000 --> 00:05.000\nauth_key=OMIT-NEW";
  const g=guest({entries:[current,observed],body});
  assert.deepEqual((await g.call()).cues.map(c=>c.text),["[private]","[private]","[private]"]);
});

function load(relative,mocks) {
  const file=join(__dirname,"../../src/",relative+".js"),plain=createRequire(file),module={exports:{}};
  runInNewContext(readFileSync(file,"utf8"),{
    module,require:id=>Object.hasOwn(mocks,id) ? mocks[id] : plain(id),
    URL,AbortController,Buffer,setTimeout,clearTimeout,setInterval,clearInterval
  },{filename:file});
  return module.exports;
}

// Feed a simulated extractor through real metadata parsing, acceleration
// and the controller. No local process or external site is involved.
function acceleration(options={}) {
  const stop=new AbortController(),page={url:origin+"/courses/42",host:"campus.example.org"};
  const player={frameId:"f0",token:"player-01",ordinal:0,currentTime:0,duration:180,paused:true};
  const state={calls:0,probes:0,prompts:[],frames:0,subtitles:0,discoveries:0};
  const session={signal:stop.signal,current:()=>!state.changed,confirm:async payload=>{
    state.prompts.push(payload);
    if (options.confirmError) throw Error("OMIT-DIALOG");
    return options.approved!==false;
  },imageCapacity:()=>20,reserveImage:()=>true};
  const tools={ffmpeg:{available:true,path:"/tools/ffmpeg"},ffprobe:{available:false},ytDlp:{available:true,path:"/tools/yt-dlp"}};
  const view={app:{},plugin:{settings:{media:{}}}};
  const proc={
    verified:()=>true,
    discoverMediaTools:async()=>{
      state.discoveries++;
      if (options.discoveryError) throw Error("OMIT-UNAVAILABLE");
      return tools;
    },
    probeMediaTools:async()=>tools,
    run:async()=>{
      state.calls++;
      options.executed?.(state,stop);
      if (options.failed) throw Error("OMIT-PROCESS");
      return options.log ? {status:1,log:options.log}:{code:options.code||"media_error"};
    }
  };
  const access={localMediaCandidate:url=>url,withRelay:async(page,signal,use)=>use("http://127.0.0.1:39999")};
  const media=load("infrastructure/media-tools",{"./media-local-process.js":proc,"./media-local-access.js":access});
  if (options.success) media.localMedia=async()=>{
    state.calls++;
    return options.success;
  };
  const labels={tr:s=>s};
  const accelerator=load("application/web-accelerator",{"../infrastructure/media-tools.js":media,"../i18n/index.js":labels});
  const run=async(action,args,task)=>{
    if (action==="file_check") return {direct:!!options.direct};
    if (action==="file_data") {
      state.calls++;
      const win={location:new URL(page.url),fetch:async(url,args)=>{
        state.direct=args;
        return new Response("",{status:options.direct,headers:options.challenge ? {"cf-mitigated":"challenge"}:{}});
      }};
      return task({ownerDocument:{defaultView:win},currentSrc:origin+"/lecture.webm"},
        {action,...args},stop.signal,null,()=>true,{confidential:()=>false});
    }
    assert.equal(action,"probe");state.probes++;
    return state.block ? {code:state.block} : {player:state.swapped ? {...player,token:"player-02"}:{...player}};
  };
  const ctx={session,signal:stop.signal,page,player,view,current:session.current,run,count:1};
  const use=args=>accelerator.accelerate(ctx,{action:"video_frames",engine:"auto",...args});
  const api=load("application/web-media",{
    "../core/study/trace.js":{rememberOrigin:v=>v},
    "../core/viewer.js":{publicLocation:s=>s,problem:code=>({code})},
    "../infrastructure/web-viewer.js":{currentPage:()=>page,samePage:(a,b)=>a===b},
    "../infrastructure/viewer-player.js":{findPlayers:async()=>({players:[{...player}]}),
      runPlayer:async(page,signal,args,task)=>run(args.action,args,task)},
    "../infrastructure/media-frames.js":{
      captureFrames:async()=>{state.frames++;return {frames:[{time:1}]};},
      composeFrames:async(doc,frames)=>({frames,image:{data:"fixture"}})
    },
    "../infrastructure/media-captions.js":{readCaptions:async()=>{
      state.subtitles++;
      return options.lateTrack && state.calls ? {source:"textTracks",cues:[{start:1,end:2,text:"课堂字幕"}]}:{code:"no_captions"};
    }},
    "./web-accelerator.js":accelerator,
    "./web-audio.js":{requestAudio:()=>{throw Error("Unexpected audio access");}},
    "../i18n/index.js":labels
  });
  const controller=api.mediaController(view,session,()=>{});
  const call=args=>controller.call({action:"video_frames",engine:"auto",...args});
  return {state,use,call,ctx,stop};
}

test("simulated yt-dlp 401/403 falls back to the authorized compositor and notices newly available captions",async()=>{
  for (const [status,expected] of [[401,"login_required"],[403,"restricted"]]) {
    const log="ERROR: HTTP Error "+status+": simulated extraction failure";
    const {call,state,ctx}=acceleration({log});
    const out=await call();
    assert.equal(out.method,"compositor");assert.equal(out.evidence,"sampled_frames");
    assert.equal(state.calls,1);assert.equal(state.prompts.length,1);
    assert.match(state.prompts[0].detail,/third-party public media services/);
    assert.equal((await call()).method,"compositor");
    assert.equal(state.prompts.length,1);assert.equal(state.discoveries,1);
    assert.equal((await call({engine:"local"})).code,expected);
    assert.equal(state.frames,2);assert.equal(state.calls,2);
    ctx.player.token="another-video";
    assert.equal((await call()).method,"compositor");assert.equal(state.prompts.length,3);
    ctx.view.plugin.settings.media.ytDlp="/new/tools/yt-dlp";
    assert.equal((await call()).method,"compositor");assert.equal(state.prompts.length,4);
    const retry=acceleration({log,lateTrack:true});
    const text=await retry.call({action:"video_transcript"});
    assert.equal(text.source,"textTracks");assert.equal(text.cues[0].text,"课堂字幕");
    assert.equal(retry.state.subtitles,2);assert.equal(retry.state.calls,1);
  }
});

test("all optional accelerator misses are silent in auto and explicit in local, with no second card in the turn",async()=>{
  for (const options of [...["login_required","restricted","network_timeout","media_error","tools_unavailable",
    "local_limit","local_unsupported","no_captions"].map(code=>({code})),{failed:true},{discoveryError:true}]) {
    const {use,state}=acceleration(options);
    assert.equal(await use(),null);assert.equal(await use({action:"video_audio_segment"}),null);
    assert.equal(state.prompts.length,options.discoveryError ? 0:1);
    assert.equal((await use({engine:"local"})).code,options.code || "media_error");
    assert.equal(state.prompts.length,options.discoveryError ? 0:2);
  }
  const plain=acceleration({});
  assert.equal(await plain.use({engine:"player"}),null);
  assert.equal(await plain.use({interval:3}),null);
  assert.equal(plain.state.discoveries,0);
  delete plain.ctx.view.plugin;
  assert.equal((await plain.use({engine:"local"})).code,"tools_unavailable");
});

test("player access barriers, DRM, challenge, turn stop and refusal never become anonymous fallback",async()=>{
  for (const code of ["denied","protected","protected_media","captcha","stopped","stale_element","changed_tab","disconnected"]) {
    const {call,state}=acceleration({code});
    assert.equal((await call()).code,code);assert.equal(state.frames,0);
  }
  for (const [executed,expected] of [
    [(_,signal)=>signal.abort(),"stopped"],
    [s=>{s.changed=true;},"changed_tab"],
    [s=>{s.swapped=true;},"stale_element"],
    [s=>{s.block="captcha";},"captcha"],
    [s=>{s.block="login_required";},"login_required"],
    [s=>{s.block="restricted";},"restricted"],
    [s=>{s.block="protected_media";},"protected_media"]
  ]) {
    const {call,state}=acceleration({code:"login_required",executed});
    assert.equal((await call()).code,expected);assert.equal(state.frames,0);
  }
  for (const options of [{approved:false},{confirmError:true}]) {
    const {call,state}=acceleration(options);
    assert.equal((await call()).code,"denied");assert.equal(state.prompts.length,1);
    assert.equal((await call({engine:"player"})).code,"denied");
    assert.equal((await call({action:"video_frame",engine:undefined})).code,"denied");
    assert.equal(state.frames,0);assert.equal(state.calls,0);
  }
});

test("direct-file 401, 403 and 429 are local misses, while explicit challenges stop even on a 403",async()=>{
  for (const [direct,expected] of [[401,"login_required"],[403,"restricted"],[429,"media_error"]]) {
    const {use,state}=acceleration({direct});
    assert.equal(await use(),null);assert.equal((await use({engine:"local"})).code,expected);
    assert.equal(state.direct.credentials,"omit");assert.equal(state.direct.redirect,"error");
    const blocked=acceleration({direct,challenge:true});
    assert.equal((await blocked.call()).code,"captcha");assert.equal(blocked.state.frames,0);
  }
});

test("auto pagination retains the user's engine without treating an extractor index as a player track",async()=>{
  const success={track:3,cues:[{start:0,end:1,text:"已授权"}],next:160};
  for (const engine of ["auto","local"]) {
    const {call}=acceleration({success});
    const out=await call({action:"video_subtitles",engine});
    assert.equal(out.method,"yt-dlp");
    assert.equal(out.next.engine,engine);assert.equal(out.next.offset,160);
    assert.equal(out.next.track,engine==="local" ? 3:undefined);
  }
});
