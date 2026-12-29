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

const { optionEvidence } = require("../../src/core/web-request.js");
const { verifyLabels, observedLabels, controlsPacket } = require("../../src/core/tools/controls.js");
test("the visible correction is a transient source, never hidden chat text or a user answer",()=>{
 const prompt="请列出当前网页的船期选项。只看控件。";
 const field={kind:"select",label:"班次",options:["东海二号","南岛五号"],frameId:"f0",enabled:true,rect:{x:80},ref:"a1-1"};
 const data={contentType:"controls_only",controls:[field]};
 const evidence=optionEvidence(prompt,data);
 const session={controlScope:true,current:()=>true,optionEvidence:evidence};
 const msg={content:"东海二号、南岛六号"},saved=JSON.stringify(msg);
 verifyLabels(session,msg);assert.deepEqual(observedLabels(msg),{label:field.label,options:field.options});
 assert.equal(JSON.stringify(msg),saved);
 for(const other of [{current:()=>false},{controlScope:false},{optionEvidence:null}]){
  const temp={...msg};verifyLabels({...session,...other},temp);
  assert.equal(observedLabels(temp),undefined);
 }
 for(const other of [{content:"南岛五号、东海二号"},{questionSpec:{}},{content:""}]){
  const temp={...msg,...other};verifyLabels(session,temp);assert.equal(observedLabels(temp),undefined);
 }
 assert.equal(observedLabels(JSON.parse(saved)),undefined);
 assert.equal(optionEvidence(prompt,{...data,partial:true}),null);
 assert.equal(optionEvidence(prompt,{...data,next:{offset:5}}),null);
 assert.equal(optionEvidence(prompt,{...data,controls:[{...field,optionsPartial:true}]}),null);
 assert.equal(optionEvidence(prompt,{...data,controls:[{...field,options:["<u>","B"]}]}),null);
 const packet=controlsPacket(session,data);
 assert.deepEqual(packet.controls,[{kind:field.kind,label:field.label,options:field.options}]);
 assert.equal(controlsPacket(null,data),data);
 assert.equal(controlsPacket({...session,optionEvidence:null},data),data);
 assert.equal(controlsPacket(session,{...data,controls:[field,{kind:"button",label:"检查"}]}).controls.length,2);
 assert.deepEqual(data.controls[0].rect,{x:80});
});

test("only a verbatim dropdown echo may be typeset as a list, preserving requested formats",()=>{
 const {listedChoices}=require("../../src/core/web-request.js");
 const prompt="请列出当前网页的船期选项。只看控件。";
 const field={kind:"select",label:"班次",options:["南岛","西岛"]};
 const session={current:()=>true,controlScope:true,optionEvidence:optionEvidence(prompt,{contentType:"controls_only",controls:[field]})};
 const answer=JSON.stringify({controls:[field]});
 const literal="`班次`\n\n- `南岛`\n- `西岛`";
 for(const calls of [[],undefined])assert.equal(listedChoices(session,0,calls,answer),literal);
 for(const q of [answer.replace("南岛","南岸"),answer+"说明",answer.slice(0,-1)+',"extra":"important"}',JSON.stringify({controls:[field,field]}),"[]","{}","null"])
  assert.equal(listedChoices(session,0,[],q),"",q);
 for(const other of [{controlScope:false},{current:()=>false},{optionEvidence:{...session.optionEvidence,prompt:prompt+"返回 JSON。"}}])
  assert.equal(listedChoices({...session,...other},0,[],answer),"");
 assert.equal(listedChoices(session,0,[{name:"ask_user_question"}],answer),"");
 assert.equal(listedChoices(session,1,[],answer),"");
});
