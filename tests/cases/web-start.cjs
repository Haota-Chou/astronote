"use strict";

const { assert, test } = require("../fixture.cjs");
const { webGuidance, webStartHint, bookmarkLookup, autoGuide, validAutoAction } = require("../../src/core/web-intent.js");
const { bookmarkEntries } = require("../../src/infrastructure/web-open.js");

test("an empty web viewer explains how to recover without starting a search or disclosing a note", () => {
  for (const lang of ["zh", "zh-Hant", "en", "de"]) {
    const hint = webStartHint(lang);
    for (const step of ["obsidian_browser", '"action":"search"', "open", "visit", "tabs", "find"]) {
      assert.ok(hint.includes(step), step);
    }
    assert.doesNotMatch(hint, /https?:|Python|course|课程|官网首页/i);
    assert.doesNotMatch(webStartHint(lang, true), /[{}"]|<URL>/);
    assert.match(webStartHint(lang, true), /search/);
  }
});

test("personal bookmark references are distinct from public topics about bookmarks", () => {
  for (const question of ["查一下我在 Obsidian 书签里保存的资料", "打开书签中的项目", "搜索我的书签", "看看書籤裡的文檔",
    "find the page in my bookmarks", "Check my Obsidian bookmarks for a demo"]) {
    assert.ok(bookmarkLookup(question), question);
  }
  for (const topic of ["在网上搜索 Obsidian 书签使用教程", "网页书签管理器", "书签中文教程", "搜索书签中心的帮助", "某网站的书签功能", "搜索书签同步插件",
    "Where is the Bookmarks menu?", "open https://docs.example.org/my-bookmarks", undefined]) {
    assert.equal(bookmarkLookup(topic), false, String(topic));
  }
});

test("local entry guidance never embeds a private bookmark title in tool instructions", () => {
  const request = "找我书签里的 UNTRUSTED-SAVED-ENTRY";
  for (const lang of ["zh","en","zh-Hant"]) {
    const guide = webGuidance(request, lang);
    assert.match(guide, /"action":"find"/);
    assert.match(guide, /"action":"open"/);
    assert.doesNotMatch(guide, /UNTRUSTED-SAVED-ENTRY|书签标题关键词|<bookmark keywords>/);
    assert.ok(guide.startsWith(autoGuide));
    assert.doesNotMatch(webGuidance(request,lang,true), /[{}"]|UNTRUSTED-SAVED-ENTRY/);
    assert.match(webGuidance(request+" https://example.org/demo",lang), /"action":"visit"/);
  }
});

test("a misdirected personal lookup can use local URL bookmarks without reading notes or pages", () => {
  const asked = [];
  const view = { app: { internalPlugins: { getPluginById(id) {
    asked.push(id);
    return {instance:{items:[
      {type:"group",items:[{type:"url",title:"评测报告",url:"https://lab.example.org/report"}]},
      {type:"url",title:"评测报告",url:"javascript:void(0)"},
      {type:"file",title:"评测报告",path:"private.md"},
      {type:"url",title:"评测报告",url:"http://127.0.0.1/private"}
    ]}};
  }}}};
  assert.deepEqual(bookmarkEntries(view, "我在书签里保存的评测报告"), [
    {source:"bookmark",title:"评测报告",url:"https://lab.example.org/report"}
  ]);
  assert.deepEqual(asked, ["bookmarks"]);
  assert.deepEqual(bookmarkEntries({app:{}}, "missing"), []);
});

test("bookmark and no-page recovery leave the normal search and visit contracts intact", () => {
  for (const action of ["search","find"]) {
    for (const query of ["", " ", "https://example.org", "x@example.org", "token=OMITTED"]) {
      assert.equal(validAutoAction({action,query}),false);
    }
    assert.ok(validAutoAction({action,query:"书签同步使用手册"}));
  }
  assert.strictEqual(webGuidance("查公开新闻","en",true),autoGuide);
  assert.ok(validAutoAction({action:"visit",url:"https://docs.example.org/"}));
});

test("a request for the current page keeps the read instruction and the stop boundary", () => {
  for (const prompt of ["读一下当前页", "read this web page", "Find an online reference"]) {
    const guide = webGuidance(prompt,"en");
    assert.match(guide, /"action":"read"/);
    assert.match(guide, /"action":"search"/);
    assert.doesNotMatch(guide, /"action":"find"/);
    assert.match(guide, /Stop at sign-in/);
  }
});
