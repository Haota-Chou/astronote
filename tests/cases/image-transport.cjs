"use strict";

const { test, assert, state, getView, response, noop } = require("../fixture.cjs");
const { enhancedBrowserTool, makeVaultTool } = require("../../src/core/action-tools.js");

// Exercise both bundled adapters. All packets stay in this process.
function trial(claude, options = {}) {
  const view = getView(), packets = [], calls = [], steps = [];
  let current = true, visual = true;
  const image = {data:"SYNTHETIC-IMAGE",mimeType:"image/jpeg"};
  const session = {
    engaged:true, auto:true, enhanced:true,
    current:() => current,
    get rules() {return visual ? "use-visible-image" : "read-text-only";},
    get tool() {return enhancedBrowserTool(visual);},
    get vaultTool() {return makeVaultTool(true,visual);},
    useTextOnly(){if (!current || !visual) return false; visual = false; return true;},
    callVault: async args => {
      calls.push(args.action);
      if (args.action === "append") return {ok:true};
      if (args.visual && !visual) return {error:"unavailable"};
      return {page:2,text:"SURVEY-147",contentType:"pdf_page_image",image};
    },
    call:async args => { calls.push(args.action); return {contentType:"visible_page_image",image}; }
  };
  const context = {cfg:{apiKey:"test",baseUrl:"http://localhost/v1"},profile:{modelId:"mock"},workspacePath:"X:\\First",permissionMode:"workspace-write"};
  const hooks = {runCtx:{context,browser:session},startStep:s=>steps.push(s.id),finishStep:noop,appendReasoning:noop};
  const conv = {messages:[{role:"user",content:"read and save"}]};
  const next = [
    ["obsidian_vault",{action:"read",page:2,visual:true,path:"Survey.pdf"}],
    ["obsidian_vault",{action:"append",path:"A.md",text:"note"}],
    ["obsidian_browser",{action:"capture"}]
  ];
  const ok = blocks => ({status:200,json:{content:blocks}});
  const run = async () => {
    const original = state.request;
    state.request = async opts => {
      packets.push(JSON.parse(opts.body));
      if (packets.length===1 || (options.accepted && packets.length===2)) {
        if (claude) return ok(next.map(([name,input],i)=>({type:"tool_use",id:"T"+i,name,input})));
        return response({tool_calls:next.map(([name,input],i)=>({id:"T"+i,type:"function",function:{name,arguments:JSON.stringify(input)}}))});
      }
      if (packets.length === 2 || options.repeat || options.accepted) {
        if (options.revoke) current=false;
        if (options.abort) hooks.runCtx.abortController.abort();
        if (options.lock) view.plugin.settings.permissionMode="chat-only";
        return {status:options.status || 400,json:{error:{message:options.message || "This model does not support images."}}};
      }
      return claude ? ok([{type:"text",text:"result"}]) : response({content:"result"});
    };
    const args=[conv,"",options.attachments || [],noop,Date.now(),hooks];
    try { return await (claude ? view.runAnthropicTurn(...args) : view.runOpenAICompatibleTurn("ollama",...args)); }
    finally {state.request=original;}
  };
  return {run,packets,calls,steps};
}

for (const claude of [false,true]) {
  const label = claude ? "Anthropic" : "OpenAI compatible";
  test(label+" recovers extracted text after an explicit modality rejection and never replays writes", async () => {
    const t=trial(claude);
    assert.equal((await t.run()).content,"result");
    assert.equal(t.packets.length,3);
    assert.deepEqual(t.calls,["read","append","capture"]);
    assert.equal(new Set(t.steps).size,t.steps.length);
    const [first,failed,text]=t.packets;
    assert.match(JSON.stringify(first.tools),/capture/);
    assert.ok(!JSON.stringify(first).includes("First"),"a vault turn must not expose the absolute local workspace path");
    assert.ok(!JSON.stringify(text).includes("First"),"a text retry must preserve that scope");
    assert.match(JSON.stringify(failed),/SYNTHETIC-IMAGE/);
    assert.doesNotMatch(JSON.stringify(text),/SYNTHETIC-IMAGE|use-visible-image|pdf_page_image|visible_page_image/);
    assert.doesNotMatch(JSON.stringify(text.tools),/"visual"|"capture"/);
    assert.match(JSON.stringify(text),/read-text-only/);
    const results=claude ? text.messages.at(-1).content : text.messages.filter(m=>m.role==="tool");
    assert.deepEqual(results.map(m=>m.tool_call_id||m.tool_use_id),["T0","T1","T2"]);
    const [pdf,write,page]=results.map(m=>JSON.parse(m.content));
    assert.equal(pdf.text,"SURVEY-147");assert.equal(pdf.page,2);assert.ok(pdf.imageUnavailable);
    assert.deepEqual(write,{ok:true});assert.ok(page.imageUnavailable);
    if (!claude) assert.equal(text.messages.filter(m=>m.role==="user").length,1);
  });

  test(label+" keeps user images and does not retry ambiguous errors, prior accepted images or revoked turns",async()=>{
    const attachment={kind:"image",base64:"USER-IMAGE",dataUrl:"data:image/png;base64,USER-IMAGE",mediaType:"image/png"};
    for (const opts of [{attachments:[attachment]},{revoke:true},{abort:true},{lock:true},{status:429},{status:500},
        {message:"Unsupported image format"},{message:"Model does not support tool calling"},{message:"images are too large"},
        {message:"This model does not support images in this format"},{accepted:true}]) {
      const t=trial(claude,opts);
      await assert.rejects(t.run());
      assert.equal(t.packets.length,opts.accepted ? 3 : 2,JSON.stringify(opts));
      if (opts.attachments) assert.match(JSON.stringify(t.packets[1]),/USER-IMAGE/);
    }
  });
}

test("a text retry runs once per turn even if the model refuses again",async()=>{
  for(const message of ["This model does not support image inputs","该模型不支持图片输入","image_url is only supported by certain models."]) {
    const t=trial(false,{message,status:422,repeat:true});
    await assert.rejects(t.run());
    assert.equal(t.packets.length,3,message);
    assert.deepEqual(t.calls,["read","append","capture"]);
  }
});
