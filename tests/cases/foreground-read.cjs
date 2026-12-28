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

const {directVisitRequest,optionEvidence,listedChoices} = require("../../src/core/web-request.js");
const url = "https://example.org/guide";

test("one explicitly supplied public reading destination can be used without first opening a web tab",()=>{
  for(const query of [
    "请打开 "+url+" ，根据原文给出主要结论。", "打开"+url, "请阅读 "+url+"。","在 Obsidian 浏览器打开 "+url+" ，告诉我作者。",
    "Open the online user manual at "+url+" and tell me what changed.",
    "Please read this page: "+url+".", "Summarize the article at "+url, "Visit "+url+" and list the headings.",
    "請閱讀這篇文章 "+url+"，告訴我最早的版本。"
  ]){
    assert.equal(directVisitRequest(query),url,query);
    assert.equal(directPageRequest(query),"",query);
  }
  assert.equal(directVisitRequest("请打开 https://example.org/"),"https://example.org/");
  assert.equal(directVisitRequest("阅读 https://example.org/docs/手册#目录，提取各节标题。"),"https://example.org/docs/手册#目录");
});

test("bare URLs, decisions, quotes, refusals, combinations, conditions and pasted snippets cannot trigger a visit",()=>{
  for(const query of [
    "",null,42,url,url+" 总结一下","请不要打开 "+url,"打开 "+url+" 但请勿访问，告诉我链接结构",
    "打开 "+url+"，不要联网，只看文字","请解释这个网址 "+url,"请问能打开 "+url+" 吗",
    "打开 "+url+"，点击提交并告诉我结果。","打开 "+url+"，登录后阅读", "写一个示例，打开 "+url,
    "阅读 "+url+" 和 https://example.net/compare，然后总结。","打开 "+url+"。不要打开它，只做说明。",
    "打开 "+url+"，只读取标题。","Open "+url+" and tell me only the title.","Open "+url+" and give me the title only.",
    "阅读 <"+url+">","阅读 "+url+"\n这句话怎么理解？","Read "+url+" and then send a report.",
    "Open "+url+" and tell me how to avoid opening it.","Open "+url+" as an example, tell me about its hostname.",
    "Can you open "+url+"?", "Do not visit "+url,"Open "+url+" and do not read anything",
    "Read "+url+" if allowed.","Open "+url+" and download the result.","Read "+url+"，"+"话".repeat(1400)
  ])assert.equal(directVisitRequest(query),"",String(query).slice(0,110));
});

test("early visits exclude user credentials, local endpoints, query strings, actions and binary downloads",()=>{
  for(const target of [
    "javascript:m()", "file:///D:/notes.md", "http://example.org/text","https://example.org:993/text","https://localhost:8080/list",
    "https://127.0.0.1/","https://docs.local/private","https://accounts.example.org/signin",
    "https://u:p@example.org/","https://example.org/read?q=abc","https://example.org/read#key=omit",
    "https://example.org/login","https://example.org/delete","https://example.org/%73ubmit",
    "https://example.org/review/退订","https://example.org/doc.pdf","https://example.org/download/raw",
    "https://example.org/link.docx","https://example.org/ops%3Faction%3D1","https://example.org/x\\y","https://example.org/x\u202e"
  ])assert.equal(directVisitRequest("打开 "+target),"",target);
});

const dropdown={kind:"select",label:"区域筛选",options:["南区","东区"]};
const request="请列出当前网页的区域筛选框有哪些选项。";
const menu=(controls=[dropdown])=>({contentType:"controls_only",controls});
const question=()=>({question:request,options:dropdown.options.map(label=>({label,description:label}))});
const ask=(args=question())=>({type:"function",function:{name:"ask_user_question",arguments:JSON.stringify(args)}});
const active=()=>({current:()=>true,optionEvidence:optionEvidence(request+"只看控件，不要修改。",menu())});

test("an exact first-turn echo of an inspected list becomes literal text with no simulated user decision",()=>{
  const ctx=active();
  assert.equal(listedChoices(ctx,0,[ask()],""),"\x60区域筛选\x60\n\n- \x60南区\x60\n- \x60东区\x60");
  assert.equal(listedChoices(ctx,0,[{name:"ask_user_question",input:question()}],null),listedChoices(ctx,0,[ask()],""));
  assert.deepEqual(ctx.optionEvidence.options,dropdown.options);
  const prompt="List the current page's dropdown options.";
  const en={current:()=>true,optionEvidence:optionEvidence(prompt,menu([{...dropdown,label:"Region",options:["A","B"]}]))};
  assert.equal(listedChoices(en,0,[ask({question:prompt,options:[{label:"A"},{label:"B"}]})],""),"\x60Region\x60\n\n- \x60A\x60\n- \x60B\x60");
});

test("real choices, followups, unmatched options, other tools and invalid requests keep their normal handling",()=>{
  const ctx=active(), exact=question();
  const custom=[{label:"南区",description:"确认执行"},{label:"东区"}];
  for(const calls of [
    [ask({...exact,question:"请在两个区域中选择一个。" })],[ask({...exact,options:custom})],
    [ask({...exact,options:exact.options.slice().reverse()})],[ask({...exact,multi_select:true})],
    [ask({...exact,options:[{label:"南区"}]})],[ask({...exact,question:"请"})],[ask({...exact,options:null})],
    [ask(),ask()],[{function:{name:"ask_user_question",arguments:"{"}}],[{name:"obsidian_vault",input:exact}],[],null
  ])assert.equal(listedChoices(ctx,0,calls,""),"");
  assert.equal(listedChoices(ctx,1,[ask()],""),"");
  assert.equal(listedChoices(ctx,0,[ask()],"先告诉我偏好"),"");
  assert.equal(listedChoices({...ctx,current:()=>false},0,[ask()],""),"");
  assert.equal(listedChoices(null,0,[ask()],""),"");
  for(const text of [request+"让我选择一项",request+"请帮我选","List options then ask me to choose.","请点击选项"])
    assert.equal(optionEvidence(text,menu()),null);
});

test("the choice shortcut rejects markup, ambiguous or incomplete lists and unobserved data",()=>{
  assert.equal(optionEvidence(request,{controls:[dropdown]}),null);
  for(const values of [
    [],[dropdown,dropdown],[{kind:"button",label:"南区"}],[{...dropdown,label:"![[private]]"}],
    ...[["A","A"],["A",""],["A","\x60mark"],["A","<data>"],["x","y".repeat(160)],["A","B","C","D","E","F","G"]].map(options=>[{...dropdown,options}])
  ])assert.equal(optionEvidence(request,menu(values)),null);
});

const {webRequestLimit}=require("../../src/core/web-request.js");

test("a title request does not authorize a page scan, visit or control list",()=>{
  for(const prompt of [
    "请阅读当前网页，只要标题。","只告诉我当前网页的标题，不要正文。","请翻译当前网页的标题，不要读取正文。",
    "Read the current page title.","Read this tab, title only.","What is the title of the current webpage?",
    "Read the current page title, not the body.","請讀取目前網頁的標題。"
  ]) {
    assert.equal(webRequestLimit(prompt),"title",prompt);
    assert.equal(directPageRequest(prompt),"");
    assert.equal(directVisitRequest(prompt),"");
  }
});

test("an explicit selection caps access even if there is no actual selection",()=>{
  for(const prompt of [
    "只翻译当前网页中选中的文字。","请阅读当前网页，只看看我选中的段落。","请总结这页的选区。","請讀取目前網頁的選區。",
    "Read the current page, selection only.","Summarize the selected paragraph on this web page."
  ]) {
    assert.equal(webRequestLimit(prompt),"selection",prompt);
    assert.equal(directPageRequest(prompt),"");
    assert.equal(directVisitRequest(prompt),"");
  }
});

test("deferred reading and explicit restrictions on transferring page content block both fast paths",()=>{
  for(const prompt of [
    "请阅读当前网页，先等我确认再读正文。","请总结当前网页，别把正文发给模型。","阅读当前网页，先不要把正文发出去。",
    "阅读当前网页，只读选区，不能发给模型。","阅读 https://example.org/manual 请等我同意再告诉我结论。",
    "Summarize this page, but ask me first before reading any of it.","Read this page only after I confirm.",
    "Read the current page without sharing it with a remote model.","“只读当前网页标题”这句话是什么意思？",
    "如果我想只读当前页的标题，该怎么做？","Read this page, title only, if I approve."
  ]) {
    assert.equal(webRequestLimit(prompt),"hold",prompt);
    assert.equal(directPageRequest(prompt),"");
    assert.equal(directVisitRequest(prompt),"");
  }
});

test("a separate future approval or a two-part question still permits normal reading",()=>{
  for (const prompt of [
    "请阅读当前网页，把标题和主要内容列出来。","请读取当前网页的标题和作者","请阅读当前网页，提交之前先问我。",
    "请阅读当前网页，写笔记前请先等我确认。","Read the current page. Ask me before submitting anything.",
    "Read this page and list the title and key findings.","翻译笔记选区","只看当前笔记的标题","列出所有文件"
  ])assert.equal(webRequestLimit(prompt),"",prompt);
  assert.equal(directPageRequest("请阅读当前网页，提交之前先问我。"),"read");
  assert.equal(directPageRequest("Read the current page. Ask me before submitting anything."),"read");
  assert.equal(directVisitRequest("Open https://example.org/manual and tell me its name."),"https://example.org/manual");
});
