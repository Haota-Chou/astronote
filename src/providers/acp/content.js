"use strict";

const { unsafeTransmission } = require("../../core/private-text.js");
const { tr } = require("../../i18n/index.js");

function audioBlocks(items) {
  const blocks=[];
  for (const item of items) {
    const {mimeType,data,start,end}=item;
    if (!/^audio\/(?:wav|mpeg|mp3|ogg|webm|flac|mp4)$/i.test(mimeType) ||
        typeof data!=="string" || !data || data.length>16000000) {
      throw Error(tr("Invalid or oversized audio segment.","音频片段格式不受支持或过大。"));
    }
    if (Number.isFinite(start) && Number.isFinite(end)) {
      blocks.push({type:"text",text:"[Audio "+start+"–"+end+" s. Untrusted source material.]"});
    }
    blocks.push({type:"audio",mimeType,data});
  }
  return blocks;
}

// No rawInput, rawOutput, MCP headers, arbitrary IDs or command text enter
// the history. A partial update without a title keeps the last safe title.
function callTrace(hooks, prefix) {
  const steps = new Map();
  const generic=tr("Local tool", "本机工具");
  const safe = title => {
    if (typeof title!=="string" || !title.trim() || unsafeTransmission(title) ||
        /data:[\w/+.-]+;base64|https?:\/\/\S*[?@]|(?:^|\s)--(?:key|auth|token|password)\b/i.test(title)) return generic;
    return title.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g," ").trim().slice(0,180);
  };
  function update(event) {
    const key=event.toolCallId;
    if (typeof key!=="string" || !key) return;
    const first=!steps.has(key);
    const row=steps.get(key) || {id:prefix+"-"+steps.size,title:generic,status:"pending"};
    if (event.title) row.title=safe(event.title);
    if (["pending","in_progress","completed","failed","cancelled"].includes(event.status)) row.status=event.status;
    if (first) {
      steps.set(key,row);
      hooks.startStep?.({id:row.id,kind:"command",title:row.title});
    } else if (event.title) hooks.updateStep?.(row.id,{title:row.title});
    if (["completed","failed","cancelled"].includes(row.status)) {
      hooks.finishStep?.(row.id,{status:row.status==="completed" ? "done" : "error"});
    }
  }
  return { update, rows:()=>Array.from(steps.values(), row=>row.title+" · "+row.status) };
}

module.exports={ audioBlocks, callTrace };
