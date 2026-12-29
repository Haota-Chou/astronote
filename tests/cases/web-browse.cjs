"use strict";

const { test, assert } = require("../fixture.cjs");
const { safeLink, pickControls, validAction } = require("../../src/core/web-browse.js");

const open = "https://learn.example.edu/course/21/home?unit=1";

test("ordinary cross-site links are readable, login, credential and executable targets are excluded", () => {
  assert.equal(safeLink(open,"../chapter/3"),"https://learn.example.edu/course/chapter/3");
  assert.equal(safeLink(open,"/lesson?id=44#part"),"https://learn.example.edu/lesson?id=44#part");
  for (const href of ["https://other.example/course","/chapter?token=words","/admin/purchase","/la%79out/%64elete?x=1",
    "/next?redirect=http%3a%2f%2fother.example","/next?do=checkout","/%E5%88%A0%E9%99%A4"])
    assert.equal(safeLink(open,href),new URL(href,open).href);
  for (const href of [null,"", "javascript:alert(1)", "file:///file", "obsidian://open", "mailto:info@example.org",
    "//learn.example.edu:8000/course", "http://learn.example.edu/lesson","https://u:pass@learn.example.edu/",
    "/sign-out","/chapter?access_token=never","/session/login","/download/file.pdf","/plugin.exe",
    "/x?foo=%252Flogout", "#", open]) assert.equal(safeLink(open,href),null,String(href));
});

test("the tool accepts only short-lived IDs and enumerated reading operations", () => {
  for (const arg of [{action:"read"},{action:"open",ref:"p2-3"},{action:"scroll_down"},{action:"next"},{action:"more"},{action:"previous"}]) assert.ok(validAction(arg));
  for (const arg of [null,[],{}, {action:"open",ref:"http://bad"},{action:"open",ref:"foo"},{action:"open",ref:"#css"},
    {action:"next",script:"..."},{action:"read",url:open},{action:"click"},{action:"login"},{action:"scroll_down",ref:"p1-1"}]) assert.equal(validAction(arg),false);
});

test("ordinary labels remain visible without granting form submission or unsafe navigation", () => {
  const picked=pickControls(open,[
    {label:"章节一",href:"/unit/1"},{label:"章节一",href:"/unit/1"},{label:"付款",href:"/unit/3"},
    {label:"Next",button:true},{label:"立即交卷",button:true},{label:"next",href:"/logout"},
    {label:"下一章",href:"https://evil.example"} ,{label:"next",button:true,href:"javascript:run()"},
    {label:"第 2 章　基本概念",href:"/chapter/2"}
  ]);
  assert.deepEqual(picked.map(t=>t.label),["章节一","付款","Next","立即交卷","下一章","第 2 章 基本概念"]);
  assert.equal(picked[2].kind,"next");
  assert.equal(picked[3].kind,"control");
  assert.equal(picked[5].kind,"chapter");
});
