"use strict";
const {assert,test}=require("../fixture.cjs");
const {validWindowAction,windowTool,overlapReport,intersect}=require("../../src/core/window-tools.js");
const {actionTools,callActionTool}=require("../../src/core/action-channel.js");

test("window actions are scoped and require a current observation and bounded input",()=>{
 const ok=[{action:"get_window_state"},{action:"get_active_view"},{action:"screenshot",scope:"window"},
  {action:"screenshot",viewId:"o3",x:3,y:0,width:210,height:430},
  {action:"mouse_click",shotId:"o1-s5",x:44,y:42},{action:"mouse_double_click",shotId:"o2-s2",x:5,y:8},
  {action:"mouse_hover",ref:"ui1-3"},{action:"scroll",dy:430,viewId:"o1"},
  {action:"mouse_drag",x:10,y:30,toX:50,toY:80,shotId:"o1-s1"},
  {action:"keyboard_press",key:"PageDown"},{action:"keyboard_type",text:"plain text",ref:"ui1-1"},
  {action:"wait_for_change",version:"r2",timeout:800},{action:"split",direction:"vertical"},{action:"switch_view",viewId:"o7"}];
 for(const a of ok){
  assert.ok(windowTool(true,true).inputSchema.properties.action.enum.includes(a.action));
  assert.ok(validWindowAction(a,true,true),JSON.stringify(a));
  assert.ok(!validWindowAction({...a,app:"Other"},true,true));
 }
 for(const arg of [{action:"mouse_click",x:1,y:1},{action:"keyboard_type",ref:"ui2-3",text:"token=secret123"},
   {action:"keyboard_press",key:"Ctrl+V"},{action:"keyboard_press",key:"Enter"},{action:"mouse_drag",shotId:"s1",x:32,y:78,toX:-5,toY:22},
   {action:"screenshot",scope:"desktop"},{action:"screenshot",selector:"input"},{action:"mouse_click",ref:"button"},
   {action:"wait_for_change",version:"r23",timeout:80000},{action:"screenshot",x:1},{action:"switch_view",viewId:"../abc"}])
  assert.ok(!validWindowAction(arg,true,true),JSON.stringify(arg));
 assert.ok(!validWindowAction(ok[2],true,false));
 assert.ok(!validWindowAction(ok.find(a=>a.action==="keyboard_type"),false,true));
});
test("Tufte comparison distinguishes touching edges, clipping and positive intersection",()=>{
 const a={x:5,y:0,width:180,height:95};
 assert.equal(intersect(a,{...a,y:95}),null);
 assert.deepEqual(intersect(a,{...a,y:90}),{x:5,y:90,width:180,height:5});
 const result=overlapReport([a,{...a,y:85},{...a,y:230,x:40}],{x:0,y:0,width:200,height:320});
 assert.equal(result.overlaps.length,1);assert.equal(result.overlaps[0].height,10);
 assert.deepEqual(result.clipped,[3]);
});
test("Computer Use registers only with a valid task capability",async()=>{
 const b={current:()=>true,localOnly:true,windowTool:windowTool(false,true),callComputer:async a=>({ok:a.action})};
 assert.equal(actionTools(b)[0].name,"obsidian_computer");
 assert.equal((await callActionTool(b,"obsidian_computer",{action:"get_window_state"})).ok,"get_window_state");
 b.current=()=>false;assert.deepEqual(actionTools(b),[]);
 assert.ok((await callActionTool(b,"obsidian_computer",{})).error);
});
