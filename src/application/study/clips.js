"use strict";

const { studyEnabled } = require("./mode.js");
const { projectAllows } = require("./notes.js");
const { bindQuality } = require("./review.js");
const { installTracker } = require("./tracker.js");
const { canKeep } = require("../../core/study/state.js");
const { clipMarkdown, appendClip } = require("../../core/study/clips.js");
const { rememberEdit } = require("../../core/review/history.js");
const { onWrite } = require("../../core/study/trace.js");
const { validateRows, assertAllowed, assertTarget } = require("../../core/review/vault.js");
const { inspect } = require("../../infrastructure/storage/vault-files.js");
const { commitVault } = require("../../infrastructure/storage/vault-transaction.js");

function maySave(view,s) {
  const mode=view.plugin.settings.permissionMode;
  return !view._closed && (mode==="workspace-ask" || mode==="workspace-write" || mode==="full-access") &&
    s.root===view.getActiveWorkspacePath() && view.getCurrentConversation()===s.conv &&
    s.vendor===view.plugin.settings.activeVendor && !s.chat.muted && s.j.data.enabled;
}

function clipEnvironment(view,s,path,current) {
  const permission=view.plugin.settings.permissionMode;
  const allowed=()=>current() && maySave(view,s) && permission===view.plugin.settings.permissionMode &&
    /\.md$/i.test(path) && projectAllows(view,s,[],path);
  return {app:view.app,root:s.root,allowed};
}
async function clipTarget(view,s,path,current) {
  const env=clipEnvironment(view,s,path,current);
  assertAllowed(env.allowed);
  const item=await inspect(env,path,false);
  assertTarget(item.path===path && (item.before===null || canKeep(s.j.data,item.before) && canKeep(s.j.data,item.disk)));
  return item;
}

async function prepareClip(view,s,entry,options,current) {
  const {path,content,format,label,heading,existing}=options;
  const origin=s.conv.messages[entry.index],text=origin?.content;
  const fragment=clipMarkdown(content,format,label);
  assertTarget(origin===entry.message && entry.original===text && fragment && canKeep(s.j.data,fragment));
  const snapshot=await clipTarget(view,s,path,current);
  assertTarget(!!snapshot.file===existing && (!heading || options.snapshot===snapshot.before));
  const after=appendClip(snapshot.before || "",fragment,heading);
  assertTarget(after && after!==snapshot.before);
  const row={...snapshot,after};
  validateRows([row],view.app.vault.configDir);
  const env=clipEnvironment(view,s,path,()=>s.conv.messages[entry.index]===origin && origin.content===text &&
    canKeep(s.j.data,fragment) && canKeep(s.j.data,after));
  // The user reviews the exact before/after pair. commitVault rechecks file
  // identity and editor contents, including changes made while the dialog was open.
  return async()=>{
    assertAllowed(env.allowed);
    const approved=await view.requestWriteConfirmation(s.root,path,after,null,row.before || "");
    if(!approved)return {canceled:true};
    assertAllowed(env.allowed);
    const result=await commitVault(env,{rows:[row]});
    if(result.error)return result;
    const files=new Map([[path,view.app.vault.getAbstractFileByPath(path)]]);
    rememberEdit(view.plugin,{root:s.root,target:path,transaction:result.transaction,files,before:"",after:""});
    // A hand-picked excerpt creates an output relationship only for actual
    // links in the note. It cannot upgrade any source to read or verified.
    if (studyEnabled(view.plugin)) try{
      const run={study:{scope:s,ignored:[]},context:{workspacePath:s.root,useObsidianVault:true}};
      installTracker(view,run,[],false);
      bindQuality(view,run);
      await onWrite(run,[row]);
    }catch(_){result.checksIncomplete=true;}
    return result;
  };
}

module.exports = { maySave, clipTarget, prepareClip };
