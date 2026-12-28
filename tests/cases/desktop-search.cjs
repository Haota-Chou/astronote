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

test("library excerpts use readable assistant labels, keeping literal paths and syntax searchable", () => {
  const content = "**回程偏差**最早出现在第 81 次，打开[第 81 次记录](扩展记录/时钟复查.md#L89)，核对 [[资料/基线|标定]]。";
  const row = { role:"assistant", content };
  const visible = hit => hit.before + hit.text + hit.after;
  const hit = bodyMatch([row], ["回程偏差"]);
  assert.equal(visible(hit), "回程偏差最早出现在第 81 次，打开第 81 次记录，核对 标定。");
  assert.equal(hit.offset, 2);
  assert.equal(hit.message.content, content);
  assert.equal(bodyMatch([row], ["第","次记录"]).message, row);
  for (const word of ["时钟复查.md", "标定", "基线", "次记录", "最早", "**", "#l89", "核对", "开["]) {
    const match = bodyMatch([row], [word]);
    assert.equal(match.text.toLowerCase(), word);
    assert.equal(content.slice(match.offset,match.offset+match.text.length),match.text);
    assert.ok(visible(match).includes(match.text));
  }
  assert.match(visible(bodyMatch([row],["回程偏差","时钟复查"])),/时钟复查/);
  assert.equal(visible(bodyMatch([{role:"user",content:"**原样** [稿子](doc)"}],["原样"])), "**原样** [稿子](doc)");
  assert.equal(visible(bodyMatch([{role:"assistant",content:"`[参数](42)` 与 (半径)"}],["参数"])), "[参数](42) 与 (半径)");
  assert.equal(visible(bodyMatch([{role:"assistant",content:"**校验** [[时间戳]] [正文](Note.md)"}],["正文"])), "校验 时间戳 正文");
});

test("excerpt edges and long matches never create a broken UTF-16 pair", () => {
  const row = { role:"assistant", content:"🪐" + "a".repeat(17) + "目标" + "b".repeat(57) + "🪐" };
  const near = bodyMatch([row], ["目标"]);
  assert.doesNotMatch(near.before + near.text + near.after, /[\ud800-\udfff]/u);
  const needle="a".repeat(79)+"🪐";
  const long=bodyMatch([{role:"assistant",content:needle+" 记号"}],[needle]);
  assert.ok(long.text.length<=80);
  assert.doesNotMatch(long.text, /[\ud800-\udfff]/u);
  assert.doesNotMatch(long.after, /[\ud800-\udfff]/u);
});

test("rendered highlight offsets point to the original characters after expanded lowercase matches", () => {
  const { sourceRange } = require("../../src/core/sessions/find.js");
  const input = "İlk 🪐 ASTRO 时间";
  const lower = input.toLowerCase();
  const range = sourceRange(input, lower, lower.indexOf("astro"), 5);
  assert.equal(input.slice(...range), "ASTRO");
  for (const query of ["i", "i\u0307", "\u0307"]) {
    assert.equal(input.slice(...sourceRange(input, lower, lower.indexOf(query), query.length)), "İ");
  }
});
