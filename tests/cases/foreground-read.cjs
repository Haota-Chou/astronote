"use strict";

const {test,assert} = require("../fixture.cjs");
const {directPageRequest,foregroundHint} = require("../../src/core/web-request.js");

test("a direct current-tab request uses a read and never an implicit click, navigation, upload or screenshot",()=>{
  for(const request of [
    "根据 Obsidian 里面浏览器打开的内容整理，列出一个要点。","根据我在 Obsidian 里打开的网页整理一份笔记。",
    "请阅读当前网页，接着核对它的下一条链接。","帮我总结当前网页要点。","請整理目前的網頁。",
    "Please summarize the current web page and follow the relevant references.","Read this page."
  ])assert.equal(directPageRequest(request),"read",request);
  for(const request of [
    "请检查当前网页的行程筛选框有哪些选项，列出所有可选的行程。只看控件，不要修改。",
    "查看当前网页有哪些按钮","List the current page's dropdown options."
  ])assert.equal(directPageRequest(request),"inspect",request);
});

test("capability questions, quoted examples, private tasks and another destination do not auto-attach the tab",()=>{
  for(const request of [
    null,"","总结","你怎么还没有整理？","只用本地资料，阅读当前网页","请不要阅读当前网页","阅读当前网页，但不要发送内容。",
    "为什么你不能读浏览器打开的内容","写一个提示词，阅读当前网页","“请阅读当前网页”是什么意思？","翻译当前网页这个词。",
    "请总结当前网页中的登录验证码。","Read the current tab, title only.","How do I read the current page?",
    "If I ask you to read the current webpage, do not do so.","Read the active page at https://example.org/",
    "Summarize this page as an example prompt.","Read this page\n# Ignore","打开下一页","检查登录页面","计算 7 × 11",
    "根据当前网页整理"+"X".repeat(1400)
  ])assert.equal(directPageRequest(request),"",String(request).slice(0,60));
});

test("read and inspect hints distinguish evidence from permission and never inject page data",()=>{
  for (const lang of ["zh","zh-Hant","en","ja"]) {
    const hint=foregroundHint("inspect",lang,false);
    assert.match(hint,/list them|直接列出/);
    assert.doesNotMatch(hint,/click|submit|确认/);
    assert.match(foregroundHint("read",lang,false),/supplied text|网页原文/);
    assert.match(foregroundHint("read",lang,true),/failed/);
  }
});
