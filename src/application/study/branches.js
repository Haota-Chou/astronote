"use strict";

const { currentScope } = require("./journal.js");
const { activeTask, note, safeStatement, startTask } = require("../../core/study/tasks.js");
const { conversationKey, canRefer } = require("../../core/study/state.js");

function localConversation(s,view,id) {
  const list=view.plugin.settings.conversationsByVendor[s.vendor] || [];
  const conv=list.find(c=>c.id===id);
  if(!conv)return;
  const chat=s.ws.chats[conversationKey(s.vendor,conv)];
  if(!chat || chat.project!==s.id || chat.muted)return;
  return {chat,conv};
}

// A branch is seeded from an explicit excerpt or a reviewed task summary.
// It never imports a provider thread ID, a command, pending queues or approvals.
async function fork(view,s,options={}) {
  const index=options.index, chosen=s.conv.messages[index], task=activeTask(s);
  const title=safeStatement(s,options.title,65);
  const excerpt=safeStatement(s,options.excerpt,1300);
  const live=()=>view.getCurrentConversation()===s.conv && currentScope(view)?.wsId===s.wsId && !s.chat.muted && s.j.data.enabled;
  if(!live() || !title || (!options.inherit && (!chosen || chosen._pendingDispatch || !excerpt)) || options.inherit && !task)return false;
  let child;
  const init=conv=>{
    if(!live())return false;
    const copy=currentScope(view,{vendor:s.vendor,root:s.root,conv});
    if(!copy || copy.ws!==s.ws)return false;
    copy.chat.project=s.id;
    const t=startTask(copy,options.inherit ? task.goal:title);
    if(options.inherit) {
      if(task.dates)t.dates=task.dates.map(d=>({...d}));
      for(const key of ["decisions","constraints","corrections","notes","pending","aliases"]) {
        if(task[key])t[key]=task[key].map(v=>safeStatement(s,v)).filter(Boolean);
      }
      for(const key of ["files","outputs"])if(task[key])t[key]=task[key].filter(path=>canRefer(s.j.data,s.project,path,view.app.vault.configDir));
      if(task.deadline)t.deadline=safeStatement(s,task.deadline,480);
      if(task.ambiguousDate)t.ambiguousDate=true;
    } else {
      t.branchText=excerpt;
      t.branchRole=chosen.role==="user"?"user":"assistant";
    }
    conv.title=title;
    t.resuming=true;
    const parent={id:s.conv.id,task:task?.id || "",index:options.inherit?null:index,at:Date.now()};
    const link={id:conv.id,at:parent.at,index:parent.index};
    copy.chat.parent=parent;
    s.chat.branches.push(link);
    if(!s.j.save(true)) {
      delete s.ws.chats[copy.chatId];s.chat.branches=s.chat.branches.filter(row=>row!==link);
      return false;
    }
    child=conv;return true;
  };
  await view.createNewConversation({init});
  return !!child && view.getCurrentConversation()===child;
}

function mergeNote(view,s,text) {
  const parent=s.chat.parent, safe=safeStatement(s,text,950);
  if(!parent || !safe || !s.j.data.enabled || s.chat.muted || view.getCurrentConversation()!==s.conv || view.isConvBusy(parent.id))return false;
  const target=localConversation(s,view,parent.id);
  if(!target)return false;
  const linked=target.chat.branches?.find(row=>row.id===s.conv.id);
  if(!linked || linked.at!==parent.at)return false;
  let task=target.chat.tasks.find(t=>t.id===parent.task && !t.closed);
  if(!task && !parent.task && !target.chat.active) {
    task=startTask({...s,...target},safeStatement(s,target.conv.title));
    parent.task=task.id;
  }
  if(!task || task.id!==target.chat.active)return false;
  note(task,"notes",safe,16);
  task.edited=Date.now();linked.merged=task.edited;
  return s.j.save(true);
}

module.exports = { localConversation, fork, mergeNote };
