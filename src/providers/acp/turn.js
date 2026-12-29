"use strict";

const { tr } = require("../../i18n/index.js");
const { cliSessionPrompt } = require("../../core/sessions/protocol.js");
const { startChild } = require("../../infrastructure/cli/process.js");
const { acpClient } = require("../../infrastructure/cli/acp.js");
const { toolTransport } = require("../../infrastructure/cli/channel.js");
const { initialize, nativeOptions, configure } = require("./options.js");
const { askForm, askPermission } = require("./forms.js");

const accepted = new WeakSet();

function shouldUseAcp(conv,run,prompt,images) {
  return !!run && (!!run.browser || !!images.length || accepted.has(conv) ||
    // Stay below CreateProcess' command line length. All content goes via
    // stdin, never shorten the prompt to make argv fit.
    JSON.stringify(prompt).length > 24000);
}

async function runAcpTurn(view, conv, prompt, images, hooks, stream) {
  const run = hooks.runCtx, {browser,context,vendorId}=run;
  const {workspacePath:cwd} = context;
  const opts = nativeOptions(vendorId,context);
  const ctrl = new AbortController(), stop = () => ctrl.abort();
  const current = () => hooks.isCurrent() && !ctrl.signal.aborted &&
    !run.userAborted && run.runToken!==-1 && (!browser || !!browser.current());
  const ensure = () => { if (!current()) throw Error(tr("Stopped","已停止")); };
  ensure();
  const protocol = cliSessionPrompt(prompt,conv,run);
  const child = startChild(opts.bin,opts.args,cwd);
  run.child = child;
  run.abortController = ctrl;
  browser?.signal.addEventListener("abort",stop,{once:true});
  let text="", reasoning="", sent=false, busy=false, done=false, legacy=false;
  function compatibility() { legacy=true; return null; }
  const step = "acp-"+vendorId;
  const steps = new Map();
  function update(event) {
    const part = event?.content;
    switch(event?.sessionUpdate) {
      case "agent_message_chunk":
        if (part?.type==="text") { text+=part.text; stream?.(text); }
        break;
      case "agent_thought_chunk":
        if (part?.type==="text") { reasoning+=part.text; hooks.appendReasoning?.(part.text); }
        break;
      case "tool_call":
      case "tool_call_update": {
        const key=event.toolCallId;
        if (!key) break;
        if (!steps.has(key)) {
          const id=step+"-"+steps.size;
          steps.set(key,id);
          hooks.startStep?.({id,kind:"command",title:tr("Local CLI", "本机 CLI 模式"),detail:event.kind || ""});
        }
        if (event.status==="completed" || event.status==="failed") {
          hooks.finishStep?.(steps.get(key),{status:event.status==="completed" ? "done" : "error"});
        }
      }
    }
  }
  const one = fn => async params => {
    if (busy || !current() || run.pendingQuestionReject || view._actionPending) return;
    busy=true;
    run.nativeChoice=true;
    try { return await fn(params); } finally { busy=false; run.nativeChoice=false; }
  };
  const rpc = acpClient(child,{
    current, update, signal:ctrl.signal,
    permission:one(params=>askPermission(view,hooks,params,ctrl.signal,current,opts.plan)),
    form:one(params=>askForm(view,hooks,params,current)),
    redact:str=>browser?.transport?.redact(str) ?? str,
    dispatched() {
      sent=true;
      if (browser) browser.negotiating=false;
      run.markDispatched?.();
    }
  });
  try {
    hooks.startStep?.({id:step,kind:"command",title:tr("Run {0} CLI", "运行 {0} CLI", opts.bin),detail:cwd});
    const hello=await rpc.send("initialize",initialize);
    ensure();
    const caps=hello?.agentCapabilities;
    if (hello?.protocolVersion!==1 || !caps) throw Error("Invalid ACP handshake.");
    // null is a pre-prompt compatibility signal only. No auth/denial path,
    // action error, cancellation or failed model turn is retried.
    if ((browser && !caps.mcpCapabilities?.http) || (images.length && !caps.promptCapabilities?.image)) return compatibility();
    const prior=conv.sessionId;
    if (prior && !caps.loadSession && !caps.sessionCapabilities?.resume) return compatibility();
    if (browser) browser.negotiating=true;
    const transport=await toolTransport(hooks);
    ensure();
    const method=!prior ? "session/new" : caps.sessionCapabilities?.resume ? "session/resume" : "session/load";
    const session=await rpc.send(method,{cwd,mcpServers:transport?.acp() || [],...(prior ? {sessionId:prior}:{})});
    const sessionId=session?.sessionId || prior;
    if (typeof sessionId!=="string" || !sessionId || prior && prior!==sessionId) throw Error("ACP session mismatch.");
    ensure();
    await configure(rpc.send,sessionId,session,opts);
    ensure();
    const content=[{type:"text",text:protocol.text},...images.map(({mimeType,data})=>({type:"image",mimeType,data}))];
    const task=rpc.send("session/prompt",{sessionId,prompt:content},0);
    if (sent && current()) {
      conv.sessionId=sessionId;
      conv.sourceCwd=cwd;
      accepted.add(conv);
    }
    const result=await task;
    ensure();
    if (result?.stopReason==="cancelled") throw Error(tr("Stopped","已停止"));
    if (!text.trim()) throw Error(tr("The provider returned an empty response","接口返回内容为空"));
    protocol.accepted();
    done=true;
    return {content:text.trim(),reasoning,toolTrace:[]};
  } catch (error) {
    if (!sent && error?.unsupported && current()) return compatibility();
    throw error;
  } finally {
    browser?.signal.removeEventListener("abort",stop);
    rpc.close();
    if (run.child===child) run.child=null;
    if (run.abortController===ctrl) run.abortController=null;
    hooks.finishStep?.(step,{status:done ? "done" : legacy ? "skipped" : "error"});
  }
}

module.exports = { runAcpTurn, shouldUseAcp };
