"use strict";

const {EventEmitter}=require("node:events");
const {test,assert,ctx,mocks,noop,state,getView}=require("../fixture.cjs");
const {enhancedBrowserTool}=require("../../src/core/action-tools.js");
const {audioRoute,audioInput}=require("../../src/providers/openai/audio.js");
const google="https://generativelanguage.googleapis.com/v1beta";
const googleBase=google+"/openai";
const chatBase="https://api.openai.com/v1";
const local="http://127.0.0.1:1234/v1";
const encoded=Buffer.from("SYNTHETIC-ONLY-WAV-OR-MP3-INPUT").toString("base64");
const clip={data:encoded,mimeType:"audio/wav",start:7.23,end:25.04};
const pictures=[{mimeType:"image/jpeg",data:"jpeg1"},{mimeType:"image/jpeg",data:"jpeg2"}];
const plain=content=>({choices:[{message:{content}}]});
const ask=(...actions)=>({choices:[{message:{tool_calls:actions.map((action,i)=>({
  id:"fn-"+i,type:"function",function:{name:"obsidian_browser",arguments:JSON.stringify({action})}
}))}}]});

// Exercise the built bundle with simulated Node request/response streams.
// No host or remote endpoint is contacted, even on a regression.
async function simulated(replies,exercise) {
  const calls=[];
  const old=[mocks.http.request,mocks.https.request,state.request];
  function request(url,options,respond) {
    const call={url:url.href,headers:options.headers,method:options.method};
    const reply=replies[calls.push(call)-1];
    const req=new EventEmitter();
    req.destroy=()=>{call.destroyed=true;};
    req.end=bytes=>{
      call.bytes=bytes;
      if (typeof bytes==="string") call.body=JSON.parse(bytes);
      if (!reply) return req.emit("error",Error("Must never be exposed"));
      if (reply.stall) return;
      const res=Object.assign(new EventEmitter(),{headers:reply.headers || {},statusCode:reply.status || 200,
        complete:true,destroy(){}});
      respond(res);
      res.emit("data",Buffer.from(JSON.stringify(reply.json || reply)));
      res.emit("end");
    };
    return req;
  }
  mocks.http.request=mocks.https.request=request;
  state.request=()=>{throw Error("Unexpected requestUrl");};
  try {await exercise(calls);}
  finally { [mocks.http.request,mocks.https.request,state.request]=old; }
}

function turn(vendor,baseUrl,model,options={}) {
  const view=getView(),calls=[],observed=[];
  const browser={
    auto:true,engaged:true,enhanced:true,current:()=>!browser.revoked,visual:true,
    get tool(){return enhancedBrowserTool(this.visual);},
    useTextOnly(){this.visual=false;return true;},
    async call(arg) {
      calls.push([arg.action,this.nativeAudio]);
      if (options.revoke) browser.revoked=true;
      if (options.disable) view.plugin.settings.vendors[vendor].supportsAudio=false;
      if (options.redirect) view.plugin.settings.vendors[vendor].baseUrl="https://other.example/v1";
      if (arg.action==="capture") return {image:pictures[0],images:pictures,frames:[{time:9},{time:11}]};
      return {audio:{...clip,mimeType:options.mime || clip.mimeType},start:clip.start,end:clip.end,evidence:"audio"};
    }
  };
  const context={cfg:{baseUrl,mode:"api",apiKey:"TEST-ONLY",supportsAudio:options.supportsAudio},
    profile:{modelId:model,reasoningMode:"slider",effectiveEffort:"high"},workspacePath:"X:\\First",permissionMode:"workspace-write"};
  view.plugin.settings.vendors[vendor]={...context.cfg};
  const record=value=>observed.push(JSON.stringify(value));
  const runCtx={vendorId:vendor,context,browser:options.noWeb ? undefined:browser,inspectRequest:record,inspectResponse:record,
    task:{recordTool:(_,value)=>record(value)}};
  const hooks={runCtx,startStep:noop,finishStep:noop,appendReasoning:record};
  const conv={messages:[{role:"user",content:"original"},{role:"assistant",content:"earlier"},{role:"user",content:"now"}]};
  view.promptUserQuestionCard=async spec=>({selected:spec.options[0].label});
  const run=()=>view.runOpenAICompatibleTurn(vendor,conv,"",options.attachments || [],noop,Date.now(),hooks);
  return {run,calls,browser,observed,conv};
}

test("audio capability is provider, endpoint and model scoped",()=>{
  const route=(vendor,baseUrl,model,supportsAudio)=>audioRoute(vendor,{baseUrl,supportsAudio},model);
  assert.equal(route("antigravity",googleBase,"models/gemini-3.1-pro-preview").type,"gemini");
  assert.equal(route("antigravity",google,"gemini-4-neon").type,"gemini");
  for (const model of ["gemini-2.5-flash-image","gemini-3-live-preview","gemini-3.1-pro/../../audio","text-embedding-004"]) {
    assert.equal(route("antigravity",googleBase,model),null);
  }
  for (const fake of [googleBase+"-evil",google.replace(".com/",".com.test/"),"https://x@"+google.slice(8),google+"?other=1"]) {
    assert.equal(route("antigravity",fake,"gemini-4-neon"),null);
  }
  assert.equal(route("ollama",chatBase,"gpt-audio-1.5").type,"openai");
  assert.equal(route("ollama",local,"gpt-audio"),null);
  assert.equal(route("ollama",local,"other","true"),null);
  assert.equal(route("ollama",local,"other",true).type,"openai");
  assert.equal(route("ollama","http://example.org/v1","other",true),null);
  for (const bad of [{end:clip.start},{start:NaN},{data:"data:audio/wav;base64,x"},{mimeType:"text/plain"}])
    assert.equal(audioInput({...clip,...bad},1),null);
});

test("Gemini sends native function results and inline media without losing parallel order or thought signatures",async()=>{
  const parts=[
    {text:"Internal details",thought:true},
    {functionCall:{id:"opaque",name:"obsidian_browser",args:{action:"video_audio_segment"}},thoughtSignature:"opaque-signature"},
    {functionCall:{name:"obsidian_browser",args:{action:"capture"}}},
    {functionCall:{name:"ask_user_question",args:{question:"Scope?",options:[{label:"chosen"}]}}}
  ];
  const first={candidates:[{content:{role:"model",parts},finishReason:"STOP"}]};
  const last={candidates:[{content:{role:"model",parts:[{text:"Done."}]}}],usageMetadata:{
    promptTokenCount:42,candidatesTokenCount:17,thoughtsTokenCount:3,cachedContentTokenCount:4}};
  const t=turn("antigravity",googleBase,"gemini-3.8-flash");
  await simulated([first,last],async calls=>{
    const result=await t.run();
    assert.equal(result.content,"Done.");
    assert.equal(result.telemetry.inputTokens,42);
    assert.equal(result.telemetry.outputTokens,20);
    assert.equal(result.telemetry.cacheReadTokens,4);
    assert.equal(calls.length,2);
    for(const call of calls) {
      assert.equal(call.url,google+"/models/gemini-3.8-flash:generateContent");
      assert.equal(call.headers["x-goog-api-key"],"TEST-ONLY");
      assert.equal(call.headers.Authorization,undefined);
      assert.equal(call.body.generationConfig.thinkingConfig.thinkingLevel,"HIGH");
      assert.ok(call.body.systemInstruction.parts[0].text);
      const decl=call.body.tools[0].functionDeclarations.find(f=>f.name==="obsidian_browser");
      assert.ok(decl.parametersJsonSchema.properties.action.enum.includes("video_audio_segment"));
    }
    assert.deepEqual(t.calls,[["video_audio_segment","gemini"],["capture","gemini"]]);
    const {contents}=calls[1].body;
    assert.deepEqual(contents.map(c=>c.role),["user","model","user","model","user"]);
    assert.deepEqual(contents.at(-2).parts,parts);
    const out=contents.at(-1).parts;
    assert.deepEqual(out.slice(0,3).map(p=>p.functionResponse.name),["obsidian_browser","obsidian_browser","ask_user_question"]);
    assert.equal(out[0].functionResponse.id,"opaque");
    assert.equal(out[1].functionResponse.id,undefined);
    assert.equal(out[2].functionResponse.response.selected,"chosen");
    assert.equal(JSON.stringify(out.map(p=>p.functionResponse)).includes(encoded),false);
    assert.deepEqual(out.filter(p=>p.inlineData).map(p=>p.inlineData),[{mimeType:"audio/wav",data:encoded},...pictures]);
    assert.match(out.find(p=>p.text).text,/7\.23–25\.04 s/);
    assert.match(JSON.stringify(out),/9\.000 s.*11\.000 s/);
    assert.ok(![...t.observed,JSON.stringify(result),JSON.stringify(t.conv)].some(s=>
      s.includes(encoded) || s.includes("opaque-signature") || s.includes("Internal details")));
  });
});

test("Gemini 4 associates inline audio and multiple frames with their own original function id",async()=>{
  const first={candidates:[{content:{parts:[
    {functionCall:{name:"obsidian_browser",args:{action:"capture"},id:"capture-id"},thoughtSignature:"signature"},
    {functionCall:{name:"obsidian_browser",args:{action:"video_transcript"},id:"audio-id"}}
  ]}}]};
  const final={candidates:[{content:{parts:[{text:"Reviewed."}]}}]};
  const t=turn("antigravity",googleBase,"gemini-4-neon",{mime:"audio/mpeg"});
  await simulated([first,final],async calls=>{
    assert.equal((await t.run()).content,"Reviewed.");
    const rows=calls[1].body.contents.at(-1).parts.map(p=>p.functionResponse);
    assert.deepEqual(rows.map(f=>f.id),["capture-id","audio-id"]);
    assert.deepEqual(rows[0].parts.map(p=>p.inlineData.data),["jpeg1","jpeg2"]);
    assert.equal(rows[1].parts[0].inlineData.data,encoded);
    assert.equal(rows[1].parts[0].inlineData.mimeType,"audio/mpeg");
    assert.match(rows[0].response.astronoteMedia[1].label,/11\.000 s/);
    assert.match(rows[1].response.astronoteMedia[0].label,/7\.23–25\.04 s/);
    for (const row of rows) {
      assert.ok(!JSON.stringify(row.response).includes(encoded));
      assert.deepEqual(row.response.astronoteMedia.map(p=>p.file.$ref),row.parts.map(p=>p.inlineData.displayName));
    }
  });
});

test("OpenAI WAV/MP3 clips go to a labelled user message, with tool JSON and observations free of audio",async()=>{
  for (const [model,mime,format] of [["gpt-audio-1.5","audio/mpeg","mp3"],["gpt-4o-audio-preview","audio/wav","wav"]]) {
    const t=turn("ollama",chatBase,model,{mime});
    await simulated([ask("video_audio_segment"),plain("Yes")],async calls=>{
      const result=await t.run();
      assert.equal(result.content,"Yes");
      assert.equal(calls.length,2);
      assert.equal(calls[1].url,chatBase+"/chat/completions");
      assert.equal(calls[1].headers.Authorization,"Bearer TEST-ONLY");
      assert.equal(calls[1].body.store,false);
      const messages=calls[1].body.messages;
      assert.ok(!messages.at(-2).content.includes(encoded));
      assert.equal(messages.at(-1).role,"user");
      assert.deepEqual(messages.at(-1).content[1],{type:"input_audio",input_audio:{data:encoded,format}});
      assert.match(messages.at(-1).content[0].text,/7\.23–25\.04 s/);
      assert.deepEqual(t.calls,[["video_audio_segment","openai"]]);
      assert.equal(t.browser.visual,false);
      assert.ok(!t.observed.some(s=>s.includes(encoded)));
    });
  }
});

test("opt-in compatible model preserves the pending audio on an explicit image rejection without replaying tools",async()=>{
  const t=turn("ollama",local,"local-audio",{supportsAudio:true});
  const rejected={status:400,json:{error:{message:"This model does not support images."}}};
  await simulated([ask("capture","video_transcript"),rejected,plain("ready")],async calls=>{
    assert.equal((await t.run()).content,"ready");
    assert.deepEqual(t.calls,[["capture","openai"],["video_transcript","openai"]]);
    assert.equal(calls.length,3);
    assert.match(JSON.stringify(calls[1].body),/jpeg1.*jpeg2/);
    assert.doesNotMatch(JSON.stringify(calls[2].body),/jpeg1|jpeg2/);
    assert.equal(calls[2].body.messages.at(-1).content[1].input_audio.data,encoded);
    assert.equal(calls[2].url,local+"/chat/completions");
  });
});

test("ordinary Gemini chat stays compatible, native attachments require an audio route",async()=>{
  const t=turn("antigravity",googleBase,"gemini-3.8-flash",{noWeb:true});
  const attachments=[{kind:"audio",mediaType:"audio/wav",base64:encoded}];
  await simulated([],async calls=>{
    let count=0;
    state.request=opts=>{count++;assert.equal(opts.url,googleBase+"/chat/completions");return {status:200,json:plain("unchanged")};};
    assert.equal((await t.run()).content,"unchanged");
    await assert.rejects(turn("ollama",local,"generic",{attachments,noWeb:true}).run());
    assert.equal(calls.length,0);
    assert.equal(count,1);
  });
  await simulated([plain("accepted")],async calls=>{
    assert.equal((await turn("ollama",local,"generic",{attachments,noWeb:true,supportsAudio:true}).run()).content,"accepted");
    assert.equal(calls[0].body.messages.at(-1).content[2].input_audio.data,encoded);
  });
});

test("canceled, rejected, malformed or unauthorized requests do not resend or echo a recording",async()=>{
  const revoked=turn("ollama",local,"local",{supportsAudio:true,revoke:true});
  await simulated([ask("video_audio_segment")],async calls=>{
    await assert.rejects(revoked.run());
    assert.equal(calls.length,1);
  });
  for (const change of [{redirect:true},{disable:true}]) {
    const changed=turn("ollama",local,"local",{supportsAudio:true,...change});
    await simulated([ask("video_audio_segment")],async calls=>{
      await assert.rejects(changed.run());
      assert.equal(calls.length,1);
    });
  }
  const denied=turn("ollama",local,"local",{supportsAudio:true});
  await simulated([ask("video_audio_segment"),{status:422,json:{error:{message:encoded+" TEST-ONLY"}}}],async calls=>{
    await assert.rejects(denied.run(),e=>!e.message.includes(encoded) && !e.message.includes("TEST-ONLY"));
    assert.equal(calls.length,2);
  });
  const bad=turn("antigravity",googleBase,"gemini-3.8-flash");
  const blocked={candidates:[{content:{parts:[{functionCall:{name:"unlisted",args:{}}}]}}]};
  await simulated([blocked],async calls=>{
    await assert.rejects(bad.run());
    assert.equal(calls.length,1);
    assert.deepEqual(bad.calls,[]);
  });
});

test("media POST stops on redirects, cancellation and oversized replies, with no session or raw error propagation",async()=>{
  const {postMedia}=ctx.bundledModules["infrastructure/media-request.js"];
  const args={url:local+"/audio/transcriptions",headers:{"Content-Type":"application/octet-stream"},body:Buffer.from("fixture")};
  await simulated([{status:307,headers:{location:"https://redirection.example/"}},{stall:true},
    {headers:{"content-length":9*1024*1024}},{stall:true}],async calls=>{
    await assert.rejects(postMedia({...args,headers:{Cookie:"never-accept"}}));
    await assert.rejects(postMedia({...args,url:"https://user@example.org/record"}));
    await assert.rejects(postMedia({...args,url:"http://example.org/record"}));
    assert.equal(calls.length,0);
    const redirect=await postMedia(args);
    assert.equal(redirect.status,307);
    assert.equal(redirect.text,"");
    assert.equal(calls.length,1);
    assert.equal(calls[0].headers["Content-Length"],7);
    const controller=new AbortController();
    const pending=postMedia({...args,signal:controller.signal});
    controller.abort();
    await assert.rejects(pending,/canceled/i);
    assert.ok(calls[1].destroyed);
    await assert.rejects(postMedia(args),/too large/i);
    await assert.rejects(postMedia({...args,timeout:10}),/timed out/i);
    await assert.rejects(postMedia(args),/^Error: Media request failed\.$/);
  });
});

test("accepted media is single-delivery across subsequent OpenAI and Gemini tool rounds",async()=>{
  const t=turn("ollama",local,"local-audio",{supportsAudio:true});
  await simulated([ask("video_audio_segment"),ask("capture"),plain("Finished")],async calls=>{
    assert.equal((await t.run()).content,"Finished");
    assert.ok(t.browser.audioTarget.includes("127.0.0.1:1234") && t.browser.audioTarget.includes("local-audio"));
    assert.equal(calls.length,3);
    assert.ok(calls[1].bytes.includes(encoded));
    assert.ok(!calls[2].bytes.includes(encoded));
    assert.match(calls[2].bytes,/7\.23–25\.04/);
  });
  const step=(id,action)=>({candidates:[{content:{parts:[
    {functionCall:{name:"obsidian_browser",args:{action},id},thoughtSignature:"sig"+id}
  ]}}]});
  const end={candidates:[{content:{parts:[{text:"Reviewed."}]}}]};
  const g=turn("antigravity",googleBase,"gemini-4-neon",{mime:"audio/mpeg"});
  await simulated([step("1","video_transcript"),step("2","capture"),end],async calls=>{
    assert.equal((await g.run()).content,"Reviewed.");
    assert.ok(g.browser.audioTarget.includes("generativelanguage.googleapis.com"));
    assert.equal(calls.length,3);
    assert.ok(calls[1].bytes.includes(encoded));assert.ok(!calls[2].bytes.includes(encoded));
    assert.ok(calls[2].bytes.includes("jpeg2"));
  });
});
