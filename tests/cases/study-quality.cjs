"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {scanMarkdown,finishReview}=require("../../src/core/study/quality.js");
const {expression,checkEquality}=require("../../src/core/study/calculation.js");
const issues=r=>new Set(r.issues.map(p=>p.code));
const all=(r,codes)=>{for(const s of codes.split(" "))assert.ok(issues(r).has(s),s+": "+JSON.stringify(r.issues));};
test("Markdown review separates structural errors and unresolved checks from personal content",()=>{
 const raw=["---","x: [broken","---","# 示例","### 例题 1","- A","      - B",
  "A|B","---|---","1|2|3","## 双链","[[资料#标题|别名]] ![[图.png|100]] [课程](<复习%20日程.md#第二章>)",
  "## 双链","## 公式","设 $p$ 表示价格。","设 $p$ 表示压力。","$\\frac{1}{2=0.2$","3 kg = 200 g",
  "0.5×0.4=0.5","- $x = 0.5×0.4=0.2$","$x+1","[文本](https://a.test/)",
  "~~~","### 这部分是代码","![not a picture](xx.jpg)"].join("\n");
 const r=scanMarkdown(raw,{yaml(){throw new Error("bad")}});
 all(r,"yaml heading_jump list table_width duplicate empty symbol braces conversion arithmetic math_delimiter fence solution");
 assert.equal(r.links.length,3);assert.ok(r.pending.has("reasoning"));assert.equal(r.links.at(-1).name,"复习 日程.md");
 assert.ok(r.pending.has("external"));assert.equal(r.counts.tables,1);
 const finished=finishReview(r);assert.equal(finished.auto,"issues");
 assert.doesNotMatch(JSON.stringify(finished),/价格|标题|a\.test|课程|示例|图\.png/);
});
test("fixed number grammar, conversions and untrusted strings",()=>{
 for(const s of ["\\frac{1}{4}=25%","(4-2.5)^2=2.25","10 m/s=36 km/h","1 km = 1000 m","25 cm^2=0.0025 m²","3 kg=3000 g","1L=1000mL","1h=60 min","0.1+0.2=0.3","1e-3=0.001","-2^2=-4"])
   assert.equal(checkEquality(s)?.checked===1 && !checkEquality(s)?.code,true,s);
 assert.equal(checkEquality("1 m=60 s").code,"dimension");
 assert.equal(checkEquality("1/0=0").code,"nonfinite");
 assert.equal(checkEquality("x=11×2=20").code,"arithmetic");
 assert.equal(checkEquality("1 km = 100 m").code,"conversion");
 for(const s of ["x+y=42","globalThis.x=1","window.close()=7","3;throw Error()=9","0x10=16","100USD=0","x≈1","!(t)=0"])
   assert.equal(checkEquality(s),undefined);
 assert.equal(expression("(".repeat(2500)),undefined);
});
test("normal headings, fenced and inline code, local anchors, examples and oversized material",()=>{
 const text=["# 推导","## 例题 3","题目。","**解：** $2+1=3$。","~~~","[[私人资料]]","## Hidden","~~~",
   "变量 \x60[[模拟]]\x60。","结果。 ^done","[[#^done]]","<!--[[hidden]]-->","$$","\\frac{1}{2} = 0.5","$$"].join("\n");
 const r=scanMarkdown(text);
 assert.ok(r.blocks.has("done"));assert.equal(r.counts.headings,2);assert.equal(r.counts.equalities,2);
 assert.equal(r.links.length,1);
 assert.deepEqual(r.issues,[]);assert.equal(finishReview(r).auto,"passed");assert.ok(r.pending.has("appearance"));
 assert.equal(finishReview(scanMarkdown("x".repeat(910000))).auto,"incomplete");
 assert.equal(finishReview(scanMarkdown("x".repeat(25000))).auto,"incomplete");
});
test("new assessment compares fixed rows against the pre-write version",()=>{
 const old=["日期 | 时段 | 课程 | 任务 | 状态","---|---|---|---|---","2027-01-01 | 12:00-13:00 | ML | 复习 | 已完成",
  "2027-01-02 | 12:00-13:00 | ML | 期末考试 | 固定"].join("\n");
 const text=old.replaceAll("12:00","11:00");
 all(scanMarkdown(text,{prior:old}),"completed_moved exam_moved");
 assert.deepEqual(scanMarkdown(old).issues,[]);
 all(scanMarkdown("# Removed",{prior:old}),"completed_moved exam_moved");
});
