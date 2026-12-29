"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {newProject,emptyState}=require("../../src/core/study/state.js");
const {sourceFor,includeRange,evidenceOf,recordRead,recordMedia,missingPages,totals,markChanged}=require("../../src/core/study/coverage.js");
const {noteReferences,cite,saveOutput,impacts,relationship,coverageGaps,locationObserved}=require("../../src/core/study/citations.js");
const {validVaultAction,makeVaultTool}=require("../../src/core/action-tools.js");
function fixture(path="slides.pptx") {
 const p=newProject(),file=path=>sourceFor(p,{path,type:"vault",stamp:"1"}),r=file(path);
 return {p,r,file};
}
test("read ledgers union intervals without bridging holes, even out of sequence",()=>{
 const {r}=fixture();
 recordRead(r,{text:"abcd",page:2,pages:3,offset:3});
 assert.deepEqual(missingPages(r),[[1,3]]);
 recordRead(r,{text:"xyz",page:2,pages:3,offset:0,next:{offset:3,page:2},truncated:true});
 assert.deepEqual(missingPages(r),[[1,1],[3,3]]);
 recordRead(r,{text:"slide",page:3,pages:3,offset:0});
 assert.deepEqual(missingPages(r),[[1,1]]);
 recordRead(r,{text:"slide",page:1,pages:3,next:{page:2}});
 assert.equal(evidenceOf(r).complete,true);assert.deepEqual(missingPages(r),[]);
 recordRead(r,{error:"denied"});assert.equal(evidenceOf(r).status,"failed");assert.ok(evidenceOf(r).complete);
 assert.deepEqual(includeRange([[0,2],[5,8]],1,6),[[0,8]]);
 assert.deepEqual(includeRange([[0,2]],2.01,6),[[0,2],[2.01,6]]);
});
test("a title, headings, selection, rendered blank page and hidden sections cannot count as full text",()=>{
 const {r}=fixture();
 recordRead(r,{title:"How"},{discovered:true});assert.equal(evidenceOf(r).read,"discovered");
 recordRead(r,{}, {opened:true});assert.equal(evidenceOf(r).read,"opened");
 recordRead(r,{text:"only heading",pages:1,page:1,heading:"Scope"});
 assert.equal(locationObserved(r,{generation:1,heading:"Scope"}),true);
 recordRead(r,{text:"",image:{},pages:1,page:1});assert.equal(evidenceOf(r).complete,false);
 assert.deepEqual(evidenceOf(r).images,[[1,1]]);
 recordRead(r,{text:"[masked]",redacted:true,pages:1,page:1});assert.equal(evidenceOf(r).complete,false);
 recordRead(r,{text:"more",offset:8,truncated:false,page:1,pages:1});assert.equal(evidenceOf(r).complete,false);
});
test("changed revisions never combine old and new pages, scoped inventory distinguishes unknown denominators",()=>{
 const {r,file}=fixture("test.md");
 recordRead(r,{text:"start",offset:0,revision:"a",pages:1,next:{offset:5}});
 recordRead(r,{text:"end",offset:5,revision:"b",pages:1});
 assert.equal(evidenceOf(r).complete,false);
 recordRead(r,{text:"start",offset:0,revision:"b",pages:1,next:{offset:5}});
 assert.equal(evidenceOf(r).complete,true);
 const other=file("Second.pdf");assert.equal(totals([r]).files,null);assert.equal(totals([r,other],true).pages,null);
 recordRead(other,{text:"x",pages:1});assert.equal(totals([r,other],true).pages,2);
 markChanged(r,"2");assert.equal(totals([r,other],true).filesRead,1);assert.equal(evidenceOf(r).status,"updated");
});
test("video controls, cue intervals, literal frame samples and real playback remain distinct",()=>{
 const row=sourceFor(newProject(),{type:"media",url:"https://example.org/course"});
 recordMedia(row,{evidence:"metadata",duration:150});assert.equal(evidenceOf(row).read,"opened");
 recordMedia(row,{evidence:"playback",start:0,end:2,decodedFrames:0});assert.deepEqual(row.played,[]);
 recordMedia(row,{evidence:"sampled_frames",frames:[{time:1},{time:10}],image:{}});
 assert.ok(!locationObserved(row,{generation:1,time:4}));assert.deepEqual(row.sampled,[1,10]);
 recordMedia(row,{evidence:"captions",cues:[{start:2,end:3},{start:6,end:12}]});assert.ok(!locationObserved(row,{generation:1,time:4}));
 recordMedia(row,{evidence:"playback",start:3,end:5,decodedFrames:40});assert.ok(locationObserved(row,{generation:1,time:4}));
 recordMedia(row,{evidence:"speech",start:30,end:45,cues:[{text:"x"}]});assert.deepEqual(row.speech,[[30,45]]);
 assert.deepEqual(row.played,[[3,5]]);assert.equal(evidenceOf(row).complete,false);
});
test("origin, exam judgment and knowledge checks are independent from a file read",()=>{
 const {p,r}=fixture();recordRead(r,{text:"scope",page:1,pages:1});
 const common={claim:"posterior",origin:"teacher",page:1,scope:"required",part:"problem"};
 const item=cite(p,r,common);assert.ok(!item.reviewed);
 assert.equal(cite(p,r,{...common,page:2}),null);
 for(const scope of ["unmentioned","excluded","absent_in_exams","unlikely"])cite(p,r,{...common,scope,origin:"inference"});
 assert.equal(p.checklist.length,5);
 const gaps=coverageGaps(p,[r]);assert.ok(gaps.some(g=>g.reasons.includes("conflict")));
 assert.ok(gaps[0].reasons.includes("missing_example")&&gaps[0].reasons.includes("missing_derivation"));
 assert.ok(gaps.find(g=>g.item.scope==="excluded").reasons.includes("exclusion_unconfirmed"));
 item.reviewed=Date.now();markChanged(r,"b");assert.equal(coverageGaps(p,[r])[0].verified,false);
});
test("actual links retain page, heading, block and dependency chain; YAML and code examples stay out",()=>{
 const {p,r,file}=fixture("A.pdf"),src="---\nname: [[X]]\n---\n# Guide\n## 计算\n![[A.pdf#page=3|card]]\n~~~\n[[ignored]]\n~~~\n## Other\n[M](B.md#^id)\n\x60[[X]]\x60";
 const link=(path)=>path, refs=noteReferences(src,"First.md",link);
 assert.equal(refs.length,2);assert.equal(refs[0].kind,"calculation");assert.equal(refs[0].locator,"#page=3");assert.equal(refs[1].locator,"#^id");
 saveOutput(p,emptyState(),"First.md",src,link,file,"1");
 const a=file("First.md");relationship(p,a,"Second.md","日程","plan");
 relationship(p,file("Second.md"),"First.md","引用","section");
 assert.deepEqual(impacts(p,Object.values(p.sources)),[]);
 markChanged(r,"2");
 const changed=impacts(p,Object.values(p.sources));
 assert.equal(changed.length,3);assert.equal(changed[0].section,"计算");assert.equal(changed[1].reason,"upstream");
 assert.ok(changed.every(d=>d.section!=="Other"));
});
test("project tools require the registered capability and accept only typed fields",()=>{
 const arg={action:"cite",path:"A.md",origin:"course",claim:"X",page:2};
 assert.equal(validVaultAction(arg,false),false);
 assert.ok(validVaultAction(arg,false,false,true));
 for(const wrong of [{scope:"high"},{time:1},{claim:"token=abc"},{action:"impact"},{reviewed:true},{path:"../x.md"}])
   assert.equal(validVaultAction({...arg,...wrong},false,false,true),false);
 assert.ok(makeVaultTool(false,false,false,true).inputSchema.properties.action.enum.includes("impact"));
 assert.ok(!makeVaultTool(false,false,false).inputSchema.properties.action.enum.includes("cite"));
});
