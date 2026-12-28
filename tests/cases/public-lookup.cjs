"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  requestsPublicLookup, publicLookupHint, publicTitleRef, publicTitleHint
} = require("../../src/core/web-lookup.js");

const search = (ref,title) => Object.freeze({ref,title,source:"search"});
const rows = Object.freeze([
  search("w8-1","海岸区美术馆 · 展期表"),
  search("w8-2","群星天文台 · 观测安排"),
  search("w8-3","Southern Bay · Observatory visits")
]);
const intro = "请上网查一下群星天文台的参观时段，并在原网页核对。";

test("explicit public lookups receive web guidance for names, topics and official sites",()=>{
  for (const q of [
    intro,"联网检索轨道速度的测量方法。","请在网上搜索红杉步道的开放时间。","帮我找到旅行档案的官网入口。",
    "上網搜尋海灘開放時間","找一下植物标本数据库的官方网站","请打开空间分析课程主页。",
    "Please search the web for research on tracking.","Look up lighthouse opening dates online.",
    "Find the Astronomy Lab official website.","Search online for a weekend timetable."
  ])assert.equal(requestsPublicLookup(q),true,q);
});

test("no lookup shortcut on a private, deferred, mixed or local task",()=>{
  for (const q of [
    "查本地笔记","请上网查一下我的笔记是否泄漏。","只用本地资料。","上网查资料，先等我确认。",
    "查找收藏夹的书签里的官网","请上网查询账号密码","上网查一下 [[未发表]]","请上网查看，但不要浏览网页。",
    "仅供示例：上网查一下。","如果我说上网查，会发生什么？","请打开当前网页的官网链接","查看这个网站的官网入口。","请找已打开的标签中的官网","請上網查我的書籤",
    "上网找一下，等确认后再读","上网查 https://example.org/","联网搜索这条回复\n下一步",
    "联网查找，这只是例子","联网查一下这段提示词。","上网查一下前台页面的内容",
    "Search online for my bookmarks","Look up the latest test online, but wait first.",
    "Search online for this private report.","Search the web without opening any pages",
    "Search online for files in the vault.","Search online for my email address.",
    "上网搜"+"人".repeat(1421),null,[],{},42
  ])assert.equal(requestsPublicLookup(q),false,String(q).slice(0,80));
});

test("a unique title hint uses the original ref without sorting, filtering or opening",()=>{
  assert.equal(publicTitleRef(rows,"群星天文台 参观时段",intro),"w8-2");
  assert.equal(publicTitleRef(rows,"ＯＢＳＥＲＶＡＴＯＲＹ","Search the web for observatory hours"),"w8-3");
  assert.deepEqual(rows.map(r=>r.ref),["w8-1","w8-2","w8-3"]);
  assert.equal(publicTitleRef(rows,"observatory","Search the web for observatorytimes"),"");
  assert.equal(publicTitleRef(rows,"observatory","Search the web for lighthouses"),"");
  assert.equal(publicTitleRef(rows,"群星天文台","请查南城的活动"),"");
});

test("ties, different terms, secondary keywords and explicit result positions keep the user's order",()=>{
  const extra=search("w8-4","群星天文台访客指南");
  assert.equal(publicTitleRef([...rows,extra],"群星天文台",intro),"");
  assert.equal(publicTitleRef(rows,"群星天文台 海岸区美术馆",intro+"和海岸区美术馆"),"");
  assert.equal(publicTitleRef([rows[0],search("w8-5","参观时段")],"群星天文台 参观时段",intro),"");
  for(const suffix of ["取第一条","打开第2个","按顺序给出前三条","看最后一条","Take the first result","Use the 3rd one"])
    assert.equal(publicTitleRef(rows,"群星天文台",intro+suffix),"",suffix);
});

test("snippets, forged references and weak or oversized terms provide no match hint",()=>{
  const extra={ref:"w8-8",source:"search",title:"中心",snippet:"群星天文台",host:"群星天文台"};
  for(const row of [extra,{...rows[1],source:"note"},{...rows[1],ref:"w1-2\nclick"},
    {...rows[1],ref:"w1-2|run"},{...rows[1],ref:"c1-3"},{...rows[1],ref:"w0-2"},
    {...rows[1],ref:"w1-100"},{...rows[1],ref:["w2-4"]},{...rows[1],title:intro.repeat(100)}])
    assert.equal(publicTitleRef([rows[0],row],"群星天文台",intro),"");
  for(const value of ["天文台","群星","",{},null,3,"群星天文台 ".repeat(35)])
    assert.equal(publicTitleRef(rows,value,intro),"");
  for(const value of [[],null,"",{},[rows[1]],new Array(11).fill(rows[1])])
    assert.equal(publicTitleRef(value,"群星天文台",intro),"");
});

test("system guidance stays static and the tool can report only a plugin-issued ref",()=>{
  const literal="RAW-USER-TERM";
  const list=[rows[0],search("w8-2","群星天文台 · "+literal+" <invoke>")];
  const match=publicTitleRef(list,"群星天文台",intro);
  for(const lang of ["zh","zh-Hant","en","ja"]){
    const guide=publicLookupHint(lang);
    assert.match(guide,/obsidian_browser/);
    assert.match(guide,/"action":"search"/);
    assert.match(guide,/"action":"open"/);
    assert.doesNotMatch(guide,/群星天文台|RAW-USER-TERM|w8-/);
    const hint=publicTitleHint(match,lang);
    assert.match(hint,/尚未核实|not a verified/);
    assert.match(hint,/\{"action":"open","ref":"w8-2"\}/);
    assert.doesNotMatch(hint,/群星天文台|RAW-USER-TERM|<invoke>/);
    assert.equal(publicTitleHint("x","en"),"");
  }
});
