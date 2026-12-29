"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {controlsOnly,controlTool}=require("../../src/core/tools/controls.js");
const {actionTools,callActionTool}=require("../../src/core/action-channel.js");
const {getView,I}=require("../fixture.cjs");
const {enhancedBrowserTool}=require("../../src/core/action-tools.js");
test("a controls-only instruction is scoped to the user's current viewer",()=>{
 for(const s of [
  "请检查当前网页的筛选框，列出有哪些选项。只看控件，不要修改。",
  "查看当前页面的下拉框。仅检查选项。",
  "Inspect the current page's dropdown. Controls only.",
  "List the active page options. Only inspect controls."
 ])assert.equal(controlsOnly(s),true,s);
 for(const s of [
  "检查当前网页的按钮，打开第二个。","只看控件是做什么的？","直接看我的笔记。","示例：只看控件",
  "阅读网页之前先等我确认，检查当前网页选项。只看控件。",
  "查看当前页面的下拉框，先只看控件，再对照我的笔记。",
  "查看当前网页的下拉框有哪些选项，结合课件回答。",
  "Inspect the current page's buttons and compare with my notes.",
  "Do not inspect the current page. Controls only."
 ])assert.equal(controlsOnly(s),false,s);
});
test("the controls-only tool does not advertise or execute vault, unrelated browser or computer operations",async()=>{
 let calls=0;
 const full=enhancedBrowserTool(true,true),tool=controlTool(full);
 assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),["action","frameId","offset","query"]);
 assert.deepEqual(tool.inputSchema.properties.action.enum,["inspect"]);
 assert.ok(full.inputSchema.properties.action.enum.includes("submit"));
 const touched=()=>{calls++;return {ok:true}};
 const browser={controlScope:true,tool,vaultTool:{name:"obsidian_vault"},windowTool:{name:"obsidian_computer"},
  attachmentTool:{name:"read_attachment"},current:()=>true,call:touched,callComputer:touched,callAttachment:touched,callVault:touched};
 assert.deepEqual(actionTools(browser),[tool]);
 const a=Array.from(I.getAgentToolsForPermissionMode("workspace-write",browser),t=>t.function.name);
 assert.deepEqual(a,["ask_user_question","obsidian_browser"]);
 // Verify the complete system message over both wire formats in controls-restricted.
 for (const [name,args] of [["obsidian_vault",{action:"read"}],["read_attachment",{}],
  ["obsidian_browser",{action:"click"}],["obsidian_computer",{action:"screenshot"}]]) {
   assert.ok((await callActionTool(browser,name,args)).error,name);
 }
 const view=getView();
 for(const name of ["search_files","list_files","read_file","read_range","write_file"]){
  const result=await view.executeWorkspaceTool(name,{},{context:{permissionMode:"workspace-write"},browser});
  assert.equal(result.code,"controls_only");
 }
 assert.equal(calls,0);
 assert.deepEqual(await callActionTool(browser,"obsidian_browser",{action:"inspect"}),{ok:true});
 assert.equal(calls,1);
});
