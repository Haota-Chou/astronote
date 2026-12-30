"use strict";

// Keep one tool loop for both wire formats. Opaque thought signatures
// belong only to this provider and turn, never to chat history or traces.
function geminiTransport(model) {
  const calls=new WeakMap(),media=new WeakMap();
  // Only these families accept both video/audio and image parts nested
  // inside a function response. Older models get ordinary inline user data.
  const nested=/^gemini-4-(?:neon|carbon|hydrogen)$/.test(model);
  function bind(part,id,label) {
    if (nested) media.set(part,{id,label});
  }

  function convertParts(content) {
    if (typeof content==="string") return content ? [{text:content}] : [];
    if (!Array.isArray(content)) throw Error("Invalid input.");
    return content.map(part=>{
      if (part.type==="text") return {text:part.text};
      if (part.type==="input_audio") {
        const {format,data}=part.input_audio;
        return {inlineData:{mimeType:format==="mp3" ? "audio/mpeg":"audio/wav",data}};
      }
      const url=part.type==="image_url" && part.image_url?.url;
      const match=typeof url==="string" && /^data:(image\/(?:png|jpeg|webp|gif));base64,/i.exec(url);
      if (!match) throw Error("Unsupported inline media.");
      return {inlineData:{mimeType:match[1],data:url.slice(match[0].length)}};
    });
  }

  // Resolve by local call id, never by tool name. Parallel calls can
  // request several clips from different video elements at once.
  function embed(content,results) {
    if (!nested || !Array.isArray(content)) return false;
    const items=content.filter(p=>p.type==="input_audio" || p.type==="image_url");
    if (!items.length || !items.every(p=>media.has(p))) return false;
    for (const part of items) {
      const {id,label}=media.get(part);
      const target=results.get(id);
      if (!target) throw Error("Unmatched media.");
      const {inlineData}=convertParts([part])[0];
      const sequence=(target.parts || []).length+1;
      const ext=inlineData.mimeType.split("/")[1];
      const displayName=id+"-"+sequence+"."+(ext==="mpeg" ? "mp3" : ext);
      if (!target.parts) {
        target.parts=[];
        target.response.astronoteMedia=[];
      }
      target.parts.push({inlineData:{...inlineData,displayName}});
      target.response.astronoteMedia.push({label,file:{$ref:displayName}});
    }
    return true;
  }

  function encode(body) {
    const request={contents:[]},results=new Map();
    let pending;
    function push(role,parts,combine=true) {
      if (!parts.length) return;
      const previous=request.contents.at(-1);
      if (combine && previous?.role===role) previous.parts.push(...parts);
      else request.contents.push({role,parts:parts.slice()});
    }
    for (const row of body.messages) {
      if (row.role==="system") {
        if (row.content) request.systemInstruction={parts:[{text:row.content}]};
      } else if (row.role==="assistant" && row.tool_calls) {
        const saved=calls.get(row.tool_calls);
        if (!saved || pending?.size) throw Error("Unmatched function call.");
        pending=new Map(saved.refs);
        push("model",saved.parts,false);
      } else if (row.role==="tool") {
        const ref=pending?.get(row.tool_call_id);
        if (!ref) throw Error("Unmatched function result.");
        pending.delete(row.tool_call_id);
        const result=JSON.parse(row.content);
        const response=result && typeof result==="object" && !Array.isArray(result) ? result : {output:result};
        const functionResponse={...ref,response};
        results.set(row.tool_call_id,functionResponse);
        push("user",[{functionResponse}]);
      } else {
        if (pending?.size) throw Error("Incomplete function results.");
        if (row.role==="user" && embed(row.content,results)) continue;
        push(row.role==="assistant" ? "model":"user",convertParts(row.content));
      }
    }
    if (pending?.size) throw Error("Incomplete function results.");
    if (body.tools?.length) {
      const functionDeclarations=body.tools.map(({function:fn})=>({
        name:fn.name,description:fn.description,parametersJsonSchema:fn.parameters
      }));
      request.tools=[{functionDeclarations}];
    }
    if (/^gemini-[34][.-]/.test(model) && ["minimal","low","medium","high","xhigh"].includes(body.reasoning_effort)) {
      request.generationConfig={thinkingConfig:{thinkingLevel:body.reasoning_effort.toUpperCase()}};
    }
    return request;
  }

  function decode(data,round,offered) {
    const candidate=data?.candidates?.[0],parts=candidate?.content?.parts;
    const meta=data?.usageMetadata || {};
    const usage={prompt_tokens:meta.promptTokenCount,cached_tokens:meta.cachedContentTokenCount,
      completion_tokens:(meta.candidatesTokenCount || 0)+(meta.thoughtsTokenCount || 0)};
    if (!Array.isArray(parts) || data.error || data.promptFeedback?.blockReason) return {choices:[],usage};
    const toolCalls=[],text=[],refs=new Map(),ids=new Set();
    const declared=new Set((offered || []).map(t=>t.function.name));
    for (const part of parts) {
      if (!part.thought && typeof part.text==="string") text.push(part.text);
      const fn=part.functionCall;
      if (!fn) continue;
      if (candidate.finishReason && candidate.finishReason!=="STOP" || !declared.has(fn.name) ||
          fn.id!=null && (typeof fn.id!=="string" || ids.has(fn.id)) ||
          fn.args!=null && (typeof fn.args!=="object" || Array.isArray(fn.args))) return {choices:[],usage};
      if (fn.id) ids.add(fn.id);
      const id="gemini-"+round+"-"+toolCalls.length;
      refs.set(id,{name:fn.name,...(fn.id ? {id:fn.id}:{})});
      toolCalls.push({id,type:"function",function:{name:fn.name,arguments:JSON.stringify(fn.args || {})}});
    }
    const message={content:text.join("")};
    if (toolCalls.length) {
      calls.set(toolCalls,{parts,refs});
      message.tool_calls=toolCalls;
    }
    return {choices:[{message}],usage,model:data.modelVersion};
  }
  return {encode,decode,bind};
}

module.exports={geminiTransport};
