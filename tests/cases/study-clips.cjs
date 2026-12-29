"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {noteSections,clipMarkdown,appendClip}=require("../../src/core/study/clips.js");
test("add only under the selected repeated heading without touching descendants, frontmatter, comments or EOL",()=>{
 const parts=["---","tags: [ML]","# Not a heading","---","# 大纲","## 复习","原文","### 其他","图表","## 复习","手写","<!--","## 隐藏","-->","~~~","## 代码","~~~","## 休息","原文",""];
 for(const eol of ["\n","\r\n"]){
  const text=parts.join(eol),{sections,closed}=noteSections(text);assert.equal(closed,true);
  assert.deepEqual(sections.map(i=>i.line),[5,6,8,10,18]);
  assert.equal(appendClip(text,"检查\n敛散性",sections[1]),text.replace("### 其他",eol+"检查"+eol+"敛散性"+eol+eol+"### 其他"));
  assert.equal(appendClip(text,"检查",sections[3]),text.replace("## 休息",eol+"检查"+eol+eol+"## 休息"));
  assert.equal(appendClip(text,"检查",{line:1,title:"复习"}),null);
 }
 assert.equal(appendClip("---\ntags: []\n","oops"),null);
 assert.equal(appendClip("~~~\nMath\n","oops"),null);
 assert.equal(appendClip("<!--\n","oops"),null);
 assert.equal(appendClip("","正文"),"正文\n");
});
test("study cards and review items use regular Markdown and preserve multiline source",()=>{
 assert.equal(clipMarkdown("A\n\n$B$","card","结论"),"> [!question]- 结论\n>\n> A\n>\n> $B$");
 assert.equal(clipMarkdown("A\n[[定义]]","review","题 2"),"- [ ] 题 2\n    A\n    [[定义]]");
 assert.equal(clipMarkdown("A","review"," "),null);
 assert.equal(clipMarkdown("<% macro %>","plain"),null);
 assert.equal(clipMarkdown("password: example-999","plain"),null);
 assert.equal(clipMarkdown("{{date}}","plain"),"{{date}}");
});
