"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {emptyState,scopeOf,canRefer}=require("../../src/core/study/state.js");
const {facts,putFact}=require("../../src/core/study/memory.js");
const {purgeExcluded}=require("../../src/core/study/privacy.js");
const {makePacket,pickFacts}=require("../../src/core/study/context.js");
function workspace(shared=[]) {
  const j={data:emptyState(),shared};
  j.data.sharing=true;
  return {...scopeOf(j.data,"X:/project","codex",{id:"chat"}),j};
}
const save=(s,text,key="target",scope="project")=>putFact(s.j,s,{scope,key,text,source:"user"});

test("a path exclusion applies to incoming shared preferences, new facts, queued selections and prior local metadata only here",()=>{
  const s=workspace(),other=workspace(s.j.shared);
  const shared=save(s,"见 [[内册\\二班\\讲义#时间]]","选课","global").record;
  assert.ok(shared);
  assert.ok(save(s,"内册/二班/注释.md").record);
  assert.ok(save(s,"每次留出 10 分钟","休息").record);
  const before=JSON.stringify(s.j.shared),snapshot={facts:pickFacts(s,"").map(({id,updated})=>({id,updated})),
    focus:{path:"公开.md",selection:"参考 [[内册/二班/测验]]"}};
  s.chat.last={attached:"内册/二班/笔记.md"};
  s.project.outputs.ordinary={path:"公开.md",review:{details:"内册/二班/图.png"}};
  s.j.data.excluded=["内册/二班"];
  purgeExcluded(s.j.data);
  assert.equal(JSON.stringify(s.j.shared),before);
  assert.equal(facts(other.j,other).length,1);
  const {packet}=makePacket(s,snapshot,"解释选区",{vault:true});
  assert.equal(packet.current.path,"公开.md");
  assert.equal(packet.current.selection,undefined);
  assert.deepEqual(packet.facts.map(r=>r.key),["休息"]);
  assert.equal(s.chat.last,undefined);
  assert.equal(s.project.outputs.ordinary.review,undefined);
  assert.equal(save(s,"参考：内册%2F二班%2F课表.md","课表").error,"invalid");
  assert.equal(save(s,"材料在 内册/二班/实验.md","实验").error,"invalid");
  assert.ok(save(s,"参考 [[内册/二班级/题解]]","题解").record);
  assert.equal(canRefer(s.j.data,s.project,"内册/二班级/题解.md"),true);
});
test("an excluded Markdown target also covers its extensionless wikilink and path case variants without matching prose",()=>{
  const s=workspace();
  s.j.data.excluded=["x","Math/Old Note.md"];
  assert.ok(save(s,"exam next week").record);
  assert.equal(save(s,"[[ｍａｔｈ/Old Note#Due|week]]","date").error,"invalid");
  assert.equal(save(s,"Read MATH\\Old Note.md","page").error,"invalid");
  assert.ok(save(s,"[[math/old notebook]]","daily").record);
  assert.ok(save(s,"https://example.org/visible","example").record);
  assert.ok(save(s,"See https://example.org/index/","home").record);
  purgeExcluded(s.j.data);
  assert.equal(s.project.memory.length,4);
});

test("automatic excerpts suppress excluded lines before truncation, retain neighboring text and recheck late exclusions",()=>{
  const {filterExcerpt}=require("../../src/core/study/state.js");
  const state=emptyState();
  const intro="公开一\r\n",tail="公开二";
  const text=intro+"![[本周/旧笔记#结论|建议]]\r\n"+tail;
  assert.equal(filterExcerpt(state,text,text.length),text);
  state.excluded=["本周/旧笔记.md"];
  assert.equal(filterExcerpt(state,text,6000),intro+"[…]\r\n"+tail);
  assert.equal(filterExcerpt(state,text,10),intro+"[…]\r\n");
  assert.equal(filterExcerpt(state,"[[本周/旧笔记]]",6000),"");
  state.never=["不收录"];
  assert.equal(filterExcerpt(state,"不收录\n"+tail,6000),"[…]\n"+tail);
  assert.doesNotMatch(filterExcerpt(state,"不收\n录",6000),/不收/);
  assert.equal(filterExcerpt(state,"可以继续",6000),"可以继续");
});
