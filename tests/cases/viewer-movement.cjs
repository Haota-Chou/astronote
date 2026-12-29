"use strict";
const { assert,test } = require("../fixture.cjs");
const { navigate } = require("../../src/infrastructure/web-navigation.js");

async function journey(mode) {
  const origin="https://lessons.example", from=origin+"/unit/2", to=origin+"/unit/3";
  const ownerDocument={defaultView:{setTimeout,clearTimeout}};
  const live={ownerDocument,isConnected:true,getClientRects:()=>[{}]};
  const controller=new AbortController();
  let url=from,reads=0,moves=[];
  const guest={...live,getURL:()=>url,addEventListener(){},removeEventListener(){},
    executeJavaScript:async () => {
      reads++;
      return url===from ? {epoch:1,text:"Unit 2",controls:[{href:to,rel:"next",label:"Next"}]} :
        {epoch:2,text:"Unit 3",controls:[]};
    },
    async loadURL(next) {
      url=mode==="redirect" ? origin+"/other" : next;
      if (mode==="stop") controller.abort();
    }
  };
  const container={...live,querySelector:()=>guest};
  const leaf={view:{containerEl:container,getViewType:()=>"webviewer"}};
  const view={app:{workspace:{activeLeaf:leaf}},rootEl:{ownerDocument}};
  const current=()=>({guest,url});
  const run={signal:controller.signal,origin,automatic:true,current,acceptMove(self,before,after) {
    moves.push([self===run,run.moving,run.expected,before.url,after.url]);
    return mode!=="revoked";
  }};
  const result=await navigate(view,run,{page:current(),data:{epoch:1,text:"Unit 2"}},
    {label:"Next",kind:"next",href:to,ordinal:0,button:false});
  assert.equal(run.moving,false);
  assert.equal(run.expected,"");
  return {result,moves,reads,to,from};
}
test("a verified next link updates exactly one binding before settling finishes",async()=>{
  const {result,moves,reads,to,from}=await journey("next");
  assert.equal(result.page?.url,to);
  assert.equal(result.data?.text,"Unit 3");
  assert.deepEqual(moves,[[true,true,to,from,to]]);
  assert.equal(reads,3);
});
test("a redirected, canceled or revoked reader never releases the next page's text",async()=>{
  for (const mode of ["redirect","stop","revoked"]) {
    const {result,moves}=await journey(mode);
    assert.ok(result.error);
    assert.equal(result.data,undefined);
    assert.equal(moves.length,mode==="revoked"?1:0);
  }
});
