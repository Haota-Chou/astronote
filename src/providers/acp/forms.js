"use strict";

const { safePrompt } = require("../native-permission.js");
const { privateOutbound } = require("../../core/private-text.js");
const { tr } = require("../../i18n/index.js");

function choices(field) {
  if (field.type==="boolean") return [["true",true],["false",false]];
  const item=field.items || field;
  return (item.oneOf || item.anyOf || item.enum || []).map((entry,index)=>{
    const value = typeof entry==="string" ? entry : entry.const;
    return [entry.title || value || String(index+1),value];
  });
}

// No default accepts, browser URLs, authentication forms, or field values
// supplied by the requester. Kimi pairs a choice field with a free answer.
async function askForm(view, hooks, params, current) {
  const schema=params.requestedSchema;
  const fields=schema?.properties;
  if (params.mode!=="form" || !fields || !view.promptUserQuestionCard ||
      privateOutbound(JSON.stringify(fields))) return {action:"decline"};
  const content=Object.create(null);
  for (const [key,field] of Object.entries(fields)) {
    if (!current()) return {action:"cancel"};
    if (key.endsWith("_other") && Object.hasOwn(fields,key.slice(0,-6))) continue;
    const items=choices(field), index=new Map();
    const multi=field.type==="array";
    const options=items.map(([name,value],i)=>{
      let label=String(name);
      if (index.has(label)) label+=" ("+(i+1)+")";
      index.set(label,value);
      return {label};
    });
    const question=[params.message,field.title || field.description || key].filter(Boolean).join("\n");
    const answer=await view.promptUserQuestionCard({question,options,multi_select:multi},hooks.setStatus,hooks.runCtx);
    if (!current()) return {action:"cancel"};
    if (answer.skipped) continue;
    const selected=answer.selected.filter(x=>index.has(x)).map(x=>index.get(x));
    if (selected.length) content[key]=multi ? selected : selected[0];
    if (!options.length && field.type==="string" && answer.selected[0]) content[key]=answer.selected[0];
    const note=answer.note?.trim();
    if (note) {
      const other=key+"_other";
      if (fields[other]?.type==="string") {
        content[other]=note;
        if (!multi) delete content[key];
      } else if (!options.length && field.type==="string") content[key]=[answer.selected[0],note].filter(Boolean).join(" · ");
      else if (["integer","number"].includes(field.type) && Number.isFinite(Number(note)) &&
          (field.type!=="integer" || Number.isSafeInteger(Number(note)))) content[key]=Number(note);
      else if (!selected.length) return {action:"decline"};
    }
  }
  if (!Object.keys(content).length || privateOutbound(JSON.stringify(content))) return {action:"decline"};
  return {action:"accept",content};
}

// Display native permissions separately from ordinary questions. A web label
// or a tool title cannot grant an exemption. Permanent grants are never chosen.
async function askPermission(view,hooks,params,signal,current,plan) {
  const cancel={outcome:{outcome:"cancelled"}};
  const {toolCall,options}=params;
  const once=options?.find(o=>o.kind==="allow_once");
  if (!once || !toolCall || !current() || !view.confirmAction ||
      plan && ["delete","edit","move","execute","switch_mode"].includes(toolCall.kind)) return cancel;
  const detail=JSON.stringify(toolCall.rawInput || toolCall.content || {});
  const target=String(toolCall.title || toolCall.kind || "");
  if (!safePrompt(target) || !safePrompt(detail)) return cancel;
  const approved=await view.confirmAction({
    title:tr("Local CLI", "本机 CLI 模式"),target,detail,
    approve:tr("Allow once","允许一次"),danger:true
  },signal,current);
  return approved && current() && !signal.aborted ?
    {outcome:{outcome:"selected",optionId:once.optionId}} : cancel;
}

module.exports = { askForm, askPermission };
