"use strict";

const { day, dateTime, dateStr } = require("./plan-table.js");

// No date guessing across subjects. Fractions, percentages and times in the
// rest of a prompt are not used to choose a month for a short correction.
const full=/^(?:(20\d{2})[-./年]\s*)?(\d{1,2})\s*(?:月|[-./])\s*(\d{1,2})\s*[日号]?$/;
const relative=/^(今天|今早|今晚|明天|明早|明晚|后天|大后天|today|tomorrow)$/i;
const weekday=/^(本|这|下|下下)(?:周|星期)([一二三四五六日天])$/;
const dateExpr=/(?:(?:20\d{2}[-./年]\s*)?\d{1,2}\s*(?:月|[-./])\s*\d{1,2}(?:\s*[日号])?|\d{1,2}\s*[日号])|大后天|今天|明天|后天|[今明][早晚]|(?:本|这|下下?)?(?:周|星期)[一二三四五六日天]|\b(?:tomorrow|today)\b|[0-9]{1,2}[:：]\d{2}/i;
const format=/(开卷|闭卷)/;

function dueDay(raw,previous,today) {
  const whole=full.exec(raw);
  if(whole) {
    const [,year,month,date]=whole;
    const value=dateTime([year || 2000,month,date].join("-")+" 00:00");
    return value===null ? "" : raw;
  }
  const token=raw.toLowerCase();
  const week=weekday.exec(raw);
  if(relative.test(raw) || week) {
    const base=dateTime(today+" 00:00");
    if(base===null)return "";
    const here=(new Date(base*60000).getUTCDay()+6)%7;
    const advance=week ? (week[1].startsWith("下")?week[1].length*7:0)+"一二三四五六日".indexOf(week[2].replace("天","日"))-here :
      token==="大后天"?3:token==="后天"?2:/^明|tomorrow/.test(token)?1:0;
    return dateStr(base+advance*day)+(/早$/.test(raw)?"早上":/晚$/.test(raw)?"晚上":"");
  }
  if(/^(?:周|星期)/.test(raw))return "";
  const prior=dateExpr.exec(previous || "")?.[0];
  const known=prior && full.exec(prior);
  if(!known)return "";
  if(/[:：]/.test(raw)) {
    const [h,m]=raw.split(/[:：]/).map(Number);
    return h<24 && m<60?prior+" "+raw:"";
  }
  if(!/^\d{1,2}\s*[日号]$/.test(raw))return "";
  const [,year,month]=known;
  const next=(year ? year+"年":"")+Number(month)+"月"+raw;
  return full.test(next) ? dueDay(next,"",today) : "";
}

// Associate a trailing "，闭卷" with its course instead of treating it as a
// rule for all subjects. Preserve format when correcting just the time.
function dateClauses(sentence) {
  const parts=[];
  for(const clause of sentence.split(/[,，]/).map(v=>v.trim()).filter(Boolean)) {
    if(parts.length && /^(?:开卷|闭卷)(?:考试)?$/.test(clause) && dateExpr.test(parts.at(-1)))
      parts[parts.length-1]+="，"+clause;
    else parts.push(clause);
  }
  return parts;
}
function examFormat(raw) {return format.exec(raw || "")?.[1] || "";}

module.exports = { dueDay, dateExpr, dateClauses, examFormat };
