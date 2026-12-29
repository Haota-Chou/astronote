"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {entry,analyze,scoreRows,queryTerms}=require("../../src/core/study/associate.js");
const {validStudyAction}=require("../../src/core/study/tools.js");
test("project association combines direct lexical, bilingual alias, link and tag clues and excludes popularity alone",()=>{
 const q=queryTerms("贝叶斯决策理论");
 const set=["课程","作业","概率论","错题","无关","文献","概念","实验"].map(entry);
 analyze(set[0],q,"heading","第 3 章 贝叶斯决策理论",{line:24});
 set[0].aliases=["Bayesian Decision"];set[0].labels=["概率/推断","课程"];
 set[1].links.add("课程");set[2].labels=["概率/推断"];
 analyze(set[3],q,"body","常错题目，贝叶斯决策理论里的损失函数。",{line:2});
 set[3].pinned=true;set[3].recent=.8;
 set[4].pinned=true;set[4].labels=["课程"];set[4].links.add("作业");
 set[5].title="the bayesian decision rule";
 analyze(set[6],q,"read",new Set(["贝叶斯决","贝叶斯","贝叶","叶斯","决策理论","斯决策","贝叶斯决策"]));
 set[0].links.add("实验");
 const results=scoreRows(set,q);
 assert.equal(results.length,7);
 assert.deepEqual(results[0],{path:"课程",line:24,rank:results[0].rank,reasons:["heading"],neighbor:false});
 assert.deepEqual(results[1].reasons,["body","pin","recent"]);
 const reasons=p=>results.find(v=>v.path===p)?.reasons;
 assert.deepEqual(reasons("文献"),["alias_neighbor"]);assert.deepEqual(reasons("作业"),["link"]);
 assert.deepEqual(reasons("实验"),["link"]);assert.deepEqual(reasons("概率论"),["shared_tag"]);assert.equal(reasons("无关"),undefined);
 assert.deepEqual(results,scoreRows(set,q));assert.doesNotMatch(JSON.stringify(results),/损失函数/);
});
test("short Latin search terms respect boundaries and typed continuation",()=>{
 const q=queryTerms("AI"),list=[entry("a"),entry("b")];
 analyze(list[0],q,"name","FAIR assessment");analyze(list[1],q,"heading","AI with feedback");
 assert.deepEqual(scoreRows(list,q).map(r=>r.path),["b"]);
 const p={action:"related",query:"决策理论"};
 assert.equal(validStudyAction(p),true);
 for(const patch of [{query:" "},{query:"token=abcdefg"},{extra:"x"},{query:"x".repeat(161)},{offset:50},{within:1},{revision:"x"},{offset:12,revision:"a"+"f".repeat(24),within:-1}])
   assert.equal(validStudyAction({...p,...patch}),false,JSON.stringify(patch));
 assert.ok(validStudyAction({...p,offset:12,revision:"a"+"f".repeat(24),within:12}));
});
