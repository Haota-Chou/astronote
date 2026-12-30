"use strict";
const {test,assert,ctx}=require("../fixture.cjs");
const {entryUrl,listEntries,noteEntries,searchAddress}=require("../../src/core/web-entry.js");
const {validAutoAction}=require("../../src/core/web-intent.js");
const {validEnhancedAction}=require("../../src/core/action-tools.js");
const {publicLocation}=require("../../src/core/viewer.js");
const {pickControls,safeLink}=require("../../src/core/web-browse.js");
const {privateOutbound}=require("../../src/core/private-text.js");
const {navigationAccess}=ctx.bundledModules["application/navigation-access.js"];
const root="https://example.edu/index";

for (const text of ["token","callback","private","settings","update","download","export","share","post","submit","exam","考试","选课","修改","保存"]){
  test("ordinary destinations and controls remain visible for "+text,()=>{
    const href="https://other.example.edu/docs/"+encodeURIComponent(text)+"(v2)?query=19&action=read&url=https%3A%2F%2Fsource.test%2Fa&code=350&key=mind";
    const row={url:href,title:text};
    assert.equal(entryUrl(href),href);
    assert.equal(safeLink(root,href),href);
    assert.deepEqual(listEntries([row]),[row]);
    assert.equal(pickControls(root,[{label:text,href}],true,true)[0]?.href,href);
    assert.equal(pickControls(root,[{label:text,button:true,ordinal:1}],true,true)[0]?.label,text);
    assert.equal(validAutoAction({action:"visit",url:href},"例子"),true);
    assert.ok(validEnhancedAction({action:"visit",url:href},"",true));
  });
}
test("URL parsing matches balanced documentation paths and accepts normal URL data",()=>{
  const href="https://docs.example.org/Token_(type)?action=view&code=39&key=java";
  assert.deepEqual(noteEntries("[API]("+href+")"),[{title:"API",url:href}]);
  assert.ok(entryUrl("https://docs.test/endpoint?token=selection&callback=example"));
  for(const url of ["https://auth.js.org/","https://supabase.com/docs/guides/auth","https://pkg.go.dev/golang.org/x/oauth2",
      "https://example.edu/oauth/authorize","https://example.edu/image.svg","https://github.com/owner/repo/blob/main/web.js",
      "https://gitlab.com/public/tools/-/blob/main/cli.ps1","https://github.com/org/hub/tree/master/test.bat"]) {
    assert.equal(entryUrl(url,true,true),url);
  }
  for(const url of ["https://files.example.org/run.cmd","https://files.example.org/x.ps1","https://github.com/public/raw/v1/setup.bat"])
    assert.equal(entryUrl(url,true,true),null);
  assert.ok(!publicLocation("https://docs.test/endpoint?token=selection").includes("selection"));
  for(const url of ["/api?token=abc09948123918423900219","/docs?id=ghp_123456789abcdef","/callback?code=example&state=private","/secret?url=https://u:p@secret.test",
    "/url?target=javascript%3Aalert(1)","/search?url=data%3Atext%2Fhtml","/oauth/authorize?code=example&state=private","/login","/path/%250d%250aevil"])
    assert.equal(safeLink(root,url,true),null,url);
});
test("search, fill and approved form values handle public technical syntax without semantic guessing",()=>{
  const sha="73141abc".repeat(5);
  for (const q of ["@scope/pkg","@decorator","npm i @scope/pkg@2","code=123456789011121314","error 4041534829349","token callback","OTP explained",sha,"x=".repeat(94)]){
    assert.ok(!privateOutbound(q),q);
    assert.ok(validAutoAction({action:"search",query:q},null),q);
    assert.equal(new URL(searchAddress(q)).searchParams.get("q"),q);
    for(const action of ["submit","fill"])assert.ok(validEnhancedAction({action,ref:"a1-1",text:q},"",true),q);
  }
});
test("raw and URL-encoded credentials remain blocked at every outbound tool",()=>{
  const exampleId = "AKIA" + "123456789ABCDEFG";
  const header = ["-----BEGIN","OPENSSH","PRIVATE","KEY-----"].join(" ");
  assert.equal(exampleId.length,20);
  for(const q of ["sk-test000123456789","ghp_111111111111111111111111",exampleId,"Bearer private1234",
    header,"验证码=120059","password=secret","密码: 不外发","Authorization: Basic dGVzdA==","Cookie: id=x"]){
    assert.ok(privateOutbound(q),q);
    for(const value of [q,encodeURIComponent(q),encodeURIComponent(encodeURIComponent(q))]){
      assert.ok(!validAutoAction({action:"search",query:value}),value);
      for(const action of ["fill","submit"])assert.ok(!validEnhancedAction({action,ref:"a1-1",text:value},"",true),action);
      assert.equal(entryUrl("https://docs.test/?query="+encodeURIComponent(value),true,true),null,value);
    }
  }
});
function grants(agree=true,webEnhanced=true){
  const actions=[];
  let live=true;
  const access=navigationAccess({current:()=>live,webEnhanced,confirm:async spec=>{actions.push(spec);return typeof agree==="function"?agree():agree;}});
  return {...access,actions,stop:()=>{live=false;}};
}
test("local and nonstandard ports receive only a single turn, exact origin grant",async()=>{
  const a=grants();
  for(const raw of ["http://localhost:23119","http://127.0.0.1:6213","http://[::1]:9300","https://research.edu:2345"]){
    assert.ok(validEnhancedAction({action:"navigate",url:raw},"",true));
    assert.ok(!validAutoAction({action:"visit",url:raw},"open "+raw));
    const before=a.actions.length;
    assert.equal(await a.authorize(raw+"/docs?key=sample"),null);
    assert.equal(await a.authorize(raw+"/next"),null);
    assert.equal(a.actions.length,before+1);
    assert.equal(a.actions.at(-1).target,raw);
    assert.ok(!JSON.stringify(a.actions).includes("sample"));
  }
  assert.equal(a.actions.length,4);
  const b=grants();assert.equal(await b.authorize("http://localhost:23119"),null);assert.equal(b.actions.length,1);
  const c=grants(true,false);assert.equal((await c.authorize("http://localhost:23119")).code,"restricted");
  assert.equal(c.actions.length,0);
});
test("denial is final for the local port, across tools, URL paths and loopback aliases",async()=>{
  const a=grants(false);
  for(const raw of ["http://localhost:23119/a","http://127.0.0.1:23119/b","http://[::1]:23119/example"]){
    assert.equal((await a.authorize(raw)).code,"denied");assert.ok(a.blocked(raw));
  }
  assert.equal(a.actions.length,1);
  assert.equal(await a.authorize("https://docs.test/token"),null);
  assert.ok(!a.blocked("https://docs.test/token"));
});
test("an approval released after stop cannot start a service request",async()=>{
  const a=grants(()=>{a.stop();return true;});
  assert.equal((await a.authorize("http://localhost:1234/")).code,"stopped");
  assert.equal(a.actions.length,1);
});
test("a link naming a destructive operation stays visible but navigation requires approval and cannot be replayed",async()=>{
  const url="https://example.edu/action?action=delete&id=12",a=grants(false);
  assert.ok(safeLink(root,url));
  assert.equal((await a.authorize(url)).code,"denied");
  assert.equal((await a.authorize(url)).code,"submitted");
  assert.equal(a.actions.length,1);
});
test("alternate numeric host encodings, network metadata and internal hosts are not loopback grants",async()=>{
  const a=grants();
  for(const host of ["127.1","127.000.0.1","0x7f000001","2130706433","[::ffff:127.0.0.1]","169.254.169.254","login.test","10.5.4.3","router.internal","192.168.1.1","localhost.test.internal","auth.example.internal"]){
    const url="http://"+host+":23119/a";
    assert.equal(entryUrl(url,true,true),null,host);
    assert.equal((await a.authorize(url)).code,"restricted");
  }
  assert.equal(a.actions.length,0);
});
