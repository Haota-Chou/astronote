"use strict";

const day=1440;
const pad=v=>String(v).padStart(2,"0");
const dateStr=n=>{
  const d=new Date(Math.floor(n/day)*86400000);
  return [d.getUTCFullYear(),pad(d.getUTCMonth()+1),pad(d.getUTCDate())].join("-");
};
const hm=n=>pad(Math.floor(((n%day)+day)%day/60))+":"+pad((n%60+60)%60);
const weekdays=["日","一","二","三","四","五","六"];
function parseDay(text) {
  const m=/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:\s*[(（]?(?:周|星期|礼拜)([日天一二三四五六])[)）]?)?$/.exec(text);
  if(!m || +m[1]<1900 || +m[1]>2200)return null;
  const t=Date.UTC(+m[1],m[2]-1,+m[3])/60000;
  return dateStr(t)===m[1]+"-"+pad(m[2])+"-"+pad(m[3])?{t,weekday:m[4]?.replace("天","日")}:null;
}
function clock(t,end=false) {
  const m=/^(\d{1,2})[:：](\d\d)$/.exec(t);
  return m && +m[2]<60 && (+m[1]<24 || end && +m[1]===24 && +m[2]===0)?+m[1]*60+Number(m[2]):null;
}
function dateTime(text) {
  if(!text)return null;
  const [date,t,...etc]=text.trim().split(/[T\s]+/);
  const d=parseDay(date),time=clock(t);
  return d && time!=null && !etc.length?d.t+time:null;
}
function span(text,overnight=false) {
  const m=/^(\d{1,2}[:：]\d\d)\s*[-–—~～至]\s*(\d{1,2}[:：]\d\d)$/.exec(text.trim());
  if(!m)return null;
  const start=clock(m[1]),end=clock(m[2],true);
  if(start==null || end==null || start===end || !overnight && end<start)return null;
  return [start,end<start?end+day:end];
}
const weekday=t=>weekdays[new Date(t*60000).getUTCDay()];
const calendar=n=>dateStr(n)+" "+hm(n);
function realTime(t) {
  const d=new Date(t*60000);
  const local=new Date(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes());
  return local.getHours()===d.getUTCHours() && local.getMinutes()===d.getUTCMinutes()?local.getTime()/60000:null;
}
function sameDuration(a,b) {
  const from=realTime(a),to=realTime(b);
  return from!==null && to!==null && to-from===b-a;
}
function cells(line) {
  const body=line.trim();
  return body.replace(/^\|/,"").replace(/\|$/,"").split(/(?<!\\)\|/);
}
function tableHeader(next) {
  return next?.includes("|") && cells(next).every(v=>/^\s*:?-+:?\s*$/.test(v));
}
function columns(header) {
  const names={
    date:["日期","date"],weekday:["星期","周几","weekday","day"],time:["时段","时间","时间段","time","slot"],
    subject:["课程","科目","subject","course"],title:["任务","事项","学习内容","内容","task","activity"],
    duration:["时长","分钟","分钟数","时长分钟","预计分钟","duration","minutes","min"],
    state:["状态","进度","完成","state","status","done"],id:["编号","id"],after:["依赖","前置","前置任务","prerequisite","after"],
    type:["类型","类别","type","kind"],deadline:["截止","截止时间","deadline"],priority:["优先级","priority"]
  };
  const keys=header.map(c=>c.trim().normalize("NFKC").replace(/[\s*()]/g,"").toLowerCase());
  const map=Object.fromEntries(Object.entries(names).map(([k,v])=>[k,keys.findIndex(n=>v.includes(n))]));
  map.ambiguous=Object.values(names).some(v=>keys.filter(n=>v.includes(n)).length>1);
  return map;
}
const clear=s=>!s || /^(-+|—|无|none|n\/a)$/i.test(s);
function taskType(state,title,kind) {
  const prefix=kind+" "+title.replace(/^\s*\[[ xX]\]\s*/,"");
  const done=/^(?:\[x\]|x|✅|✔|已完成|完成|done|completed|true|100%)$/i.test(state) ||
    /^\s*(?:[-*+]\s*)?\[[xX]\]|(?:^|\s)(?:✅|✔|已完成)(?:\s|$)/.test(title);
  const exam=/^(考试|正式考试|期末考试|exam)$/i.test(kind) ||
    !/模拟|真题|练习|背诵|复习|准备|冲刺|mock|practice|review/i.test(title) &&
    /(?:考试|期末考|正式考|\bexam\b)/i.test(title);
  const block=exam || /^(?:上课|课表|课程表|休息|睡眠|午饭|晚饭|通勤|class|break|rest|sleep|blocked)$/i.test(kind) ||
    /^(?:上课|课表|休息|午休|睡眠|睡觉|早餐|午餐|晚餐|午饭|晚饭|通勤|class\b|rest\b|sleep\b|break\b)/i.test(title);
  const fixed=done || block || /^(?:fixed|locked)$/i.test(kind) || /^(?:固定|锁定|不可移动|不动|fixed|locked|🔒)$/i.test(state) || /🔒|固定/.test(kind);
  const audio=!/静音|无声|字幕版|silent/i.test(prefix) && /视频|有声|录音|网课|听力|音频|audio|video/i.test(prefix);
  return {fixed,done,exam,block,audio};
}
function readTable(text) {
  const rows=[],issues=[];
  const lines=text.split(/\r?\n/),eol=text.includes("\r\n")?"\r\n":"\n";
  let map,start=-1,found=0,fence,unparsed=0,yaml=/^\uFEFF?---\s*$/.test(lines[0]);
  let comment=false;
  if(eol==="\r\n" && /(^|[^\r])\n/.test(text))issues.push({line:1,code:"mixed_line_endings"});
  for(let i=0;i<lines.length;i++){
    const line=lines[i],mark=/^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(yaml) {if(i && /^(?:---|\.\.\.)\s*$/.test(line))yaml=false;continue;}
    if(!fence && (comment || /^\s*<!--/.test(line))) {
      comment=!line.includes("-->");map=null;continue;
    }
    if(mark){
      if(!fence)fence=mark;
      else if(mark.startsWith(fence) && line.trim()===mark)fence=null;
      map=null;continue;
    }
    if(fence)continue;
    if(!line.includes("|") || line.length>24000){if(line.length>24000 && map)issues.push({line:i+1,code:"wide_row"});map=null;continue;}
    const values=cells(line);
    if(lines[i+1]?.includes("|") && cells(lines[i+1]).every(c=>/^\s*:?-{2,}:?\s*$/.test(c))) {
      const fields=columns(values);
      if(fields.date>=0 && fields.time>=0 && fields.title>=0 && fields.subject>=0) {
        found++;map={...fields,width:values.length};start=i;
        if(fields.ambiguous)issues.push({line:i+1,code:"duplicate_column"});
        if(cells(lines[i+1]).length!==values.length)issues.push({line:i+2,code:"table_width"});
      }else map=null;
      i++;continue;
    }
    if(!map)continue;
    const get=k=>values[map[k]]?.trim() || "";
    const problem=code=>issues.push({line:i+1,code});
    const d=parseDay(get("date")),period=span(get("time"),true);
    if(!d || !period || !get("title") || values.length!==map.width) {
      unparsed++;
      problem(!d?"date":!period?"time":"table_width");continue;
    }
    const begin=d.t+period[0],end=d.t+period[1],minutes=end-begin;
    if(!sameDuration(begin,end))problem("clock_change");
    const w=get("weekday").replace(/^(?:星期|礼拜|周)/,"").replace("天","日");
    const actual=weekday(begin),en=["sun","mon","tue","wed","thu","fri","sat"][weekdays.indexOf(actual)];
    if(w && w!==actual && w.toLowerCase().slice(0,3)!==en || d.weekday && d.weekday!==actual)problem("weekday");
    const duration=get("duration");
    if(duration && !clear(duration)){
      const m=/^(\d+(?:\.\d+)?)\s*(分钟|min|分|小时|h)?$/i.exec(duration);
      if(!m || Math.abs(+m[1]*(/小时|h/i.test(m[2])?60:1)-minutes)>.001)problem("duration");
    }
    const subject=get("subject"),state=get("state"),title=get("title"),kind=get("type");
    const type=taskType(state,title,kind);
    if(!type.fixed && (!subject || clear(subject)))problem("missing_course");
    const after=get("after"),id=get("id");
    const deps=clear(after)?[]:after.split(/[\s,，;；、]+/).filter(Boolean);
    const deadline=get("deadline"),due=clear(deadline)?null:dateTime(deadline);
    if(due===null && !clear(deadline))problem("deadline");
    if(!type.fixed && state && !clear(state) && !/^(?:\[ *\]|待办|待复习|未完成|未开始|计划|待完成|延期|进行中|待做|pending|todo|open|false|0%)$/i.test(state))problem("unknown_status");
    const priority=/必考|最高|^1$|^high$/i.test(get("priority"))?2:/重点|^2$|^medium$/i.test(get("priority"))?1:0;
    rows.push({...type,n:i,line:i+1,values,map,subject,title,id:clear(id)?"":id,after:deps,begin,end,minutes,due,priority,table:start});
  }
  if(found && (fence || comment))issues.push({line:lines.length,code:"unclosed_region"});
  return {rows,issues,lines,eol,found,unparsed};
}
function scheduledLine(source,r,start) {
  if(start===r.begin)return source;
  const cells=r.values.slice();
  const change=(k,value)=>{
    const i=r.map[k];if(i<0)return;
    cells[i]=cells[i].replace(/^\s*.*?\s*$/,v=>v.slice(0,v.length-v.trimStart().length)+value+v.slice(v.trimEnd().length));
  };
  const w=weekday(start),old=cells[r.map.date].trim();
  change("date",dateStr(start)+(/星期|周|礼拜/.test(old)?"（周"+w+"）":""));
  if(r.map.weekday>=0){
    const value=cells[r.map.weekday].trim();
    const en=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][weekdays.indexOf(w)];
    change("weekday",/^[a-z]+$/i.test(value)?en.slice(0,value.length<=3?3:undefined):value.includes("星期")?"星期"+w:value.length===1?w:"周"+w);
  }
  change("time",hm(start)+"–"+((start%day+day)%day+r.minutes===day?"24:00":hm(start+r.minutes)));
  const lead=source.match(/^\s*\|?/)?.[0] || "",tail=source.match(/(?<!\\)\|?\s*$/)?.[0] || "";
  return lead+cells.join("|")+tail;
}

module.exports = { cells, tableHeader, day, dateStr, hm, dateTime, span, calendar, sameDuration, readTable, scheduledLine };
