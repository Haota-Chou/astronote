"use strict";

const { test, assert, ctx, getView, mockObs } = require("../fixture.cjs");
const { beginRows, mountRow } = ctx.bundledModules["ui/chat/transcript-rows.js"];
const { resetTranscript } = ctx.bundledModules["ui/chat/position.js"];

function fixture() {
  const v = getView();
  const conv = v.getCurrentConversation();
  const container = v.messagesEl = {
    children: [],
    empty() { this.children.slice().forEach(el => el.remove()); }
  };
  function create() {
    const node = {
      parentNode: container,
      remove() {
        container.children.splice(container.children.indexOf(this), 1);
        this.parentNode = null;
      },
      replaceWith(other) {
        other.remove();
        container.children.splice(container.children.indexOf(this), 1, other);
        other.parentNode = container;
        this.parentNode = null;
      }
    };
    container.children.push(node);
    return node;
  }
  const render = (start = 0, { opts = {}, source = "", busy = false, chat = conv, complete = true } = {}) => {
    const plan = { page: {}, start, end: chat.messages.length };
    const state = beginRows(v, chat, "ollama", plan, opts);
    for (let i = start; i < plan.end; i++) {
      mountRow(v, state, i, source, busy, owner => {
        const node = create();
        if (owner) node.embed = owner.addChild(new mockObs.Component());
        const structured = !!chat.messages[i].questionSpec;
        return { node, structured, asking: structured && !busy && !chat.messages[i].questionAnswered && i === plan.end - 1 };
      });
    }
    state.ready = complete;
    return container.children.slice();
  };
  return { v, conv, render, create };
}
const message = n => ({ role: "assistant", content: "row " + n });

test("appending to the visible tail reuses rows, unloads evicted embeds and detaches stale live panels", () => {
  const { v, conv, render, create } = fixture();
  conv.messages = [message(0), message(1), message(2)];
  const [first, second, third] = render();
  const panel = create();
  conv.messages.push(message(3));
  const after = render(1);
  assert.equal(after.length, 3);
  assert.equal(after[0], second);
  assert.equal(after[1], third);
  assert.equal(first.parentNode, null);
  assert.equal(first.embed.unloaded, true);
  assert.equal(panel.parentNode, null);
  assert.equal(v._markdownOwner._children.size, 3);
  v.unload();
  resetTranscript(v);
  assert.equal(v._transcriptRows, null);
  assert.ok(after.every(row => row.embed.unloaded));
});

test("changes to text, nested evidence and ownership invalidate only the affected rows", () => {
  const { conv, render } = fixture();
  conv.messages = [message(0), { ...message(1), sources: [{path:"Test.md", box:[1,2,3,4]}] },
    { ...message(2), telemetry:{ctxUsed:5} }, message(3), message(4)];
  const before = render();
  conv.messages[1].sources[0].box[2] = 100;
  conv.messages[2].telemetry.ctxUsed++;
  conv.messages[3].content = "edited";
  conv.messages[4] = message(4);
  conv.messages.push(message(5));
  const after = render();
  assert.equal(before[0], after[0]);
  for (let i = 1; i <= 4; i++) {
    assert.notEqual(before[i], after[i]);
    assert.equal(before[i].embed.unloaded, true);
  }
  assert.equal(after.length, 6);
  assert.equal(after[0].embed.unloaded, undefined);
});

test("a live question loses its submit handler when it becomes history and a changed origin cannot inherit links", () => {
  const { conv, render } = fixture();
  conv.messages = [message(0), { ...message(1), questionSpec:{ question:"Choose?", options:["A","B"] } }];
  const [first, active] = render(0, {source:"A.md"});
  conv.messages.push(message(2));
  const rows = render(0, {source:"A.md"});
  assert.equal(rows[0], first);
  assert.notEqual(rows[1], active);
  assert.ok(active.embed.unloaded);
  conv.messages.push(message(3));
  render(0, {source:"B.md"});
  assert.ok(rows.every(row => row.embed.unloaded));
});

test("no append cache survives a refresh, interrupted render, switch, recovery banner, new input or revoked scope", () => {
  for (const reason of ["explicit", "pending", "switch", "unconfirmed", "input", "permission", "detached"]) {
    const { v, conv, render } = fixture();
    conv.messages = [message(0)];
    const [first] = render(0, {complete:reason !== "pending"});
    conv.messages.push(message(1));
    const options = {};
    if (reason === "explicit") options.opts = {latest:true};
    if (reason === "switch") options.chat = {...conv};
    if (reason === "unconfirmed") conv._unconfirmed = [{content:"held"}];
    if (reason === "input") v.inputEl = {};
    if (reason === "permission") v.plugin.settings.permissionMode = "chat-only";
    if (reason === "detached") first.remove();
    const rows = render(0, options);
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0], first, reason);
    assert.equal(first.embed.unloaded, true, reason);
  }
});

test("image data is never re-encoded to compare a row and binary views are not enumerated", () => {
  const { conv, render } = fixture();
  const image = { kind:"image", dataUrl:"data:image/png;base64," + "a".repeat(1024*1024) };
  Object.defineProperty(image, "toJSON", { value: () => { throw Error("unexpected serialization"); } });
  const bytes = Buffer.alloc(100);
  Object.defineProperty(bytes, "unsafe", { enumerable:true, get() { throw Error("unexpected enumeration"); } });
  conv.messages = [{role:"user", attachments:[image]}, {...message(1), attachment:bytes}];
  const before = render();
  conv.messages.push(message(2));
  const rows = render();
  assert.equal(before[0], rows[0]);
  assert.notEqual(before[1], rows[1]);
});
