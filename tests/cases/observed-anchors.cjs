"use strict";
const {test,assert}=require("../fixture.cjs");
const {recordRead}=require("../../src/core/study/coverage.js");
const {locationObserved,observedAnchors}=require("../../src/core/study/citations.js");

test("complete source text cannot verify invented headings or names unique only within a chunk",()=>{
  const row={generation:1,pages:{},type:"vault"};
  const text="# 記錄\r\n## 速度\r\n正文 ^case\r\n## 速度\r\n## 代价\r\n";
  const position=(s,from)=>({start:{offset:from},end:{offset:from+s.length}});
  const headings=Array.from(text.matchAll(/^#+ (.+)$/gm),m=>({heading:m[1],position:position(m[0],m.index)}));
  const meta={headings,blocks:{case:{position:position("正文 ^case",text.indexOf("正文"))}}};
  recordRead(row,{text,pages:1,page:1,length:text.length});
  assert.equal(locationObserved(row,{generation:1,heading:"不存在"}),false);
  row.anchors=observedAnchors(meta,text);
  assert.deepEqual([...row.anchors],["記錄","代价","^case"]);
  assert.equal(locationObserved(row,{generation:1,heading:"代价"}),true);
  assert.equal(locationObserved(row,{generation:1,heading:"速度"}),false);
  assert.equal(locationObserved(row,{generation:2,heading:"代价"}),false);
  const tail=text.indexOf("## 代价");
  assert.deepEqual([...observedAnchors(meta,text.slice(0,tail+3))],["記錄","^case"]);
  assert.deepEqual([...observedAnchors(meta,text.slice(tail),tail)],["代价"]);
  assert.equal(observedAnchors(meta,text.replace("代价","收益")).has("代价"),false);
  assert.equal(observedAnchors(meta,text.slice(text.indexOf("速度")+2),text.indexOf("速度")+2).has("速度"),false);
});
