"use strict";

const { test, assert, getView, ctx } = require("../fixture.cjs");
const { bindChoiceList, restoreChoiceList } = require("../../src/ui/chat/choice-list.js");
const { decisionLabel } = ctx.bundledModules["ui/sidebar/tasks.js"];

const groups = [
  { question: "Columns", options: ["A", "B"] },
  { question: "Rows", options: ["1", "2", "3"], multi_select: true }
];

function render(view, msg, record) {
  const nodes = {};
  function make(tag, opts = {}) {
    const classes = new Set((opts.cls || "").split(" "));
    const el = {
      value: "", isConnected: true, events: {}, classes, attrs: { ...opts.attr },
      createEl: make, createDiv: options => make("div", options), createSpan: options => make("span", options),
      setText(t) { this.textContent = t; }, empty() {},
      classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } },
      addClass(c) { classes.add(c); }, removeClass(c) { classes.delete(c); },
      setAttribute(name, value) { this.attrs[name] = value; },
      addEventListener(name, fn) { this.events[name] = fn; }
    };
    for (const c of classes) (nodes[c] ||= []).push(el);
    return el;
  }
  view.renderQuestionCardElement(make("div"), msg.questionSpec, res => record.push(JSON.parse(JSON.stringify(res))), msg);
  return {
    options:nodes["mais-q-opt"], field:nodes["mais-q-input"][0],
    confirm:nodes["mais-q-btn-primary"][0], skip:nodes["mais-q-btn-ghost"][0]
  };
}

test("group changes keep only the latest single choice and preserve multi-choice order on rebuild", () => {
  const view=getView(), msg={questionSpec:{...groups[0],questions:groups}}, records=[];
  const original=JSON.stringify(msg);
  const a=render(view,msg,records);
  for (const i of [0,1,4,3,2,3]) a.options[i].events.click();
  a.field.value="  仅复核原始记录  ";
  a.field.events.input();
  assert.equal(JSON.stringify(msg),original);
  const b=render(view,msg,records);
  assert.deepEqual(b.options.map(b=>b.attrs["aria-pressed"]),["false","true","true","false","true"]);
  assert.equal(b.field.value,a.field.value);
  assert.equal(b.confirm.disabled,false);
  assert.deepEqual(records,[]);
  b.confirm.events.click();
  b.confirm.events.click();
  b.skip.events.click();
  assert.deepEqual(records,[{skipped:false,selected:["Q1：B","Q2：3、1"],note:"仅复核原始记录"}]);
});

test("different prompts never share an unsent answer even when labels coincide", () => {
  const v=getView(), msg={questionSpec:groups[1]}, results=[];
  const a=render(v,msg,results);
  a.options[0].events.click();
  a.field.value="notes";
  a.field.events.input();
  const other=render(v,{questionSpec:groups[1]},results);
  assert.equal(other.field.value,"");
  assert.equal(other.confirm.disabled,true);
  msg.questionSpec={...groups[1],question:"Rows to remove?"};
  const changed=render(v,msg,results);
  assert.equal(changed.field.value,"");
  assert.equal(changed.confirm.disabled,true);
  changed.skip.events.click();
  assert.deepEqual(results,[{skipped:true,selected:[],note:""}]);
});

test("composing, consumed and 229 Enter leave a free reply alone until a fresh submission", () => {
  const v=getView(),results=[],msg={questionSpec:{question:"Where?",options:[]}};
  const {field}=render(v,msg,results);
  field.value="补充";
  field.events.input();
  for(const props of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]) field.events.keydown({key:"Enter",...props});
  assert.deepEqual(results,[]);
  field.events.keydown({key:"Enter",preventDefault(){}});
  assert.deepEqual(results,[{skipped:false,selected:[],note:"补充"}]);
});

test("choice arrows act only on an option, never submit or steal IME and modifier combinations", () => {
  const events={}, focus=[], keys=[];
  const buttons=[0,1,2].map(i=>({focus(){focus.push(i);}}));
  const pane={addEventListener(k,fn){events[k]=fn;}};
  bindChoiceList(pane,buttons);
  const send=(key,props)=>events.keydown({key,target:buttons[1],preventDefault(){keys.push(key);},stopPropagation(){},...props});
  for(const p of [{isComposing:true},{keyCode:229},{target:pane},{altKey:true},{shiftKey:true},
    {metaKey:true},{ctrlKey:true},{defaultPrevented:true}]) send("End",p);
  for (const k of ["Enter","2","Tab","Escape","ArrowDown","ArrowUp","End","Home"]) send(k);
  assert.deepEqual(focus,[2,0,2,0]);
  assert.deepEqual(keys,["ArrowDown","ArrowUp","End","Home"]);
});

test("a late inner scroll from an earlier resize cannot detach the bottom option", () => {
  const events={};
  let y=0;
  const pane={
    isConnected:true,clientHeight:250,scrollHeight:490,
    get scrollTop(){return y;},
    set scrollTop(v){y=Math.max(0,Math.min(v,this.scrollHeight-this.clientHeight));},
    addEventListener(k,fn){events[k]=fn;}
  };
  const list={querySelector:()=>pane};
  const state=bindChoiceList(pane,[]);
  pane.scrollTop=240;events.scroll();
  pane.clientHeight=100;
  restoreChoiceList(list);assert.equal(y,390);
  pane.scrollHeight=600;
  events.scroll();
  restoreChoiceList(list);assert.equal(y,500);
  pane.scrollTop=45;events.scroll();
  assert.equal(state.end,false);
  pane.clientHeight=80;restoreChoiceList(list);
  assert.equal(y,45);
});

test("an outstanding question and an operation approval expose different statuses", () => {
  const waiting=decisionLabel({pendingQuestionReject:()=>{}});
  const approve=decisionLabel({approvalModal:{}});
  assert.ok(waiting&&approve);
  assert.notEqual(waiting,approve);
  assert.equal(decisionLabel({browser:{confirming:true}}),approve);
  assert.equal(decisionLabel({nativeChoice:true},true),approve);
  assert.equal(decisionLabel({questionCardEl:{}}),waiting);
  assert.equal(decisionLabel({nativeChoice:true}),waiting);
  assert.equal(decisionLabel({task:{paused:true}}),"");
  assert.equal(decisionLabel(null),"");
});

test("a theme's own clearance and a non-overlapping status bar are not counted twice", () => {
  const {statusInset}=require("../../src/ui/sidebar/status-inset.js");
  const pane={left:700,right:1024,top:90,bottom:750};
  const bar={left:500,right:1024,top:723.5,bottom:750};
  assert.equal(statusInset(pane,bar,0),27);
  assert.equal(statusInset(pane,bar,8),19);
  assert.equal(statusInset(pane,bar,30),0);
  assert.equal(statusInset({...pane,right:412,left:102},bar,0),0);
  assert.equal(statusInset({...pane,bottom:622},bar,0),0);
  assert.equal(statusInset(pane,null,0),0);
});

test("sidebar layout observation updates the plugin only, handles bar replacement and unregisters", () => {
  const {watchStatusInset}=require("../../src/ui/sidebar/status-inset.js");
  const active=new Set(),props=new Map();
  let layout,resize,disposed=false,padding=0;
  class Observer {
    constructor(cb){resize=cb;}
    observe(node){active.add(node);}
    unobserve(node){active.delete(node);}
    disconnect(){active.clear();}
  }
  const workspace={
    on(name,fn){assert.equal(name,"layout-change");layout=fn;return 7;},
    offref(n){assert.equal(n,7);disposed=true;}
  };
  let change,transition,opacity=1;
  class Attributes {
    constructor(cb){change=cb;}
    observe(el,args){assert.equal(el,bar);assert.ok(args.attributeFilter.includes("class"));}
    disconnect(){}
  }
  let bar={isConnected:true,addEventListener(k,fn){transition=fn;},
    removeEventListener(k,fn){assert.equal(fn,transition);transition=null;},
    getBoundingClientRect:()=>({left:35,right:120,top:580,bottom:606,width:85,height:26})};
  const root={isConnected:true,getBoundingClientRect:()=>({left:50,right:120,top:50,bottom:606,width:70,height:556}),
    style:{setProperty:(k,v)=>props.set(k,v),getPropertyValue:k=>props.get(k),removeProperty:k=>props.delete(k)},
    ownerDocument:{querySelector:()=>bar,defaultView:{ResizeObserver:Observer,MutationObserver:Attributes,
      getComputedStyle:()=>({paddingBottom:padding+"px",opacity,visibility:"visible"})}}
  };
  const off=watchStatusInset({rootEl:root,app:{workspace}});
  assert.equal(props.get("--mais-status-inset"),"26px");assert.equal(active.size,2);
  opacity=0;change();
  assert.equal(props.get("--mais-status-inset"),"0px");
  opacity=1;transition();
  assert.equal(props.get("--mais-status-inset"),"26px");
  padding=30;resize();
  assert.equal(props.get("--mais-status-inset"),"0px");
  assert.equal(props.get("--mais-unused-padding"),"4px");
  assert.equal(props.get("--mais-status-height"),"26px");
  bar=null;layout();assert.equal(transition,null);
  assert.equal(props.get("--mais-unused-padding"),"30px");
  assert.equal(active.size,1);
  off();
  assert.ok(disposed&&active.size===0&&props.size===0);
});
