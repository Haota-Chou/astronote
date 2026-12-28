"use strict";

const { test, assert } = require("../fixture.cjs");
const { asksToBrowse, excluded, travel, safeLink, pickControls, validAction } = require("../../src/core/web-browse.js");

const open = "https://learn.example.edu/course/21/home?unit=1";

test("a request to browse the open tab is not mistaken for a static quote", () => {
  for (const s of [
    "为什么，我想要你能自动浏览obsidina内开启的网页", "自动浏览 Obsidian 内打开的网页并整理课程",
    "沿课程目录逐章阅读", "帮我翻到下一页", "把这门课所有可能会考的计算题全部总结出来",
    "Browse this site and follow the course links", "瀏覽目前網頁的各章節"
  ]) assert.ok(asksToBrowse(s),s);
  for (const s of ["普通问题","搜索笔记","提取当前网页", "帮我根据 Obsidian 里面浏览器打开的内容整理一份课程笔记",
    "不需要自动浏览这个网页","翻译成英文","总结当前笔记", "Don't browse the site", "阅读笔记的下一节"])
    assert.equal(asksToBrowse(s),false,s);
  for (const s of ["别读取网页", "只发问题","不需要联网浏览","Do not use this page"]) assert.ok(excluded(s),s);
});

test("page movement requires a concrete reading request, not instructions from a page", () => {
  for (const s of ["请总结当前网页","为什么，我想要你能自动浏览obsidina内开启的网页", "不要翻页，只整理这一段", "How do I scroll to the next page?"]) assert.equal(travel(s),"read",s);
  assert.equal(travel("从这个目录开始逐章阅读，梳理重点"),"course");
  assert.equal(travel("读完这门课全部章节，整理复习笔记"),"course");
  assert.equal(travel("请进入下一章，讲一下它的主要结论"),"next");
  assert.equal(travel("向下滚动看看"),"scroll_down");
  assert.equal(travel("Read all chapters in this course"),"course");
  assert.equal(travel("请完整阅读当前网页，检查最后一段"),"full");
  assert.equal(asksToBrowse("请完整阅读当前笔记"),false);
  assert.equal(travel("今天几点上课？"),"read");
  assert.equal(travel("下课后怎么练习"),"read");
});

test("browser accepts rendered, same-origin links but refuses unsafe and private targets", () => {
  assert.equal(safeLink(open,"../chapter/3"),"https://learn.example.edu/course/chapter/3");
  assert.equal(safeLink(open,"/lesson?id=44#part"),"https://learn.example.edu/lesson?id=44#part");
  for (const href of [null,"", "javascript:alert(1)", "file:///file", "obsidian://open", "mailto:info@example.org",
    "https://evil.example/course","//learn.example.edu:8000/course", "http://learn.example.edu/lesson","https://u:pass@learn.example.edu/",
    "/sign-out", "/la%79out/%64elete?x=1","/admin/purchase", "/next?redirect=http%3a%2f%2fother.example",
    "/chapter?token=never","/next?do=checkout","/session/login","/download/file.pdf","/plugin.exe", "/%E5%88%A0%E9%99%A4",
    "/x?foo=%252Flogout", "#", open]) assert.equal(safeLink(open,href),null,String(href));
});

test("the tool accepts only short-lived IDs and enumerated reading operations", () => {
  for (const arg of [{action:"read"},{action:"open",ref:"p2-3"},{action:"scroll_down"},{action:"next"},{action:"more"},{action:"previous"}]) assert.ok(validAction(arg));
  for (const arg of [null,[],{}, {action:"open",ref:"http://bad"},{action:"open",ref:"foo"},{action:"open",ref:"#css"},
    {action:"next",script:"..."},{action:"read",url:open},{action:"click"},{action:"login"},{action:"scroll_down",ref:"p1-1"}]) assert.equal(validAction(arg),false);
});

test("navigation labels cannot grant buttons access to forms, account links or downloads", () => {
  const picked=pickControls(open,[
    {label:"章节一",href:"/unit/1"},{label:"章节一",href:"/unit/1"},{label:"付款",href:"/unit/3"},
    {label:"Next",button:true},{label:"立即交卷",button:true},{label:"next",href:"/logout"},
    {label:"下一章",href:"https://evil.example"} ,{label:"next",button:true,href:"javascript:run()"},
    {label:"第 2 章　基本概念",href:"/chapter/2"}
  ]);
  assert.deepEqual(picked.map(t=>t.label),["章节一","Next","第 2 章 基本概念"]);
  assert.equal(picked[1].kind,"next");
  assert.equal(picked[2].kind,"chapter");
});
