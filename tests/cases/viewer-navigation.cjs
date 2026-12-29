"use strict";
const {assert,test} = require("../fixture.cjs");
const {webGuidance,webStartHint,validAutoAction}=require("../../src/core/web-intent.js");
const {publicLookupHint}=require("../../src/core/web-lookup.js");
const {validEnhancedAction,enhancedBrowserTool}=require("../../src/core/action-tools.js");
const {knownSite,publicLocation,problem}=require("../../src/core/viewer.js");

test("known sites in direct requests bypass discovery without escalating mentions",()=>{
 for(const [p,u] of [
  ["在 Obsidian 里面打开哔哩哔哩网页版。","https://www.bilibili.com/"],
  ["请打开 B 站","https://www.bilibili.com/"],["打开知乎官网","https://www.zhihu.com/"],
  ["Open GitHub in Obsidian.","https://github.com/"],["访问 https://example.org/","https://example.org/"]
 ])assert.equal(knownSite(p),u,p);
 for(const p of ["B站","打开我的 GitHub 账号","如果我说打开知乎","请勿打开 B 站","我的书签里打开知乎","“打开B站”是什么意思","打开 B 站，提交评论","打开 GitHub 还是知乎？","open https://github.com/login","打开 https://a.io/?token=a","打开 https://test.org/ 然后删除","打开 https://localhost:12345/"])
   assert.equal(knownSite(p),"",p);
});
test("rules leave discovery to the model, no forced search and no arbitrary command",()=>{
 for(const lang of ["zh","en"]){
  for(const guide of [webGuidance("打开 B 站",lang,false,true),webStartHint(lang),publicLookupHint(lang)]){
    assert.doesNotMatch(guide,/先用|第一步调用|start with|first call|For a public site or topic call/i);
    assert.match(guide,/visit/);
  }
 }
 assert.ok(validAutoAction({action:"visit",url:"https://www.bilibili.com/"},"打开 B站"));
});
test("browser state never reveals signed query parameters or credentials",()=>{
 for(const s of ["https://u:p@example.org","javascript:1","data:text/plain,1","file://local","https://user@example.org/"])
  assert.equal(publicLocation(s),"");
 assert.equal(publicLocation("https://x.test/a?token=secret#pwd"),"https://x.test/a");
 assert.equal(publicLocation("https://whu.edu.cn/chapters?courseId=782&page=3&code=HIDE"),"https://whu.edu.cn/chapters?courseId=782&page=3");
 assert.doesNotMatch(publicLocation("https://docs.test/signed/eyJhbGcABCDEFGHIJ.abcdefghijk.xhtml#token=OMIT"),/OMIT|eyJ/);
});
test("typed timeouts and stale state are distinct from hard stops",()=>{
 for(const k of ["loading","stale_element","network_timeout"])assert.equal(problem(k).retryable,true);
 for(const k of ["stopped","disabled","login_required","denied","submitted","captcha","changed_tab","unexpected_navigation"])assert.equal(problem(k).retryable,false);
 assert.notEqual(problem("changed_tab").error,problem("stopped").error);
});
test("stateful navigation has a closed parameter surface",()=>{
 const schema=enhancedBrowserTool(true).inputSchema.properties;
 for (const a of [{action:"status"},{action:"bind",tabId:"t1"},{action:"wait",query:"课程目录",timeout:3500},
   {action:"new_tab",url:"https://www.bilibili.com/"},{action:"navigate",url:"https://www.zhihu.com/",tabId:"t3"},
   {action:"switch_tab",tabId:"t1"},{action:"close_tab",tabId:"t1"},{action:"forward"},{action:"reload"},{action:"read",tabId:"t7"}]){
  assert.equal(validEnhancedAction(a,"浏览",true),true,JSON.stringify(a));assert.ok(schema.action.enum.includes(a.action));
  assert.ok(!validEnhancedAction({...a,selector:"a"},"浏览",true));
 }
 for (const a of [{action:"new_tab",url:"javascript:x"},{action:"close_tab"},{action:"wait",timeout:999999},
  {action:"navigate",url:"https://login.example.org/login",tabId:"t9"},{action:"switch_tab",tabId:"../1"},{action:"read",tabId:"t1",click:true}])
  assert.ok(!validEnhancedAction(a,"",true));
});

test("a rejected address must not be retried as a site nickname, or append prose to a URL",()=>{
 const {directVisitRequest}=require("../../src/core/web-request.js");
 const {webDeclined}=require("../../src/core/web-intent.js");
 const url="https://catalog.river.test/other";
 for(const q of ["打开 "+url+"，但请勿访问，告诉我链接结构","打開 "+url+"，請勿訪問，只解釋",
   "打开 "+url+",请勿访问","Open "+url+",do not visit","访问 "+url+"，禁止上网。"]) {
    assert.ok(webDeclined(q),q);
    assert.equal(knownSite(q),"",q);assert.equal(directVisitRequest(q),"",q);
 }
 for(const q of ["打开 "+url+"，这句话是什么含义","打开 "+url+"?state=word","打开 "+url+"（举例）","打开 "+url+";also="]) {
    assert.equal(knownSite(q),"",q);assert.equal(directVisitRequest(q),"",q);
 }
 assert.equal(knownSite("前往 https://example.org/手册"),"https://example.org/手册");
 assert.equal(directVisitRequest("请打开 "+url+"，核对原文"),url);
});
