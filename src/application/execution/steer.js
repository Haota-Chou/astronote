"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { estimateTokensFromText } = require("../../core/token-estimate.js");
const { releaseDraftNotice, saveViewState } = require("../../infrastructure/storage/settings.js");
const { flushDraft } = require("../sessions/recovery.js");
const { pendingChoice } = require("./tasks.js");
const { sameFocus } = require("../study/focus.js");

function sameTicket(before,now) {
  if (!before && !now) return true;
  if (!before?.auto || !now?.auto || !before.valid() || !now.valid()) return false;
  const a=before.target(),b=now.target();
  return a.leaf===b.leaf && a.file===b.file && a.path===b.path &&
    a.page?.key===b.page?.key && a.page?.url===b.page?.url &&
    JSON.stringify(before.scope())===JSON.stringify(now.scope());
}

function compatible(run,item) {
  if (!run?.steer || run.vendorId!==item.vendorId || run.vendorId!=="codex" || run.convId!==item.convId ||
      run.contextFree || item.context?.contextFree || item.attachments?.length || item.checkpoint ||
      item.answerTo || !item.rawPrompt || item.rawPrompt!==item.effectivePrompt) return false;
  const signature=({cfg,permissionMode,workspacePath,profile,notePath})=>JSON.stringify([
    workspacePath,permissionMode,cfg.cliPath,cfg.model,profile.modelId,profile.effectiveModelId,profile.effectiveEffort,
    profile.fastMode,profile.fastTierId,notePath
  ]);
  return signature(item.context)===signature(run.context) && sameFocus(run.capturedContext,item.context) &&
    sameTicket(run.webTicket,item.webTicket);
}

function hold(view,run,item) {
  const id=run.convId;
  view.getQueueForConv(id).unshift({...item,id:item.id || "q-"+Date.now()+"-"+Math.random().toString(36).slice(2,6),
    createdAt:item.createdAt || Date.now()});
  view.queuePausedByConv.set(id,true);
  if (!view._closed) {
    view.renderQueueTray();
    view.syncHeaderSyncIndicators();
    new Notice(tr("Could not confirm insertion. Check the paused queue before sending again.",
      "未确认插入结果，已保留在暂停的队列中，请核对后再发。"));
  }
  return true;
}

// The existing immediate-insert action is also used for model/workspace
// changes, new references and attachments. Only unchanged, plain additions
// belong to the running turn. Never retry an ambiguous RPC as a new turn.
function tryNativeSteer(view,run,item) {
  if (!compatible(run,item)) return null;
  const current=()=>!view._closed && view.getRunForConv(run.convId)===run &&
    view.getCurrentConversation()===run.conv && !run.userAborted && run.runToken!==-1;
  if (!current() || run.steering || pendingChoice(run) || run.task?.gate) return Promise.resolve(hold(view,run,item));
  const op=(async()=>{
    let ok;
    try {
      const [a,b]=await Promise.all([run.context.note,item.context.note]);
      if (!current() || !compatible(run,item) || pendingChoice(run)) return hold(view,run,item);
      if (a!==b) return false;
      ok=await run.steer(item.rawPrompt);
    } catch (_) { /* Lost acknowledgements are not proof of non-delivery. */ }
    if (!ok) return hold(view,run,item);
    const conv=run.conv;
    delete run.question._taskCheckpoint;
    run.question={role:"user",content:item.rawPrompt,attachments:[]};
    conv.messages.push(run.question);
    conv.updatedAt=Date.now();
    run.inputEstimate=(run.inputEstimate || 0)+estimateTokensFromText(item.rawPrompt);
    releaseDraftNotice(view.plugin,item.draftToken);
    flushDraft(view,conv);
    if (current()) {
      view.renderQueueTray();
      view.syncHeaderSyncIndicators();
      void view.renderMessages({preserveScroll:true});
    }
    if (!await saveViewState(view.plugin) && run.task) run.task.saveFailed=true;
    return true;
  })();
  run.steering=op;
  return op.finally(()=>{ if (run.steering===op) delete run.steering; });
}

module.exports={ tryNativeSteer, compatible };
