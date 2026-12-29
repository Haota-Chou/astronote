"use strict";
const {assert,test} = require("../fixture.cjs");
const {webGuidance,webStartHint,validAutoAction}=require("../../src/core/web-intent.js");
const {validEnhancedAction,enhancedBrowserTool}=require("../../src/core/action-tools.js");
const {publicLocation,problem}=require("../../src/core/viewer.js");

test("rules leave discovery to the model, no forced search and no arbitrary command",()=>{
 for(const lang of ["zh","en"]){
  for(const guide of [webGuidance(true),webGuidance(false),webStartHint(lang)]){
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
