"use strict";

const { activeTask, beginTask, decision, noteResult, safeStatement, note, taskSummary } = require("../../core/study/tasks.js");
const { canRefer } = require("../../core/study/state.js");
const { localClock } = require("../../core/study/context.js");
const { reason } = require("./tracker.js");

function supplement(view,s,prompt,snapshot,vault) {
  if(!s || !snapshot)return;
  // A queued message can acquire verified progress on the same task, but
  // cannot silently switch to a newly selected task or a later correction.
  const active=activeTask(s);
  if(snapshot.taskId!==undefined && (active?.id || "")!==snapshot.taskId)return;
  if(snapshot.taskEdited!==undefined && (active?.edited || 0)!==snapshot.taskEdited)return;
  if(snapshot.taskPathVersion!==undefined && (active?.pathVersion || 0)!==snapshot.taskPathVersion)return;
  const exists=path=>{const file=view.app.vault.getAbstractFileByPath(path);return file && !file.children && file.path===path;};
  return taskSummary(s,prompt,{...snapshot,exists,vault,configDir:view.app.vault.configDir});
}
function reportTool(view,s,turn,name,args,r) {
  if(!turn || !r || s.chat.muted || !s.j.data.enabled)return;
  const {task:t,aside}=turn;
  const safePath=value=>value && canRefer(s.j.data,s.project,value,view.app.vault.configDir) ? value:"";
  const knownName=["read_file","write_file","read_range","search_files","list_files","read_attachment","obsidian_computer","obsidian_browser","obsidian_vault"].includes(name);
  const action=knownName && /^[a-z][a-z_]{1,35}$/.test(args?.action) && !r.error?args.action:knownName?name:"tool";
  if(r.error) {
    noteResult(t,{action,status:"failed",code:reason(r)},aside);
    return;
  }
  if(action==="read_many") {
    for(const f of r.files || [])reportTool(view,s,turn,"obsidian_vault",{action:"read"},f);
    return;
  }
  const committed=!["unchanged","preview"].includes(r.status) && (["committed","rolled_back","moved","renamed","created","updated","trashed","repaired"].includes(r.status));
  if(committed && Array.isArray(r.items) && r.items.length) {
    for(const f of r.items)noteResult(t,{action:r.status==="rolled_back"?"rollback":f.action==="trash"?"trash":action,
      path:safePath(f.to || f.path),transaction:r.transaction,undoOf:r.undoOf,
      status:r.status==="rolled_back"?"rolled_back":f.action==="trash"?"removed":"written"},aside);
    return;
  }
  const status=r.status==="rolled_back"?"rolled_back":r.status==="trashed"?"removed":committed?"written":r.status==="preview"?"preview":r.status==="unchanged"?"unchanged":
    r.text || r.content || r.cues?.length ? "read":r.image ? "rendered":"returned";
  noteResult(t,{action,path:safePath(r.path),status,transaction:r.transaction,undoOf:r.undoOf},aside);
  if(action==="coverage" && Number.isSafeInteger(r.files) && !aside) {
    t.inventory={filesRead:r.filesRead,files:r.files,pagesRead:r.pagesRead,pages:r.pages,observedAt:Date.now()};
  }
}

function connectTask(view,run) {
  const study=run?.study;
  if(!study || study.omitted || study.ignored.includes("task"))return;
  const s=study.scope,{chat,j}=s,prompt=run.question.content;
  const canRecord=()=>j.data.enabled && !chat.muted && s.ws.chats[s.chatId]===chat &&
    !study.ignored.includes("task") && view.plugin.settings.permissionMode!=="chat-only";
  const original=run.onStudyDispatched;
  run.onStudyDispatched=()=>{
    const foreground=run.foregroundResult;
    original?.();
    if(!canRecord())return;
    const old=activeTask(s);
    if(study.taskId && study.taskId!==old?.id)return;
    const turn=beginTask(s,prompt,{today:study.today,start:!!run.question.attachments?.length,answer:run.decisionAnswer?.answer,question:run.decisionAnswer?.question});
    j.save();
    if(!turn)return;
    const {task:t,aside}=turn;
    study.turn=turn;
    if(!t.date)t.date=study.today || localClock().today;
    if(!aside) {
      if(study.packet?.task){t.lastSent=Date.now();delete t.resuming;}
      if(run.question?.attachments?.length)for(const att of run.question.attachments) {
        const item=safeStatement(s,att.name || att.sourcePath,140);
        if(item)note(t,"attachments",item,16);
      }
    }
    if(foreground)reportTool(view,s,turn,"obsidian_browser",{action:foreground.action},foreground.result);
    j.save();
  };
  const tool=run.observeResult;
  run.observeResult=(name,args,r)=>{
    tool?.(name,args,r);
    if(!canRecord() || run.userAborted || run.runToken===-1)return;
    reportTool(view,s,study.turn,name,args,r);
    j.save();
  };
  run.onStudyDecision=(spec,result)=>{
    if(!canRecord() || !study.turn || study.turn.aside || result.skipped)return;
    const selection=[...(result.selected || []),result.note].filter(v=>typeof v==="string" && v).join(" / ");
    decision(s,study.turn.task,spec.question,selection);
    j.save();
  };
  run.finishStudy=(end)=>{
    if(!canRecord() || !study.turn)return;
    const {task:t,aside}=study.turn;
    if(t.closed)return;
    const final=run.studyStatus;
    const state=end==="checkpoint" || run.question._taskCheckpoint ? "paused" :
      end==="cancel" || end==="interrupt" ? "stopped":end==="question"?"awaiting":final || "interrupted";
    if(!aside) {
      t.status=state;t.updated=Date.now();
      if(run.pendingTopic)t.awaiting=safeStatement(s,run.pendingTopic,160);
      if(final==="failed")noteResult(t,{action:"request",status:"failed",code:"request_failed"});
    } else t.discussionStatus=state;
    j.save(end!=="complete");
  };
}

module.exports = { connectTask, supplement };
