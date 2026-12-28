"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { bodyMatch, matchingMessages, matchIndex, aroundMessage } = require("../../src/core/sessions/find.js");

test("only a body-dependent search returns a message position and a bounded, literal snippet", () => {
  const items = [{ role:"user", content:"旧的 key 数据" },
    { role:"assistant", content:"另一个词和一段很长的".repeat(30) + "<time> Key AB 研究数据" + "终点".repeat(200) }];
  assert.equal(bodyMatch(items, []), null);
  assert.equal(bodyMatch(items, ["不存在"]), null);
  const match = bodyMatch(items, ["key", "ab"]);
  assert.equal(match.index, 1);
  assert.equal(match.text, "Key");
  assert.match(match.before, /<time>/);
  assert.ok(match.before.length + match.after.length < 120);
  assert.equal(matchIndex(items, match), 1);
});

test("separated terms keep a real occurrence and a search location cannot transfer to unrelated messages", () => {
  const a={ role:"user", content:"装配" }, b={ role:"assistant", content:"第 5 组" };
  const match = bodyMatch([a,b], ["装配","5"]);
  assert.ok(match);
  const row=[a,b][match.index];
  assert.ok(row.content.includes(match.text));
  assert.equal(matchIndex([{...a},{...b}],match),match.index);
  assert.equal(matchIndex([b,a],match),1-match.index);
  assert.equal(matchIndex([{...a,content:"新问题"},{...b,content:"新回复"}],match),-1);
  assert.equal(bodyMatch([a,b],["装配","缺失"]),null);
});

test("a targeted page is bounded, covers both ends, and contains the actual hit", () => {
  for (const total of [1,27,28,29,140,2000]) {
    for (const i of [0,Math.floor(total/2),total-1]) {
      const page=aroundMessage(total,i);
      assert.ok(page.start<=i && page.end>i && page.start>=0 && page.end<=total);
      assert.equal(page.end-page.start,Math.min(28,total));
    }
  }
  assert.deepEqual(aroundMessage(140,7),{start:0,end:28});
});

test("message navigation favors complete matches and separately labels distributed terms", () => {
  const row = s => ({role:"user", content:s});
  const subset = [row("第一组 ABC"),row("第二组 DEF"),row("第三组 abc")];
  const mixed = bodyMatch(subset, ["abc", "def"]);
  assert.equal(mixed.text, "ABC");
  assert.equal(mixed.other.text, "DEF");
  assert.equal(mixed.other.index, 1);
  assert.deepEqual(matchingMessages(subset, mixed.words).map(m=>m.index), [0,1,2]);
  subset.push(row("ABC and DEF"), row("def abc"));
  assert.equal(bodyMatch(subset,mixed.words).index,3);
  assert.deepEqual(matchingMessages(subset, mixed.words).map(m=>m.index), [3,4]);
  const hit=bodyMatch([row("İlk 🪐 Astro")],["astro"]);
  assert.equal(hit.text,"Astro");
  assert.equal(hit.before,"İlk 🪐 ");
  const same = { ...subset[0] };
  assert.equal(matchIndex([same, subset[0]], mixed), 1);
});
