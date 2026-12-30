"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { publicAddress } = require("../../src/infrastructure/documents/remote.js");
const { localMediaCandidate,localMedia,decodeLocalMedia } = require("../../src/infrastructure/media-tools.js");
const { resourceURL } = require("../../src/infrastructure/media-local-access.js");
const { metadataArgs,parseReport,chapterPage,availableFormat,captions } = require("../../src/infrastructure/media-local-metadata.js");
const { demuxer,bounds } = require("../../src/infrastructure/media-local-decode.js");

function moduleWith(name,deps,context={}) {
  const file=path.join(__dirname,"../../src/infrastructure/"+name+".js");
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,"utf8"),{
    module,require:id=>deps[id],Buffer,URL,setTimeout,clearTimeout,...context
  });
  return module.exports;
}

// Exercise the Windows path, environment and child lifecycle in memory on any
// host. These tests must never run executables found on the developer's PATH.
function harness() {
  const calls=[],removed=[],files=new Map();
  let count=0;
  const env={PATH:";.;\\\\server\\shared;D:\\tools;C:\\bin",SystemRoot:"C:\\Windows",
    HOME:"D:\\profile",API_KEY:"fake",HTTP_PROXY:"fake",NODE_OPTIONS:"fake",PYTHONPATH:"fake",FFREPORT:"fake"};
  const state={calls,removed,files};
  const promises={
    async realpath(file) { return file; },
    async stat(file) {
      if (!files.has(file)) throw Error("Missing");
      return {isFile:()=>true,size:4096,dev:2,ino:files.get(file),ctimeMs:101,mtimeMs:46};
    },
    async mkdtemp(prefix) { return prefix+(++count); },
    async rm(dir,options) { removed.push([dir,options]); }
  };
  function spawn(bin,args,options) {
    const child=new EventEmitter();
    const record={bin,args,options};
    calls.push(record);
    Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(signal) { record.killed=signal;queueMicrotask(()=>child.emit("close",null)); }});
    queueMicrotask(()=>{
      if (state.mode==="hold") return;
      if (state.mode==="large") return child.stdout.write(Buffer.alloc(65537));
      if (state.mode==="fail") return child.emit("error",Error("local path should not escape"));
      const version=bin.endsWith("yt-dlp.exe") ? "2026.12.12" :
        path.win32.basename(bin,".exe")+" version 8.1-build";
      child.stdout.write(Buffer.from(version+"\n"));
      child.emit("close",0);
    });
    return child;
  }
  const lib=moduleWith("media-local-process",{fs:{promises},path:path.win32,os:{tmpdir:()=>"C:\\Temp"},
    child_process:{spawn}},{process:{platform:"win32",env}});
  return {...lib,state};
}

test("media discovery never starts processes and ignores relative paths, command wrappers, UNC and ADS",async()=>{
  const {state,discoverMediaTools}=harness();
  state.files.set("D:\\tools\\yt-dlp.exe",101);
  state.files.set("C:\\bin\\ffmpeg.exe",102);
  const tools=await discoverMediaTools();
  assert.equal(tools.ytDlp.path,"D:\\tools\\yt-dlp.exe");
  assert.equal(tools.ffmpeg.path,"C:\\bin\\ffmpeg.exe");
  assert.equal(tools.ffprobe.available,false);
  for (const bad of ["ffmpeg.exe","D:\\x\\ffmpeg.cmd","C:\\ffmpeg.exe:bad.exe","C:\\bin\\other.exe",
    "\\\\server\\share\\ffmpeg.exe","C:\\ffmpeg.exe /version","C:\\x\\ffmpeg.exe\n-f x"]) {
    state.files.set(bad,100);
    assert.equal((await discoverMediaTools({ffmpeg:bad})).ffmpeg.available,false,bad);
  }
  assert.equal(state.calls.length,0);
});

test("version checks bind one approved binary, strip ambient state and reject path replacement",async()=>{
  const {state,discoverMediaTools,probeMediaTools,run}=harness();
  state.files.set("D:\\tools\\yt-dlp.exe",7);
  const found=await discoverMediaTools();
  assert.equal((await run(found.ytDlp,"ytDlp",[],{})).code,"tools_unavailable");
  const tools=await probeMediaTools(found);
  assert.equal(tools.ytDlp.version,"2026.12.12");
  assert.equal(state.calls.length,1);
  const {bin,args,options}=state.calls[0];
  assert.equal(bin,found.ytDlp.path);
  assert.equal(options.shell,false);
  assert.equal(options.windowsHide,true);
  assert.equal(options.cwd,options.env.HOME);
  assert.equal(options.env.PATH,"C:\\Windows\\System32");
  assert.doesNotMatch(JSON.stringify(options.env),/fake|profile/);
  for (const flag of ["--ignore-config","--no-plugin-dirs","--no-js-runtimes","--no-remote-components","--version"])
    assert.ok(args.includes(flag));
  assert.equal(state.removed[0][0],options.cwd);
  assert.ok(state.removed[0][1].recursive);
  assert.equal((await run({...tools.ytDlp},"ytDlp",[],{})).code,"tools_unavailable");
  state.files.set("D:\\tools\\yt-dlp.exe",99);
  assert.equal((await run(tools.ytDlp,"ytDlp",[],{})).code,"restricted");
  assert.equal((await probeMediaTools(found)).ytDlp.reason,"restricted");
  assert.equal(state.calls.length,1);
});

test("stopping a media worker kills it, discloses no diagnostics and cleans only its own temporary directory",async()=>{
  const {state,probeMediaTools,run}=harness();
  state.files.set("D:\\tools\\ffmpeg.exe",4);
  const tools=await probeMediaTools({});
  const exec=opt=>run(tools.ffmpeg,"ffmpeg",["-version"],opt);
  state.mode="hold";
  const controller=new AbortController();
  const pending=exec({signal:controller.signal});
  await new Promise(done=>setImmediate(done));controller.abort();
  assert.equal((await pending).code,"stopped");
  assert.equal(state.calls.at(-1).killed,"SIGKILL");
  assert.equal((await exec({timeout:10})).code,"network_timeout");
  state.mode="large";
  assert.equal((await exec({})).code,"local_limit");
  state.mode="fail";
  const failure=await exec({});
  assert.equal(failure.code,"tools_unavailable");
  assert.doesNotMatch(JSON.stringify(failure),/should not escape/);
  assert.equal(state.removed.length,state.calls.length);
  for (const [folder] of state.removed) assert.match(folder,/^C:\\Temp\\astronote-media-\d+$/);
});

test("public media candidates preserve a lesson identity without carrying unrelated page parameters",async()=>{
  assert.equal(localMediaCandidate("https://www.bilibili.com/video/BV1ab3CL5L3u/?p=2&spm_id_from=7"),
    "https://www.bilibili.com/video/BV1ab3CL5L3u?p=2");
  assert.equal(localMediaCandidate("https://youtu.be/A23_b56789c?t=42"),
    "https://www.youtube.com/watch?v=A23_b56789c");
  assert.equal(localMediaCandidate("https://media.example.org/lesson?id=17"),"https://media.example.org/lesson?id=17");
  for (const raw of ["https://media.example.org:8192/","http://media.example.org/","file:///bin/",
    "https://user@media.example.org/","https://media.example.org/lesson?token=abc","https://media.example.org/login",
    "https://www.youtube.com/watch?key=bad&v=A23_b56789c","https://media.example.org/?next=https://other.example.com/",
    "https://127.0.0.1/lesson","https://localhost/lesson","https://10.1.1.1/lesson","https://host.local/lesson"]) {
    assert.equal(localMediaCandidate(raw),null,raw);
    assert.equal((await localMedia({url:raw,action:"video_playlist"})).code,"restricted");
  }
  assert.equal((await localMedia({url:"https://media.example.org/",action:"video_frames"})).code,"tools_unavailable");
});

test("extractor projections request only safe public fields and reject credentials on any CDN",()=>{
  const page=new URL("https://www.youtube.com/watch?v=A23_b56789c");
  const args=metadataArgs(page,"relay","en");
  assert.ok(args.includes("--simulate") && args.includes("--skip-download") && args.includes("--no-geo-bypass"));
  assert.deepEqual(args.slice(-2),["--",page.href]);
  assert.doesNotMatch(args.join(" "),/cookie|authorization|http_headers(?!\.(?:Accept|Referer)[,}])|--exec|dump-json|dump-single-json|--load-info|netrc/i);
  assert.deepEqual(args.filter(arg=>arg.includes("http_headers")).map(arg=>arg.match(/http_headers\.\w+/g)),
    [["http_headers.Accept","http_headers.Referer"],["http_headers.Accept","http_headers.Referer"]]);
  for (const host of ["s1.googlevideo.com","d3.cloudfront.net","vod.vimeocdn.com"])
    assert.ok(resourceURL(page,"https://"+host+"/stream/17"));
  for (const raw of ["https://evilgooglevideo.com/a?auth=bad","https://s.googlevideo.com.evil.org/auth","https://user@www.youtube.com/a",
    "https://www.youtube.com:8080/api","https://www.youtube.com/logout","https://www.youtube.com/a?token=abc",
    "file:///C:/file","https://127.0.0.1/","http://www.youtube.com/data"]) assert.equal(resourceURL(page,raw),null,raw);
});

test("media reads recheck redirected origins and hand only anonymous headers to the public network layer",async()=>{
  const seen=[];
  const deps={crypto:{},
    "../core/web-address.js":require("../../src/core/web-address.js"),
    "../core/private-text.js":require("../../src/core/private-text.js"),
    "./net-public.js":{publicHost:require("../../src/infrastructure/net-public.js").publicHost,
      async readPublic(u,options) {
        assert.equal(options.redirects,5);
        assert.equal(options.limit,12000);
        assert.deepEqual(Object.keys(options.headers).sort(),["Accept","Accept-Language","Referer","User-Agent"]);
        assert.doesNotMatch(JSON.stringify(options.headers),/secret|cookie|authorization/i);
        assert.equal(options.headers.Referer,"https://course.example.org/");
        for (const blocked of ["https://127.0.0.1/a","https://intranet.local/a","https://cdn.example.org/a?token=secret"])
          assert.equal(options.validate(new URL(blocked)),false);
        for (const hop of [u,new URL("https://cdn.example.org/video")]) {
          assert.ok(options.validate(hop));
          seen.push(hop.hostname);
          const address=hop.hostname==="cdn.example.org" ? "10.15.0.1":"8.8.8.8";
          if (!publicAddress(address)) return {code:"restricted"};
        }
        assert.fail("A private redirect address must stop the read");
      }}};
  const {readResource}=moduleWith("media-local-access",deps);
  const page=new URL("https://course.example.org/watch");
  const headers={Cookie:"secret",Authorization:"secret","Proxy-Authorization":"secret",Referer:"http://127.0.0.1/a"};
  assert.equal((await readResource(page,"https://course.example.org/video",undefined,12000,{source:headers})).code,"restricted");
  assert.deepEqual(seen,["course.example.org","cdn.example.org"]);
});

test("metadata cannot override DRM, sign-in, CAPTCHA, unavailable access or a caller stop",()=>{
  const out=Buffer.from('{"availability":"public"}\nnull\nnull\nnull\nnull\n');
  for (const [log,code] of [["CAPTCHA","captcha"],["Sign in to continue","login_required"],["Content has DRM","protected_media"],
    ["Forbidden","restricted"]]) assert.equal(parseReport({log,out}).code,code);
  for (const [flag,code] of [[{has_drm:true},"protected_media"],[{availability:"private"},"restricted"],[{live_status:"is_live"},"local_unsupported"]])
    assert.equal(parseReport({out:Buffer.from(JSON.stringify(flag)+"\nnull\nnull\nnull\nnull")}).code,code);
  assert.equal(parseReport({code:"stopped",out}).code,"stopped");
  assert.equal(parseReport({out:Buffer.from("bad output")}).code,"local_unsupported");
});

test("projected official and automatic captions are timed, paged, redacted and have bounded chapter metadata",async()=>{
  const page=new URL("https://course.example.org/lesson");
  const official={ext:"json",data:JSON.stringify({body:Array.from({length:170},(_,i)=>({from:i,to:i+1,content:"Cue "+i}))})};
  const automatic={ext:"srt",data:"1\n00:00:12,200 --> 00:00:14,003\n第二章\n"};
  const chapters=[{title:"<A> Start",start_time:0,end_time:20},{title:"password: placeholder",start_time:20,end_time:30}];
  const out=Buffer.from([{},chapters,[],[official,automatic],[official]].map(row=>JSON.stringify(row)).join("\n"));
  const info=parseReport({out});
  const first=await captions(page,info,{}),next=await captions(page,info,{offset:first.next});
  assert.equal(first.kind,"official");assert.equal(first.cues.length,160);
  assert.equal(next.cues.length,10);assert.equal(next.cues[0].start,160);
  const alt=await captions(page,info,{track:2});
  assert.equal(alt.kind,"automatic");assert.equal(alt.cues[0].start,12.2);assert.equal(alt.cues[0].end,14.003);
  assert.equal(chapterPage(info).chapters.length,1);
  info.tracks[1].data=automatic.data.replace("第二章","password: placeholder");
  const blocked=await captions(page,info,{track:2});
  assert.equal(blocked.code,"protected");assert.doesNotMatch(JSON.stringify(blocked),/placeholder/);
});

test("format selection restricts sources, times, demuxers and decoded media inputs",async()=>{
  const page=new URL("https://www.youtube.com/watch?v=A23_b56789c");
  const good={url:"https://s.googlevideo.com/video",protocol:"https",height:720,ext:"webm",acodec:"none"};
  const audio={url:"https://s.googlevideo.com/audio",protocol:"https",vcodec:"none",ext:"m4a"};
  assert.equal(availableFormat(page,[good,audio],true).url,good.url);
  assert.equal(availableFormat(page,[good,audio],false).url,audio.url);
  assert.equal(availableFormat(page,[{...good,has_drm:true}],true).code,"protected_media");
  assert.equal(availableFormat(page,[{...good,filesize:3*1024*1024*1024}],true).code,"local_limit");
  assert.equal(availableFormat(page,[{...good,url:"https://intranet.local/"}],true).code,"local_unsupported");
  assert.ok(bounds(250,340));
  for (const value of [Infinity,NaN,-1,"1;foo"]) assert.equal(bounds(value,10),false);
  assert.equal(demuxer(Buffer.from("#EXTM3U\nfile:///local/secret")),null);
  assert.equal(demuxer(Buffer.from("ffconcat version 1.0\nfile '/root/file'")),null);
  assert.equal(demuxer(Buffer.from("1a45dfa3808080808080808080808080","hex")),"matroska");
  const signal=AbortSignal.abort();
  assert.equal((await decodeLocalMedia({signal,action:"video_frames"})).code,"stopped");
  assert.equal((await decodeLocalMedia({action:"video_frames",tools:{ffmpeg:{available:true,path:"forged"}}})).code,"tools_unavailable");
});
