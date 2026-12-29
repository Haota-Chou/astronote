"use strict";
const assert=require("node:assert/strict");
const test=require("node:test");
const {readTable,dateTime,sameDuration,calendar}=require("../../src/core/study/plan-table.js");
const {planSchedule,checkSchedule,validSchedule,windows}=require("../../src/core/study/schedule.js");
const args={action:"schedule",path:"复习.md",from:"2027-01-11 10:13",hours:"08:00-12:00,13:00-21:00",silent:"08:30-13:30",rest:10,focus:60,dailyLimit:150};
const header="|日期|星期|时段|课程|任务|状态|类型|分钟|编号|前置|优先级|批注|\n|"+"---|".repeat(12);
const doc=["---","tags: study","---","# 期末 · 目标 90 分",header,
  "|2027-01-09|周六|08:00-08:30|ML|[x] 上轮|已完成|背诵|30|a|-|-|手写 \\| 笔记|",
  "|2027-01-10|日|10:00-10:40|ML|决策树第一轮|待办|有声网课|40|b|a|必考|保留|",
  "|2027-01-10|周日|11:00-12:00|ML|模拟考试|未完成|模拟|60|c|b|必考|考试前复核|",
  "|2027-01-10|周日|12:00-12:30|GIS|第二轮|[ ]|计算题|30|d|-|重点|[[GIS]]|",
  "|2027-01-10|周日|13:00-13:50|概率|条件概率推导|计划|背诵|50|-|d|-|要写分母|",
  "|2027-01-11|周一|10:30-11:30|高数|上课|-|课表|60|-|-|-|教师答疑|",
  "|2027-01-11|周一|12:00-13:30|-|午睡|-|休息|90|-|-|-|-|",
  "|2027-01-12|周二|09:00-11:00|ML|期末考试|固定|考试|120|-|-|-|闭卷|",
  "|2027-01-13|周三|09:00-11:00|GIS|考试|固定|考试|120|-|-|-|开卷|",
  "|2027-01-14|周四|09:00-11:00|概率|考试|固定|考试|120|-|-|-|闭卷|",
  "","> 保留我的笔记。",""].join("\n");
const change=(a,b)=>planSchedule(doc.replace(a,b),args);
test("plan respects three exam dates, prerequisites, quiet hours, completed work, budgets and annotations",()=>{
 const result=planSchedule(doc,args);
 assert.equal(result.status,"proposed",JSON.stringify(result.issues));assert.equal(result.applied,false);
 assert.equal(result.moves.length,4);assert.equal(result.exams.length,3);
 assert.deepEqual(result.daily.map(r=>[r.date,r.minutes,r.finished]),[["2027-01-09",30,30],["2027-01-11",130,0],["2027-01-12",50,0]]);
 assert.equal(result.totalMinutes,210);assert.equal(result.completed,1);
 const before=readTable(doc),after=readTable(result.proposal);
 assert.deepEqual(checkSchedule(after).issues,[]);assert.equal(after.found,1);
 for(const [i,old] of before.rows.entries()){
   const r=after.rows[i];assert.deepEqual(r.values.slice(3),old.values.slice(3));
   if(old.fixed)assert.equal(before.lines[old.n],after.lines[r.n]);
   else assert.ok(r.begin>=dateTime(args.from));
 }
 assert.equal(calendar(after.rows[1].begin),"2027-01-11 13:30");
 assert.ok(after.rows[2].begin>=after.rows[1].end+10);
 assert.ok(result.proposal.startsWith("---\ntags: study\n---\n# 期末 · 目标 90 分"));
 assert.equal(planSchedule(result.proposal,args).proposal,result.proposal);
});
test("plan rejects unknown duration, state, dates, cyclic dependencies, marked-up totals or mismatched tables without writing",()=>{
 const bad=[
 ["周六","周一","weekday"],["|30|a|","|40|a|","duration"],["|待办|","|卡住|","unknown_status"],
 ["01-09","02-29","date"],["|a|-|","|d|-|","duplicate_id"],["|b|a|","|b|x|","missing_dependency"],
 ["|类型|","|任务|","duplicate_column"]];
 for(const [a,b,code] of bad){const r=change(a,b);assert.equal(r.error,"fix_schedule_input");assert.ok(r.issues.some(i=>i.code===code && i.line>=5));assert.ok(!r.proposal);}
 assert.equal(change("|b|a|","|b|c|").error,"cyclic_prerequisites");
 assert.equal(change("\n","\r\n").issues[0].code,"mixed_line_endings");
 assert.equal(change("> 保留","<!-- astronote:minutes -->\n> 保留").error,"manual_stats");
 assert.equal(change("10:30-11:30","11:30-12:30").error,"review_schedule_conflicts");
 const impossible=planSchedule(doc,{...args,from:"2027-01-14 15:00"});
 assert.equal(impossible.error,"no_complete_plan_found");assert.ok(!impossible.proposal);
 const modest=planSchedule(doc,{...args,focus:45});
 assert.ok(modest.issues.some(i=>i.code==="session_too_long"));
});
test("English dates, midnight, CRLF, capacity and code examples",()=>{
 const base=[" date | time | course | task | day | id | after | state  "," --- | --- | --- | --- | --- | --- | --- | --- ",
 " 2027-01-10 | 23:50–00:20 | ENG | done reading | Sun | A | - | done  ",
 " 2027-01-11 | 06:30-08:00 | ENG | vocabulary | Monday | B | A | todo  "].join("\r\n");
 const text="~~~md\r\n"+base+"\r\n~~~\r\n"+base;
 const r=planSchedule(text,{...args,from:"2027-01-11 23:00",hours:"21:00-24:00",through:"2027-01-13 10:00",focus:90},false);
 assert.equal(r.moves[0].to,"2027-01-12 21:00");assert.equal(r.fixed,1);
 assert.deepEqual(r.daily.map(d=>d.minutes),[10,20,90]);
 assert.equal(r.proposal.match(/Daily study minutes/g).length,1);assert.ok(r.proposal.includes(" Tuesday |"));
 assert.ok(!/(?<!\r)\n/.test(r.proposal));assert.ok(r.proposal.startsWith("~~~md\r\n"+base));
 assert.equal(planSchedule(text,args).error,"missing_deadline");
 assert.equal(planSchedule("普通文本",args).error,"schedule_table_required");
});
test("typed schedule arguments and civil-time arithmetic",()=>{
 assert.equal(validSchedule(args),true);
 for(const part of [{path:"x.exe"},{hours:[]},{silent:"10:99-11:00"},{hours:"00:00-11:00,10:00-12:00"},{from:"2027-02-29 12:00"},{dailyLimit:0},{rest:-1},{focus:3.1},{through:args.from}])
   assert.equal(validSchedule({...args,...part}),false);
 assert.equal(calendar(dateTime("1969-12-31 23:50")),"1969-12-31 23:50");
 assert.deepEqual(windows([[0,100]],[[0,10],[4,45],[71,80]]),[[45,71],[80,100]]);
 const prev=process.env.TZ;
 try {
   process.env.TZ="America/New_York";
   if(new Date(2027,2,14,1).getTimezoneOffset()!==new Date(2027,2,14,4).getTimezoneOffset())
     assert.equal(sameDuration(dateTime("2027-03-14 01:30"),dateTime("2027-03-14 03:30")),false);
 } finally {if(prev===undefined)delete process.env.TZ;else process.env.TZ=prev;}
});
test("schedule checker flags prerequisite and timestamp conflicts, wrong totals, after-exam work",()=>{
 const raw=doc.replace("11:00-12:00","09:20-10:20").replace("2027-01-10|周日|13:00","2027-01-14|周四|13:00");
 const out=checkSchedule(readTable(raw+"\n<!-- astronote:minutes -->"));
 for(const code of ["overlap","prerequisite","after_exam","totals"])assert.ok(out.issues.some(i=>i.code===code),code);
});
