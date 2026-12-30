"use strict";

const { originOf, rememberOrigin } = require("./trace.js");

// Distinguish a local tool result from evidence included in a successful API
// exchange. The provider may reject images or receive an abbreviated packet.
// This is a transport acknowledgement. It cannot prove model comprehension.
const exchanges = new WeakMap();

function whenDelivered(run,value,receive) {
  const link = exchanges.get(run);
  if (!link) { receive(value); return; } // Native tools keep their result boundary.
  if (!value) link.initial.push(receive);
  else link.waiting.set(value,receive);
}

function withoutImage(value) {
  const {image,images,...rest}=value;
  return rememberOrigin({...rest,imageRejected:true},originOf(value));
}

function included({value,wire,original,text}) {
  const content=wire.content;
  // History reduction may replace just the text inside the existing array.
  if (Array.isArray(content) && content[0]?.text!==text) return null;
  if (content===original) return value;
  if (!value.image) return null;
  if (Array.isArray(content) && Array.isArray(original) && original[0]?.type==="text" &&
      content[0]===original[0] && content[0].text) return withoutImage(value);
  if (typeof content==="string") {
    // Trust only the local original for data. An error message or shortened
    // excerpt can never replace the original tool output in a citation.
    let meta;
    try { meta=JSON.parse(content); } catch (_) { return null; }
    if (!meta?.omittedEarlierContent && typeof meta?.imageUnavailable==="string") return withoutImage(value);
  }
  return null;
}

function beginDelivery(run) {
  const channel={initial:[],waiting:new WeakMap()};
  const pending=[];
  if (run) exchanges.set(run,channel);
  return {
    bind(value,wire) {
      const receive=channel.waiting.get(value);
      if (!receive) return;
      channel.waiting.delete(value);
      const text=Array.isArray(wire.content) ? wire.content[0]?.text : undefined;
      pending.push({value,wire,original:wire.content,text,receive});
    },
    accepted(messages) {
      const started=channel.initial.splice(0), sent=pending.splice(0);
      if ((!started.length && !sent.length) || !run || run.userAborted ||
          run.runToken===-1 || run.abortController?.signal.aborted) return;
      function dispatch(receive,result) {
        try { receive(result); } catch (_) { run.observationIncomplete=true; }
      }
      for (const receive of started) dispatch(receive,null);
      const parts=new Set();
      for (const m of messages) {
        if (m.role==="tool") parts.add(m);
        if (m.role==="user" && Array.isArray(m.content))
          for (const c of m.content) if(c.type==="tool_result") parts.add(c);
      }
      for (const entry of sent) {
        const result=parts.has(entry.wire) && included(entry);
        if (result) dispatch(entry.receive,result);
        else run.observationIncomplete=true;
      }
    }
  };
}

module.exports = { beginDelivery, whenDelivered };
