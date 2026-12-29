"use strict";

const { clean, fieldKey, canRemember, safeText } = require("./state.js");
const { facts, putFact } = require("./memory.js");

const fragments=text=>String(text||"").split(/[。！？!?；;\n，,]/).map(v=>v.trim()).filter(Boolean);
const replace=/(?:改为|改成|改到|改在|更正为|调整为|变更为|变为|换为|移至|推迟到|提前到|更新为|instead[: ]+|changed to|corrected to)/i;
const repair=/^(?:纠正|更正|修正|补充|之前说错了?|实际上|请把|把|将|其实|重新确认|还有|另外|以及|请记住|correction|update)\s*[，,:：]?\s*/i;
const dateExpr=/(?:20\d{2}[-./年]\s*)?(?:\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{1,2}[-./]\d{1,2})|明天|后天|周[一二三四五六日天]|星期[一二三四五六日天]|tomorrow|[0-9]{1,2}:\d{2}/i;
const event=/(?:期末)?(?:考试|开考|截止|到期|交卷|最迟|交付|提交|deadline|exam|due date)(?:时间|日期|日)?/i;
const option=/可以吗|是否|假如|如果|要不要|假设|建议|考虑|可能|比如|[?？]|\b(?:maybe|if|what if|would)\b/i;
function correctedValue(text,key) {
  if(!key || option.test(text))return "";
  const values=[];
  for(const raw of fragments(text)) {
    const clause=raw.replace(repair,""), match=replace.exec(clause);
    if(!match)continue;
    const a=clause.slice(0,match.index).trim().replace(/(?:从|由|原来是).+$/,"");
    if(fieldKey(a)!==fieldKey(key))continue;
    const value=clause.slice(match.index+match[0].length).replace(/^[是为：:\s]+/,"").trim();
    if(safeText(value,360))values.push(value);
  }
  return values.length===1?values[0]:"";
}

// Explicit corrections are local to this task. The original project preference
// can be reviewed or edited by its owner, never silently replaced by a model.
function applyCorrection(s,t,text) {
  if(!replace.test(text) || option.test(text))return;
  for(const fact of facts(s.j,s).filter(v=>!v.reason)) {
    const value=correctedValue(text,fact.key);
    if(!value || value===fact.text || !canRemember(s.j.data,value))continue;
    putFact(s.j,s,{key:fact.key,text:value,scope:"task",source:"correction",confirmed:true},fact.scope==="task"?fact.id:undefined);
    for(const k of ["constraints","decisions"])if(t[k])t[k]=t[k].filter(v=>!(v.includes(fact.key)&&v.includes(fact.text)));
  }
}

function dateTag(clause,dates=[]) {
  clause=clause.replace(repair,"");
  const match=replace.exec(clause),when=event.exec(clause);
  const fragment=match?clause.slice(match.index+match[0].length):clause;
  const expression=dateExpr.exec(fragment);
  if(!expression)return;
  const at=match?match.index+match[0].length+expression.index:expression.index;
  let subject=clause.slice(0,when && when.index<at?when.index:match?.index ?? at)
    .replace(/[：:是于为在的\s]+$/,"").trim();
  if (subject.length>52)return;
  const known=dates.find(d=>fieldKey(d.subject)===fieldKey(subject));
  if(!when && !known && !/(?:开卷|闭卷|考|截止|交作业)/.test(clause))return;
  if(!subject && dates.length===1 && match)subject=dates[0].subject;
  const kind=when?.[0] || known?.kind || "";
  const key=fieldKey(subject)+( /考|exam/i.test(kind)?"-exam":"-due");
  const start=clause.slice(at).replace(/(?:之前|以前)?[，。；]*$/,"");
  return {key,subject,kind,value:clean([subject,kind,start].filter(Boolean).join(" "),160)};
}
function updateDeadlines(t,text) {
  if(!text || option.test(text))return;
  const dates=t.dates || [];
  for(const clause of fragments(text)) {
    const value=dateTag(clause,dates);
    if(!value)continue;
    if(!value.subject && !dates.some(v=>v.key===value.key) && dates.length>1 && replace.test(clause)) {
      t.ambiguousDate=true;continue;
    }
    const prior=dates.find(v=>v.key===value.key);
    if(prior) {
      for(const key of ["constraints","decisions","corrections","pending"])if(t[key])
        t[key]=t[key].filter(v=>!fragments(v).some(f=>dateTag(f,dates)?.key===value.key));
      dates.splice(dates.indexOf(prior),1);
    }
    dates.unshift(value);
    t.dates=dates;
    t.deadline=dates.map(d=>d.value).join(" · ");
    t.ambiguousDate=false;
  }
}
function primaryGoal(text) {
  const parts=fragments(text);
  const keep=parts.filter(v=>!dateTag(v) && !/^(?:待办|未完成|后续|下一步|接下来)|简称|暂称|叫作|下称|记作|改为|改成/.test(v));
  if(keep.length)return clean(keep.join("，"),480);
  return dateTag(parts[0] || "")?.kind || clean(parts[0],280);
}
function hasDate(text,t) {
  return fragments(text).some(v=>dateTag(v,t.dates));
}

module.exports = { primaryGoal, applyCorrection, hasDate, updateDeadlines, correctedValue };
