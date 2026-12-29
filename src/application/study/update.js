"use strict";

const { checkBuild, settingsCompatible } = require("../../infrastructure/storage/build-info.js");
const { flushAll, currentDraft } = require("../sessions/recovery.js");
const { validState } = require("../../core/study/state.js");

async function updateStatus(plugin) {
  const journal=plugin.journal;
  let running=0,queued=0,checkpoints=0,drafts=0,safe=true,settings=false,loading=false;
  for(const v of plugin.recoveryViews || [])if(!flushAll(v))safe=false;
  if(plugin._saveTail)await plugin._saveTail;
  try{
    const saved=await plugin.loadData();
    settings=settingsCompatible(saved) && !plugin.incompatibleSettings;
    if(!settings)plugin.incompatibleSettings=true;
  }catch(_){settings=false;}
  for(const v of plugin.recoveryViews || []) {
    running+=v.activeRunsByConv?.size || 0;
    if(v.queueDrainTimersByConv?.size)loading=true;
    for(const items of v.messageQueuesByConv?.values() || [])queued+=items.length;
    for(const list of Object.values(plugin.settings.conversationsByVendor))for(const c of list) {
      if(v._composerDrafts?.get(c)?.loading)loading=true;
      const state=currentDraft(v,c);
      if(state?.issue || state?.blocked)safe=false;
      if(!journal?.data.recovery || !state?.db) {
        const raw=v._composerOwner===c?{text:v.inputEl.value,attachments:v.pendingAttachments}:v._composerDrafts?.get(c)?.snapshot;
        if(raw?.text || raw?.attachments?.length || state?.held.length || v.messageQueuesByConv?.get(c.id)?.length)safe=false;
      }
    }
  }
  for(const list of Object.values(plugin.settings.conversationsByVendor))for(const c of list) {
    if(c.messages.at(-1)?._taskCheckpoint)checkpoints++;
    if(c.messages.some(m=>m._pendingDispatch))loading=true;
  }
  for(const ws of Object.values(journal?.data.workspaces || {}))for(const c of Object.values(ws.chats))if(c.draft)drafts++;
  const build=checkBuild(plugin);
  const local=!!journal?.store && journal.flush() && validState(journal.data);
  safe=safe && !plugin._saveUnverified && !plugin._pendingSave && local;
  return {build,local,settings,safe,running,queued,drafts,checkpoints,loading,
    ready:!!(build.matches && safe && settings && !running && !loading && !queued)};
}

module.exports = { updateStatus };
