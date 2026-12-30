"use strict";

const {test,assert,noop,ctx,Plugin}=require("../fixture.cjs");

function openQuestion(t) {
  const oldDoc=ctx.activeDocument;
  const oldWindow=ctx.window;
  const nodes=[];
  const createElement=tag=>{
    const node={
      tag, isConnected:true,attrs:{},events:{},append:noop,focus:noop,
      classList:{add:noop,contains:()=>false},
      setAttribute(k,v){this.attrs[k]=v;},
      addEventListener(k,fn){this.events[k]=fn;},
      remove(){this.isConnected=false;}
    };
    nodes.push(node);
    return node;
  };
  let focused=0;
  const editor={isConnected:true,focus(){focused++;}};
  ctx.activeDocument={createElement,activeElement:editor,body:{appendChild:noop}};
  ctx.window={...oldWindow,matchMedia:()=>({matches:true}),setTimeout:noop};
  t.after(()=>{ctx.activeDocument=oldDoc;ctx.window=oldWindow;});
  const p=new Plugin();
  const sent=[];
  p.positionFloatingNode=p.scheduleSelectionReposition=noop;
  p.activateView=async()=>({askWithQuote:x=>sent.push(x)});
  p.showInlineAskBox({text:"the selected passage",sourcePath:"Reading.md"});
  const box=p.selAskBoxEl;
  const input=nodes.find(n=>n.tag==="input");
  const send=nodes.find(n=>n.className==="mais-sel-ask-send");
  const key=(key,extra={})=>{
    const result={prevented:false,stopped:false};
    box.events.keydown({key,target:input,isTrusted:true,...extra,preventDefault(){result.prevented=true;},stopPropagation(){result.stopped=true;}});
    return result;
  };
  return {p,box,input,send,key,sent,editor,nodes,focused:()=>focused};
}

test("inline prompts leave Enter and Escape to the IME, ignore repeats and prevent double submission",async t=>{
  const {p,box,input,key,send,sent,nodes}=openQuestion(t);
  input.value="  What does this mean?  ";
  for(const k of ["Enter","Escape"]){
    for (const state of [{isComposing:true},{keyCode:229}]) {
      assert.deepEqual(key(k,state),{prevented:false,stopped:true});
      assert.equal(p.selAskBoxEl,box);
    }
  }
  key("Enter",{repeat:true});
  assert.equal(p.selAskBoxEl,box);
  assert.equal(sent.length,0);
  assert.ok(send.attrs["aria-label"]);
  const label=nodes.find(n=>n.id&&n.id===input.attrs["aria-labelledby"]);
  assert.ok(label?.textContent&&input.placeholder);
  assert.equal(label.textContent,input.placeholder);
  const excerpt=nodes.find(n=>n.id&&n.id===box.attrs["aria-labelledby"]);
  assert.equal(excerpt.textContent,"the selected passage");
  assert.deepEqual(key("Enter"),{prevented:true,stopped:true});
  await send.events.click({isTrusted:true});
  assert.equal(sent.length,1);
  assert.equal(sent[0].prompt,"What does this mean?");
  assert.equal(sent[0].sourcePath,"Reading.md");
  assert.equal(sent[0].text,"the selected passage");
  assert.equal(p.selPayload,null);
});

test("canceling returns focus to the original editor only while still mounted",async t=>{
  const {p,key,send,sent,editor,focused}=openQuestion(t);
  key("Escape");
  assert.equal(p.selAskBoxEl,null);
  assert.equal(focused(),1);
  await send.events.click({isTrusted:true});
  assert.equal(sent.length,0);
  editor.isConnected=false;
  p.showInlineAskBox({text:"new selection"});
  p.selAskBoxEl.events.keydown({key:"Escape",stopPropagation:noop,preventDefault:noop});
  assert.equal(focused(),1);
});

test("selection UI uses the final size of the visible pane before entrance transitions",t=>{
  const p=new Plugin(),old=ctx.window;
  ctx.window={...old,innerWidth:900,innerHeight:400};
  t.after(()=>{ctx.window=old;});
  const el={style:{setProperty:noop},offsetWidth:144,offsetHeight:79,classList:{contains:()=>false},querySelector:()=>null};
  p.selPayload={inAstral:true,containerEl:{isConnected:true,getBoundingClientRect:()=>({left:740,right:900,width:160,top:40})}};
  p.positionFloatingNode(el,{left:843,right:891,top:210,bottom:235});
  assert.equal(el.style.maxWidth,"144px");
  assert.equal(el.style.left,"748px");
  assert.equal(el.style.top,"121px");
  p.positionFloatingNode(el,{left:740,right:750,top:80,bottom:105});
  assert.equal(el.style.top,"115px");
});

test("synthetic selection events cannot send, a trusted button still submits once",async t=>{
  const {p,box,key,send,sent}=openQuestion(t);
  await send.events.click({isTrusted:false});
  key("Enter",{isTrusted:false});
  assert.equal(p.selAskBoxEl,box);assert.equal(sent.length,0);
  await send.events.click({isTrusted:true});
  assert.equal(sent.length,1);assert.equal(p.selAskBoxEl,null);
});
