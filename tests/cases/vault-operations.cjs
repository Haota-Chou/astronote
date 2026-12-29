"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validVaultAction, makeVaultTool } = require("../../src/core/action-tools.js");

test("vault contracts keep preview, writes, local history and attachments inside their grants", () => {
  const readable = [
    {action:"state"}, {action:"layout"}, {action:"cursor"},
    {action:"list",recursive:true}, {action:"fulltext",query:"河谷",path:"资料",offset:2},
    {action:"read_many",paths:["资料/调查.md","图表.pdf"]}, {action:"attachments",path:"附件"},
    {action:"history"}, {action:"diff",transaction:"1700000000000-0123456789abcdef"}
  ];
  const changes = [{action:"replace",path:"甲.md",before:"河谷",text:"峡谷"},{action:"move",path:"图.jpg",to:"附件/图.jpg"}];
  const edits = [ ...changes, {action:"batch",changes}, {action:"preview",changes}, {action:"batch",ref:"p1"},
    {action:"rename",path:"甲.md",to:"乙.md"}, {action:"repair_links",path:"原.md",to:"新.md"},
    {action:"attach",path:"甲.md",to:"图片.png"}, {action:"rollback",transaction:"1700000000000-0123456789abcdef"} ];
  const tool=write=>makeVaultTool(write,true,true).inputSchema.properties.action.enum;
  for (const arg of [...readable,...edits]) {
    assert.equal(validVaultAction(arg,true),true,arg.action);
    assert.equal(validVaultAction(arg,false),readable.includes(arg),arg.action);
    assert.equal(tool(false).includes(arg.action),readable.includes(arg),arg.action);
    assert.equal(tool(true).includes(arg.action),true,arg.action);
    assert.equal(validVaultAction({...arg,approve:true},true),false,arg.action);
  }
  for (const path of ["../note.md","a/../b.md","a/.trash/b.md","\\\\share\\a.md","NUL.txt","C:foo","folder /file","a/COM1.md","a//b.md","a.md::$DATA","a\u202E.md","A/../x",".obsidian/private.md"]) {
    for (const arg of [{action:"read_many",paths:[path]}, {action:"move",path:"A.md",to:path}, {action:"batch",changes:[{action:"trash",path}]}])
      assert.equal(validVaultAction(arg,true),false,path);
  }
  for (const arg of [{action:"batch",changes:[]},{action:"batch",ref:"p1",changes},
      {action:"batch",changes:[{action:"run",ref:"c1-2"}]},{action:"read_many",paths:[]},
      {action:"history",path:"../x"},{action:"rollback",transaction:"../event.json"},
      {action:"preview",changes:[{...changes[0],text:null}]},{action:"list",recursive:"yes"}])
    assert.equal(validVaultAction(arg,true),false,JSON.stringify(arg));
});

test("vault paths, note bytes and source descriptions do not expose common credential forms",()=>{
  const {plainVaultPath,privateText,safeSource,invalidNote}=require("../../src/core/vault-operations.js");
  for (const path of ["Passwords.md","x/Credentials.txt","profiles/Cookies/data.json","密钥库/工具.md"])
    assert.equal(plainVaultPath(path),false);
  // Exercise the PEM label only, with no associated key material.
  const marker = "-".repeat(5);
  const syntheticHeader = marker + ["BEGIN","PRIVATE","KEY"].join(" ") + marker;
  for(const value of ["密码：测试口令","Authorization: Bearer example","api_key = private","Cookie: name=value",syntheticHeader])
    assert.equal(privateText(value),true);
  assert.equal(privateText("A token is a unit. 阅读密码学入门。"),false);
  assert.equal(safeSource("Page 3 https://example.org/report?id=3&token=private#location"),"Page 3 https://example.org/report?id=3");
  assert.equal(safeSource("Password: hidden"),"");
  for(const v of ["%PDF-1.3","PK\u0003\u0004正文","JPG\ufffd","Note\0text"])assert.equal(invalidNote(v),true);
  assert.equal(invalidNote("# 正文\r\n😀\t下一项"),false);
});
