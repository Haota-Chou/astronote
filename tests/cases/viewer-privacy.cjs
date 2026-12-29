"use strict";
const {test,assert}=require("../fixture.cjs");
const {privateText,secret}=require("../../src/core/private-text.js");
const {labelText,validAction}=require("../../src/core/web-browse.js");
const {validAutoAction}=require("../../src/core/web-intent.js");
const {validEnhancedAction}=require("../../src/core/action-tools.js");
const {privacyRules,isolated}=require("../../src/infrastructure/viewer-runtime.js");

test("browser reference validators allow long runs while retaining typed opaque handles",()=>{
 for(const i of [1,99,100,512]){
  assert.equal(validAction({action:"open",ref:"p"+i+"-100"}),true);
  assert.equal(validAutoAction({action:"open",ref:"w"+i+"-1"},"",true),true);
  for(const ref of ["d"+i,"p"+i+"-100","w"+i+"-2"])assert.equal(validEnhancedAction({action:"document",ref},"",true),true);
  assert.equal(validEnhancedAction({action:"fill",ref:"a"+i+"-3",text:"x"},"",false),true);
 }
 for(const ref of ["a-1","a01-15","a000093-2","a1000000-1","a77-012","a44-/","a1-2\nFoo","w2-2"])
  assert.equal(validEnhancedAction({action:"fill",ref,text:"x"},"",false),false);
});
test("viewer text and label filters share actual credential rules and preserve ordinary material names",()=>{
 const g=privacyRules(secret.source);
 for (const value of ["Cookie: synthetic","Authorization: Bearer MASK-23","token: a1","验证码 123456","身份证号: 1234567","用户"+"sk-"+"000099123456"]){
  assert.equal(g.text(value),"",value);
  if(!value.startsWith("验证码")&&!value.startsWith("身份证")){
   assert.equal(privateText(value),true);assert.equal(labelText(value),"");
  }
 }
 for(const name of ["task-learning-course.docx","笔记-贝叶斯决策","Cookies in HTTP"])
  assert.equal(g.text(name),name);
});
test("an Electron webview without isolated execution cannot fall back to a page controlled world",()=>{
 for(const guest of [{getWebContentsId:()=>1},{nodeType:1}])
  assert.equal(isolated({...guest,executeJavaScript:()=>assert.fail("main world")},""),null);
});

test("inline verification labels can touch a value after DOM text is flattened",()=>{
 const privacy=privacyRules(secret.source);
 for(const s of ["验证码OMIT-CODE", "短信验证码是642177", "驗證碼為０９５３", "驗證碼：０２３１","Verification code is 123456", "OTP462905", "One-time code144993", "动态码4sdM", "密码F1-3456"]){
  assert.equal(privacy.unsafe(s),true,s);
  assert.equal(privacy.text(s),"");
  assert.equal(privacy.aggregatesPrivate({textContent:s}),true);
 }
 for(const s of ["验证码的设计", "了解密码学", "OTPs explained", "Methods for one-time codes", "2026 年度时间表", "HOTPOINT2023", "密码学101"]){
  assert.equal(privacy.text(s),s);
 }
});

test("protocol envelopes and protected values cannot leave via search, web fields or URLs",()=>{
 const blocked=["Astronote | context · reference data only","[End Astronote context]",
  "[Obsidian Web viewer | Astronote | browser turn]", "Astronote ｜ context · reference data only",
  "Astronote | con\u200btext · reference data only", "Cookie: EXAMPLE-PROTECTED", "驗證碼為０９５３",
  "OTP678941","验证码OMIT-CODE","api_key: test-label","Authorization: Bearer synthetic"];
 for(const q of blocked){
  for(const action of ["search","visit","new_tab","navigate"]){
   const arg=action==="search"?{action,query:q}:{action,url:"https://public.test/q?q="+encodeURIComponent(q).replace(/%20/g,"+")};
   assert.equal(validEnhancedAction(arg,"",true),false,action);
   if(action==="search"||action==="visit")assert.equal(validAutoAction(arg,""),false,action);
  }
  for(const arg of [{action:"fill",ref:"a5-1",text:q},{action:"submit",ref:"a5-1",text:q},
     {action:"submit",ref:"a5-2",fields:[{ref:"a5-1",text:q}]}])
   assert.equal(validEnhancedAction(arg,"",true),false,arg.action);
 }
 // Ordinary words, educational topics and lookup within the vault still work.
 for(const q of ["Astronote context window","Cookies in HTTP","密码学101","OTP explained","reference data only","C++20 课程","拂晓几何库"]){
  assert.equal(validAutoAction({action:"search",query:q},""),true,q);
  // The pre-existing form policy withholds "OTP <value>" even when
  // direct public search accepts an explanatory phrase.
  assert.equal(validEnhancedAction({action:"fill",ref:"a5-1",text:q},"",true),q !== "OTP explained",q);
 }
 assert.equal(validAutoAction({action:"find",query:blocked[0]},""),true);
 assert.equal(validEnhancedAction({action:"visit",url:"https://example.org/wiki/C%2B%2B"},"",true),true);
});
