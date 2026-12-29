"use strict";

const { test, assert, I }=require("../fixture.cjs");

test("wide table containers keep the same row-by-row reveal order as native Markdown tables",()=>{
  const rows=[{header:true},{index:1},{index:2}];
  const lead={tagName:"P"}, code={tagName:"PRE"};
  const original={tagName:"TABLE",querySelectorAll:()=>rows};
  const wrapped={
    tagName:"DIV",classList:{contains:key=>key==="mais-reading-table"},
    querySelectorAll:()=>rows
  };
  for (const middle of [original,wrapped]) {
    assert.deepEqual(Array.from(I.collectMarkdownRevealUnits({children:[lead,middle,code]})),[lead,...rows,code]);
  }
});

function scrollHarness(t) {
  const { ctx } = require("../fixture.cjs");
  let top = 0, resize, close, focused = 0, observing = null;
  const events = new Map();
  const list = {
    isConnected: true, clientHeight: 0, scrollHeight: 1200,
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value)); },
    addEventListener(name, fn) { events.set(name, fn); },
    removeEventListener(name, fn) { if (events.get(name) === fn) events.delete(name); }
  };
  const button = {
    ownerDocument: {},
    addEventListener(key, fn) { this[key] = fn; }
  };
  const bar = {
    createEl: () => button,
    classList: { toggle(key, on) { bar.reading = on; } }
  };
  const view = {
    messagesEl: list, inputEl: { focus() { ++focused; } },
    register(fn) { close = fn; }
  };
  const original = ctx.ResizeObserver;
  ctx.ResizeObserver = class {
    constructor(fn) { resize = fn; }
    observe(node) { observing = node; }
    disconnect() { observing = null; }
  };
  t.after(() => {
    if (original) ctx.ResizeObserver = original;
    else delete ctx.ResizeObserver;
    close();
    assert.equal(observing, null);
    assert.equal(events.size, 0);
  });
  const scroll = I.bindMessageScroll(view, bar);
  assert.equal(observing, list);
  return { view, list, bar, scroll, button, resize, events, focused: () => focused };
}

test("initial reveal, large live deltas and a taller composer follow the bottom until the reader scrolls up", t => {
  const { list, bar, scroll, button, resize, events, focused } = scrollHarness(t);
  scroll.restore();
  assert.equal(list.scrollTop, 0);
  list.clientHeight = 400;
  resize();
  assert.equal(list.scrollTop, 800);
  list.scrollHeight += 700;
  scroll.refresh();
  assert.equal(list.scrollTop, 1500);
  list.clientHeight = 340;
  resize();
  assert.equal(list.scrollTop, 1560);
  list.scrollTop = 1100; // a wheel move before the browser delivers its scroll event
  list.scrollHeight += 320;
  scroll.refresh();
  assert.equal(list.scrollTop, 1100);
  assert.equal(button.hidden, false);
  assert.equal(bar.reading, true);
  list.clientHeight = 420;
  resize();
  assert.equal(list.scrollTop, 1100);
  list.scrollHeight += 200;
  events.get("load")();
  assert.equal(list.scrollTop, 1100);
  button.click();
  assert.equal(focused(), 0);
  assert.equal(list.scrollTop, 2000);
  assert.equal(button.hidden, true);
  assert.equal(bar.reading, false);
  list.scrollTop = 260;
  events.get("scroll")();
  button.ownerDocument.activeElement = button;
  button.click();
  assert.equal(focused(), 1);
  assert.equal(list.scrollTop, 2000);
});

test("rebuilding the transcript ignores a transient empty list and supports resuming by hand", t => {
  const { list, scroll, button, resize, events } = scrollHarness(t);
  list.clientHeight = 400;
  scroll.restore();
  list.scrollTop -= 30;
  events.get("scroll")();
  assert.equal(button.hidden, true);
  const position = scroll.begin();
  assert.equal(position, 770);
  list.scrollHeight = 0;
  list.scrollTop = 0;
  resize();
  events.get("scroll")();
  list.scrollHeight = 2500;
  scroll.refresh();
  assert.equal(list.scrollTop, 0);
  scroll.restore(position);
  assert.equal(button.hidden, false);
  assert.equal(list.scrollTop, 770);
  list.scrollTop = 2100;
  events.get("scroll")();
  list.scrollHeight += 200;
  scroll.refresh();
  assert.equal(list.scrollTop, 2300);
  assert.equal(scroll.begin(), null);
});

test("the end of a partial transcript is never treated as the latest message", t => {
  const { list, scroll, button, view, resize, focused } = scrollHarness(t);
  const calls = [];
  view.renderMessages = opts => calls.push(opts.latest);
  view._readingPage = { partial: true };
  list.clientHeight = 400;
  scroll.restore(800);
  assert.equal(button.hidden, false);
  assert.equal(scroll.begin(), 800);
  scroll.restore(800);
  list.scrollHeight += 400;
  resize();
  assert.equal(list.scrollTop, 800);
  button.ownerDocument.activeElement = button;
  button.click();
  assert.deepEqual(calls, [true]);
  assert.equal(focused(), 1);
  view._readingPage = { partial: false };
  scroll.restore();
  assert.equal(list.scrollTop, 1200);
  assert.equal(button.hidden, true);
});

function watchReplies(t) {
  const h = scrollHarness(t);
  const { list, view, button, scroll } = h;
  list.clientHeight = 400;
  const toggle = new Set();
  button.classList = { toggle: (key, on) => on ? toggle.add(key) : toggle.delete(key) };
  const attrs = {};
  button.setAttribute = (k, v) => attrs[k] = v;
  button.removeAttribute = k => delete attrs[k];
  const show = (chat, position = 120, partial = false) => {
    scroll.begin();
    view._readingPage = { conversation: chat, partial };
    scroll.restore(position);
    assert.equal(!!attrs["aria-description"], toggle.has("has-reply"));
    return toggle.has("has-reply");
  };
  return { ...h, show, marked: () => toggle.has("has-reply") };
}

test("reading away from the end shows one reply mark across rerenders and clears it at the tail", t => {
  const { list, show, scroll, events, resize, marked } = watchReplies(t);
  const a = { messages: [{ role: "user" }] };
  assert.equal(show(a), false);
  list.scrollHeight += 55;
  scroll.refresh();
  assert(!marked());
  a.messages.push({ role: "assistant" });
  assert(show(a));
  assert.equal(list.scrollTop, 120);
  resize();
  assert(marked());
  assert(show(a));
  scroll.latest();
  assert(!marked());
  assert.equal(show(a), false);
  a.messages.push({ role: "assistant" });
  assert(show(a));
  list.scrollTop = list.scrollHeight;
  events.get("scroll")();
  assert(!marked());
  assert.equal(show(a), false);
});

test("replies never leak across conversations, mark user turns or confuse a partial page with the tail", t => {
  const { show, marked } = watchReplies(t);
  const a = { id: "1", messages: [{ role: "assistant" }] };
  const b = { id: "1", messages: [{ role: "assistant" }] };
  assert.equal(show(a, 800, true), false);
  a.messages.push({ role: "assistant" });
  assert(show(a, 800, true));
  assert.equal(show(b), false);
  b.messages.push({ role: "user" });
  assert.equal(show(b), false);
  b.messages.push({ role: "assistant" });
  assert.equal(show(b, null), false);
  assert.equal(show(b), false);
  assert(show(a, 800, true));
  a.messages.pop();
  assert.equal(show(a), false);
  assert(!marked());
});
