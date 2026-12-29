"use strict";

const { clean, fieldKey, canRemember, safeText } = require("./state.js");
const { dueDay, dateExpr, dateClauses, examFormat } = require("./due-date.js");
const { facts, putFact } = require("./memory.js");

const fragments=text=>String(text||"").split(/[。！？!?；;\n，,]/).map(v=>v.trim()).filter(Boolean);
const replace=/(?:改为|改成|改到|改在|更正为|调整为|变更为|变为|换为|移至|推迟到|提前到|更新为|instead[: ]+|changed to|corrected to)/i;
const repair=/^(?:纠正|更正|修正|补充|之前说错了?|实际上|请把|把|将|其实|重新确认|还有|另外|以及|请记住|correction|update)\s*[，,:：]?\s*/i;
const event=/(?:期末)?(?:考试|开考|截止|到期|交卷|最迟|交付|提交|deadline|exam|due date)(?:时间|日期|日)?/i;
const option=/可以吗|是否|假如|如果|要不要|假设|建议|考虑|可能|比如|[?？]|\b(?:maybe|if|what if|would)\b/i;
function eventKey(key) {
  const normalized=fieldKey(key);
  const kind=event.exec(normalized);
  if(!kind || kind.index+kind[0].length!==normalized.length)return "";
  return normalized.slice(0,kind.index)+(/考|exam/i.test(kind[0])?"-exam":"-due");
}
function correctedValue(text,key) {
  if(!key || !replace.test(text))return "";
  const values=[];
  for(const raw of statements(text).flatMap(fragments)) {
    const clause=raw.replace(repair,""), match=replace.exec(clause);
    if(!match)continue;
    const a=clause.slice(0,match.index).trim().replace(/(?:从|由|原来是).+$/,"");
    if(fieldKey(a)!==fieldKey(key) && !(eventKey(a) && eventKey(a)===eventKey(key)))continue;
    const value=clause.slice(match.index+match[0].length).replace(/^[是为：:\s]+/,"").trim();
    if(safeText(value,360))values.push(value);
  }
  return values.length===1?values[0]:"";
}

// Explicit corrections are local to this task. The original project preference
// can be reviewed or edited by its owner, never silently replaced by a model.
function applyCorrection(s,t,text) {
  if(!replace.test(text))return;
  for(const fact of facts(s.j,s).filter(v=>!v.reason)) {
    let value=correctedValue(text,fact.key);
    const key=value && eventKey(fact.key);
    if(key && dateExpr.test(value)) {
      const date=t.dates?.find(d=>d.key===key);
      if(t.ambiguousDate || !date)continue;
      const prefix=[date.subject,date.kind].filter(Boolean).join(" ");
      value=date.value.slice(prefix.length).trim();
    }
    if(!value || value===fact.text || !canRemember(s.j.data,value))continue;
    putFact(s.j,s,{key:fact.key,text:value,scope:"task",source:"correction",confirmed:true},fact.scope==="task"?fact.id:undefined);
    for(const k of ["constraints","decisions"])if(t[k])t[k]=t[k].filter(v=>!(v.includes(fact.key)&&v.includes(fact.text)));
  }
}

function dateTag(clause,dates=[],today) {
  clause=clause.replace(repair,"");
  const match=replace.exec(clause),when=event.exec(clause);
  const fragment=match?clause.slice(match.index+match[0].length):clause;
  const expression=dateExpr.exec(fragment);
  if(!expression)return;
  const at=match?match.index+match[0].length+expression.index:expression.index;
  let subject=clause.slice(0,when && when.index<at?when.index:match?.index ?? at)
    .replace(/[：:是于为在的\s]+$/,"").trim();
  if (subject.length>52)return;
  if(!subject && dates.length===1 && match)subject=dates[0].subject;
  const known=dates.find(d=>fieldKey(d.subject)===fieldKey(subject));
  if(!when && !known && !/(?:开卷|闭卷|考|截止|交作业)/.test(clause))return;
  const kind=when?.[0] || known?.kind || "";
  const key=fieldKey(subject)+( /考|exam/i.test(kind)?"-exam":"-due");
  const prior=dates.find(d=>d.key===key);
  const normalized=dueDay(expression[0],prior?.value,today);
  const suffix=clause.slice(at+expression[0].length).replace(/(?:之前|以前)?[，。；]*$/,"");
  if(/^\d/.test(suffix) && /\d$/.test(expression[0]) || /(?:或(?:者)?|还是|、|\bor\b)\s*/i.test(suffix) && dateExpr.test(suffix) ||
    Array.from(suffix.matchAll(/(\d{1,3})[:：](\d{2,})/g)).some(v=>v[1].length>2 || v[2].length>2 || +v[1]>=24 || +v[2]>=60)) {
    return {key,subject,kind,value:""};
  }
  const book=examFormat(suffix) || examFormat(clause) || examFormat(prior?.value);
  const start=normalized+suffix+(book && !suffix.includes(book)?"，"+book:"");
  return {key,subject,kind,value:normalized ? clean([subject,kind,start].filter(Boolean).join(" "),160) : ""};
}
function statements(text) {
  return String(text || "").split(/(?<=[。！？!?；;\n])/).map(s=>s.trim()).filter(v=>v && !option.test(v));
}
function updateDeadlines(t,text,today) {
  if(!text)return;
  const dates=t.dates || [],corrected=[];
  let invalid=false;
  for(const sentence of statements(text))for(const clause of dateClauses(sentence.replace(/[。；;]$/,""))) {
    const value=dateTag(clause,dates,today);
    if(!value)continue;
    if(!value.value || !value.subject && !dates.some(v=>v.key===value.key) && dates.length>1 && replace.test(clause)) {
      t.ambiguousDate=invalid=true;continue;
    }
    const prior=dates.find(v=>v.key===value.key);
    if(prior) {
      for(const key of ["constraints","decisions","corrections","pending"])if(t[key])
        t[key]=t[key].filter(v=>!fragments(v).some(f=>dateTag(f,dates,today)?.key===value.key));
      dates.splice(dates.indexOf(prior),1);
    }
    if(replace.test(clause))corrected.push(value.value);
    dates.unshift(value);
    t.dates=dates;
    t.deadline=dates.map(d=>d.value).join(" · ");
    t.ambiguousDate=invalid;
  }
  return corrected;
}
function previewDeadline(t,text,today) {
  if(!text || !dateExpr.test(text))return t;
  const proposed={...t,dates:(t.dates || []).slice()};
  updateDeadlines(proposed,text,today);
  return proposed;
}
function primaryGoal(text) {
  const parts=fragments(text);
  const keep=parts.filter(v=>!dateTag(v) && !/^(?:开卷|闭卷)(?:考试)?$/.test(v) && !/^(?:待办|未完成|后续|下一步|接下来)|简称|暂称|叫作|下称|记作|改为|改成/.test(v));
  if(keep.length)return clean(keep.join("，"),480);
  return dateTag(parts[0] || "")?.kind || clean(parts[0],280);
}
function hasDate(text,t) {
  return fragments(text).some(v=>dateTag(v,t.dates));
}

module.exports = { statements, previewDeadline, primaryGoal, applyCorrection, hasDate, updateDeadlines, correctedValue };
