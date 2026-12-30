"use strict";

const { assert, test } = require("../fixture.cjs");
const { EventEmitter } = require("node:events");
const { remoteBytes } = require("../../src/infrastructure/documents/remote.js");
const { documentLimit } = require("../../src/core/document.js");

const url = "https://files.example.org/reports/brief.pdf";
// Run the real streaming and resolution callbacks. No sockets, real DNS or
// profile data are used. Process-local mocks are restored by node:test.
function transport(t) {
  const env=process.env.no_proxy;
  process.env.no_proxy="*";
  t.after(()=>{if (env===undefined) delete process.env.no_proxy; else process.env.no_proxy=env;});
  const s = { ip:"93.184.216.34",requests:0,dns:0,destroyed:0,connects:0,valid:true,bytes:Buffer.from("%PDF-test") };
  t.mock.method(require("node:dns"),"lookup",(host,opts,cb) => {
    s.dns++;
    assert.equal(host,"files.example.org");
    assert.deepEqual(opts,{all:true,verbatim:true});
    cb(null,[s.ip].flat().map(address=>({address})));
  });
  t.mock.method(require("node:https"),"get",(raw,opts,handler) => {
    s.requests++;
    assert.equal(raw,url);
    assert.equal(opts.family,undefined);
    assert.equal(opts.agent,false);
    assert.equal(opts.autoSelectFamily,true);
    assert.equal(opts.rejectUnauthorized,true);
    assert.deepEqual(opts.headers,{"Accept-Encoding":"identity"});
    const req = new EventEmitter();
    req.destroy = () => {s.destroyed++};
    queueMicrotask(() => opts.lookup(new URL(raw).hostname,{all:true},(err,addresses) => {
      if (err) return req.emit("error",err);
      assert.deepEqual(addresses,[s.ip].flat().map(address=>({address,family:address.includes(":")?6:4})));
      s.connects++;
      const stream = new EventEmitter();
      stream.statusCode = s.status || 200;
      stream.headers = s.headers || {"content-type":"application/pdf"};
      stream.complete = !s.partial;
      handler(stream);
      if (s.disconnect) return stream.emit("error",new Error("offline"));
      stream.emit("data",s.bytes);
      s.beforeEnd?.();
      stream.emit("end");
    }));
    return req;
  });
  s.controller = new AbortController();
  s.read = (address=url,source=null) => remoteBytes({},address,source,s.controller.signal,()=>s.valid);
  return s;
}

test("public documents pin every accepted address from one DNS result without session headers",async t => {
  const s = transport(t);
  const result = await s.read();
  assert.deepEqual([...result],[...s.bytes]);
  assert.deepEqual([s.requests,s.dns,s.connects,s.destroyed],[1,1,1,1]);
  for (s.ip of ["10.2.2.2","127.0.0.1","100.100.100.200","169.254.169.254","::1","::ffff:127.0.0.1","64:ff9b::a00:1","fe80::1",
    ["93.184.216.34","fd00::1"],"0.0.0.0","192.168.2.12"]) {
    assert.equal(await s.read(),null);
  }
  assert.equal(s.connects,1);
  for (s.ip of ["2606:4700:4700::1111","64:ff9b::808:808","198.18.1.1",["2606:4700:4700::1111","93.184.216.34"]])
    assert.deepEqual(await s.read(),s.bytes);
  assert.equal(s.connects,5);
  assert.equal(s.requests,s.destroyed);
});

test("document retrieval fails closed on redirects, active formats, oversize, incomplete or aborted reads",async t => {
  const s = transport(t);
  for (s.status of [301,302,307,401,403,206,500]) assert.equal(await s.read(),null);
  s.status=200;
  for (s.headers of [{"content-length":String(documentLimit+1)},{"content-type":"text/html;charset=utf-8"},
    {"content-type":"application/javascript"},{"content-type":"application/json"},{"content-type":"application/xml"}]) assert.equal(await s.read(),null);
  s.headers=null;
  s.partial=true; assert.equal(await s.read(),null); s.partial=false;
  s.disconnect=true; assert.equal(await s.read(),null); s.disconnect=false;
  s.bytes={length:documentLimit+1}; assert.equal(await s.read(),null);
  s.bytes=Buffer.from("%PDF-bytes");
  s.beforeEnd=()=>{s.valid=false}; assert.equal(await s.read(),null); s.valid=true;
  s.beforeEnd=()=>s.controller.abort(); assert.equal(await s.read(),null);
  assert.equal(s.requests,s.destroyed);
});

test("unsafe destinations, stale same-origin viewers and canceled grants cannot fall back to public transport",async t => {
  const s = transport(t);
  for (const address of ["http://files.example.org/a.pdf","https://files.example.org:8080/f.pdf",
    "https://files.example.org/a.pdf?token=t","http://localhost:7320/a.pdf","https://192.168.1.1/a.pdf",
    "https://files.example.org/a.xlsm","https://files.example.org/a.exe"]) {
    assert.equal(await s.read(address),null);
  }
  assert.equal(await s.read(url,{url:"https://files.example.org/catalog"}),null);
  s.valid=false; assert.equal(await s.read(),null); s.valid=true;
  s.controller.abort(); assert.equal(await s.read(),null);
  assert.equal(s.requests,0);
});
