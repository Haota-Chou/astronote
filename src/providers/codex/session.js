"use strict";

const { nativeContext } = require("../../infrastructure/cli/native-context.js");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { actionTools } = require("../../core/action-channel.js");
const { estimateTokensFromText } = require("../../core/token-estimate.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const { permissionToCodexSandbox } = require("../arguments.js");
const { clientScope, takeClient } = require("../../infrastructure/cli/session.js");
const { startChild } = require("../../infrastructure/cli/process.js");
const { installedCli } = require("../../infrastructure/cli/diagnostics.js");
const { appServer } = require("../../infrastructure/cli/app-server.js");
const { toolBudget } = require("./tool-budget.js");
const { turnEvents } = require("./events.js");
const { tr, getCurrentLanguage } = require("../../i18n/index.js");

// Only modification stamps. No reading an authentication file or parsing
// credentials. Changed local configuration invalidates the warm process.
function runtimeIdentity(bin,cwd) {
  const home=process.env.CODEX_HOME || path.join(os.homedir(),".codex");
  const files=[bin,...["auth.json","config.toml","AGENTS.md","AGENTS.override.md"].map(f=>path.join(home,f))];
  for (let p=cwd; path.isAbsolute(p) && !/^[\\/]{2}/.test(p);p=path.dirname(p)) {
    files.push(path.join(p,"AGENTS.md"),path.join(p,"AGENTS.override.md"),path.join(p,".codex","config.toml"));
    if (p===path.dirname(p)) break;
  }
  return [bin,home,getCurrentLanguage(),...files.map(file=>{
    try {
      if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return null;
      const s=fs.lstatSync(file);
      return [s.ino,s.size,s.mtimeMs];
    } catch (_) { return null; }
  })];
}

function validateSession(response,params) {
  const id=response?.thread?.id;
  const types={"read-only":["readOnly"],"workspace-write":["readOnly","workspaceWrite"],
    "danger-full-access":["readOnly","workspaceWrite","dangerFullAccess"]};
  if (!id || typeof id!=="string" || params.threadId && params.threadId!==id ||
      !response.cwd || path.relative(response.cwd,params.cwd)!=="" ||
      response.thread.status?.type==="active" ||
      !types[params.sandbox]?.includes(response.sandbox?.type) ||
      params.sandbox==="read-only" && response.sandbox.networkAccess!==false ||
      response.approvalsReviewer && response.approvalsReviewer!=="user" ||
      !["on-request","never","untrusted"].includes(response.approvalPolicy)) {
    throw Error("Codex session or sandbox mismatch.");
  }
  return id;
}

async function nativeTurn(view,conv,bin,prompt,paths,status,stream,startMs,hooks) {
  const run=hooks.runCtx;
  const {context,browser}=run, {cfg,profile,workspacePath:cwd,permissionMode}=context;
  const ctrl=new AbortController();
  const client=takeClient(view,conv,run,clientScope(run,runtimeIdentity(bin,cwd)));
  const current=()=>!view._closed && hooks.isCurrent() && !ctrl.signal.aborted && !client.closed &&
    !run.userAborted && run.runToken!==-1 && (!browser || browser.current());
  const stop=()=>client.close();
  const ensure=()=>{ if (!current()) throw Error(tr("Stopped","已停止")); };
  let ok=false,sent=false;
  run.duplex=true;run.abortController=ctrl;
  ctrl.signal.addEventListener("abort",stop,{once:true});
  browser?.signal.addEventListener("abort",stop,{once:true});
  try {
    ensure();
    const transport=await client.attach(browser);
    ensure();
    if (!client.reused) {
      const args=["app-server","--stdio"];
      if (transport) {
        const policy=toolBudget(cwd);
        client.outputBytes=policy.bytes;
        if (policy.config) args.push("-c",policy.config);
        args.push("-c",transport.config,"-c",'shell_environment_policy.set.ASTRONOTE_WEB_TOKEN=""');
      }
      client.child=startChild(bin,args,cwd,transport);
      run.child=client.child;
      const rpc=client.rpc=appServer(client,client.child,transport);
      const hello=await rpc.send("initialize",{clientInfo:{name:"astronote",version:view.plugin.manifest.version},
        capabilities:{experimentalApi:false,requestAttestation:false}});
      ensure();
      if (typeof hello?.userAgent!=="string") throw Error("Invalid Codex handshake.");
      rpc.initialized();
      const params={cwd,sandbox:permissionToCodexSandbox(permissionMode),approvalPolicy:"on-request",
        approvalsReviewer:"user",config:{"features.default_mode_request_user_input":true}};
      if (conv.sessionId) {params.threadId=conv.sessionId;params.excludeTurns=true;}
      if (run.contextFree) params.ephemeral=true;
      if (cfg.model && profile.modelId) params.model=profile.modelId;
      if (profile.supportsFastMode && typeof profile.fastMode==="boolean")
        params.serviceTier=profile.fastMode ? profile.fastTierId || "priority" : null;
      const result=await rpc.send(conv.sessionId ? "thread/resume" : "thread/start",params);
      ensure();
      client.id=validateSession(result,params);
      client.model=result.model;
      client.path=result.thread.path;
    }
    ensure();
    run.child=client.child;
    if (browser?.transport) browser.transport.outputBytes=client.outputBytes;
    const prior=!!conv.sessionId;
    const protocol=cliSessionPrompt(prompt,conv,run,true);
    const request=nativeContext(client,prompt,run,true);
    run.inputEstimate=estimateTokensFromText(request.text);
    run.sessionAction=client.reused ? "reuse" : prior ? "resume" : "start";
    run.reusedNote=!!request.reusedNote;
    run.inspectProtocol?.("",prior,{...installedCli(cfg.cliPath),protocol:"app-server",action:run.sessionAction},request);
    if (client.reused) browser?.observeTools?.(actionTools(browser));
    run.inspectCli?.({type:"turn.started",model:client.model});
    const turn=client.turn=turnEvents(client,view,hooks,status,stream,startMs,current);
    const input=[...paths.map(path=>({type:"localImage",path})),{type:"text",text:request.text,text_elements:[]}];
    const params={threadId:client.id,input};
    if (profile.effectiveEffort && profile.effectiveEffort!=="default") params.effort=profile.effectiveEffort;
    client.compacted=false;
    client.prompting=true;
    const accepted=await client.rpc.send("turn/start",params,()=>{
      sent=true;
      conv.sessionId=client.id;conv.sourceCwd=cwd;
      run.markDispatched?.();
    });
    ensure();
    turn.bind(accepted?.turn?.id);
    run.steer=async text=>{
      if (!current() || turn.ended || client.turn!==turn || client.id!==conv.sessionId || !text) return false;
      const ack=await client.rpc.send("turn/steer",{threadId:client.id,expectedTurnId:turn.id,
        input:[{type:"text",text,text_elements:[]}]});
      return ack.turnId===turn.id;
    };
    await turn.waiting;
    if (run.steering) await run.steering;
    ensure();
    request.delivered();
    if (client.path && path.isAbsolute(client.path) && !run.contextFree) {
      const root=path.join(process.env.CODEX_HOME || path.join(os.homedir(),".codex"),"sessions");
      const rel=path.relative(root,client.path);
      if (!path.isAbsolute(rel) && !rel.startsWith("..") && rel.endsWith(".jsonl")) conv.sourceFile=client.path;
    }
    if (client.compacted) protocol.invalidate();
    else protocol.accepted();
    hooks.finishAllRunning?.("done");
    const reply=turn.result();
    if (!reply.content && !run.choices?.length) throw Error(tr("(Codex returned no text)","(Codex 未返回文本)"));
    ok=true;
    return reply;
  } catch (error) {
    if (!sent && !client.id && error?.unsupported && !ctrl.signal.aborted && hooks.isCurrent() && !run.userAborted) {
      run.duplex=false;
      if (browser) delete browser.transport;
      return null;
    }
    throw error;
  } finally {
    delete run.steer;
    ctrl.signal.removeEventListener("abort",stop);
    browser?.signal.removeEventListener("abort",stop);
    if (run.abortController===ctrl) run.abortController=null;
    if (run.child===client.child) run.child=null;
    client.release(ok);
  }
}

module.exports = { nativeTurn, validateSession };
