"use strict";

const { studyEnabled } = require("../../application/study/mode.js");
const { setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { currentScope } = require("../../application/study/journal.js");
const { activeTask } = require("../../core/study/tasks.js");
const { openPanel } = require("./panel.js");

function branchBanner(view,root) {
  if (!studyEnabled(view.plugin)) return;
  const s=currentScope(view);
  if(!s || !s.j.data.enabled || s.chat.muted || !s.chat.parent)return;
  const t=activeTask(s);
  if(!t)return;
  const link=root.createEl("button",{cls:"mais-branch-banner",attr:{type:"button"}});
  setIcon(link.createSpan(),"git-branch");
  link.createSpan({text:tr("Branch","分支")+" · "+(t.branchText || t.goal).slice(0,62)});
  link.addEventListener("click",e=>{if(e.isTrusted)openPanel(view,"tasks");});
}

function selectedPart(body) {
  const sel=body?.ownerDocument?.getSelection();
  if(!sel || sel.isCollapsed || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode))return "";
  return sel.toString().trim();
}

function messageOptions(view,parent,body,conv,msg,index,clean) {
  if(!view.plugin.journal || msg._pendingDispatch)return;
  const user=msg.role==="user";
  const label=user?tr("Branch from here","从此处分支"):tr("More actions","更多操作");
  const btn=parent.createEl("button",{cls:"mais-action-btn mais-study-more"+(user?" mais-task-branch":""),attr:{type:"button",title:label,"aria-label":label}});
  setIcon(btn.createSpan(),user?"git-branch":"more-horizontal");
  let part="";
  btn.addEventListener("pointerdown",()=>{part=selectedPart(body);});
  btn.addEventListener("click",e=>{
    if(user && !studyEnabled(view.plugin))return;
    if(!e.isTrusted || !btn.isConnected || view.getCurrentConversation()!==conv || conv.messages[index]!==msg)return;
    const selection=part || selectedPart(body);
    const options={index,excerpt:selection || clean || msg.content || "",partial:!!selection,message:msg,original:msg.content};
    part="";
    openPanel(view,user?"branch":"message",options);
  });
}

module.exports = { messageOptions, branchBanner, selectedPart };
