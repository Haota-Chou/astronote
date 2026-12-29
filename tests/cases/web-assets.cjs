"use strict";
const {assert,test}=require("../fixture.cjs");
const {enhancedBrowserTool,validEnhancedAction}=require("../../src/core/action-tools.js");
const {captureStore,portableText,portableSource}=require("../../src/core/assets.js");

test("assets are typed references, never arbitrary fetch, script or vault destinations",()=>{
 const names=w=>enhancedBrowserTool(true,w).inputSchema.properties.action.enum;
 assert.ok(names(false).includes("materials")&&!names(false).includes("save_asset"));
 assert.ok(names(true).includes("save_asset"));
 for(const a of [{action:"materials",frameId:"f0",offset:12},{action:"material",ref:"b12",visual:true},
  {action:"save_asset",ref:"z2",path:"复习/第 3 讲.jpg"},{action:"material",ref:"b17",offset:6000},
  {action:"download",ref:"w1-3",path:"资料/第二章.pptx"},{action:"links",frameId:"f4",offset:32}]){
   assert.ok(validEnhancedAction(a,"",true,true),JSON.stringify(a));
   assert.ok(!validEnhancedAction({...a,text:"injected"},"",true,true));
 }
 for(const path of ["../extra.png","dir/../../a.jpg","/abc.jpg","C:/Vault/a.md",".obsidian/data.md","pic.svg","x.exe","a\\b.png","a?b.png"]){
   assert.ok(!validEnhancedAction({action:"save_asset",ref:"z1",path},"",true,true),path);
 }
 assert.ok(!validEnhancedAction({action:"save_asset",ref:"z3",path:"x.md"},"",true,false));
 assert.ok(!validEnhancedAction({action:"material",ref:"b2",visual:true},"",false,true));
 assert.ok(!validEnhancedAction({action:"download",url:"https://example.com/other.pdf",path:"x.pdf"},"",true,true));
});
test("saved web material is inert and has scrubbed source metadata",()=>{
 const s=portableSource({title:"Chapter 3",time:73.25,url:"https://example.com/a?t=2&token=OMIT#secret",page:5});
 assert.match(s,/73\.25/);assert.match(s,/Chapter 3/);assert.match(s,/5/);assert.doesNotMatch(s,/OMIT|secret/);
 const raw="run\n~~~\n~~~dataviewjs\n![[victim]]\n~~~\n";
 const md=portableText({kind:"code",text:raw},s);
 assert.match(md,/~~~~text/);assert.ok(md.includes(raw));
 const t=portableText({kind:"table",rows:[["A","B"],["=1|2","![[embed]] <script>"]]},s);
 assert.match(t,/\| --- \| --- \|/);assert.doesNotMatch(t,/!\[\[|<script>/);
});
test("scope-limited image and document cache evicts old bytes, never aliases revoked refs",()=>{
 const store=captureStore(60,4);
 const old=store.put({size:31,x:1});assert.ok(store.get(old));
 const current=store.put({size:32,x:2});assert.ok(!store.get(old));assert.equal(store.get(current).x,2);
 assert.equal(store.put({size:61}),null);assert.ok(store.get(current));
 store.clear();assert.equal(store.get(current),undefined);
 assert.notEqual(store.put({size:1}),current);
});
