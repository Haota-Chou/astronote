"use strict";

const { test, assert, getView, noop } = require("../fixture.cjs");
const { decodeText, signature } = require("../../src/infrastructure/documents/text.js");
const { documentPage } = require("../../src/core/document.js");

function file(name,data,type="") {
  const bytes = Buffer.from(data);
  return {name,type,size:bytes.length,arrayBuffer:async()=>Uint8Array.from(bytes).buffer};
}

test("manual files decode UTF-16, strict UTF-8 and common Chinese spreadsheet encodings without treating binaries as text",()=>{
  assert.equal(decodeText(Buffer.from("\uFEFF河流🌊","utf16le")).text,"河流🌊");
  assert.equal(decodeText(Buffer.from([0xfe,0xff,0x6c,0xb3,0x6d,0x41])).text,"河流");
  assert.equal(decodeText(Buffer.from([0xd6,0xd0,0xce,0xc4,0x2c,0x31])).text,"中文,1");
  assert.equal(signature(Buffer.from("%PDF-1.7")),"pdf");
  for(const data of [Buffer.from("PK\u0003\u0004X"),Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]),
    Buffer.from([3,1,4,7]),Buffer.from([0xff,0xfe,0x42])]) assert.throws(()=>decodeText(data));
});

test("a selected large attachment can continue beyond four million characters without granting arbitrary paths",async()=>{
  const v=getView(),body="a".repeat(4000001)+"🌊END-448";
  v.plugin.settings.permissionMode="chat-only";
  v.inputEl.focus=noop;
  await v.addAttachmentFiles([file("large.txt",body),file("bad.txt",[0,1,2,3]),file("fake.jpg","not an image","image/jpeg")]);
  assert.equal(v.pendingAttachments.length,1);
  const item=v.pendingAttachments[0];
  assert.ok(item.documentExcerpt);
  const text=v.formatAttachmentsAsText([item]);
  assert.match(text,/read_attachment/);
  assert.doesNotMatch(text,/END-448/);
  const runCtx={vendorId:"ollama",context:{cfg:{}}};
  await v.bindAttachmentTools([item],{runCtx,isCurrent:()=>true,startStep:noop,finishStep:noop});
  const channel=runCtx.browser, ref=item.id;
  assert.equal(channel.localOnly,true);
  for (const arg of [{ref,path:"secret.txt"},{ref:"unknown"},{ref,offset:-1},{ref,visual:"true"},{ref,action:"write"}]) {
    assert.ok((await channel.callAttachment(arg)).error);
  }
  const end=await channel.callAttachment({ref,offset:4000001});
  assert.equal(end.text,"🌊END-448");
  const find=await channel.callAttachment({ref,query:"END-448"});
  assert.equal(find.match,4000003);
  assert.equal((await channel.callAttachment({ref,...find.nextMatch})).matched,false);
  channel.close();
  assert.ok((await channel.callAttachment({ref})).error);
  const other={};
  await v.bindAttachmentTools([{...item}],{runCtx:other,isCurrent:()=>true});
  assert.equal(other.browser,undefined);
});

test("query cursors distinguish further matches from ordinary sequential reads",async()=>{
  const source={kind:"txt",count:2,text:i=>i===1?"Check · check":"tail"};
  const first=await documentPage(source,{query:"check"},()=>true);
  assert.equal(first.match,0);
  assert.equal((await documentPage(source,first.nextMatch,()=>true)).match,8);
  assert.equal((await documentPage(source,first.next,()=>true)).text,"tail");
});

test("native input preserves full escape-heavy attachment previews and lossless reads across files",async()=>{
  const v=getView(),body='A\\\t"'.repeat(4200)+"TIDE-440";
  v.inputEl.focus=noop;
  await v.addAttachmentFiles([file("one.txt",body),file("two.txt",body)]);
  const files=v.pendingAttachments;
  assert.equal(files.length,2);
  const packetText=v.formatAttachmentsAsText(files);
  assert.ok(packetText.length>30000);
  const packets=packetText.split("\n").filter(s=>s.startsWith('{"ref":')).map(s=>JSON.parse(s));
  assert.equal(packets.length,2);
  const runCtx={vendorId:"kimi",context:{cfg:{mode:"cli"}}};
  await v.bindAttachmentTools(files,{runCtx,isCurrent:()=>true});
  try {
    for(const packet of packets) {
      assert.equal(packet.partialPreview,undefined);
      assert.equal(packet.text,files.find(file=>file.id===packet.ref).textContent);
      assert.ok(packet.text.length>8000);
      const read=arg=>runCtx.browser.callAttachment({ref:packet.ref,...arg});
      const first=await read({page:1});
      const second=await read(first.next);
      assert.equal(first.text+second.text,body);
    }
  } finally {runCtx.browser.close();}
});

test("CLI attachment requests forward one selected image without adding browser powers to manual tabs",async()=>{
  const {runWithWeb}=require("../../src/application/execution/cli-web.js");
  const conv={id:"local",sessionId:"turn"};
  const view={plugin:{settings:{permissionMode:"read-only"}},getCurrentConversation:()=>conv};
  const image={mimeType:"image/jpeg",data:"never-paste-this"};
  let calls=0,reads=0;
  const browser={current:()=>true,attachmentTool:{description:"Select this file only."},
    rules:"browser controls",call(){throw Error("unexpected browser access");},
    callAttachment({ref}){reads++;assert.equal(ref,"chosen");return {text:"page 3",image};}};
  const hooks={runCtx:{browser},isCurrent:()=>true};
  const reply=await runWithWeb(view,conv,"Show the picture",["initial.png"],noop,hooks,async (prompt,images)=>{
    const tag=prompt.match(/\[web-[a-f0-9]{12}\]/)[0];
    assert.doesNotMatch(prompt,/never-paste-this|browser controls/);
    if (++calls===1) {
      assert.deepEqual(images,["initial.png"]);
      return {content:tag+' {"action":"read"}'};
    }
    if (calls===2) {
      assert.deepEqual(images,[]);
      assert.match(prompt,/Tool unavailable/);
      return {content:tag+' {"tool":"read_attachment","ref":"chosen","action":"read","visual":true}'};
    }
    assert.deepEqual(images,["selected.jpg"]);
    assert.match(prompt,/page 3/);
    return {content:"Finished"};
  },undefined,received=>{assert.deepEqual(received,image);return "selected.jpg";});
  assert.equal(reply.content,"Finished");
  assert.equal(reads,1);
  assert.equal(calls,3);
});

test("full-page checks exclude protected late text, workbook metadata and previews before any rendering or search",async()=>{
  const sample="course material ".repeat(1100)+"\napi_key=FAKE-BOUNDARY-118";
  const source={kind:"xlsx",names:["Intro","Other"],count:2,text:i=>i===1?sample:"normal"};
  for (const arg of [{},{visual:true},{offset:4},{query:"course"},{query:"missing"}]) {
    const out=await documentPage(source,arg,()=>true);
    assert.match(out.error,/Protected/);
    assert.doesNotMatch(JSON.stringify(out),/FAKE|course|Intro/);
  }
  assert.equal((await documentPage(source,{page:2},()=>true)).text,"normal");
  source.names[0]="token=FAKE-ONLY";
  const result=await documentPage(source,{page:2},()=>true);
  assert.match(result.error,/Protected/);
  assert.doesNotMatch(JSON.stringify(result),/FAKE|normal/);
  const view=getView();
  view.inputEl.focus=noop;
  await view.addAttachmentFiles([file("normal.txt","A lecture on password hygiene and properties of access tokens."),
    file("late.txt",sample),file("token=FAKE-STRING.txt","ordinary")]);
  assert.deepEqual(Array.from(view.pendingAttachments,f=>f.name),["normal.txt"]);
});
