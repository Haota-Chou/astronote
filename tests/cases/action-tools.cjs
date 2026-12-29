"use strict";

const { assert, test } = require("../fixture.cjs");
const { enhancedBrowserTool, makeVaultTool, validVaultAction, validEnhancedAction } = require("../../src/core/action-tools.js");
const { documentKind, documentPage } = require("../../src/core/document.js");
const { actionTools, callActionTool } = require("../../src/core/action-channel.js");
const { publicAddress } = require("../../src/infrastructure/documents/remote.js");
const { entryUrl } = require("../../src/core/web-entry.js");
const { pickControls } = require("../../src/core/web-browse.js");

test("PDF page image tools are available only to visual channels", () => {
  const vault = {action:"read",path:"paper.pdf",page:3,visual:true};
  const web = {action:"document",ref:"p1-4",page:2,visual:true};
  for (const visual of [false,true]) {
    assert.equal(validEnhancedAction(web,"",visual),visual);
    assert.equal(validVaultAction(vault,false,visual),visual);
    assert.equal(!!enhancedBrowserTool(visual).inputSchema.properties.visual,visual);
    assert.equal(!!makeVaultTool(false,visual).inputSchema.properties.visual,visual);
    assert.equal(validEnhancedAction({action:"capture"},"",visual),visual);
  }
  for (const invalid of [1,"true",null,{},[]]) {
    assert.equal(validVaultAction({...vault,visual:invalid},true,true),false);
    assert.equal(validEnhancedAction({...web,visual:invalid},"",true),false);
  }
});

test("browser control references cannot be selectors, arbitrary URLs, scripts or extra fields", () => {
  const submit = {action:"submit",ref:"a1-3",fields:[{ref:"a1-1",text:"River delta"}]};
  assert.ok(validEnhancedAction(submit,"",true));
  assert.ok(validEnhancedAction({action:"select",ref:"a2-1",text:"2026"},"",false));
  for (const item of [
    null, {}, [], {...submit,url:"https://example.com"}, {...submit,selector:"#go"}, {...submit,fields:submit.fields.concat(submit.fields)},
    {...submit,fields:[{ref:"a1-3",text:"x"}]}, {action:"fill",ref:"p1-2",text:"foo"},
    {action:"fill",ref:"a1-2",text:"password=omitted"}, {action:"capture",full:true}, {action:"click",ref:"button"},
    {action:"script",text:"return 1"}, {action:"inspect",value:true}, {action:"document",url:"file:///work/paper.pdf"},
    {action:"document",ref:"a2-1"}, {action:"document",ref:"d2",page:0}, {action:"document",url:"https://example.org/report.pdf",ref:"d3"}
  ]) assert.equal(validEnhancedAction(item,"",true),false,JSON.stringify(item));
});

test("vault access is narrowed for read-only mode and has no absolute, hidden or traversal path", () => {
  for (const path of ["../test.md","./test.md","X:\\note.md","../a/b","/usr/a",".obsidian/config.json",".trash/backup.md","a/.git/HEAD","b\\..\\s","a.md:extra","a. /b.md","evil\u202e.md"]) {
    assert.equal(validVaultAction({action:"read",path},true),false,path);
  }
  for (const arg of [{action:"trash",path:"one.md"},{action:"create",path:"one.md",text:"# One"},
    {action:"append",path:"one.md",text:"news"},{action:"replace",path:"one.md",text:"new",before:"old"},
    {action:"commands",query:"tags"},{action:"run",ref:"c1-1"}]) {
    assert.ok(validVaultAction(arg,true));
    assert.equal(validVaultAction(arg,false),false);
    assert.equal(validVaultAction({...arg,approve:true},true),false);
  }
  assert.equal(validVaultAction({action:"run",ref:"app:quit"},true),false);
  assert.equal(validVaultAction({action:"trash"},true),false);
  assert.equal(validVaultAction({action:"read",path:"项目/笔记.md",page:1},false),true);
});

test("private and special destinations never enter the public document transport", () => {
  for (const host of ["169.254.169.254","127.0.0.1","10.0.0.1","172.31.3.2","192.168.1.1","100.64.0.1","198.19.2.3",
    "::1","::ffff:127.0.0.1","192.0.2.1","255.255.255.255","9.9.9.300","10.1","0.0.0.0","224.0.0.1"]) assert.equal(publicAddress(host),false,host);
  assert.ok(publicAddress("8.8.8.8"));
  assert.equal(documentKind("https://example.org/a?report.pdf"),"");
  assert.equal(documentKind("https://example.org/a%2Epdf?ref=3#page=5"),"pdf");
  assert.equal(documentKind("demo.xlsx"),"xlsx");
});

test("document links are visible on the initial page without allowing unrelated downloads", () => {
  const page = "https://example.org/books";
  const rows = [{label:"下载报告",href:"/download/books.pdf#page=2"},{label:"下载",href:"/download/program.exe"},{label:"下载",href:"/download/unknown"}];
  assert.deepEqual(pickControls(page,rows,true).map(v=>v.kind),["link"]);
  assert.deepEqual(pickControls(page,rows,true,true).map(v=>v.kind),["document","link"]);
  assert.equal(entryUrl("https://example.org/download/guide.pdf",false,true),"https://example.org/download/guide.pdf");
  assert.equal(entryUrl("https://example.org/download/guide",false,true),"https://example.org/download/guide");
  assert.equal(entryUrl("https://example.org/download/guide.pdf?access_token=redacted",false,true),null);
});

test("document search reports partial batches, empty pages, continuation and cancellation accurately", async () => {
  const source = {kind:"pdf",count:27,text:i=>i===27?"end title":i===4?"":"other"};
  const partial = await documentPage(source,{query:"title"},()=>true);
  assert.deepEqual(partial.searched,[1,25]);
  assert.equal(partial.pagesWithoutText,1);
  const final = await documentPage(source,{...partial.next,query:"title"},()=>true);
  assert.equal(final.page,27);assert.equal(final.match,4);
  const long = {kind:"docx",count:1,text:()=>"W".repeat(12000)+"end"};
  const first = await documentPage(long,{},()=>true);
  assert.equal(first.truncated,true);
  assert.equal((await documentPage(long,first.next,()=>true)).text,"end");
  let valid = true;
  const result = await documentPage({kind:"md",count:1,text:() => {valid=false;return "late";}},{},()=>valid);
  assert.ok(result.error);assert.equal(result.text,undefined);
});

test("local-only sessions advertise and run only the vault tool while the grant remains current", async () => {
  const calls = [];let current = true;
  const session = {current:()=>current,localOnly:true,vaultTool:makeVaultTool(false),tool:enhancedBrowserTool(true),
    callVault:async arg=>{calls.push(arg);return {ok:true}},call:async()=>assert.fail("no web action")};
  assert.deepEqual(actionTools(session).map(t=>t.name),["obsidian_vault"]);
  assert.ok((await callActionTool(session,"obsidian_browser",{action:"read"})).error);
  assert.ok((await callActionTool(session,"obsidian_vault",{action:"tabs"})).ok);
  current=false;
  assert.deepEqual(actionTools(session),[]);
  assert.ok((await callActionTool(session,"obsidian_vault",{action:"tabs"})).error);
  assert.equal(calls.length,1);
});

test("interactive guidance keeps host approvals, offline turns and user data separate", () => {
  const { webGuidance } = require("../../src/core/web-intent.js");
  const { actionGuidance } = require("../../src/core/action-tools.js");
  for (const plain of [true,false]) {
    const base = webGuidance(true);
    const msg = actionGuidance(base,false,true,!plain);
    assert.match(msg,/inspect first/);
    assert.match(msg,/Stop at sign-in/);
    assert.match(msg,/obsidian_vault/);
    assert.match(msg,/approval/);
    assert.doesNotMatch(msg,/USER-EXAMPLE|or actions that may change data/);
    assert.equal(msg.includes("Use capture"),!plain);
    const offline = actionGuidance(base,true,true,!plain);
    assert.match(offline,/Do not use the network/);
    assert.doesNotMatch(offline,/obsidian_browser|Use capture|USER-EXAMPLE/);
    assert.match(webGuidance(false),/or actions that may change data/);
  }
});

test("long pages keep whole Unicode characters across adjacent document chunks", async () => {
  const raw = "x".repeat(11999) + "🌊" + "结尾";
  const data = {kind:"md",count:1,text:()=>raw};
  const one = await documentPage(data,{},()=>true);
  const two = await documentPage(data,one.next,()=>true);
  assert.equal(one.next.offset,11999);
  assert.equal(two.text,"🌊结尾");
  assert.equal(one.text+two.text,raw);
});
