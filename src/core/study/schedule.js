"use strict";

const { day, dateStr, dateTime, span, calendar, sameDuration, readTable, scheduledLine } = require("./plan-table.js");

const beginning=t=>Math.floor(t/day)*day;
const open="<!-- astronote:minutes -->", close="<!-- /astronote:minutes -->";
function rules(arg) {
  const from=dateTime(arg.from),by=arg.through?dateTime(arg.through):null;
  const intervals=raw=>raw.split(/[,，;；]/).map(x=>span(x));
  const hours=intervals(arg.hours || "08:00-22:00"),silent=arg.silent?intervals(arg.silent):[];
  if(from==null || arg.through && (by==null || by<=from) || [...hours,...silent].some(x=>!x) || hours.length+silent.length>24)return;
  hours.sort((a,b)=>a[0]-b[0]);
  if(hours.some((item,i)=>i && hours[i-1][1]>item[0]))return;
  return {from,by,hours,silent,rest:arg.rest ?? 10,max:arg.dailyLimit || day,focus:arg.focus || day};
}
function validSchedule(arg) {
  const valid=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
  return !!arg.path && /\.md$/i.test(arg.path) && ["hours","silent","through","from"].every(k=>!(k in arg) ||
    typeof arg[k]==="string" && !!arg[k].trim() && arg[k].length<=240) &&
    (!("rest" in arg) || valid(arg.rest,0,180)) && (!("dailyLimit" in arg) || valid(arg.dailyLimit,1,day)) &&
    (!("focus" in arg) || valid(arg.focus,1,day)) && !!rules(arg);
}
function totals(rows) {
  const dates=new Map(),courses=new Map();
  for(const item of rows) {
    if(item.block)continue;
    const row=courses.get(item.subject) || {subject:item.subject,minutes:0,done:0,tasks:0};
    row.minutes+=item.minutes;row.tasks++;if(item.done)row.done++;
    courses.set(item.subject,row);
    for(let t=item.begin;t<item.end;){
      const stop=Math.min(item.end,beginning(t)+day),key=dateStr(t);
      const entry=dates.get(key)||{date:key,minutes:0,finished:0};
      entry.minutes+=stop-t;if(item.done)entry.finished+=stop-t;
      dates.set(key,entry);t=stop;
    }
  }
  const daily=[...dates.values()].sort((a,b)=>a.date.localeCompare(b.date));
  const sum=daily.reduce((a,r)=>a+r.minutes,0);
  return {daily,totalMinutes:sum,courses:[...courses.values()]};
}
function statistics(sum,eol,zh) {
  const quantity=zh?"每日学习时长（分钟）":"Daily study minutes";
  const rows=[open,"> [!summary]- "+quantity+" · Σ "+sum.totalMinutes];
  for(const d of sum.daily)rows.push("> "+d.date+" · "+d.minutes+" ("+d.finished+" ✓)");
  return [...rows,close].join(eol);
}
function facts(table) {
  const ids=new Map(),exams=new Map(),errors=[];
  for(const r of table.rows){
    if(r.id && ids.has(r.id))errors.push({line:r.line,code:"duplicate_id"});
    if(r.id)ids.set(r.id,r);
    if(r.exam){
      if(!r.subject || r.subject==="-")errors.push({line:r.line,code:"missing_course"});
      exams.set(r.subject,Math.min(exams.get(r.subject)??Infinity,r.begin));
    }
  }
  for(const r of table.rows)for(const id of r.after)if(!ids.has(id))errors.push({line:r.line,code:"missing_dependency"});
  return {ids,exams,errors};
}
function checkSchedule(table) {
  const {ids,exams,errors}=facts(table);
  const issues=[...table.issues,...errors];
  let prior;
  for(const r of [...table.rows].sort((a,b)=>a.begin-b.begin)) {
    if(prior && prior.end>r.begin)issues.push({code:"overlap",line:r.line,with:prior.line});
    if(!prior || prior.end<r.end)prior=r;
    if(!r.block && r.end>Math.min(r.due??Infinity,exams.get(r.subject)??Infinity))issues.push({code:"after_exam",line:r.line});
    for(const dep of r.after){
      const other=ids.get(dep);
      if(other && (other.end>r.begin || r.done && !other.done))issues.push({code:"prerequisite",line:r.line,with:other.line});
    }
  }
  const start=table.lines.indexOf(open),end=table.lines.indexOf(close),sum=totals(table.rows);
  if(start>=0 || end>=0) {
    const raw=table.lines.slice(start,end+1).join(table.eol);
    if(start<0 || end<=start || ![true,false].some(z=>raw===statistics(sum,table.eol,z)))
      issues.push({code:"totals",line:Math.max(start,0)+1});
  }
  return {issues,...sum};
}
function windows(input,slots) {
  const result=[];
  for(const [start,stop] of input){
    let cursor=start;
    for(const [a,b] of slots){
      if(b<=cursor)continue;
      if(a>=stop)break;
      if(cursor<a)result.push([cursor,a]);
      cursor=Math.max(cursor,b);
      if(cursor>=stop)break;
    }
    if(cursor<stop)result.push([cursor,stop]);
  }
  return result;
}
function planSchedule(text,arg,zh=true) {
  const table=readTable(text),{rows,lines,eol}=table;
  const {ids,exams,errors}=facts(table);
  const fail=(code,issues=[])=>({error:code,issues:issues.slice(0,48),count:issues.length,applied:false});
  if(!validSchedule(arg))return fail("invalid_schedule_request");
  if(table.issues.length && table.found)return fail("fix_schedule_input",[...table.issues,...errors]);
  if(!table.found || !rows.length)return {...fail("schedule_table_required"),
    required:"Markdown table with date, time (range), course and task columns. Optional: state, minutes, type, id, after, priority, deadline. Keep unparsed notes intact."};
  if(rows.length>480)return fail("split_schedule_by_term");
  if(errors.length)return fail("fix_schedule_input",errors);
  const options=rules(arg),{from,by,hours,silent,max,rest,focus}=options;
  const finish=r=>Math.min(by??Infinity,r.due??Infinity,exams.get(r.subject)??Infinity);
  const movable=rows.filter(r=>!r.fixed);
  const fixed=rows.filter(r=>r.fixed);
  const placed=new Map(fixed.map(r=>[r,r]));
  const bounds=movable.map(finish);
  if(!movable.length)return fail("nothing_to_move");
  if(!bounds.every(Number.isFinite))return fail("missing_deadline",movable.filter(r=>!Number.isFinite(finish(r))).map(r=>({line:r.line,code:"missing_deadline"})));
  const latest=Math.max(...bounds);
  if(latest-from>day*370)return fail("split_schedule_by_term");
  const reserved=new Map(),loads=new Map();
  function occupy(r) {
    const extra=r.block?0:rest;
    for(let base=beginning(r.begin-extra);base<r.end+extra;base+=day) {
      const list=reserved.get(base) || [];
      list.push([r.begin-extra,r.end+extra]);
      list.sort((a,b)=>a[0]-b[0]);reserved.set(base,list);
      if(!r.block)loads.set(base,(loads.get(base) || 0)+Math.max(0,Math.min(r.end,base+day)-Math.max(base,r.begin)));
    }
  }
  for(const r of fixed)occupy(r);
  const unscheduled=[],remaining=new Set(movable);
  const unresolved=movable.filter(r=>r.after.some(k=>ids.get(k)===r));
  if(unresolved.length)return fail("cyclic_prerequisites",unresolved.map(r=>({line:r.line,code:"cyclic_prerequisites"})));
  // Earliest deadlines propagate to prerequisites. Prefer high-priority work,
  // then the original order. Never claim that this heuristic proves infeasibility.
  const deadlines=new Map(movable.map(r=>[r,finish(r)]));
  for(let round=0;round<rows.length;round++){
    let changed=false;
    for(const r of rows)for(const id of r.after){
      const dep=ids.get(id);
      const due=(r.fixed?r.begin:deadlines.get(r)-r.minutes)-(r.block?0:rest);
      if(!dep.fixed && deadlines.get(dep)>due){deadlines.set(dep,due);changed=true;}
    }
    if(!changed)break;
    if(round===rows.length-1)return fail("cyclic_prerequisites");
  }
  while(remaining.size) {
    const next=[...remaining].filter(r=>r.after.every(k=>placed.has(ids.get(k)))).sort((a,b)=>
      deadlines.get(a)-deadlines.get(b) || b.priority-a.priority || a.begin-b.begin || a.n-b.n)[0];
    if(!next)break;
    remaining.delete(next);
    const start=next.after.reduce((t,id)=>Math.max(t,placed.get(ids.get(id)).end),from);
    const limit=deadlines.get(next);
    const length=next.minutes;
    if(length>focus || length>max) {
      unscheduled.push({line:next.line,minutes:length,code:"session_too_long"});continue;
    }
    let slot;
    for(let base=beginning(start);base<limit && slot==null;base+=day){
      if((loads.get(base)||0)+length>max)continue;
      const excluded=reserved.get(base) || [];
      let free=windows(hours.map(([a,b])=>[base+a,base+b]),excluded);
      if(next.audio)free=windows(free,silent.map(([a,b])=>[base+a,base+b]).sort((a,b)=>a[0]-b[0]));
      for(const [a,b] of free) {
        const t=Math.max(a,start);
        if(t+length<=Math.min(b,limit) && sameDuration(t,t+length)){slot=t;break;}
      }
    }
    if(slot==null){unscheduled.push({line:next.line,minutes:length,deadline:calendar(limit),code:"no_slot_found"});continue;}
    const updated={...next,begin:slot,end:slot+length};
    placed.set(next,updated);occupy(updated);
  }
  for(const r of remaining)unscheduled.push({line:r.line,minutes:r.minutes,code:"blocked_by_prerequisite"});
  if(unscheduled.length)return fail("no_complete_plan_found",unscheduled);
  const updated=rows.map(r=>placed.get(r));
  const summary=totals(updated);
  const changed=updated.filter((r,i)=>r.begin!==rows[i].begin);
  const output=lines.slice();
  for(const row of rows)if(!row.fixed)output[row.n]=scheduledLine(lines[row.n],row,placed.get(row).begin);
  const stats=statistics(summary,eol,zh),first=lines.indexOf(open),last=lines.indexOf(close);
  if(first>=0 || last>=0) {
    if(first<0 || last<=first || lines.lastIndexOf(close)!==last || lines.lastIndexOf(open)!==first ||
      !/^> \[!summary\]- (?:每日学习时长（分钟）|Daily study minutes) · Σ \d+$/.test(lines[first+1]) ||
      !lines.slice(first+2,last).every(v=>/^> \d{4}-\d\d-\d\d · \d+ \(\d+ ✓\)$/.test(v)))return fail("manual_stats");
    output.splice(first,last-first+1,stats);
  }else output.push("",stats,"");
  const proposal=output.join(eol),check=readTable(proposal),result=checkSchedule(check);
  if(result.issues.length || result.totalMinutes!==summary.totalMinutes || check.rows.length!==rows.length ||
    check.rows.some((r,i)=>r.minutes!==rows[i].minutes || r.title!==rows[i].title || r.subject!==rows[i].subject ||
      r.begin!==updated[i].begin || rows[i].fixed && check.lines[r.n]!==lines[rows[i].n]))return fail("review_schedule_conflicts",result.issues);
  return {status:"proposed",applied:false,proposal,from:arg.from,assumptions:{hours:arg.hours || "08:00-22:00",rest,
    silent:arg.silent || "",dailyLimit:max,focus},fixed:fixed.length,completed:fixed.filter(r=>r.done).length,
    exams:fixed.filter(r=>r.exam).map(r=>({subject:r.subject,at:calendar(r.begin)})),...summary,
    moves:changed.map(r=>({line:r.line,subject:r.subject,minutes:r.minutes,to:calendar(r.begin)}))};
}

module.exports = { planSchedule, checkSchedule, validSchedule, totals, windows };
