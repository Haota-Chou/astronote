"use strict";

const { assert, test } = require("../fixture.cjs");
const { webGuidance, webStartHint, autoGuide, validAutoAction } = require("../../src/core/web-intent.js");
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

test("bookmark names and online discovery remain distinct explicit tool arguments", () => {
  for(const action of ["search","find"]) {
    const args={action,query:"书签里的参考资料"};
    assert.ok(validAutoAction(args,"Find public articles on bookmarks"));
    assert.ok(validAutoAction(args,"查阅我的书签"));
    assert.doesNotMatch(webGuidance(),/书签里的参考资料/);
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
    for (const query of ["", " ", "\n", "\u0000"]) {
      assert.equal(validAutoAction({action,query}),false);
    }
    assert.ok(validAutoAction({action,query:"书签同步使用手册"}));
    for(const query of ["https://example.org","@scope/pkg","decorator=value"])assert.ok(validAutoAction({action,query}));
    if(action==="search")assert.equal(validAutoAction({action,query:"token=OMITTED"}),false);
  }
  assert.strictEqual(webGuidance(false),autoGuide);
  assert.ok(validAutoAction({action:"visit",url:"https://docs.example.org/"}));
});

test("guidance honors the configured mode independently of topic",()=>{
  assert.equal(webGuidance(false),autoGuide);
  assert.match(webGuidance(true),/Stop at sign-in/);
  assert.match(webGuidance(false),/Stop at sign-in/);
});
