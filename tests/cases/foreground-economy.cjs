"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {enhancedBrowserTool,makeVaultTool}=require("../../src/core/action-tools.js");
const {emptyState,scopeOf}=require("../../src/core/study/state.js");
const {makePacket}=require("../../src/core/study/context.js");
const {foregroundRead,describeForRound}=require("../../src/core/tools/foreground.js");

const url="https://site.test/report";
const msg="请阅读当前网页，告诉我开放时间。";
const basic=(prompt=msg,more={},action="read")=>({
  browser:{webEnhanced:true,packet:"[Obsidian Web viewer]"},
  context:{permissionMode:"read-only"},question:{content:prompt},
  foregroundResult:{action,result:{text:"the actual evidence",url,...more}}
});
const tools=[enhancedBrowserTool(true),makeVaultTool(false,true,false,true)].map(t=>({
  type:"function",function:{name:t.name,parameters:t.inputSchema,description:t.description}
}));
const claude=tools.map(t=>({name:t.function.name,input_schema:t.function.parameters,description:t.function.description}));
function material(input=msg,options={}){
 const j={data:emptyState(),shared:[]},s={...scopeOf(j.data,"X:/one","codex",{id:"a"}),j};
 return makePacket(s,{focus:{web:true,url}},input,{online:true,vault:true,...options});
}
test("completed foreground reads keep every API tool and typed field and expand on follow-up",()=>{
 for(const full of [tools,claude]) {
   const original=JSON.stringify(full);
   const rows=describeForRound(full,basic(),0);
   assert.ok(JSON.stringify(rows).length<original.length*.72);
   assert.equal(rows.length,full.length);
   rows.forEach((t,i)=>{
     const before=full[i].function || full[i],after=t.function || t;
     assert.notEqual(after.description,before.description);
     assert.deepEqual({...after,description:before.description},before);
     assert.equal(after.parameters || after.input_schema,before.parameters || before.input_schema);
   });
   assert.equal(describeForRound(full,basic(),1),full);
   assert.equal(JSON.stringify(full),original);
 }
 const inspect=basic("请列出当前网页的下拉框选项。",{text:"",controls:[{kind:"select"}]},"inspect");
 assert.equal(foregroundRead(inspect),true);
 assert.equal(foregroundRead(basic("Read the report at https://site.test/report and identify its title.",{},"visit")),true);
});
test("multi-step, restricted, partial and visual tasks keep the full action manuals",()=>{
 for(const run of [
   basic("总结当前网页并核对我的课件"),basic("Read this page and save it to a note"),basic("检查当前网页，告诉我右边的图片和公式是否重叠"),
   basic("阅读当前网页，再点第 3 章播放视频"),basic("Read this page and check a PDF"),basic("阅读当前网页，列出有用的链接"),
   basic(msg,{error:"Access ended"}),basic(msg,{text:""}),basic(msg,{partial:true}),basic(msg,{truncated:true}),
   basic(msg,{canScrollDown:true}),basic(msg,{redacted:true}),basic(msg,{inaccessibleFrame:true}),basic(msg,{},"title"),
   basic(msg,{controls:[],text:""},"inspect"),{...basic(),context:{permissionMode:"workspace-write"}},
   {...basic(),browser:{packet:""}},{...basic(),activeNotePath:"x.md"},{...basic(),foregroundResult:null},
   {...basic(),question:{content:msg,attachments:[{}]}}
 ]){
   assert.equal(describeForRound(tools,run,0),tools,run.question.content);
 }
 assert.equal(describeForRound([],undefined,0).length,0);
});
test("the same foreground URL appears only once on the wire while attribution is preserved",()=>{
 const o=material(msg,{foregroundUrl:url,pageAnswer:true});
 assert.deepEqual(o.packet.current,{web:true,url});
 assert.equal(o.text,"");
 const other=material("请阅读当前网页",{foregroundUrl:url+"-old",pageAnswer:true});
 assert.ok(other.text.includes(url));
 const pinned=material("请阅读当前网页",{foregroundUrl:url,summary:{originalGoal:"keep me"}});
 assert.ok(pinned.text.includes("keep me"));
 assert.ok(!pinned.text.includes(url));
 assert.ok(!material(msg,{pageAnswer:true}).packet.local);
 assert.ok(material(msg).packet.local);
});
test("page-relative dates, local time zones and personal deadlines still carry the clock",()=>{
 for(const q of ["请阅读当前网页，明天还开放吗","总结当前网页，距开课还有几天","Read this page. Is it open now?","根据当前网页，换成我的当地时间","阅读当前网页，换算一下时区","请阅读当前网页，周末安排是否合适","阅读当前网页，对照本周课表"]) {
   assert.ok(material(q,{pageAnswer:true}).packet.local,q);
 }
 assert.ok(material(msg,{pageAnswer:true,summary:{deadline:"1 月 20 日"}}).packet.local);
});

test("short discovery guidance distinguishes public sites and supplied web text from local files",()=>{
 const search={browser:{webEnhanced:true},context:{permissionMode:"read-only"},question:{content:"请上网查一下城市规划展览馆的开放时间。"}};
 for(const text of ["请上网查一下城市规划展览馆的开放时间。","Search the web for a public health agency website.","Find the official website for the theatre."]){
  const run={...search,question:{content:text}};
  for(const full of [tools,claude]){
    const rows=describeForRound(full,run,0);
    assert.notEqual(rows,full,text);
    assert.equal(rows.length,full.length);
    const browser=rows[0].function||rows[0];
    assert.match(browser.description,/search.*query.*open.*ref/);
    rows.forEach((t,i)=>{
      const a=full[i].function || full[i],b=t.function || t;
      assert.deepEqual({...b,description:a.description},a);
    });
    assert.equal(describeForRound(full,run,1),full);
  }
 }
 const visit=basic("Read this report at https://site.test/report and check its issue date.",{},"visit");
 assert.match(describeForRound(tools,visit,0)[0].function.description,/supplied/);
 for(const v of [
  {...search,browser:{webEnhanced:false}},{...search,activeNotePath:"x.md"},{...search,context:{permissionMode:"workspace-write"}},
  {...search,browser:{...search.browser,localOnly:true}},{...search,browser:{...search.browser,fragment:"title"}},
  {...search,browser:{...search.browser,packet:"not empty"}},{...search,question:{...search.question,attachments:[{}]}},
  ...["请上网查一下今天的课程表并保存到笔记。","请先等我同意再上网查找。","请上网查一下表格并截图。","Read my notes first."].map(content=>({...search,question:{content}}))
 ])assert.equal(describeForRound(tools,v,0),tools,v.question.content);
});

test("public release dates and opening times omit the local clock, relative time and deadlines retain it",()=>{
 for(const text of ["核实官网正式发布日期","请上网查一下蓝谷展馆的开放时间。","Search the web for the issue date of the manual."]){
   assert.ok(material(text)?.packet.local,text);
   assert.equal(material(text,{publicLookup:true})?.packet.local,undefined,text);
   assert.ok(material(text,{publicLookup:true,summary:{deadline:"2027-03-20"}})?.packet.local,text);
 }
 for(const text of ["今天的开放时间","明天呢？","查下周五的课表","请核对截止日期","到当地的时间","离考试还有几天","换算成北京时间，注明时差",
   "Check the date for this week","Is the release date today?", "Is the exam tomorrow?"]){
   assert.ok(material(text,{publicLookup:true})?.packet.local,text);
 }
});
