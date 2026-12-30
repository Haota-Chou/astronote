"use strict";

const { studyEnabled } = require("./mode.js");
const { estimateTokensFromText } = require("../../core/token-estimate.js");
const { watchResults } = require("../../core/tool-progress.js");
const { canRemember, clean } = require("../../core/study/state.js");
const { newRecord, eventOf, recordEvent, observeRequest, observeResponse, observeCli, names, add, numeric } = require("../../core/study/diagnostics.js");

// Current-session data still works if local encrypted storage is unavailable.
// A one-turn omission or a disabled journal must never create durable telemetry.
const transient=new WeakMap();
function latest(s) {
  const live=transient.get(s.conv);
  if(live?.chat===s.chat && live.id===s.id && !live.row.ended)return live.row;
  if(live?.chat===s.chat && live.id===s.id && !live.row.project)return live.row;
  if(s.j.data.enabled && !s.chat.muted && s.chat.diagnostic?.project===s.id)return s.chat.diagnostic;
}
function installDiagnostics(view,run,s,files,active,attachmentText) {
  if(!run?.conv || !s)return;
  const {context,vendorId,study,browser}=run;
  const cli=vendorId==="codex" || context.cfg.mode==="cli";
  const row=newRecord(vendorId,cli,view.plugin.settings,context);
  const keep=()=>studyEnabled(view.plugin) && study && !study.omitted && s.j.data.enabled && !s.chat.muted && s.ws.chats[s.chatId]===s.chat && s.id===s.chat.project;
  const remember=()=>{
    if(!keep())return;
    row.project=s.id;
    if(!canRemember(s.j.data,JSON.stringify(row)))return;
    s.chat.diagnostic=JSON.parse(JSON.stringify(row));
    if(row.compactedAt)s.chat.lastReduction={at:row.compactedAt,project:s.id};
    if(row.failures)s.chat.lastFault=s.chat.diagnostic;
    s.j.save();
  };
  const observe=fn=>(...args)=>{
    if(run.runToken===-1 || run.userAborted)return;
    try{fn(...args);}catch(_){row.incomplete=true;}
  };
  transient.set(s.conv,{row,chat:s.chat,id:s.id});
  row.cost.attachments=estimateTokensFromText(attachmentText);
  row.cost.active=estimateTokensFromText(active);
  row.cost.context=estimateTokensFromText(study?.text);
  row.cost.guide=estimateTokensFromText(browser?.packet);
  row.cost.files=files.slice(0,48).map((a,i)=>{
    const name=clean(a.name || a.sourcePath || "",110);
    const size=a.kind==="image" ? undefined:estimateTokensFromText(view.formatAttachmentsAsText([a]));
    return {index:i+1,name:name && keep() && canRemember(s.j.data,name) && !/[@?&#]|https?:/i.test(name) ? name:"",size};
  });
  row.cost.files.sort((a,b)=>(b.size??-1)-(a.size??-1));
  row.cost.images=files.filter(a=>a.kind==="image").length;
  row.decisionProtocol=cli?"session":"api";
  row.study=!!study?.text;
  row.guide=!!browser?.packet;
  row.vault=!!context.useObsidianVault;
  run.inspectRequest=observe((body,count,reduced)=>observeRequest(row,body,count,reduced));
  run.inspectResponse=observe((data,claude)=>observeResponse(row,data,claude));
  run.inspectCli=observe(ev=>observeCli(row,ev));
  run.inspectProtocol=observe((chars,resume,info,reused)=>{
    if (reused?.reusedNote) row.cost.active=0;
    if (reused?.reusedGuide) { row.cost.guide=0; row.guide=false; }
    row.cliInfo=info;
    row.decisionProtocol=info?.protocol==="app-server"?"native":chars?"new":resume?"session":"unknown";
    row.cost.system=estimateTokensFromText(chars);
    row.requests++;
  });
  run.inspectHttp=observe(status=>{
    if(numeric(status) && status>=400 && status<=599) {
      recordEvent(row,{tool:"api",ok:false,at:Date.now(),code:"http",parameters:{status}});
    }
  });
  if(browser)browser.observeTools=observe(tools=>{
    add(row.servers,["astronote_web"]);
    row.listed=true;
    add(row.offered,names(tools));
    row.cost.schemas=estimateTokensFromText(JSON.stringify(tools));
  });
  const before=run.onStudyDispatched;
  run.onStudyDispatched=()=>{
    row.dispatched=true;
    remember();
    before?.();
  };
  const follow=run.observeResult;
  run.observeResult=(name,args,result)=>{
    if(!run.userAborted && run.runToken!==-1){
      recordEvent(row,eventOf(name,args,result));
      if(result?.image)row.visual=true;
      if(result?.error)remember();
    }
    follow?.(name,args,result);
  };
  watchResults(browser || run,(name,args,r)=>run.observeResult?.(name,args,r));
  run.finishDiagnostics=end=>{
    row.state=end==="complete" ? run.studyStatus || "failed":end;
    row.ended=Date.now();
    if(row.state==="failed" && !row.failures)recordEvent(row,{tool:cli?"cli":"api",ok:false,at:row.ended,code:"withheld",parameters:{}});
    const t=run.diagnosticUsage;
    if(t) {
      row.windowSize=numeric(t.ctxMax);
      row.estimated=!!t.estimated;
      if(t.estimated){row.estimatedInput=numeric(t.ctxUsed);row.estimatedOutput=numeric(t.outputTokens);}
    }
    if(row.dispatched || row.failures)remember();
    if(row.project)transient.delete(s.conv);
  };
}

module.exports = { latest, installDiagnostics };
