"use strict";

const {test}=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter,once}=require("node:events");
const {compileFunction}=require("node:vm");
const {readFileSync}=require("node:fs");
const path=require("node:path");
const http=require("node:http"),net=require("node:net");
const {publicHost,publicAddress,pinned}=require("../../src/infrastructure/net-address.js");
const {systemProxy}=require("../../src/infrastructure/net-proxy.js");
const {mediaEndpoint}=require("../../src/infrastructure/media-request.js");

// No global DNS or process mutation. Only explicitly supplied transports can
// run. Use the production modules, substituting the host exactly at require().
function load({remote,env={},mocks={}}={}) {
  const modules={};
  const builtin={crypto:require("node:crypto"),electron:{remote},http,...mocks};
  const runtime={env,versions:remote ? {electron:"43.0.0"} : {}};
  function get(name) {
    if (Object.hasOwn(builtin,name)) return builtin[name];
    assert.match(name,/^\.\/(?:net-[a-z-]+|media-request)\.js$/);
    if (!modules[name]) {
      const filename=path.join(__dirname,"../../src/infrastructure",name);
      const module={exports:{}};
      compileFunction(readFileSync(filename,"utf8"),["require","module","process"],{filename})(get,module,runtime);
      modules[name]=module.exports;
    }
    return modules[name];
  }
  return {...get("./net-public.js"),...get("./media-request.js")};
}

test("network policy keeps private, mapped and synthetic literals out, accepts public v6, NAT64 and DNS-only TUN addresses",()=>{
  for (const name of ["localhost","foo.lan","private.local","a.internal","a.intranet","a.localhost","a.arpa",
    "a.onion","a.nip.io","a.sslip.io","abc.","0","1.2.3.999","127.1","[8.8.8.8]","192.168.1.4","0.0.0.0",
    "198.18.1.7","198.19.252.254","169.254.169.254","100.100.100.200","[fc00::1]","fd00::1","fe80::8",
    "::1","::","ff02::1","[::ffff:198.18.0.1]","::ffff:7f00:1","64:ff9b::a9fe:a9fe","2002:7f00:1::"])
    assert.equal(publicHost(name),false,name);
  for (const ip of ["8.8.8.8","::ffff:8.8.8.8","2606:4700:4700::1111","64:ff9b::808:808"])
    assert.ok(publicAddress(ip),ip);
  for (const host of ["127.0.0.1","[::1]","localhost"]) assert.ok(mediaEndpoint("http://"+host+":9090/asr"));
  for (const host of ["127.1","2130706433","0x7f000001","0177.0.0.1","%6cocalhost","[::ffff:127.0.0.1]",
    "10.0.0.2","api.local","198.18.0.1"]) assert.equal(mediaEndpoint("https://"+host+"/asr"),null);
  const tun={address:"198.19.0.1"};
  assert.deepEqual(pinned("learn.example.org",[tun]),[{...tun,family:4}]);
  const companion={address:"2001:2::ac:10"};
  assert.deepEqual(pinned("learn.example.org",[companion,tun]),[{...tun,family:4}]);
  assert.equal(pinned("learn.example.org",[companion]),null);
  assert.equal(publicHost(companion.address),false);
  assert.equal(pinned("8.8.8.8",[tun]),null);
  assert.equal(pinned("learn.example.org",[tun,{address:"127.0.0.1"}]),null);
  assert.equal(pinned("learn.example.org",[tun,{address:"::ffff:172.20.0.1"}]),null);
});

test("PAC uses just the selected HTTP, HTTPS or SOCKS5 route and never silently bypasses unsupported proxies",()=>{
  assert.deepEqual(systemProxy("PROXY 127.0.0.1:8888; DIRECT"),{type:"http",host:"127.0.0.1",port:8888});
  assert.deepEqual(systemProxy("HTTPS proxy.example.org:8443"),{type:"https",host:"proxy.example.org",port:8443});
  assert.deepEqual(systemProxy("SOCKS5 [::1]:1080"),{type:"socks5",host:"::1",port:1080});
  assert.equal(systemProxy("DIRECT; PROXY unknown"),null);
  for (const item of ["","BAD nowhere; DIRECT","HTTPS user:password@proxy.example.org:8443","PROXY :"])
    assert.throws(()=>systemProxy(item));
});

async function loopback(t,server) {
  const clients=new Set();
  server.on("connection",client=>{
    clients.add(client);
    client.on("error",()=>{});
    client.on("close",()=>clients.delete(client));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{for (const socket of clients) socket.destroy();server.close();});
  return "127.0.0.1:"+server.address().port;
}

test("Electron PAC, one checked DNS result and a real CONNECT relay pin each target, including IPv6 and TUN",async t=>{
  const seen=[],queries=[];
  const server=http.createServer();
  const proxy=await loopback(t,server);
  server.on("connect",(req,client)=>{
    seen.push([req.url,req.headers.host,req.headers.cookie,req.headers["proxy-authorization"]]);
    client.write("HTTP/1.1 200 OK\r\n\r\n");
    client.pipe(client);
  });
  let result;
  const remote={net:{request(){}},session:{fromPartition(name,options){
    assert.ok(!name.startsWith("persist:") && !options.cache);
    return {
      async resolveProxy(url){queries.push(url);return "PROXY "+proxy+"; DIRECT";},
      async resolveHost(host,opts) {
        assert.equal(host,"learn.example.org");
        assert.equal(opts.cacheUsage,"disallowed");
        return {endpoints:result.map(address=>({address}))};
      }
    };
  }}};
  const api=load({remote});
  for (const [ip,target] of [["198.18.1.45","198.18.1.45:443"],["2606:4700::1111","[2606:4700::1111]:443"]]) {
    result=[ip];
    const control=new AbortController();
    const socket=await api.connectPublic("learn.example.org",control.signal);
    assert.deepEqual(seen.at(-1),[target,target,undefined,undefined]);
    const echoed=once(socket,"data");
    socket.write("echo");
    assert.equal(String((await echoed)[0]),"echo");
    control.abort();
    assert.ok(socket.destroyed);
  }
  result=["8.8.8.8","127.0.0.1"];
  await assert.rejects(api.connectPublic("learn.example.org"),{code:"restricted"});
  assert.equal(seen.length,2);
  assert.deepEqual(queries,Array(3).fill("https://learn.example.org:443/"));
});

test("Node SOCKS5 relay sends only an anonymous pinned IPv6 address and port, never the URL or DNS name",async t=>{
  const server=net.createServer();
  const proxy=await loopback(t,server);
  let greeting,data;
  server.on("connection",socket=>socket.once("data",chunk=>{
    greeting=chunk;
    socket.write(Buffer.from([5,0]));
    socket.once("data",chunk=>{
      data=chunk;
      socket.write(Buffer.from([5,0,0,1,0,0,0,0,0,0]));
    });
  }));
  const api=load({env:{ALL_PROXY:"socks5://"+proxy},mocks:{net,
    dns:{lookup:(name,opts,cb)=>cb(null,[{address:"2606:4700::1111"}])}}});
  const socket=await api.connectPublic("video.example.org");
  socket.destroy();
  assert.deepEqual([...greeting],[5,1,0]);
  assert.equal(data.toString("hex"),"050100042606470000000000000000000000111101bb");
});

// Mock only Electron's API boundary. Every hop still allocates and releases
// a real ephemeral one-target bridge, and rechecks its proxy policy.
function browser(replies) {
  const sent=[],opened=[];
  const remote={session:{fromPartition(name,options){
    assert.equal(options.cache,false);
    assert.ok(!name.startsWith("persist:"));
    opened.push(name);
    let route;
    return {
      async setProxy(opts){route=opts.mode==="direct" ? "DIRECT" : "PROXY "+new URL(opts.proxyRules).host;},
      async closeAllConnections(){},
      async resolveProxy(){return route;}
    };
  }},net:{request(options){
    const req=new EventEmitter(),step=replies.shift();
    const call={options};
    sent.push(call);
    req.abort=()=>{call.aborted=true;};
    req.end=body=>{
      call.body=body;
      if (step.stall) return;
      queueMicrotask(()=>{
        if (step.location) return req.emit("redirect",step.status,"GET",step.location);
        const reply=Object.assign(new EventEmitter(),{statusCode:step.status || 200,
          headers:{"content-type":"video/mp4",...step.headers}});
        function deliver() {
          reply.emit("data",Buffer.from(step.data || "abcd"));
          reply.emit("end");
        }
        if (step.buffered) reply.on=function (name,fn) {
          EventEmitter.prototype.on.call(this,name,fn);
          if (name==="data") deliver();
          return this;
        };
        req.emit("response",reply);
        if (!step.buffered) deliver();
      });
    };
    return req;
  }}};
  return {...load({remote}),sent,opened};
}
const clip="https://learn.example.org/video";
const headers={"User-Agent":"Anonymous/5.2",Accept:"video/mp4","Accept-Language":"en",
  Cookie:"forbidden",Authorization:"forbidden","Proxy-Authorization":"forbidden",Referer:clip+"?never=relay"};
test("five cross-CDN redirects get independent validation, sanitized Referer and no ambient or extractor credentials",async()=>{
  const hops=[301,302,303,307,308].map((status,i)=>({status,location:"https://cdn"+i+".example.org/a"}));
  const api=browser([...hops,{buffered:true}]);
  const seen=[];
  const result=await api.readPublic(clip,{limit:4,headers,redirects:5,timeout:2000,
    validate:url=>{seen.push(url.href);return true;},accept:(status,mime)=>{
      assert.equal(status,200);assert.equal(mime,"video/mp4");return "";
    }});
  assert.equal(result.bytes?.toString(),"abcd");
  assert.deepEqual(seen,[clip,...hops.map(h=>h.location)]);
  assert.equal(api.sent.length,6);
  assert.equal(new Set(api.opened).size,1);
  for (const {options,body} of api.sent) {
    assert.equal(body,undefined);
    assert.equal(options.credentials,"omit");
    assert.equal(options.useSessionCookies,false);
    assert.equal(options.redirect,"manual");
    assert.deepEqual(options.headers,{"User-Agent":"Anonymous/5.2",Accept:"video/mp4","Accept-Language":"en",
      Referer:"https://learn.example.org/"});
  }
  const tooFar=browser([...hops,{status:302,location:"https://one-more.example.org/next"}]);
  assert.equal((await tooFar.readPublic(clip,{limit:4,redirects:5})).code,"restricted");
  assert.equal(tooFar.sent.length,6);
});

test("redirects to literal, non-TLS, local, credential or disallowed URLs stop before a second request",async()=>{
  for (const location of ["http://cdn.example.org/","https://127.0.0.1/","https://auth@cdn.example.org/",
    "https://[::ffff:127.0.0.1]","https://198.19.2.1/","https://cdn.local/","https://169.254.169.254/",
    "https://cdn.example.org:8443/","/login",clip]) {
    const api=browser([{status:302,location},{}]);
    const result=await api.readPublic(clip,{limit:5,redirects:5,validate:u=>u.pathname!=="/login"});
    assert.equal(result.code,"restricted",location);
    assert.equal(api.sent.length,1);
  }
});

test("Electron media POST sends only to the configured endpoint and terminates on redirect, size, timeout or cancellation",async()=>{
  const api=browser([{status:307,location:"https://elsewhere.example.org/"},{status:200,data:"ok"},
    {headers:{"content-length":"9000000"}},{stall:true},{stall:true}]);
  const params={url:"https://media.example.org:8443/asr",body:Buffer.from("synthetic"),
    headers:{Authorization:"Bearer synthetic"}};
  assert.deepEqual(await api.postMedia(params),{status:307,text:""});
  assert.equal(api.sent.length,1);
  assert.equal(api.sent[0].options.credentials,"omit");
  assert.deepEqual(api.sent[0].options.headers,params.headers);
  assert.equal(api.sent[0].body,params.body);
  assert.deepEqual(await api.postMedia({...params,url:"http://127.0.0.1:9000/asr"}),{status:200,text:"ok"});
  await assert.rejects(api.postMedia(params),/too large/);
  await assert.rejects(api.postMedia({...params,timeout:40}),/timed out/);
  const control=new AbortController();
  const job=api.postMedia({...params,signal:control.signal});
  await new Promise(resolve=>setImmediate(resolve));
  control.abort();
  await assert.rejects(job,/canceled/);
  assert.ok(api.sent.slice(2).every(x=>x.aborted));
});

test("Electron API absence, canceled late DNS, truncated reads and over-limit chunks never select a different transport",async()=>{
  assert.equal((await load({remote:{}}).readPublic(clip,{limit:5})).code,"media_error");
  const api=browser([{headers:{"content-length":"5"}},{data:"oversized"},{status:429},{status:403,headers:{"cf-mitigated":"challenge"}}]);
  assert.equal((await api.readPublic(clip,{limit:5})).code,"media_error");
  assert.equal((await api.readPublic(clip,{limit:5})).code,"local_limit");
  assert.equal((await api.readPublic(clip,{limit:5,accept:status=>status===429?"media_error":""})).code,"media_error");
  assert.equal((await api.readPublic(clip,{limit:5})).code,"captcha");
  let resume,called=0;
  const late=load({mocks:{dns:{lookup:(host,opts,cb)=>{resume=cb;}},net:{connect(){called++;}}}});
  const controller=new AbortController();
  const job=late.connectPublic("example.org",controller.signal);
  controller.abort();
  await assert.rejects(job,{code:"stopped"});
  resume(null,[{address:"8.8.8.8"}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(called,0);
});

test("DIRECT uses one dual-stack answer for the real dial and cannot reconnect through a later private answer",async()=>{
  let lookups=0,connections=0;
  const a={address:"2606:4700::1111",family:6},b={address:"8.8.8.8",family:4};
  const api=load({mocks:{
    dns:{lookup(host,opts,cb) {
      lookups++;
      assert.equal(opts.all,true);
      cb(null,lookups===1 ? [a,b] : [{address:"192.168.1.1"}]);
    }},
    net:{connect(opts) {
      connections++;
      assert.equal(opts.autoSelectFamily,true);
      assert.equal(opts.port,443);
      for (let i=0;i<2;i++) opts.lookup(opts.host,{all:true},(error,addresses)=>{
        assert.ifError(error);assert.deepEqual(addresses,[a,b]);
      });
      const s=new EventEmitter();
      s.destroy=()=>s.emit("close");
      queueMicrotask(()=>s.emit("connect"));
      return s;
    }}
  }});
  (await api.connectPublic("video.example.org")).destroy();
  assert.equal(lookups,1);
  await assert.rejects(api.connectPublic("video.example.org"),{code:"restricted"});
  assert.equal(lookups,2);
  assert.equal(connections,1);
});

test("an HTTPS proxy keeps strict TLS and system roots without passing anonymous media headers or retrying DIRECT",async()=>{
  let options;
  const api=load({env:{HTTPS_PROXY:"https://corporate.example.org:8443"},mocks:{
    dns:{lookup(host,opts,cb){cb(null,[{address:"8.8.8.8"}]);}},
    tls:{getCACertificates:kind=>[kind]},
    https:{request(opts){
      options=opts;
      const req=new EventEmitter();
      req.end=()=>req.emit("error",Error("synthetic disconnect"));
      return req;
    }}
  }});
  await assert.rejects(api.connectPublic("video.example.org"),{code:"media_error"});
  assert.equal(options.rejectUnauthorized,true);
  assert.equal(options.host,"corporate.example.org");
  assert.equal(options.servername,"corporate.example.org");
  assert.equal(options.port,8443);
  assert.equal(options.method,"CONNECT");
  assert.deepEqual(options.headers,{Host:"8.8.8.8:443"});
  assert.deepEqual(options.ca,["default","system"]);
});

test("CONNECT can use the other checked family on a gateway miss, never on proxy policy or login",async t=>{
  const {tunnel}=require("../../src/infrastructure/net-proxy.js");
  const server=http.createServer(), proxy=systemProxy("PROXY "+await loopback(t,server));
  const addresses=pinned("example.org",[{address:"2606:4700::1111"},{address:"2606:4700::1001"},{address:"1.1.1.1"}]);
  const seen=[];
  let status;
  server.on("connect",(req,client)=>{
    seen.push(req.url);
    if (req.url==="1.1.1.1:443") client.write("HTTP/1.1 200 OK\r\n\r\n");
    else client.end("HTTP/1.1 "+status+" Error\r\n\r\n");
  });
  const connect=()=>tunnel(proxy,addresses,"example.org",443,new AbortController().signal);
  for (status of [502,504]) {
    (await connect()).destroy();
    assert.deepEqual(seen.splice(0),["[2606:4700::1111]:443","1.1.1.1:443"]);
  }
  for (status of [401,403,407,429,500]) {
    await assert.rejects(connect());
    assert.deepEqual(seen.splice(0),["[2606:4700::1111]:443"]);
  }
});

test("SOCKS5 family unsupported tries one pinned peer, proxy policy is final",async t=>{
  const {tunnel}=require("../../src/infrastructure/net-proxy.js");
  const server=net.createServer(), proxy=systemProxy("SOCKS5 "+await loopback(t,server));
  const addresses=pinned("example.org",[{address:"1.1.1.1"},{address:"2606:4700::1111"}]);
  const seen=[];
  let policy=8;
  server.on("connection",client=>client.once("data",()=>{
    client.write(Buffer.from([5,0]));
    client.once("data",packet=>{
      seen.push(packet[3]);
      client.write(Buffer.from([5,packet[3]===1 ? policy : 0,0,1,0,0,0,0,0,0]));
    });
  }));
  const connect=()=>tunnel(proxy,addresses,"example.org",443,new AbortController().signal);
  (await connect()).destroy();
  assert.deepEqual(seen.splice(0),[1,4]);
  policy=2;
  await assert.rejects(connect(),{code:"restricted"});
  assert.deepEqual(seen,[1]);
});
