"use strict";

const { nativeQuestions, answersFor, asyncReply, recordAnswer } = require("./answers.js");
const { tr } = require("../../i18n/index.js");
const { askForm } = require("../acp/forms.js");
const { privateOutbound } = require("../../core/private-text.js");
const { buildTurnTelemetry } = require("../../core/telemetry.js");
const { permissionPrompt } = require("../native-permission.js");
const { nativePlan } = require("../native-plan.js");

// Each turn has its own immutable request owner. Native answers are scoped
// to both thread and turn. Historical questions only edit a future reply.
function turnEvents(client,view,hooks,status,stream,startMs,current) {
  const run=hooks.runCtx;
  const ctrl=run.abortController;
  let resolve,reject,text="",firstTokenMs=0,usage,summary="",messageId="";
  const waiting=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
  waiting.catch(()=>{}); // A broken pipe can reject before turn/start resolves.
  const requests=new Map(), seen=new Set(), trace=[], early=[];
  let decisions=Promise.resolve();
  const turn={
    current, waiting, failed:reject,
    bind(id) {
      if (!id || turn.id && turn.id!==id) throw Error("Codex turn mismatch.");
      turn.id=id;
      for (const [method,params] of early.splice(0)) turn.notify(method,params);
    },
    notify(method,p) {
      if (p.threadId!==client.id || !current() || turn.ended) return;
      if (method==="serverRequest/resolved") {
        requests.get(p.requestId)?.abort();
        return;
      }
      if (method==="turn/started" && !turn.id) return turn.bind(p.turn?.id);
      if (!turn.id) { early.push([method,p]); return; }
      if ((p.turnId || p.turn?.id)!==turn.id) return;
      switch(method) {
        case "turn/plan/updated":
          hooks.setPlan?.(nativePlan(p.plan,"codex"));
          break;
        case "thread/compacted":
          client.compacted=true;
          break;
        case "thread/tokenUsage/updated":
          if (p.tokenUsage?.last) {
            usage=p.tokenUsage;
            if (Number.isSafeInteger(usage.last.inputTokens)) run.reportedContext=usage.last.inputTokens;
          }
          break;
        case "item/agentMessage/delta":
          if (messageId!==p.itemId) {messageId=p.itemId;text="";}
          if (!firstTokenMs) firstTokenMs=Date.now();
          text+=p.delta;stream?.(text);
          break;
        case "item/reasoning/summaryTextDelta":
          if (p.delta) {summary+=p.delta;hooks.appendReasoning?.(p.delta);}
          break;
        case "item/started": case "item/completed":
          itemEvent(p.item,method==="item/completed");break;
        case "turn/completed":
          turn.ended=true;
          client.prompting=false;
          for (const ac of requests.values()) ac.abort();
          if (p.turn.status!=="completed") {
            const msg=p.turn.error?.message;
            reject(Error(msg && !privateOutbound(msg) ? msg.slice(0,1024) : tr("Codex turn failed","Codex 本轮执行失败")));
          } else resolve();
          break;
      }
    },
    request(method,p,requestId) {
      if (!current() || turn.ended || p.threadId!==client.id || !turn.id || p.turnId!==turn.id ||
          requests.has(requestId) || seen.has("rpc:"+requestId)) return;
      seen.add("rpc:"+requestId);
      const ac=new AbortController();
      requests.set(requestId,ac);
      const valid=()=>current() && !ac.signal.aborted && !turn.ended;
      const task=decisions.then(async()=>{
        if (!valid()) return;
        run.nativeChoice=true;
        const abort=()=>ac.abort();
        ctrl.signal.addEventListener("abort",abort,{once:true});
        try {
          if (method==="item/tool/requestUserInput") {
            const spec=nativeQuestions(p.questions);
            if (!spec) return {answers:{}};
            const answer=await view.promptUserQuestionCard(spec.spec,status,run,{native:true,signal:ac.signal});
            if (!valid()) return;
            recordAnswer(run,spec.spec,answer);
            return answersFor(spec,answer);
          }
          if (method==="mcpServer/elicitation/request" && p.serverName==="astronote_web")
            return await askForm(view,hooks,p,valid);
          return await permissionPrompt(view,run,method,p,ac.signal,valid);
        } finally {
          ctrl.signal.removeEventListener("abort",abort);
          run.nativeChoice=false;
          requests.delete(requestId);
          if (current()) view.syncHeaderSyncIndicators?.();
        }
      });
      decisions=task.catch(()=>{});
      return task.catch(error=>{if (valid()) throw error;});
    },
    result() {
      const u=usage?.last;
      run.inspectCli?.({type:"turn.completed",model:client.model,usage:u && {
        input_tokens:u.inputTokens,output_tokens:u.outputTokens,cached_input_tokens:u.cachedInputTokens
      }});
      const telemetry=u ? buildTurnTelemetry({
        vendorId:"codex",modelId:client.model,codexCatalog:view.codexModels,
        inputTokens:u.inputTokens,cacheReadTokens:u.cachedInputTokens,cacheIncludedInInput:true,
        outputTokens:u.outputTokens,reasoningTokens:u.reasoningOutputTokens,contextWindow:usage.modelContextWindow,
        startMs,firstTokenMs,endMs:Date.now()
      }) : null;
      return {content:text.trim(),reasoning:summary,toolTrace:trace,telemetry};
    }
  };
  function itemEvent(item,done) {
    if (!item) return;
    const id="codex:"+item.id;
    if (item.type==="agentMessage") {
      if (!done) return;
      const request=nativeQuestions(item.questions,item.id);
      if (request && item.id) {
        if (seen.has(id)) return;
        seen.add(id);
        const choice={spec:request.spec};
        (run.choices ||= []).push(choice);
        view.showAsyncChoice?.(run,choice,async answer=>{
          if (!current() || turn.ended || choice.summary || seen.has("reply:"+id)) return false;
          if (answer.skipped) {choice.summary=tr("Skipped","已跳过");return true;}
          const value=asyncReply(request,answer);
          if (!value) return false;
          seen.add("reply:"+id);
          const response=await client.rpc.send("turn/steer",{threadId:client.id,expectedTurnId:turn.id,
            input:[{type:"text",text:value,text_elements:[]}]});
          if (!current() || turn.ended || response.turnId!==turn.id) return false;
          const saved={};
          recordAnswer(saved,request.spec,answer);
          choice.summary=saved.choices?.[0]?.summary;
          return true;
        });
        return;
      }
      if (item.text) {
        if (!firstTokenMs) firstTokenMs=Date.now();
        text=item.text;messageId=item.id;stream?.(text);
      }
      return;
    }
    if (done) {
      const type=({mcpToolCall:"mcp_tool_call",fileChange:"file_change",commandExecution:"command_execution",
        webSearch:"web_search"})[item.type];
      if (type) run.inspectCli?.({type:"item.completed",item:{type,server:item.server,tool:item.tool,status:item.status,
        error:!!item.error || !!item.exitCode}});
    }
    if (item.type==="contextCompaction") {client.compacted=true;return;}
    if (item.type==="mcpToolCall" && item.server==="astronote_web") return;
    const title=item.type==="commandExecution" ? tr("Run command","执行命令")
      : item.type==="fileChange" ? tr("Edit file","修改文件")
      : item.type==="mcpToolCall" ? item.tool : item.type==="webSearch" ? tr("Search","搜索") : "";
    if (!title) return;
    // Persist no command output, tool arguments, or raw pages.
    const kind=item.type==="fileChange" ? "file" : "command";
    if (!done) {
      status(title);hooks.startStep?.({id,title,kind,detail:""});
    } else {
      trace.push(title);
      hooks.finishStep?.(id,{status:item.status==="failed" || item.exitCode ? "error":"done"});
    }
  }
  return turn;
}

module.exports = { turnEvents };
