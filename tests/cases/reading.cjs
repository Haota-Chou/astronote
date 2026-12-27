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
