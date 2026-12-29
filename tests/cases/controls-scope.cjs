"use strict";
const {test,assert,getView,state,response,noop} = require("../fixture.cjs");
const {enhancedBrowserTool,makeVaultTool} = require("../../src/core/action-tools.js");

for (const claude of [false,true]) for (const multi of [false,true]) {
  test((claude?"Messages":"Chat Completions")+" keeps full grants, real questions and verbatim "+(multi?"multiple":"single")+" control labels",async()=>{
    const view=getView(), question="当前页面的下拉框有哪些选项？只看控件。";
    const conv={messages:[{role:"user", content:question}]};
    const context={cfg:{apiKey:"mock",baseUrl:"http://localhost/v1"},profile:{modelId:"mock"},permissionMode:"workspace-write"};
    const options=["Blue","Red","Green"].map(label=>({label}));
    const result={controls:[{ref:"c1",kind:"select",label:"Color",options:options.map(x=>x.label)}]};
    const browser={auto:true,webEnhanced:true,tool:enhancedBrowserTool(true),vaultTool:makeVaultTool(true,true,false,true),
      current:()=>true,call:async args=>{assert.equal(args.action,"inspect");return result;}};
    const hooks={runCtx:{context,browser,question:conv.messages[0]}, startStep:noop,finishStep:noop};
    const input={question:"Color?",multi_select:multi,options,blocking:false};
    const packets=[],cards=[],chosen=multi?["Green","Red"]:["Blue"];
    view.promptUserQuestionCard=async spec=>{cards.push(spec);return {selected:chosen,note:"real choice"};};
    const final='{"options":["Red","Blue"],"comment":"exact model reply"}';
    state.request=async req=>{
      packets.push(JSON.parse(req.body));
      const n=packets.length,id="call"+n;
      const name=n===1?"obsidian_browser":"ask_user_question",args=n===1?{action:"inspect"}:input;
      if(claude) return {status:200,json:{content:[n>2?{type:"text",text:final}:{type:"tool_use",id,name,input:args}]}};
      return response(n>2?{content:final}:{tool_calls:[{type:"function",id,function:{name,arguments:JSON.stringify(args)}}]});
    };
    const args=[conv,"",[],noop,Date.now(),hooks];
    const reply=claude?await view.runAnthropicTurn(...args):await view.runOpenAICompatibleTurn("ollama",...args);
    assert.equal(reply.content,final);
    assert.equal(cards.length,1);
    assert.deepEqual(Array.from(cards[0].options,x=>x.label),options.map(x=>x.label));
    assert.equal(packets.length,3);
    for(const packet of packets){
      const catalog=new Map(packet.tools.map(t=>[t.name||t.function.name,t.input_schema||t.function.parameters]));
      for(const name of ["ask_user_question","read_file","write_file","obsidian_browser","obsidian_vault"])assert.ok(catalog.has(name),name);
      const actions=catalog.get("obsidian_browser").properties.action.enum;
      for(const action of ["inspect","read","title","selection","visit","submit"])assert.ok(actions.includes(action),action);
    }
    const last=packets.at(-1).messages.at(-1).content;
    assert.deepEqual(JSON.parse(claude?last[0].content:last),{selected:chosen,note:"real choice"});
  });
}
