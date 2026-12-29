"use strict";
const {getView,assert,test,state,simple}=require("../fixture.cjs");
function prepare(name,text){
 const v=getView(), vault=v.app.vault, file={path:name,extension:name.split(".").at(-1)};
 let calls=0;
 v.app.workspace.getActiveFile=()=>file;
 vault.getAbstractFileByPath=p=>p===name?file:null;
 vault.cachedRead=async f=>{calls++;assert.equal(f,file);return text;};
 return {v,vault,file,calls:()=>calls};
}
test("active notes and attached sources are filtered before any contextual read",async()=>{
 for (const path of ["cookies/cache.md","credentials.md",".env.md",".obsidian/notes.md","doc.pdf","API_TOKEN=marker.md","../out.md"]) {
  const {v,calls}=prepare(path,"NOT FOR THE MODEL");
  const ctx=v.captureTurnContext("ollama",[]);
  assert.equal(ctx.notePath,"");assert.equal(await ctx.note,"");assert.equal(calls(),0,path);
  assert.equal(await v.getActiveNoteContext(),"");assert.equal(calls(),0,path);
 }
});
test("reject malformed notes and credentials past the preview before sending or recording a source",async()=>{
 for (const text of ["%PDF-1.7\nbad","OMIT-ME\0","OMIT-ME"+"。".repeat(6200)+"\nAuthorization: Bearer test-only"]) {
  const {v}=prepare("Safe.md",text);
  const c=v.captureTurnContext("ollama",[]);assert.equal(await c.note,"");
  let body;state.request=async o=>{body=o.body;return simple()};
  v.enqueueCurrentDraft();await v.resumeQueueForConv(v.getCurrentConversation().id);
  assert.ok(body);assert.doesNotMatch(body,/OMIT-ME|Safe\.md|%PDF-1\.7|test-only/);
  const last=v.getCurrentConversation().messages.at(-1);
  assert.ok(!last?.sources?.some(s=>s.path==="Safe.md"));
 }
});
test("auto read rechecks vault, path and grant after the async operation",async()=>{
 for(const change of ["path","vault","disabled","chat-only","replaced","none"]) {
  const {v,vault,file}=prepare("One.md","ok");
  vault.cachedRead=async()=>{
   if(change==="path")file.path="Two.md";
   if(change==="vault")v.app.vault={...vault};
   if(change==="disabled")v.plugin.settings.includeActiveNote=false;
   if(change==="chat-only")v.plugin.settings.permissionMode="chat-only";
   if(change==="replaced")vault.getAbstractFileByPath=()=>({...file});
   return "经授权的原文";
  };
  const text=await v.getActiveNoteContext();
  if(change==="none")assert.match(text,/经授权的原文/);else assert.equal(text,"",change);
 }
});
