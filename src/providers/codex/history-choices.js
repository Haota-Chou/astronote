"use strict";

const { tr } = require("../../i18n/index.js");
const { privateOutbound } = require("../../core/private-text.js");
const { normalizeQuestionSpec } = require("../../core/questions.js");
const { nativeQuestions, parseReply } = require("./answers.js");

function textOutput(output) {
  if (Array.isArray(output) && output.length===1) output=output[0]?.text;
  try {return typeof output==="string" ? JSON.parse(output) : output;}
  catch (_) {return null;}
}

function decodeQuestion(p) {
  const async=p.name==="request_user_input_async";
  const args=textOutput(p.arguments);
  if (!args || privateOutbound(JSON.stringify(args))) return;
  const items=args.questions;
  if (Array.isArray(items) && items.some(q=>q?.isSecret || q?.is_secret)) return;
  const call=typeof p.call_id==="string" ? p.call_id : "";
  const native=nativeQuestions(items,async ? call : "");
  // Never reinterpret a rejected native question (e.g. duplicate IDs or a
  // secret field) by dropping metadata in the compatibility normalizer.
  const spec=native?.spec || (!args.isSecret && !args.is_secret &&
    !items?.some?.(q=>q?.id) && normalizeQuestionSpec(args));
  if (spec) return {spec,call,async,ids:native?.ids};
}

function summary(values) {
  return values.map((v,i)=>v && (values.length>1 ? "Q"+(i+1)+"："+v : v))
    .filter(Boolean).join("；") || tr("Skipped","已跳过");
}

function fromOutput(request,output) {
  const answers=textOutput(output)?.answers;
  if (!request.ids || request.async || !answers || typeof answers!=="object") return;
  const values=[];
  for (const id of request.ids) {
    if (!Object.hasOwn(answers,id)) return;
    const list=answers[id]?.answers;
    if (!Array.isArray(list) || list.some(v=>typeof v!=="string" || privateOutbound(v))) return;
    values.push(list.map(v=>v.replace(/^user_note: /,"")).join(" · "));
  }
  return summary(values);
}

// The rollout writes the request, its tool output, and sometimes a matching
// AgentMessage in separate append operations. Keep an immutable checkpoint
// across file polls. No original callback or authorization is reconstructed.
function questionLog(previous=[]) {
  const items=previous.slice();
  const log={
    items,
    observe(kind,p) {
      let record;
      if (kind==="response_item" && p.type==="function_call" &&
          ["request_user_input_async","request_user_input","ask_user_question"].includes(p.name)) {
        record=decodeQuestion(p);
      } else if (kind==="event_msg" && p.type==="item_completed" && p.item?.questions?.length) {
        record=decodeQuestion({name:"request_user_input_async",call_id:p.item.id,arguments:{questions:p.item.questions}});
      } else if (kind==="response_item" && p.type==="function_call_output" && p.call_id) {
        const i=items.findIndex(r=>r.call===p.call_id && !r.summary);
        if (i!==-1) {
          const text=fromOutput(items[i],p.output);
          if (text) items[i]={...items[i],summary:text};
        }
      }
      if (record && (!record.call || !items.some(r=>r.call===record.call))) items.push(record);
    },
    isEcho(text) {
      return items.some(r=>r.async && (r.spec.questions || [r.spec]).map(q=>
        [q.question,...q.options.map(o=>"- "+o.label)].join("\n")).join("\n\n")===text);
    },
    reply(text) {
      const answers=parseReply(text);
      if (!answers) return false;
      const matched=new Set(), updates=[];
      for (const [i,r] of items.entries()) {
        if (!r.async || !r.ids) continue;
        const questions=r.spec.questions || [r.spec];
        const values=r.ids.map((id,j)=>answers.find(a=>a.questionItemId===id && a.question===questions[j].question)?.answer);
        if (!values.some(Boolean)) continue;
        const label=summary(values);
        if (r.summary && r.summary!==label) return false;
        for (const [j,value] of values.entries()) if (value) matched.add(r.ids[j]);
        updates.push([i,{...r,summary:label}]);
      }
      // Preserve ordinary user text if any ID is unknown, duplicated or stale.
      if (matched.size!==answers.length) return false;
      for (const [i,record] of updates) items[i]=record;
      return true;
    },
    attach(msg,finish=false) {
      const resolved=items.filter(r=>finish || r.summary);
      if (!resolved.length) return msg;
      const choices=resolved.map(({spec,summary})=>({spec,...(summary ? {summary} : {})}));
      for (let i=items.length-1;i>=0;i--) if (finish || items[i].summary) items.splice(i,1);
      return {...msg,choices:[...(msg.choices || []),...choices]};
    },
    pending() {return items.filter(r=>!r.summary).at(-1)?.spec;}
  };
  return log;
}

module.exports={ questionLog };
