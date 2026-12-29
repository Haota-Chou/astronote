"use strict";

const { test, assert } = require("../fixture.cjs");
const { previewSpace } = require("../../src/ui/chat/preview-space.js");
const { closeNotePreview, followNotePreview } = require("../../src/ui/chat/preview-position.js");

test("hover positions obey the visible transcript in either dock at fractional zoom", () => {
  const screen = { width: 1320, height: 870 };
  for (const width of [189.25, 242.5, 310, 392, 540, 801]) {
    for (const x of [-14.5, 1.5, 275.25, 1323-width]) {
      const pane = { left:x, right:x+width, top:99.5, bottom:608.25 };
      for (let y=100; y<606; y+=9.5) {
        const target = { left:x+25, right:x+112, top:y, bottom:y+17.75 };
        const slot = previewSpace(pane, target, screen, x+32);
        assert.ok(slot);
        assert.ok(slot.left>=pane.left+9 && slot.left+slot.width<=Math.min(pane.right,screen.width)-9);
        assert.ok(slot.width<=392 && slot.maxHeight<=364);
        const bottom=slot.up?slot.edge:slot.edge+slot.maxHeight;
        const top=bottom-slot.maxHeight;
        assert.ok(top>=pane.top+4 && bottom<=pane.bottom-4);
        assert.ok(top>=target.bottom+4 || bottom<=target.top-4);
      }
    }
  }
});

test("offscreen links and collapsed surfaces do not float a preview over another pane", () => {
  const screen={width:1280,height:800};
  const pane={left:840,right:1280,top:180,bottom:605};
  const link={left:950,right:1047,top:201,bottom:219};
  for (const delta of [{top:120,bottom:140},{top:608,bottom:630},{left:328,right:519},{top:133,bottom:708}]) {
    assert.equal(previewSpace(pane,{...link,...delta},screen,940),null);
  }
  assert.equal(previewSpace({...pane,right:900},link,screen,912),null);
  const box=previewSpace(pane,link,screen);
  assert.equal(box.up,false);
  assert.equal(box.edge,224);
});

function windowFixture() {
  const running = new Set();
  class Observer {
    constructor(fit) { this.fit=fit; }
    observe() { running.add(this); }
    disconnect() { running.delete(this); }
  }
  const doc=new EventTarget();
  const win=doc.defaultView=Object.assign(new EventTarget(),{
    innerWidth:1200,innerHeight:720,ResizeObserver:Observer,MutationObserver:Observer,AbortController
  });
  const root=new EventTarget(), target={};
  const view={rootEl:root,messagesEl:root};
  const area={left:810,right:1200,top:60,bottom:600};
  Object.assign(root,{contains:el=>el===target,ownerDocument:doc,getBoundingClientRect:()=>area});
  let y=551;
  target.getBoundingClientRect=()=>({left:918,right:963,top:y,bottom:y+21,width:45,height:21});
  const open=()=>{
    const style={left:"696px",bottom:"185px",top:"91px",removeProperty(k){delete this[k];}};
    const closed=new Set();
    const hoverEl={style,isConnected:true,dataset:{},ownerDocument:doc,classList:{add:k=>closed.add(k)}};
    const popup={hoverEl,register(fn){this.done=fn;}};
    view.hoverPopover=popup;
    const release=followNotePreview(view,popup,target,930);
    return {style,closed,popup,release};
  };
  return {view,win,running,root,open,move(n){y=n;for(const item of running)item.fit();}};
}

test("host bottom placement is mutually exclusive with top, including a late layout write", () => {
  const f=windowFixture(), p=f.open();
  assert.equal(p.style.left,"820px");
  assert.equal(p.style.top,undefined);
  assert.equal(p.style.bottom,"174px");
  p.style.top="101px";
  f.move(100);
  assert.equal(p.style.bottom,undefined);
  assert.equal(p.style.top,"126px");
  p.style.bottom="252px";
  f.move(100);
  assert.equal(p.style.bottom,undefined);
  assert.equal(p.style.top,"126px");
  p.popup.done();
  assert.equal(f.running.size,0);
});

test("late hover cleanup cannot dismiss the next note and outer scroll releases all observers", () => {
  const f=windowFixture(), a=f.open();
  assert.equal(f.running.size,2);
  const b=f.open();
  a.release(); a.popup.done();
  assert.ok(a.closed.has("is-mais-dismissed"));
  assert.ok(!b.closed.has("is-mais-dismissed"));
  assert.equal(f.running.size,2);
  f.root.dispatchEvent(new Event("scroll"));
  assert.equal(f.running.size,0);
  assert.ok(b.closed.has("is-mais-dismissed"));
  const c=f.open();
  closeNotePreview(f.view);closeNotePreview(f.view);
  assert.ok(c.closed.has("is-mais-dismissed"));
  assert.equal(f.running.size,0);
});
