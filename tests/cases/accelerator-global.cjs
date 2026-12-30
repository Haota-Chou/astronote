"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { Duplex } = require("node:stream");
const access = require("../../src/infrastructure/media-local-access.js");
const { metadataArgs,parseReport,availableFormat } = require("../../src/infrastructure/media-local-metadata.js");
const { byteLimit } = require("../../src/infrastructure/media-local-decode.js");
const network = require("../../src/infrastructure/net-public.js");

function load(name,deps,context={}) {
  const file=path.join(__dirname,"../../src/infrastructure/"+name+".js");
  const source=fs.readFileSync(file,"utf8"),base=createRequire(file),module={exports:{}};
  vm.runInNewContext(source,{module,require:id=>deps[id] || base(id),
    AbortController,Buffer,URL,setTimeout,clearTimeout,...context},{filename:file});
  return module.exports;
}

// No child process, real home directory or developer PATH is used here.
async function discover(platform,files,config={},env={},signal) {
  const win=platform==="win32",p=win ? path.win32:path.posix;
  const home=win ? "C:\\User":"/fixture/account";
  const promises={
    async realpath(file) {if (!files.includes(file)) throw Error("missing");return file;},
    async stat() {return {isFile:()=>true,size:4096,mode:0o755};},
    async readdir(dir) {
      const prefix=dir+p.sep;
      return [...new Set(files.filter(f=>f.startsWith(prefix)).map(f=>f.slice(prefix.length).split(p.sep)[0]))];
    }
  };
  const lib=load("media-local-process",{path:p,fs:{promises},os:{homedir:()=>home},
    child_process:{spawn:()=>assert.fail("discovery started a process")}},
    {process:{platform,env:{USERPROFILE:home,LOCALAPPDATA:home+"\\Local",APPDATA:home+"\\Roaming",...env}}});
  return lib.discoverMediaTools(config,signal);
}

test("GUI applications without a shell PATH discover Homebrew, Linux user bins, WinGet, Scoop and Chocolatey",async()=>{
  for (const [platform,roots] of [
    ["darwin",["/opt/homebrew/bin","/usr/local/bin","/opt/local/bin","/fixture/account/.local/bin"]],
    ["linux",["/usr/local/bin","/usr/bin","/snap/bin","/fixture/account/.local/bin",path.posix.resolve("/home","linuxbrew",".linuxbrew","bin")]],
    ["win32",["C:\\User\\Local\\Microsoft\\WinGet\\Links","C:\\User\\scoop\\shims","C:\\ProgramData\\chocolatey\\bin"]]
  ]) for (const root of roots) {
    const file=root+(platform==="win32" ? "\\yt-dlp.exe":"/yt-dlp");
    assert.equal((await discover(platform,[file])).ytDlp.path,file);
  }
  const files=["/usr/bin/ffmpeg","/opt/custom/ffmpeg"];
  for (const os of ["linux","darwin"]) {
    const alt="/fixture/portable-brew/bin/ffmpeg";
    assert.equal((await discover(os,[alt],{},{HOMEBREW_PREFIX:path.posix.dirname(path.posix.dirname(alt))})).ffmpeg.path,alt);
    assert.equal((await discover(os,[alt],{},{HOMEBREW_PREFIX:"../other"})).ffmpeg.available,false);
  }
  assert.equal((await discover("linux",files,{}, {PATH:"/opt/custom"})).ffmpeg.path,files[1]);
  assert.equal((await discover("linux",files,{ffmpeg:"/missing/ffmpeg"})).ffmpeg.available,false);
  assert.equal((await discover("linux",files,{}, {},AbortSignal.abort())).ffmpeg.reason,"stopped");
});

test("only the system Snap launcher can dispatch canonical tool aliases and replacement breaks approval",async()=>{
  const alias="/snap/bin/ffmpeg",binary="/usr/bin/snap";
  let generation=1;
  const calls=[];
  const promises={
    async realpath(file) {if (file==="/tmp") return file;if (file===alias || file==="/other/ffmpeg") return binary;throw Error("missing");},
    async stat() {return {isFile:()=>true,size:4096,mode:0o755};},
    async lstat() {return {isSymbolicLink:()=>true,ino:generation};},
    async mkdtemp(prefix) {return prefix+"test";},
    async rm() {}
  };
  function spawn(bin,args,options) {
    calls.push({bin,args,options});
    const {PassThrough}=require("node:stream");
    const child=Object.assign(new PassThrough(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    queueMicrotask(()=>{child.stdout.write("ffmpeg version 9.1\n");child.emit("close",0);});
    return child;
  }
  const lib=load("media-local-process",{path:path.posix,fs:{promises},os:{tmpdir:()=>"/tmp"},
    child_process:{spawn}},{process:{platform:"linux",env:{}}});
  assert.equal((await lib.discoverMediaTools({ffmpeg:"/other/ffmpeg"})).ffmpeg.available,false);
  const found=await lib.discoverMediaTools();
  assert.equal(found.ffmpeg.path,alias);
  const tools=await lib.probeMediaTools(found);
  assert.equal(tools.ffmpeg.version,"9.1");
  assert.equal(calls[0].bin,binary);
  assert.equal(calls[0].options.argv0,alias);
  assert.equal(calls[0].options.shell,false);
  generation++;
  assert.equal((await lib.run(tools.ffmpeg,"ffmpeg",["-version"],{})).code,"restricted");
  assert.equal(calls.length,1);
});

test("Python Scripts and imageio_ffmpeg are bounded to known installation roots and executable names",async()=>{
  const normal="C:\\User\\Local\\Programs\\Python\\Python311",portable="D:\\Python313";
  const user="C:\\User\\Roaming\\Python\\Python312";
  for (const root of [normal,user,portable]) {
    const yt=root+"\\Scripts\\yt-dlp.exe";
    const ff=root+(root===user ? "":"\\Lib")+"\\site-packages\\imageio_ffmpeg\\binaries\\ffmpeg-win-x86_64-v7.1.exe";
    const found=await discover("win32",[yt,ff],{},{PATH:root===portable ? portable:""});
    assert.equal(found.ytDlp.path,yt);
    assert.equal(found.ffmpeg.path,ff);
    assert.equal(found.ffprobe.available,false);
  }
  const rejected=await discover("win32",[
    normal+"\\Scripts\\yt-dlp.cmd",normal+"\\Lib\\site-packages\\imageio_ffmpeg\\binaries\\ffmpeg-other.exe",
    "C:\\User\\Local\\Programs\\Python\\Other\\Scripts\\yt-dlp.exe","\\\\network\\ffmpeg.exe"
  ],{},{PATH:".;\\\\network;relative"});
  assert.equal(rejected.ytDlp.available,false);
  assert.equal(rejected.ffmpeg.available,false);
});

const page=new URL("https://www.example.org/course?id=12");
const cdn="https://vod.vimeocdn.com/";
const format=(height,extra={})=>({protocol:"https",ext:"mp4",height,acodec:"none",vcodec:"avc1",url:cdn+height,...extra});

test("public lesson selectors survive normalization without marketing, secrets or a site-specific extractor lock",()=>{
  assert.equal(access.localMediaCandidate(page.href+"&list=PL123&index=2&t=1m4s&utm_medium=mail&vd_source=tracking#t=4"),
    page.href+"&list=PL123&index=2&t=1m4s");
  for (const site of ["vimeo.com","www.coursera.org","courses.edx.org","www.ted.com","www.dailymotion.com","www.icourse163.org"]) {
    const url="https://"+site+"/course?moduleId=123";
    assert.equal(access.localMediaCandidate(url),url);
    const args=metadataArgs(new URL(url),"test");
    assert.equal(args.at(-1),url);
    assert.equal(args[args.indexOf("--compat-options")+1],"no-certifi");
    assert.doesNotMatch(args.join(" "),/--force-ipv4|--use-extractors|--no-check-certificates|--exec|--load-info-json/);
    for (const key of ["User-Agent","Accept-Language"])
      assert.ok(args.includes(key+":"+access.mediaHeaders(new URL(url))[key]));
  }
  const lesson=page.origin+"/learn/understanding-time-series-with-daily-and-monthly-measurements";
  assert.equal(access.localMediaCandidate(lesson),lesson);
  assert.equal(access.localMediaCandidate(page.origin+"/private/files"),null);
  for (const suffix of ["&access_token=hello","&sid=123","&%61uth=123","&next=https%3A%2F%2Fprivate.local",
    "&code=private","&v=abc&v=def","#access_token=hello","&session_key=test"])
    assert.equal(access.localMediaCandidate(page.href+suffix),null,suffix);
  for (const host of ["198.18.0.1","[::1]","[fe80::1]","[fc00::1]","169.254.169.254","a.127.0.0.1.nip.io","site.internal"])
    assert.equal(access.resourceURL(page,"https://"+host+"/file"),null,host);
  assert.ok(access.resourceURL(page,"https://[2606:4700:4700::1111]/file"));
  assert.ok(access.resourceURL(page,cdn+"lesson?Expires=12&Signature=opaque"));
  assert.ok(access.resourceURL(page,"https://r1.googlevideo.com/content?key=yt8&sig=opaque"));
  for (const candidate of [cdn+"file?key=yt8",cdn+"file?token=abc","https://googlevideo.com.evil.org/file?key=yt8",
    "https://r1.googlevideo.com/file?key=secret","https://r1.googlevideo.com/file?key=yt8&session=private"])
    assert.equal(access.resourceURL(page,candidate),null);
});

test("request projections retain public media headers while discarding private headers, control characters and referer paths",()=>{
  const safe=access.mediaHeaders(page,{"http_headers.Accept":"video/*,*/*;q=0.7","http_headers.Referer":"https://player.vimeo.com/lesson/42?start=5",
    "User-Agent":"MediaTester/1.0","Accept-Language":"zh-CN,zh;q=0.8",Cookie:"sensitive",Authorization:"sensitive",
    "Proxy-Authorization":"sensitive","X-Secret":"sensitive"});
  assert.deepEqual(safe,{"User-Agent":"MediaTester/1.0","Accept-Language":"zh-CN,zh;q=0.8",
    Referer:"https://player.vimeo.com/",Accept:"video/*,*/*;q=0.7"});
  const defaults=access.mediaHeaders(page);
  assert.equal(defaults.Referer,page.origin+"/");
  assert.match(defaults["User-Agent"],/^Mozilla\//);
  assert.deepEqual(access.mediaHeaders(page,{Referer:"https://private.lan/",
    "User-Agent":"Mozilla/5.0\r\nCookie: leak",Accept:"video/*;token=hidden","Accept-Language":"Bearer secret"}),defaults);
  assert.deepEqual(access.mediaHeaders(page,{Referer:"https://example.org/?token=personal",Accept:"*/*\0"}),defaults);
});

test("caption and media reads follow vetted public redirects and return access codes without dispatching login or private requests",async()=>{
  const seen=[];
  let fresh=true;
  const sandbox=load("net-public",{"./net-transfer.js":{async transfer(url,opts) {
    seen.push({host:url.hostname,headers:opts.headers});
    if (url.pathname==="/captions") return {status:302,location:"https://video.example.net/cues.ttml?Signature=abc"};
    if (url.pathname==="/stale") {fresh=false;return {status:302,location:"https://video.example.net/late"};}
    if (url.pathname==="/denied") return {status:307,location:"https://accounts.example.net/login"};
    const code=opts.accept(Number(url.pathname.slice(1)) || 200,"application/ttml+xml");
    if (code) throw Object.assign(Error("fixture"),{code});
    return {status:200,bytes:Buffer.from("xml")};
  }}});
  const {readResource}=load("media-local-access",{"./net-public.js":sandbox});
  const read=(path,caption=true)=>readResource(page,cdn+path,null,300,{caption,
    source:{"http_headers.Accept":"application/ttml+xml",Cookie:"secret",Authorization:"secret"}});
  const data=await read("captions");
  assert.equal(data.bytes.toString(),"xml");
  assert.deepEqual(seen.map(record=>record.host),["vod.vimeocdn.com","video.example.net"]);
  for (const {headers} of seen) {
    assert.deepEqual(Object.keys(headers).sort(),["Accept","Accept-Language","Referer","User-Agent"]);
    assert.equal(headers.Referer,page.origin+"/");
    assert.equal(headers.Accept,"application/ttml+xml");
  }
  assert.equal((await read("denied")).code,"restricted");
  assert.equal(seen.length,3);
  for (const [status,code] of [[401,"login_required"],[403,"restricted"],[429,"media_error"],[500,"media_error"]])
    assert.equal((await read(status)).code,code);
  assert.equal((await read("captions",false)).code,"media_error");
  assert.equal((await readResource(page,cdn+"stale",null,300,{current:()=>fresh})).code,"stopped");
  assert.equal(seen.at(-1).host,"vod.vimeocdn.com");
  assert.equal(parseReport({log:"HTTP Error 429: Too Many Requests"}).code,"media_error");
  assert.equal(parseReport({log:"HTTP Error 429: CAPTCHA challenge"}).code,"captcha");
});

test("anonymous extractor estimates prefer HD and step down based on bytes or duration and bitrate",()=>{
  const fits=format(720,{filesize:10000000});
  const tooLarge=format(1080,{filesize_approx:byteLimit+1});
  assert.equal(availableFormat(page,[fits,format(1080,{filesize:byteLimit})],true).url,cdn+"1080");
  assert.equal(availableFormat(page,[tooLarge,fits,format(360)],true).url,fits.url);
  const long=[format(1080,{tbr:1200}),format(720,{tbr:600}),format(480,{tbr:280}),format(360,{tbr:200})];
  assert.equal(availableFormat(page,long,true,5400).url,cdn+"480");
  assert.equal(availableFormat(page,long,true,7200).url,cdn+"360");
  assert.equal(availableFormat(page,long,true,10000).code,"local_limit");
  assert.equal(availableFormat(page,[format(720,{filesize:byteLimit+1,filesize_approx:5})],true).code,"local_limit");
});

async function exercise(result) {
  const reads=[],decoded=[],controller=new AbortController();
  const list=[1080,720,480,360].map(height=>format(height,{"http_headers.Accept":"video/*"}));
  const out=Buffer.from([{duration:7200},[],list,[],[]].map(item=>JSON.stringify(item)).join("\n"));
  const lib=load("media-tools",{
    "./media-local-process.js":{verified:()=>true,run:async()=>({out})},
    "./media-local-access.js":{...access,withRelay:(page,signal,fn)=>fn("fixture"),
      async readResource(page,url,signal,limit,{source,timeout,current}) {
        assert.ok(current());
        reads.push({url,limit,headers:source,timeout});
        return result(reads.length,controller);
      }},
    "./media-local-decode.js":{bounds:()=>true,byteLimit,decodeLocalMedia:async({bytes})=>{decoded.push(bytes);return {frames:[]};}}
  });
  const response=await lib.localMedia({action:"video_frames",url:page.href,signal:controller.signal,tools:{}});
  return {response,reads,decoded};
}

test("actual oversize retries lower tiers within a single deadline and never decodes oversized bytes",async()=>{
  const bytes=Buffer.from("small media");
  const {reads,decoded,response}=await exercise(i=>i===1 ? {bytes:{length:byteLimit+1}} : i<4 ? {code:"local_limit"} : {bytes});
  assert.ok(response.frames);
  assert.deepEqual(reads.map(r=>r.url),[1080,720,480,360].map(height=>cdn+height));
  for (const [i,r] of reads.entries()) {
    assert.equal(r.limit,byteLimit);
    assert.equal(r.headers.Accept,"video/*");
    assert.ok(r.timeout>0 && r.timeout<=(i ? reads[i-1].timeout:120000));
  }
  assert.deepEqual(decoded,[bytes]);
  const exhausted=await exercise(()=>({code:"local_limit"}));
  assert.equal(exhausted.response.code,"local_limit");
  assert.equal(exhausted.decoded.length,0);
  for (const code of ["restricted","login_required","captcha","network_timeout","stopped"]) {
    const stop=await exercise((i,controller)=>{
      if (code==="stopped") {controller.abort();return {code:"local_limit"};}
      return {code};
    });
    assert.equal(stop.reads.length,1);
    assert.equal(stop.response.code,code);
    assert.equal(stop.decoded.length,0);
  }
});

function tunnel(proxy,target,extra={}) {
  const u=new URL(proxy);
  return new Promise(resolve=>{
    const req=http.request({method:"CONNECT",hostname:u.hostname,port:u.port,path:target,agent:false,
      headers:{"Proxy-Authorization":"Basic "+Buffer.from(u.username+":"+u.password).toString("base64"),...extra}});
    req.setTimeout(2500,()=>req.destroy());
    req.on("error",error=>resolve({error:error.code}));
    req.on("connect",(res,socket)=>{socket.on("error",()=>{});resolve({status:res.statusCode,socket});});
    req.end();
  });
}

test("per-run loopback relay authenticates a real CONNECT, routes a public third-party hostname and closes on abort",async()=>{
  const hosts=[],control=new AbortController(),statuses=[];
  let relay,remote;
  const {withRelay}=load("media-local-access",{"./net-public.js":{...network,async connectPublic(host) {
    hosts.push(host);
    remote=new Duplex({read(){},write(chunk,encoding,callback){this.push(chunk);callback();}});
    remote.setTimeout=()=>{};
    return remote;
  }}});
  const result=await withRelay(page,control.signal,async proxy=>{
    relay=proxy;
    const target="vod.vimeocdn.com:443";
    for (const extra of [{"Proxy-Authorization":""},{Origin:"https://other.example.org"},{}]) {
      const {status,socket}=await tunnel(proxy,target,extra);
      statuses.push(status);
      if (status===200) {
        const echo=await new Promise(resolve=>{
          socket.setTimeout(2500,()=>socket.destroy());
          socket.once("data",data=>resolve(String(data)));socket.once("close",()=>resolve(""));
          socket.write("synthetic TLS payload");
        });
        statuses.push(echo);
        control.abort();
      }
      socket?.destroy();
    }
    return {};
  });
  assert.equal(result.code,"stopped");
  assert.deepEqual(statuses,[407,407,200,"synthetic TLS payload"]);
  assert.deepEqual(hosts,["vod.vimeocdn.com"]);
  assert.ok(remote.destroyed);
  assert.ok((await tunnel(relay,"vod.vimeocdn.com:443")).error);
  for (const target of ["127.0.0.1:443","198.18.0.1:443","localhost:443","cdn.example.org:80"]) {
    const denied=await withRelay(page,null,proxy=>tunnel(proxy,target));
    assert.equal(denied.code,"restricted");
  }
  assert.equal(hosts.length,1);
});
