"use strict";
const { assert, test, I } = require("../fixture.cjs");
const { autoTool, separateWebContext, validAutoAction, webDeclined } = require("../../src/core/web-intent.js");
const { entryUrl, isSearch, localMatches, noteEntries, searchAddress, searchEntry } = require("../../src/core/web-entry.js");

test("automatic browsing is an explicit boolean grant, absent from a legacy installation", () => {
  for (const saved of [null, {}, ...["true", 1, {}, false, null].map(autoBrowseWeb => ({autoBrowseWeb}))])
    assert.equal(I.mergeSettings(saved).autoBrowseWeb, false);
  assert.equal(I.mergeSettings({autoBrowseWeb:true}).autoBrowseWeb, true);
});

test("the model can search for a course in its own words, without site or utterance allowlists", () => {
  const cases = [
    ["请帮我打开机器学习基础课程并逐章整理成笔记", "机器学习基础"],
    ["打开《人工智能与机器学习A》，总结考试重点", "人工智能与机器学习A"],
    ["上网帮我找一下武汉大学的人工智能与机器学习A课程，然后阅读", "武汉大学 人工智能与机器学习A"],
    ["在 Obsidian 里打开 GitHub 官网", "GitHub"],
    ["帮我找一下机器学习基础这门课的入口", "机器学习基础"],
    ["去学习通看看人工智能与机器学习A这门课，帮我整理", "学习通 人工智能与机器学习A"],
    ["帮我在中国大学MOOC上找《数据结构》并总结", "中国大学MOOC 数据结构"],
    ["Open the Linear Algebra course and read it", "Linear Algebra"],
    ["请打开 星桥大学 官网，整理招生信息", "星桥大学"],
    ["打开哔哩哔哩", "哔哩哔哩"],
    ["《机器学习基础》课程", "机器学习基础"],
    ["学习通", "学习通"],
    ["查找《数值分析》课程并阅读。备注：不要漏掉细节", "数值分析"]
  ];
  for (const [s,name] of cases) {
    assert.equal(webDeclined(s),false,s);
    for (const query of [name, "another plausible topic", "site:edu.cn 公开课 2026 名称", "dérivées partielles"]) {
      assert.equal(validAutoAction({action:"search",query},s),true,s);
      assert.equal(validAutoAction({action:"find",query},s),true,s);
      const url=searchAddress(query);
      assert.equal(isSearch(url,query),true,s);
      assert.equal(new URL(url).searchParams.get("q"),query);
    }
  }
  assert.equal(isSearch("https://bing.com.fake.test/search?q=a","a"),false);
  assert.equal(isSearch("https://www.bing.com/search?q=a","b"),false);
});

test("reading, searching, following results and paging are available in one capability", () => {
  for (const action of ["read","course","next","previous","more","back","scroll_down","scroll_up"]) {
    assert.ok(autoTool.inputSchema.properties.action.enum.includes(action));
    assert.ok(validAutoAction({action},"接着来"));
  }
  for (const ref of ["p1-1","p3-12","w1-4","w10-7"]) assert.ok(validAutoAction({action:"open",ref},"继续"));
  for (const arg of [null,[],{}, {action:"course",url:"x"},{action:"scroll_up",query:"ignored"},{action:"open",ref:"javascript:x"},
    {action:"find",query:1},{action:"visit",url:"https://learn.test",form:"x"},{action:"search",query:"topic",script:"x"},
    {action:"visit",url:"file:///local"}, {action:"open",ref:"w0-2"},{action:"click"},{action:"form"},{action:"submit"}])
    assert.equal(validAutoAction(arg,"打开"),false);
});

test("explicit denials prevent the tool grant and unsafe query data is not sent to search", () => {
  for (const s of ["只发问题","不要联网，帮我总结当前笔记","别搜数据结构课程","不要打开学习通","不用看这页",
    "Do not open GitHub","Don't search for this","离线回答","禁止上网","不需要浏览网页","不要读取当前网页"])
    assert.ok(webDeclined(s),s);
  for (const query of [""," ",null,1,"a\nb","邮箱 test@personal.test","密码：test00001","https://learn.test/?token=x",
    "API_KEY=SECRET","value 15543210098","a".repeat(161),"X".repeat(50),"C:\\Users\\j"])
    assert.equal(validAutoAction({action:"search",query},"find"),false,String(query));
});

test("known public URLs work directly, and a loopback exception must be the exact typed URL", () => {
  for(const url of ["https://school.test/course/12","https://github.com/docs","https://example.org/study?id=12","https://陌生网站.test/了解"])
    assert.equal(validAutoAction({action:"visit",url},"我记不清准确网址，请你找"),true,url);
  const url="http://127.0.0.1:8431/index";
  assert.equal(validAutoAction({action:"visit",url},"阅读 [主页]("+url+")"),true);
  assert.equal(validAutoAction({action:"visit",url},"阅读 "+url+"/another"),false);
  assert.equal(validAutoAction({action:"visit",url:url+"/sub"},"阅读 "+url),false);
  assert.equal(validAutoAction({action:"visit",url:"https://u:pass@test.org/"},"打开"),false);
});

test("active note context stays separate from an explicit web task", () => {
  for (const s of ["帮我根据 Obsidian 里面浏览器打开的内容整理一份课程笔记","总结当前网页要点","打开这个网站",
    "打开机器学习基础课程","Summarize this page online","根据这个网址查一下","打开当前笔记中的课程链接"])
    assert.ok(separateWebContext(s),s);
  for (const s of ["普通问题","帮我写邮件","打开笔记","总结这篇笔记中的课程","整理这篇笔记","生成摘要","解释这个 PDF"])
    assert.equal(separateWebContext(s),false,s);
});

test("public result URLs cannot jump to an app, a local target or a sensitive action", () => {
  assert.equal(entryUrl("https://school.test/lesson?id=39"),"https://school.test/lesson?id=39");
  assert.equal(entryUrl("http://127.0.0.1:3781/index",true),"http://127.0.0.1:3781/index");
  for(const u of ["http://school.test","https://127.0.0.1","https://127.1","https://localhost.","https://[::1]",
    "https://0x7f000001","https://192.168.1.1/a","https://local","https://router.local","https://a.internal",
    "https://member:token@school.test","https://login.school.test/","https://school.test:8080/course",
    "data:text/html,x","file:///secret","obsidian://open","javascript:alert(1)","https://school.test/submit",
    "https://school.test/c?ticket=never","https://school.test/confirm","https://school.test/course?url=https://evil.test",
    "https://school.test/%252Fdownload","https://school.test/a.exe","https://school.test/注销","https://school.test/redirect?target=x"])
    assert.equal(entryUrl(u),null,u);
});

test("local lookup ranks partial matches, reports ambiguous entries and never decides by brand", () => {
  const a={title:"机器学习基础 - 星桥大学",url:"https://campus.test/1"};
  const b={title:"机器学习基础 - 银河大学",url:"https://campus.test/2"};
  const c={title:"模型算法",url:"https://other.test/another"};
  assert.deepEqual(localMatches("机器学习基础",[a,b,c,a]),[a,b]);
  assert.deepEqual(localMatches("模型 机器算法",[a,c]),[c,a]);
  assert.deepEqual(localMatches("campus",[b,c]),[b]);
  assert.deepEqual(localMatches("学习",[c]),[]);
  assert.deepEqual(localMatches("机器学习",[{...a,title:"机器学习?token=secret"}]),[]);
  assert.equal(localMatches("学习",Array.from({length:60},(_,i)=>({...a,url:a.url+i}))).length,12);
});

test("note candidates contain only named HTTP links and never turn other prose into a query", () => {
  const list=noteEntries("私人内容\n[机器学习基础](https://course.test/one)\n[危险](https://course.test/logout)\n![图片](https://course.test/icon)\n[[内部]]\n~~~js\n[样例](https://other.test/c)\n~~~\n");
  assert.deepEqual(list,[{title:"机器学习基础",url:"https://course.test/one"}]);
});

test("Bing destination decoding returns only vetted results", () => {
  const wrap=u=>"https://www.bing.com/ck/a?!&&u=a1"+Buffer.from(u,"utf8").toString("base64url")+"&ntb=1";
  const read=url=>searchEntry({url,title:"大学物理 · 理学院"});
  assert.equal(read(wrap("https://university.test/课程")).url,new URL("https://university.test/课程").href);
  assert.equal(read("https://school.test/page").url,"https://school.test/page");
  for(const u of [wrap("https://localhost/"),wrap("https://campus.test/login"),"https://www.bing.com/ck/a?u=a1xxx",
    "https://www.bing.com/search?q=x","https://evil.test/ck/a?u=a1abc",wrap("http://192.168.32.3/")])
    assert.equal(read(u),null,u);
});

test("general browsing enumerates tabs, compares links and searches within an article without a special prompt", () => {
  for (const action of ["tabs","links","full"]) {
    assert.ok(autoTool.inputSchema.properties.action.enum.includes(action));
    assert.equal(validAutoAction({action},"compare changes"),true);
    assert.equal(validAutoAction({action,url:"https://other.test/"},"compare changes"),false);
  }
  for (const action of ["locate","links","tabs"]) {
    assert.equal(validAutoAction({action,query:"保修条款"},"比较"),true);
    assert.equal(validAutoAction({action,query:"article",script:"x"},"比较"),false);
    assert.equal(validAutoAction({action,query:""},"比较"),false);
  }
  assert.equal(validAutoAction({action:"locate"},"比较"),false);
  assert.equal(validAutoAction({action:"locate",query:"x".repeat(181)},"比较"),false);
  assert.equal(validAutoAction({action:"full",query:"x"},"比较"),false);
  for (const action of ["tabs","links","full","locate"]) assert.equal(require("../../src/core/web-browse.js").validAction({action}),false);
});

test("listing browser entries is bounded and excludes sensitive, malformed and duplicate targets", () => {
  const { listEntries } = require("../../src/core/web-entry.js");
  const a={title:"市场观察",url:"https://one.test/report",source:"tab"};
  const b={title:"手册",url:"https://other.test/document",source:"tab"};
  const rows=[a,{...a,title:"重复"},b,{...a,title:"登录",url:"https://other.test/private-screen"},
    {...a,title:"x?token=hidden",url:"https://other.test/item"},{title:"",url:"file:///x"}];
  assert.deepEqual(listEntries(rows),[a,b]);
  assert.deepEqual(listEntries(rows,"手册"),[b]);
  assert.deepEqual(listEntries(rows,"不存在"),[]);
  assert.equal(listEntries(Array.from({length:80},(_,i)=>({...a,url:a.url+i}))).length,32);
});

test("read-only disclosure controls are opt-in and cannot convert unsafe links to buttons", () => {
  const {pickControls}=require("../../src/core/web-browse.js");
  const rows = [{label:"参数细节",button:true,ordinal:1,section:"details"},
    {label:"安装说明",button:true,ordinal:2,section:"tab"},
    {label:"提交",button:true,ordinal:3,section:"tab"},
    {label:"退出",button:true,ordinal:4,section:"details"},
    {label:"操作",button:true,ordinal:5,section:"other"},
    {label:"查看",href:"javascript:bad",button:true,ordinal:6,section:"tab"}];
  assert.deepEqual(pickControls("https://docs.test/guide",rows),[]);
  assert.deepEqual(pickControls("https://docs.test/guide",rows,true).map(c=>[c.kind,c.label,c.ordinal]),
    [["details","参数细节",1],["tab","安装说明",2]]);
});
