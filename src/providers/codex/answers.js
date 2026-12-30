"use strict";

const { privateOutbound } = require("../../core/private-text.js");
const { answerSummary } = require("../../core/choice-text.js");
const { tr } = require("../../i18n/index.js");

// Adapted from the Codex 0.180 TUI request_user_input, async_questions and
// async_question_reply modules. See THIRD_PARTY_NOTICES.md. The sidebar
// commits only explicitly selected labels and never restores tool authority.
const start = "<send_user_message_question_reply>";
const end = "</send_user_message_question_reply>";
const key = (id,index)=>JSON.stringify(["request_user_input_async",id,index]);
function safe(value) {
  return typeof value==="string" && !!value.trim() && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value) &&
    !privateOutbound(value);
}

function nativeQuestions(items, asyncId="") {
  if (!Array.isArray(items) || !items.length) return;
  const ids=new Set(), questions=[];
  for (const [index,item] of items.entries()) {
    const id=asyncId ? key(asyncId,index) : item?.id;
    const question=asyncId ? item?.title : item?.question;
    if (!safe(id) || ids.has(id) || item?.isSecret || item?.is_secret || !safe(question) ||
        item.options!=null && !Array.isArray(item.options)) return;
    ids.add(id);
    const options=[], seen=new Set();
    for (const opt of item.options || []) {
      const label=typeof opt==="string" ? opt : opt?.label;
      if (!safe(label) || seen.has(label) || opt?.description && !safe(opt.description)) return;
      seen.add(label);
      options.push({label,...(opt?.description ? {description:opt.description} : {})});
    }
    questions.push({question,options});
  }
  return {ids:[...ids], spec:questions.length===1 ? questions[0] : {...questions[0],questions}};
}

// Options are not split on punctuation. A native note is an additional
// answer belonging to that question, even for a batch of free-form fields.
function answersFor(request, answer) {
  const groups=request.spec.questions || [request.spec];
  const answers=Object.create(null);
  groups.forEach((q,i)=>{
    const selected=answer.groups?.[i] || (groups.length===1 && Array.isArray(answer.selected) ? answer.selected : []);
    const values=answer.skipped ? [] : selected.filter(label=>q.options.some(o=>o.label===label)).slice(0,1);
    const note=answer.notes?.[i]?.trim() || (groups.length===1 ? answer.note?.trim() : "");
    if (!answer.skipped && note && safe(note)) values.push("user_note: "+note);
    answers[request.ids[i]]={answers:values};
  });
  return {answers};
}

function asyncReply(request, answer) {
  if (answer.skipped) return "";
  const replies=[],groups=request.spec.questions || [request.spec];
  const values=answersFor(request,answer).answers;
  for (const [i,q] of groups.entries()) {
    const questionItemId=request.ids[i];
    const text=values[questionItemId].answers.map(s=>s.replace(/^user_note: /,"")).join(" · ");
    if (text) replies.push({questionItemId,question:q.question,answer:text});
  }
  return replies.length ? start+"\n"+JSON.stringify(replies).replaceAll("<","\\u003c")+"\n"+end : "";
}

function parseReply(text) {
  if (typeof text!=="string") return;
  let source=text.trim();
  const prefix="\n## My request for Codex:\n";
  if (source.startsWith("# Context from my IDE setup:\n") && source.includes(prefix))
    source=source.slice(source.lastIndexOf(prefix)+prefix.length).trim();
  if (!source.startsWith(start) || !source.endsWith(end)) return;
  try {
    const value=JSON.parse(source.slice(start.length,-end.length));
    const items=Array.isArray(value) ? value : [value];
    if (items.length && items.every(v=>safe(v?.questionItemId) && safe(v.question) && safe(v.answer))) return items;
  } catch (_) { /* Partial envelopes are ordinary text. */ }
}

function recordAnswer(run,spec,answer) {
  const summary=answer.skipped ? tr("Skipped","已跳过") : answerSummary(spec,answer);
  if (!privateOutbound(JSON.stringify([spec,summary]))) (run.choices ||= []).push({spec,summary});
}

module.exports = { nativeQuestions, answersFor, asyncReply, parseReply, recordAnswer };
