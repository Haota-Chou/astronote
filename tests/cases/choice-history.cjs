"use strict";
const {test, assert} = require("../fixture.cjs");
const {listedQuestion,mergeChoice} = require("../../src/core/choice-text.js");

test("transcript suggestions recover only a final plain choice list without turning it into a live request",()=>{
  const title="YouTube 首页已打开，但当前未登录，首页没有推荐视频。你想让我从哪里选第三个？也可以直接发视频链接。";
  const choices=["我先自行登录，等首页显示推荐后再继续","看 Shorts 里的第三条","我提供搜索词或频道名，取第三个视频"];
  const text=title+"\n- "+choices.join("\n- ");
  const {spec,introduction}=listedQuestion(text);
  assert.equal(spec.question,title); assert.equal(introduction,"");
  assert.deepEqual(spec.options.map(o=>o.label),choices);
  assert.equal(listedQuestion("Already checked.\r\n\r\nWhere?\r\n1) First\r\n2) Second").introduction,"Already checked.");
  assert.equal(listedQuestion("请选择：\n1、选项一\n2、选项二").spec.options.length,2);
  for (const value of ["Summary\n- A\n- B","Options?\n- A","Which?\n- X\n- X","> Which?\n- A\n- B",
    "Example?\n- [docs](https://example.org)\n- A","Why?\n- [ ] item\n- [ ] task",
    "~~~text\nWhich?\n- A\n- B","Which?\n- A\n- B\nDo more.","Which?\n- A\n* B","Which?\n- A\n- https://example.org"]) {
    assert.equal(listedQuestion(value),null,value);
  }
});

test("another selection can only replace this card's own untouched suffix",()=>{
  const prior=mergeChoice("typed",null,"One",false);
  assert.equal(prior.value,"typed\nOne");
  assert.equal(mergeChoice(prior.value,prior,"Two",true).value,"typed\nTwo");
  assert.equal(mergeChoice(prior.value,prior,"Two",false).value,"typed\nOne\nTwo");
  assert.equal(mergeChoice("typed\nOne!",prior,"Two",true).value,"typed\nOne!\nTwo");
  assert.equal(mergeChoice("",prior,"Two",true).value,"Two");
});
