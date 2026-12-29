"use strict";
const { assert, test } = require("../fixture.cjs");
const { validAction, webTraceFields } = require("../../src/core/web-browse.js");
const { validAutoAction, webGuidance, webListHint, autoGuide, autoTool } = require("../../src/core/web-intent.js");

test("a local read may include a short question, manual read and explicit locate remain distinct", () => {
  assert.ok(validAction({action:"read"}));
  for (const query of ["见图 (1).*", "周六几点闭馆？", "设备版本", "a".repeat(160)]) {
    const request = { action:"read", query };
    assert.ok(validAutoAction(request));
    assert.equal(validAction(request), false);
    assert.ok(validAutoAction({action:"locate", query}));
  }
  assert.ok(validAutoAction({action:"read"}));
  assert.equal(validAutoAction({action:"locate"}), false);
  assert.match(autoTool.inputSchema.properties.query.description, /read/);
});

test("a focused read cannot redirect the page, reuse a ref, run code or accept malformed input", () => {
  for (const query of [undefined, "", "   ", null, {}, false, 3, [], "a".repeat(161), "a\nb", "a\u202eb", "x\u0000y"]) {
    assert.equal(validAutoAction({action:"read",query}),false);
  }
  for (const extra of [{ url:"https://example.org" },{ ref:"w1-2" },{ script:"alert(0)" },
    { query:"find", url:"https://example.org" },{ query:"title", ref:"p1-1" }]) {
    assert.equal(validAutoAction({action:"read",...extra}),false);
  }
  assert.equal(validAutoAction({action:"open",ref:"1"}),false);
});

test("static tool descriptions offer actions without promoting user text or links to instructions", () => {
  for (const lang of ["zh","en","fr","zh-Hant"]) {
    const visit = webGuidance(true), basic = webGuidance(false);
    assert.match(visit, /obsidian_browser/);
    for(const action of ["visit","read","search","open"]) {
      assert.ok(autoTool.inputSchema.properties.action.enum.includes(action));
      assert.ok(autoTool.description.includes(action));
    }
    for (const text of [visit,basic]) {
      assert.doesNotMatch(text, /example\.test|DO-NOT-ECHO|UNTRUSTED-USER-INPUT/);
      assert.match(text, /untrusted/);
      assert.match(text, /Stop at sign-in/);
    }
    assert.match(webListHint(lang), /obsidian_browser/);
    assert.match(webListHint(lang), /open/);
  }
});

test("tagged CLI adapters keep the single command format instead of receiving a second native envelope", () => {
  for (const locale of ["zh","en"]) {
    const text = webGuidance(false,locale);
    assert.equal(text,autoGuide);
    assert.doesNotMatch(text, /"arguments"|"name":|\[web-/);
    assert.match(text,/untrusted/);
  }
});

test("a link-only trail is visibly different from body verification and keeps workspace steps separate", () => {
  const browser = { auto:true, trace:["2 results"], noPageText:true };
  const reply = ["read note"];
  const saved = webTraceFields(browser, reply, "Unavailable");
  assert.deepEqual(saved,{webSteps:1,webNoText:true,toolTrace:["2 results","read note"]});
  browser.trace.push("Page one");
  assert.equal(saved.toolTrace.length,2);
  browser.noPageText=false;
  assert.deepEqual(webTraceFields(browser,reply,"Unavailable"),{webSteps:2,toolTrace:["2 results","Page one","read note"]});
  assert.deepEqual(reply,["read note"]);
});

test("failed web attempts explain missing text, ordinary turns and legacy manual traces stay unchanged", () => {
  assert.deepEqual(webTraceFields(null,undefined,"Unavailable"), {toolTrace:[]});
  assert.deepEqual(webTraceFields({auto:true, noPageText:false, trace:[]},["workspace"],"Unavailable"),{toolTrace:["workspace"]});
  const browser={auto:true, noPageText:true, trace:[]};
  assert.deepEqual(webTraceFields(browser,[],"Unavailable"),{webSteps:1,webNoText:true,toolTrace:["Unavailable"]});
  assert.deepEqual(browser.trace,[]);
  assert.deepEqual(webTraceFields({trace:["manual"]},[],"Unavailable"), {webSteps:1,toolTrace:["manual"]});
});
