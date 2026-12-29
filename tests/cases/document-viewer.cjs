"use strict";

const { assert, test } = require("../fixture.cjs");
const vm = require("node:vm");
const { remoteBytes } = require("../../src/infrastructure/documents/remote.js");

const origin="https://files.example.org", target=origin+"/slides.pdf";

function fixture({path="/reports",title="Course viewer",hint="/slides.pdf",password=false,length=12,type="application/pdf"}={}) {
  const location=new URL(path,origin);
  const viewer={getAttribute:k=>k==="data-document-url"?hint:null,
    getBoundingClientRect:()=>({left:0,right:800,top:0,bottom:700})};
  const pages=[1,2,3].map(n=>({
    id:"",childElementCount:1,getRootNode:()=>({}),
    getClientRects:()=>[{}],checkVisibility:()=>true,
    getBoundingClientRect:()=>({left:0,right:800,top:(n-2)*700-10,bottom:(n-1)*700-10}),
    getAttribute:k=>k==="data-page-number"?String(n):null,
    matches:s=>s===".pdfViewer .page[data-page-number]",closest:s=>s===".pdfViewer"?viewer:null
  }));
  const doc={location,title,body:{},readyState:"complete",documentElement:{},scrollingElement:{},addEventListener(){},
    querySelectorAll:s=>s==="*"?pages:password && s.startsWith('input[type="password"]')?[pages[0]]:[]};
  let calls=0;
  const guest={getURL:()=>location.href,isConnected:true,getClientRects:()=>[{}],addEventListener(){},removeEventListener(){},
    ownerDocument:{defaultView:{setTimeout,clearTimeout}},
    executeJavaScript:script=>vm.runInNewContext(script,{
      location,document:doc,performance,innerHeight:700,innerWidth:800,scrollX:0,scrollY:0,devicePixelRatio:1,
      MutationObserver:class {observe(){}},URL,AbortController,setTimeout,clearTimeout,
      fetch:(url,opts)=>{
        assert.equal(url,target);
        assert.equal(opts.credentials,"same-origin");
        assert.equal(opts.redirect,"error");
        calls++;
        return new Response("%PDF-example",{headers:{"Content-Type":type,"Content-Length":String(length)}});
      }
    },{timeout:1200})};
  const frame={ownerDocument:doc,isConnected:true,getClientRects:()=>[{}],querySelector:()=>guest};
  const leaf={view:{getViewType:()=>"webviewer",containerEl:frame}};
  const view={rootEl:frame,app:{workspace:{activeLeaf:leaf}}};
  const preview={};
  return {preview,calls:()=>calls,read:()=>remoteBytes(view,target,{guest,url:location.href},new AbortController().signal,()=>true,preview)};
}

test("a same-origin PDF.js page hint must refer to the exact document and may not override a stale viewer",async()=>{
  for (const opts of [{},{path:"/viewer.html?file=%2Fslides.pdf",hint:""}]) {
    const f=fixture(opts);
    assert.equal(Buffer.from(await f.read()).toString(),"%PDF-example");
    assert.equal(f.preview.page,2);
    assert.equal(f.calls(),1);
  }
  const mismatched=fixture({hint:"/other.pdf"});
  assert.ok(await mismatched.read());
  assert.equal(mismatched.preview.page,undefined);
});

test("the document bridge stops on sign-in, a challenge, private viewer parameters and incomplete streams",async()=>{
  for (const opts of [{password:true},{title:"captcha"},{path:"/viewer.html?file=/slides.pdf&token=private"},
    {path:"/viewer.html?file=/other.pdf"},{path:"/viewer.html?file=/slides.pdf&file=/other.pdf"}]) {
    const f=fixture(opts);
    assert.equal(await f.read(),null);
    assert.equal(f.calls(),0);
  }
  for (const opts of [{length:49},{type:"text/html"}]) {
    const f=fixture(opts);
    assert.equal(await f.read(),null);
    assert.equal(f.calls(),1);
    assert.equal(f.preview.page,undefined);
  }
});
