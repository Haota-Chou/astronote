"use strict";
const { assert, test } = require("../fixture.cjs");
const vm = require("node:vm"), fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname,"../../src/infrastructure/documents/private-directory.js"),"utf8");

const parent = "E:\\预览 隔离\\a '$x' & b\\astronote-read-zY1_u-";
const work = parent + "\\work";
function fixture(change={}) {
  const calls=[];
  const controller=new AbortController();
  const process={platform:"win32",env:{SystemRoot:"C:\\Windows",TOKEN:"never-copy",PATH:"never-use"}};
  const lib={
    path:path.win32,
    fs:{promises:{
      realpath:async s=>s===change.redirect?"outside":s,
      lstat:async s=>({isDirectory:()=>s===work&&!change.file,isSymbolicLink:()=>!!change.link}),
      readdir:async()=>change.nonempty?["untrusted"]:[]
    }},
    child_process:{execFile(exe,args,opts,done){
      calls.push({exe,args,opts});
      if(change.abort)controller.abort();
      done(change.error||null,change.out??"private");
    }}
  };
  const mod={exports:{}};
  vm.runInNewContext(source,{module:mod,require:n=>lib[n],process});
  return {calls,process,controller,create:(s=parent)=>mod.exports.privateOfficeFolder(s,controller.signal)};
}

test("Office creation passes only a fixed command with a dedicated temporary parent",async()=>{
  const x=fixture();
  assert.equal(await x.create(),work);
  assert.equal(x.calls.length,1);
  const [{exe,args,opts}]=x.calls;
  assert.equal(exe,"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(opts.shell,false);
  assert.equal(opts.windowsHide,true);
  assert.equal(opts.env.ASTRONOTE_OFFICE_PARENT,parent);
  assert.equal(opts.env.TOKEN,undefined);
  assert.equal(opts.env.PATH,"C:\\Windows\\System32");
  assert.ok(!args.join(" ").includes(parent));
  assert.match(args.at(-1),/\$sub\.Create\(\$acl\)/);
  assert.doesNotMatch(args.at(-1),/Set-Acl|SetAccessControl|ExecutionPolicy|Invoke-Expression/i);
});

test("mismatched parent, cancelled jobs and unsupported hosts never start a process",async()=>{
  for(const change of [
    x=>x.controller.abort(),x=>x.process.platform="other",x=>x.process.env.SystemRoot="..\\other"
  ]){
    const x=fixture();change(x);
    await assert.rejects(x.create(),/office_directory/);assert.equal(x.calls.length,0);
  }
  const other=fixture({redirect:parent});
  for(const s of [parent,parent+"B",parent+"\\other","astronote-read-a4e2z2","\\\\host\\astronote-read-123456"]) {
    await assert.rejects(other.create(s),/office_directory/);
  }
  assert.equal(other.calls.length,0);
});

test("a denied or noncanonical private directory result never triggers retries",async()=>{
  for (const change of [{error:Error("denied")},{out:""},{out:"private\n"},{out:"public"},{abort:true}]) {
    const x=fixture(change);
    await assert.rejects(x.create(),/office_directory/);
    assert.equal(x.calls.length,1);
  }
});

test("Office exports reject replaced directories, links, and nonempty results",async()=>{
  for(const change of [{redirect:work},{file:true},{link:true},{nonempty:true}]) {
    const x=fixture(change);
    await assert.rejects(x.create(),/office_directory/);
    assert.equal(x.calls.length,1);
  }
});
