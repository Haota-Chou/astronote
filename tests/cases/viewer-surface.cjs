"use strict";

const {assert,test} = require("../fixture.cjs");
const {validEnhancedAction,enhancedBrowserTool}=require("../../src/core/action-tools.js");

test("bounded frames, region, pointer, keyboard and scroll actions only",()=>{
 const schema=enhancedBrowserTool(true).inputSchema.properties;
 for (const a of [{action:"frames"},{action:"tree",frameId:"f2"},{action:"frame_read",frameId:"f9",offset:8100},
   {action:"capture",mode:"full"},{action:"capture",ref:"a2-1"},{action:"capture",x:1,y:2,width:120,height:180},{action:"capture",frameId:"f10"},
   {action:"scroll",y:5000},{action:"scroll",dy:-640,frameId:"f3"},
   {action:"hover",ref:"a7-1"},{action:"double_click",ref:"a7-1"},
   {action:"click",shotId:"s1",x:42,y:234},{action:"drag",shotId:"s2",x:1,y:1,toX:2,toY:4},
   {action:"press",key:"ArrowRight",ref:"a2-2"},{action:"press",key:"Control+End"}]){
  assert.ok(schema.action.enum.includes(a.action));
  assert.equal(validEnhancedAction(a,"",true),true,JSON.stringify(a));
  assert.ok(!validEnhancedAction({...a,execute:true},"",true));
  if (a.shotId || a.action==="capture")assert.ok(!validEnhancedAction(a,"",false));
 }
 for (const a of [{action:"capture",frameId:"u2"},{action:"capture",width:100},{action:"capture",mode:"full",ref:"a1-1"},
   {action:"capture",x:-1,y:2,width:8,height:9},{action:"click",x:3,y:4},{action:"drag",shotId:"s1",x:1,y:2},
   {action:"press",key:"Control+V"},{action:"press",key:"Enter"},{action:"press",key:"Alt+F4"},
   {action:"scroll",dy:Infinity},{action:"scroll",dy:23,y:3},{action:"frame_read",frameId:"../x"},{action:"inspect",frameId:"#foo"}])
   assert.equal(validEnhancedAction(a,"",true),false,JSON.stringify(a));
});
