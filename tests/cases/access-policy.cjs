"use strict";
const {getView,test,assert}=require("../fixture.cjs");
const {pagePermissions,needsForeground}=require("../../src/core/action-policy.js");
test("declined surface actions stay declined in the control, coordinate and chapter paths",()=>{
 const page={guest:{},url:"https://course.example/units?id=5#unit"};
 const guard=pagePermissions();
 guard.deny(page);
 for (const action of ["click","double_click","press","drag","fill","submit","next","previous","open"]) {
  assert.equal(guard.blocked({...page,guest:{},url:"https://course.example/units?id=7"},{action,ref:"p3-2"}),true);
  assert.equal(guard.blocked({url:"https://course.example/library"},{action,ref:"p3-2"}),false);
 }
 for (const action of ["read","inspect","capture","status","more","tabs","frame_read","document","links","scroll"])
  assert.equal(guard.blocked(page,{action}),false);
 assert.equal(guard.blocked(page,{action:"close_tab"}),false);
 guard.deny(page,"close");
 assert.equal(guard.blocked(page,{action:"close_tab"}),true);
 assert.equal(guard.blocked({...page,guest:{}},{action:"close_tab"}),false);
});
test("foreground checks apply to live surface operations, file work is addressed separately",()=>{
 for(const action of ["selection","run","cursor","state","layout"])
   assert.ok(needsForeground({action}),action);
 for(const action of ["read","outline","links","fulltext","search","list","history","read_many","batch","create","trash","rollback"])
   assert.equal(needsForeground({action,path:"Ok.md"}),false);
});
test("a risky overwrite is reviewed once even with the viewer off and refuses a retry",async()=>{
 const view=getView(),file={path:"Result.md"};
 view.plugin.settings.permissionMode="workspace-write";
 view.app.vault.getAbstractFileByPath=()=>file;
 view.app.vault.read=async()=>"原始课件的很多文字".repeat(340);
 let calls=0;view.requestWriteConfirmation=async()=>{calls++;return false};
 const run={context:{workspacePath:"X:\\Vault",permissionMode:"workspace-write",useObsidianVault:true}};
 const change=content=>view.executeWorkspaceTool("write_file",{path:file.path,content},run);
 assert.ok((await change("gone")).error);assert.equal(calls,1);assert.ok(run.vaultWriteDenied);
 assert.ok((await change("try again")).error);assert.equal(calls,1);
 run.vaultWriteDenied=false;
 view.app.vault.read=async()=>"Cookie: SYNTHETIC";
 assert.equal((await change("x")).code,"protected");assert.equal(calls,1);
});
