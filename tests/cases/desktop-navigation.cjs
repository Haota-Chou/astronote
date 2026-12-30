"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { lineDestination } = require("../../src/core/line-links.js");

function heading(line, name) {
  return { heading: name, position: { start: { line } } };
}

test("line copy prefers a unique heading or a real block at the target, never a nearby one", () => {
  const cache = { headings: [heading(7, "Example"), heading(9, "校准 步骤")] };
  assert.equal(lineDestination(cache, 9).anchor, "#校准 步骤");
  assert.equal(lineDestination(cache, 8).anchor, "");
  cache.headings.push(heading(24, "校准 步骤"));
  assert.equal(lineDestination(cache, 9).anchor, "");
  cache.blocks = { abc: { id: "abc", position: { start: { line: 9 } } } };
  assert.equal(lineDestination(cache, 9).anchor, "#^abc");
  assert.equal(lineDestination(cache, 10).anchor, "");
});

test("line links retain a one-based hint, avoid L-number collisions and reject malformed anchors", () => {
  assert.deepEqual(lineDestination(null, 0), { anchor: "", label: "L1", precise: "#L1" });
  assert.equal(lineDestination({ headings: [heading(17, "L42")] }, 41).precise, "");
  assert.equal(lineDestination({ headings: [heading(41, "L42")] }, 41).anchor, "#L42");
  for (const title of ["a#b", "a]b", "a|b", "a%20b", "a\nb", ""]) {
    assert.equal(lineDestination({ headings: [heading(3, title)] }, 3).anchor, "");
  }
  for (const n of [-1, 1.5, NaN, undefined, Number.MAX_SAFE_INTEGER]) assert.equal(lineDestination({}, n), null);
});

test("a late Markdown render cannot retain old embeds or move the new transcript", async t => {
  const { View, getView, mockObs, noop } = require("../fixture.cjs");
  const original = mockObs.MarkdownRenderer.render;
  t.after(() => { mockObs.MarkdownRenderer.render = original; });
  const v = getView(), chat = v.getCurrentConversation(), restores = [], owners = [];
  const el = new Proxy({ dataset: {}, querySelectorAll: () => [] }, { get: (obj, key) => obj[key] || (() => el) });
  v.messagesEl = el;
  v.cancelProgressiveReveal = noop;
  v.messageScroll = { begin: () => null, restore: pos => restores.push(pos) };
  const render = () => View.prototype.renderMessages.call(v);
  let finish;
  mockObs.MarkdownRenderer.render = async (_app, text, _el, _source, owner) => {
    const embed = owner.addChild(new mockObs.Component());
    owners.push({ owner, embed });
    if (text === "pending") await new Promise(resolve => { finish = resolve; });
  };
  chat.messages = [{ role:"assistant", content:"pending" }];
  const first = render();
  assert.equal(typeof finish, "function");
  chat.messages = [{ role:"assistant", content:"second" }];
  await render();
  assert.equal(owners[0].owner.unloaded, true);
  assert.equal(owners[0].embed.unloaded, true);
  assert.deepEqual([...v._markdownOwner._children], [owners[1].owner]);
  assert.deepEqual([...owners[1].owner._children], [owners[1].embed]);
  assert.equal(v._children.size, 1);
  finish();
  await first;
  assert.deepEqual(restores, [null]);
  v._closed = true;
  await render();
  assert.equal(owners.length, 2);
  v.unload();
  assert.equal(owners[1].embed.unloaded, true);
});
