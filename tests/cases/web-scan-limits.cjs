"use strict";
const vm = require("node:vm");
const { assert, test } = require("../fixture.cjs");
const { probe } = require("../../src/infrastructure/web-snapshot.js");

// Run the actual string sent to the web viewer against a deterministic DOM.
// An integration test separately measures the position of a real text range.
async function scan(parts, query, readOnMiss = true, options = {}) {
  const box = { top: 0, bottom: 440, height: 440 };
  const rects = () => [box];
  const styles = () => ({ visibility: "visible" });
  const doc = { title: "Manual", readyState: "complete", defaultView: { getComputedStyle: styles } };
  const root = doc.body = doc.documentElement = doc.scrollingElement = {
    ownerDocument: doc, isConnected: true, scrollTop: 0, clientHeight: 440, scrollHeight: 440,
    closest: () => null, matches: () => false, querySelectorAll: () => [], getClientRects: rects,
    getBoundingClientRect: () => box, scrollIntoView() {}
  };
  const nodes = parts.map(data => {
    const p = { ...root, closest: () => p };
    return { nodeType: 3, parentElement: p, data, length: data.length, ownerDocument: doc,
      substringData(start, count) { return data.slice(start, start + count); } };
  });
  doc.querySelectorAll = () => [];
  doc.createTreeWalker = (_, __, filter) => {
    options.exercise?.(filter, doc, root);
    let i = 0;
    return { nextNode: () => nodes[i++] };
  };
  doc.createRange = () => ({ selectNodeContents() {}, setStart() {}, setEnd() {}, getClientRects: rects, getBoundingClientRect: () => box });
  const context = { document: doc, Node: { TEXT_NODE: 3 }, NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    innerHeight: 440, performance: { timeOrigin: 1 }, getComputedStyle: styles };
  return probe({ executeJavaScript: src => vm.runInNewContext(src, context, { timeout: 1500 }) },
    { kind: "read", automatic: true, query, readOnMiss, ...options.command });
}

test("focused reads reach a match past 64k even inside one text node", async () => {
  const key = "Rain gauge [51]";
  for (const parts of [["中".repeat(68700) + key], ["中".repeat(64000), "中".repeat(4700) + key]]) {
    const page = await scan(parts, "rain gauge [51]");
    assert.ok(page.text.includes(key));
    assert.ok(page.offset > 64000 && page.text.length <= 2000);
    assert.equal(page.hintMiss, undefined);
  }
});

test("the 96k search window is independent of paragraph sizes and never returns a later hit", async () => {
  for (const chunks of [["x".repeat(97000) + "HIT"], ["x".repeat(50000), "y".repeat(48000) + "HIT"]]) {
    const fallback = await scan(chunks, "HIT");
    assert.equal(fallback.hintMiss, true);
    assert.equal(fallback.limited, true);
    assert.equal(fallback.text.length, 6000);
    const strict = await scan(chunks, "HIT", false);
    assert.equal(strict.missing, true);
    assert.equal(strict.limited, true);
    assert.equal(strict.text, undefined);
  }
});

test("an exact end-of-window match is visible and an incomplete next character is never emitted", async () => {
  const exact = await scan(["x".repeat(95997) + "END"], "END");
  assert.ok(exact.text.endsWith("END"));
  const miss = await scan(["x".repeat(95997) + "END"], "absent", false);
  assert.equal(miss.missing, true);
  assert.equal(miss.limited, false);
  const long = await scan(["x".repeat(95996) + "END📝more"], "END");
  assert.ok(long.text.endsWith("END"));
  assert.doesNotMatch(long.text, /[\uD800-\uDBFF]$/);
  assert.equal(long.truncated, true);
});

test("bounded whitespace normalization does not join text across an omitted span", async () => {
  const page = await scan([" ".repeat(100000) + "入口", "short"], "入口");
  assert.equal(page.text, "入口\nshort");
  const cropped = await scan(["original" + " ".repeat(450000) + "omitted", "suffix"], "suffix");
  assert.ok(cropped.hintMiss && cropped.limited);
  assert.doesNotMatch(cropped.text, /omitted|suffix/);
});

test("insertion of formatted whitespace or dotted letters does not shift the matching excerpt", async () => {
  const page = await scan(["İ".repeat(1200), "Reference\t      Item", "x".repeat(4000)], "reference item");
  assert.ok(page.text.includes("Reference Item"));
  assert.ok(page.text.length <= 2000);
  const basic = await scan(["first part", "short"], "nothing", false);
  assert.equal(basic.missing, true);
  assert.equal(basic.limited, false);
});

// Exercise the same tree-walker filter sent across the isolated viewer bridge.
test("article notes require an enhanced automatic read and pass the normal privacy checks", async () => {
  for (const automatic of [true, false]) for (const documents of [true, false]) {
    let checked = false;
    await scan(["heading"], null, true, { command: { automatic, documents }, exercise(filter, doc, root) {
      const el = { ...root, nodeType: 1, localName: "aside", querySelector: () => null,
        closest: s => s.includes("article") ? root : null, getAttribute: () => "",
        matches: s => s.includes("[role=note]"), textContent: "Glossary" };
      const expected = automatic && documents ? 1 : 2;
      assert.equal(filter(el), expected);
      assert.equal(filter({ ...el, closest: () => null }), 2);
      assert.equal(filter({ ...el, matches: () => false }), 2);
      assert.equal(filter({ ...el, querySelector: () => ({}) }), 2);
      assert.equal(filter({ ...el, getAttribute: () => "ad-slot" }), 2);
      assert.equal(filter({ ...el, textContent: "Cookie: sensitive" }), 2);
      checked = true;
    } });
    assert.equal(checked, true);
  }
});

test("expanded details must belong to the exact visible controller in the same article", async () => {
  await scan(["heading"], null, true, { command: { documents: true }, exercise(filter, doc, root) {
    const aside = { ...root, nodeType: 1, localName: "aside", querySelector: () => null,
      closest: s => s.includes("article") ? root : null, getAttribute: () => "", textContent: "Details" };
    const local = { ...aside }, unrelated = { ...aside }, hidden = { ...aside };
    const other = { ...aside, closest: s => s.includes("article") ? doc : null };
    const button = { ...aside, localName: "button", getAttribute: () => null };
    const field = { ...button, nextElementSibling: unrelated, getAttribute: s => s === "aria-controls" ? "details" : null };
    doc.querySelectorAll = s => s.includes("[aria-expanded=true]") ? [
      { ...button, nextElementSibling: local }, field, { ...button, nextElementSibling: other },
      { ...button, nextElementSibling: hidden, getClientRects: () => [] }
    ] : [];
    doc.getElementById = id => id === "details" ? aside : null;
    for (const el of [aside, local]) assert.equal(filter(el), 1);
    for (const el of [unrelated, hidden, other]) assert.equal(filter(el), 2);
  } });
});


const { outputLimit } = require("../../src/core/tool-progress.js");
const expanded = (parts, offset = 0, query) =>
  scan(parts, query, true, { command: { documents: true, ceiling: outputLimit, offset } });

test("enhanced reads reassemble normalized paragraphs without losing boundary whitespace or UTF-16 pairs", async () => {
  const parts = ["中".repeat(5999)+"🌿"+"介".repeat(5997)+"\t    此处"+"段".repeat(88001)+"📘", "尾行"];
  const expected = parts.map(t => t.replace(/\s+/g, " ")).join("\n");
  let result = "", mark, calls = 0;
  for (;;) {
    const page = await expanded(parts, result.length);
    if (mark) assert.equal(page.startMark, mark);
    assert.equal(page.offset, result.length);
    assert.doesNotMatch(page.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    assert.ok(page.text.length > 0 && page.text.length <= 6000 && ++calls < 20);
    result += page.text;
    if (!page.nextOffset) break;
    mark = page.endMark;
    assert.ok(mark);
    assert.equal(page.nextOffset, result.length);
  }
  assert.equal(result.length, expected.length);
  assert.equal(result, expected);
});

test("locate at the 96k edge continues from the match without widening the search window", async () => {
  const head = "甲".repeat(95997)+"尾部点", tail = "📘后续";
  const hit = await expanded([head+tail], 0, "尾部点");
  assert.ok(hit.text.endsWith("尾部点"));
  assert.equal(hit.nextOffset, 96000);
  const next = await expanded([head+tail],hit.nextOffset);
  assert.equal(next.startMark,hit.endMark);
  assert.equal(next.text,tail);
  assert.equal(next.nextOffset,0);
  const miss = await expanded([head+tail],0,"后续");
  assert.ok(miss.hintMiss && miss.limited);
  assert.equal(miss.nextOffset,6000);
});

test("manual and malformed grants cannot obtain extended offsets", async () => {
  const parts=["文".repeat(70001), "tail"];
  for (const opts of [{}, {documents:true}, {ceiling:Infinity}, {automatic:"true",ceiling:outputLimit}, {ceiling:outputLimit,documents:true,automatic:false}]) {
    const stop=await scan(parts, "", true, {command:{offset:42000, ...opts}});
    assert.equal(stop.nextOffset,0);
    assert.equal(stop.endMark,undefined);
    assert.ok(stop.truncated);
  }
  const page=await expanded(parts,42000);
  assert.equal(page.nextOffset,48000);
  assert.ok(page.endMark);
});

test("an exhausted DOM or raw scan is reported without stitching unrelated later text", async () => {
  const raw = await expanded([" ".repeat(192001), "NEVER"]);
  assert.equal(raw.text,"");
  assert.equal(raw.scanLimit,"raw_text");
  assert.ok(raw.truncated && !raw.nextOffset);
  const count = await expanded([...Array(24000).fill(""),"NEVER"]);
  assert.equal(count.text,"");
  assert.equal(count.scanLimit,"nodes");
  assert.ok(count.truncated && !count.nextOffset);
});

test("a continuation compares only text that was already read", async () => {
  const first = "甲".repeat(6000);
  const p=await expanded([first+"初"]);
  const a=await expanded([first+"改"],p.nextOffset);
  const b=await expanded(["乙"+first.slice(1)+"初"],p.nextOffset);
  assert.equal(p.endMark,a.startMark);
  assert.notEqual(p.endMark,b.startMark);
  assert.equal(a.text,"改");
});

test("basic mode keeps the continuation boundary and changed-text guard beyond 48k", async()=>{
  const {automaticReadLimit:ceiling}=require("../../src/core/tool-progress.js");
  assert.ok(ceiling>=768000);
  const original = "原".repeat(90000)+"文末";
  const part=(offset,s=original)=>scan([s],"",true,{command:{offset,ceiling,documents:false}});
  let page=await part(42000);
  assert.equal(page.nextOffset,48000);
  assert.ok(page.endMark);
  const changed=await part(48000,"改"+original.slice(1));
  assert.notEqual(page.endMark,changed.startMark);
  while(page.nextOffset){
    const next=await part(page.nextOffset);
    assert.equal(page.endMark,next.startMark);
    page=next;
  }
  assert.ok(page.text.endsWith("文末"));
});
