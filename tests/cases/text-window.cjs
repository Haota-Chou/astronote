"use strict";

const {test,assert}=require("../fixture.cjs");
const {readTextWindow,windowFromText}=require("../../src/infrastructure/storage/text-window.js");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");

function file(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"astronote-read-")),p=path.join(dir,"text.md");
 t.after(()=>{ if(fs.existsSync(p))fs.unlinkSync(p); fs.rmdirSync(dir); });
 return p;
}
test("text pages preserve supplementary characters, source lines and identity across a late query",async t=>{
 const p=file(t),s="一".repeat(11999)+"🧭\n"+"y".repeat(75000)+"\n末尾 NEEDLE-49";
 fs.writeFileSync(p,s);
 let v=await readTextWindow(p,{},()=>true);
 assert.equal(v.text.length,11999);assert.equal(v.next.offset,11999);assert.equal(v.offset,0);
 const first=v.next;
 let all=v.text;while(v.next){v=await readTextWindow(p,v.next,()=>true);assert.ok(!v.error);all+=v.text;}
 assert.equal(all,s);const q=await readTextWindow(p,{query:"needle"},()=>true);
 assert.equal(q.line,3);assert.equal(q.match,s.indexOf("NEEDLE"));assert.match(q.text,/NEEDLE-49/);
 assert.equal((await readTextWindow(p,{offset:12000},()=>true)).code,"invalid_cursor");
 fs.writeFileSync(p,s+"!");
 assert.equal((await readTextWindow(p,first,()=>true)).code,"changed_file");
});
test("streaming search crosses chunk and character boundaries without trusting the extension",async t=>{
 const p=file(t);
 const text="A".repeat(4*1024*1024+65532)+"ab\ncd🔬观测值\n下一段";
 fs.writeFileSync(p,text);
 let q=await readTextWindow(p,{query:"CD🔬观测值"},()=>true);
 assert.equal(q.line,2);assert.equal(q.match,text.indexOf("cd"));assert.match(q.text,/下一段/);
 assert.equal((await readTextWindow(p,{query:"NEVER"},()=>true)).matched,false);
 let calls=0;assert.equal((await readTextWindow(p,{query:"NEVER"},()=>++calls<5)).code,"stopped");
 fs.writeFileSync(p,Buffer.from([0x50,0x4b,3,4,0,0,0,0,0,1]));assert.equal((await readTextWindow(p,{},()=>true)).code,"not_text");
 fs.writeFileSync(p,Buffer.from("\ufeff中英文 🪐","utf16le"));q=await readTextWindow(p,{},()=>true);
 assert.equal(q.text,"中英文 🪐");assert.equal(q.encoding,"utf-16le");
 fs.writeFileSync(p,Buffer.from([0xd6,0xd0,0xce,0xc4]));assert.equal((await readTextWindow(p,{},()=>true)).text,"中文");
 fs.writeFileSync(p,"");assert.equal((await readTextWindow(p,{},()=>true)).text,"");
});
test("an invalid offset or secret never reaches workspace tool text",()=>{
 assert.equal(windowFromText("abc",{offset:-1}).code,"invalid_cursor");
 assert.equal(windowFromText("abc",{offset:7}).code,"invalid_cursor");
 for(const s of ["Authorization: Bearer do-not-export",["-----BEGIN", "PRIVATE", "KEY-----"].join(" "),"密码：私密数据abc","api_key=DO-NOT-SHARE-ANYWHERE"])
   assert.equal(windowFromText(s,{}).code,"protected_text");
 assert.equal(windowFromText("普通笔记，不含密钥。",{}).text,"普通笔记，不含密钥。");
});
