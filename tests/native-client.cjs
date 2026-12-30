"use strict";

const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { vm, mocks, src, ctx, assert, noop, getView } = require("./fixture.cjs");

function client(t, vendorId, options={}) {
  const frames=[], launches=[], controllers=[];
  const secret="guard-test-credential";
  let count=0, replies=0, running=true;
  const methods=[], inputs=[];
  const view=getView(), conv={id:"conversation",sessionId:options.prior,cliProtocol:options.prior?"acp":undefined};
  const context={workspacePath:"X:\\First",permissionMode:options.mode || "workspace-ask",
    cfg:{mode:"cli",model:"new/custom-2029",cliPath:"X:\\"+vendorId+".exe"},
    profile:{modelId:"new/custom-2029",effectiveEffort:"high"}};
  const ctrl=new AbortController();
  const browser=options.off ? null : {
    signal:ctrl.signal, current:()=>!ctrl.signal.aborted,auto:true,enhanced:true,
    localOnly:false,tool:{name:"obsidian_browser",description:"Web viewer"},
    packet:"\nTest tools.",rules:"Only inspected content.",visual:true,stopped:()=>"Stopped",
    transport:{acp:()=>[{type:"http",name:"astronote_web",url:"http://127.0.0.1:1/mcp",
      headers:[{name:"Authorization",value:"Bearer "+secret}]}],redact:text=>text.replaceAll(secret,"[redacted]")}
  };
  const run={context,vendorId,conv,browser,markDispatched(){count++;}};
  const hooks={runCtx:run,isCurrent:()=>running && !run.userAborted,startStep:noop,finishStep:noop};
  const settings=[
    {id:"mode",category:"mode",currentValue:"default",options:[{value:"default"},{value:"plan"},{value:"acceptEdits"}]},
    {id:"model",category:"model",currentValue:"old",options:[{value:"old"},{value:"new/custom-2029"}]},
    {id:"effort",category:"thought_level",currentValue:"low",options:[{value:"high"},{value:"low"}]}
  ];
  const caps={loadSession:true,promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{}}};
  const updates=(write,id,text)=>write({method:"session/update",params:{sessionId:id,
    update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
  let child;
  const spawn=(bin,args,opts)=>{
    launches.push({bin,args,opts});
    child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
      stderr:new PassThrough(),killed:false,pid:732,exitCode:null,
      kill(){this.killed=true; this.exitCode=1;setImmediate(()=>this.emit("close",1));}});
    controllers.push(child);
    const write=frame=>{
      const data=JSON.stringify({jsonrpc:"2.0",...frame})+"\n";
      child.stdout.write(data.slice(0,7));child.stdout.write(data.slice(7));
    };
    child.stdin.on("data",chunk=>{
      const frame=JSON.parse(String(chunk));
      frames.push(frame);
      setImmediate(()=>{
        if (child.killed) return;
        const {method,id,params}=frame;
        if(method) methods.push(method);
        const result=value=>write({id,result:value});
        const fail=code=>write({id,error:{code,message:"private "+secret}});
        const push=(text,sid="session-one")=>updates(write,sid,text);
        if (options.onMessage?.({frame,result,push,fail,write,child,caps,settings,ctrl,run})===true) return;
        if (!method || id==null) return;
        if (method==="initialize") return result({protocolVersion:1,agentCapabilities:caps});
        if (["session/new","session/load","session/resume"].includes(method)) {
          push("REPLAY");
          result({sessionId:"session-one",configOptions:settings});
        } else if (method==="session/set_config_option") {
          settings.find(item=>item.id===params.configId).currentValue=params.value;
          result({configOptions:settings});
        } else if (method==="session/prompt") {
          inputs.push(params.prompt);
          push("FOREIGN","other-session");
          push("任务");push("完成");
          result({stopReason:"end_turn"});
        } else fail(-32601);
      });
    });
    return child;
  };
  const overrides={...mocks, child_process:{spawn},crypto:require("node:crypto"),http:require("node:http")};
  const env={...ctx,process:{env:{ASTRONOTE_WEB_TOKEN:"stale"},platform:"win32"},module:{exports:{}},require(key){
    assert.ok(key in overrides);return overrides[key];
  }};
  vm.runInNewContext(src.replace("module.exports = loaded[","globalThis.alt = loaded; module.exports = loaded["),env,{timeout:2000});
  const api=env.alt;
  const stream=[];
  const invoke=(images=[],prompt="User prompt")=>api["application/execution/dispatch.js"].dispatchTurn(view,{
    conv,context,vendorId,liveHooks:hooks,onStreamDelta:s=>stream.push(s),setLiveStatus:noop,tempImageFiles:[],
    effectivePrompt:prompt,activeCtx:"",attachmentsToSend:images
  });
  view.runAgyTurn=view.runKimiTurn=async (...args)=>{replies++;return {content:"legacy",args};};
  t.after(()=>{running=false;ctrl.abort(); for(const c of controllers)if(!c.killed)c.kill();});
  return {api,invoke,methods,inputs,view,conv,context,browser,run,hooks,frames,launches,controllers,secret,stream,settings,ctrl,
    dispatched:()=>count,legacy:()=>replies};
}

module.exports={client};
