"use strict";

const { Notice } = require("obsidian");
const { tr } = require("../../i18n/index.js");
const { draftSelection, rebindSelection } = require("../attachment-tools.js");
const { nameOf, clearRecord, openDraft } = require("../../infrastructure/storage/draft-records.js");
const { currentScope } = require("../study/journal.js");
const { conversationKey, workspaceKey } = require("../../core/study/state.js");
const { saveViewState } = require("../../infrastructure/storage/settings.js");

const tables=new WeakMap();
function table(view) {
  if(!tables.has(view))tables.set(view,new Map());
  return tables.get(view);
}
function currentDraft(view,conv=view._composerOwner) {
  return tables.get(view)?.get(conv);
}
function editor(view,conv) {
  if(view._composerOwner!==conv)return view._composerDrafts?.get(conv)?.snapshot || null;
  const el=view.inputEl;
  if(!el)return null;
  const text=view._inputHistoryBrowsing && typeof view._inputHistoryDraft==="string"?view._inputHistoryDraft:el.value;
  return {text,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,scroll:el.scrollTop,attachments:view.pendingAttachments || []};
}
function setInput(view,snapshot) {
  const input=view.inputEl;
  input.value=snapshot?.text || "";
  view.pendingAttachments=snapshot?.attachments || [];
  const {start,end,direction,scroll}=snapshot || {};
  input.setSelectionRange?.(start ?? input.value.length,end ?? input.value.length,direction);
  input.scrollTop=scroll || 0;
}
function queued(view,state) {
  const {conv,vendor,wsId}=state.s;
  const all=view.messageQueuesByConv?.get(conv.id) || [];
  const run=view.activeRunsByConv?.get(conv.id);
  const pending=run?.recoverable;
  const rows=pending?[pending,...all]:all;
  return [...state.held,...rows.filter(t=>t.vendorId===vendor && workspaceKey(t.context?.workspacePath)===wsId)
    .map(t=>({text:t.rawPrompt || "",attachments:t.attachments || []}))];
}
function signature(edit,held) {
  const shape=a=>a && [a.text,a.attachments?.map(att=>att.id || att.name)];
  return JSON.stringify([shape(edit),held.map(shape)]);
}
function notify(view,state,issue) {
  if(!issue || state.issue===issue)return;
  state.issue=issue;
  if(!view._closed)new Notice(issue==="filtered" ?
    tr("This draft contains protected or excluded content. It will stay in memory.","草稿含敏感或排除的内容，仅在内存保留。"):
    tr("Draft recovery is incomplete. Keep a copy before closing.","草稿未能完整保存或恢复，关闭前请保留副本。"),10000);
}
function flushDraft(view,conv=view._composerOwner) {
  const state=currentDraft(view,conv);
  if(!state)return true;
  clearTimeout(state.timer);
  state.timer=null;
  const {s,db}=state;
  const edit=editor(view,conv),held=queued(view,state);
  if(!s.j.data.recovery)return true;
  if(!db || state.blocked) {
    if(edit?.text || edit?.attachments.length || held.length || state.blocked)notify(view,state,"unavailable");
    return false;
  }
  if(s.ws.chats[s.chatId]!==s.chat || s.chat.project!==s.id)return false;
  const marker=signature(edit,held);
  if(state.signature===marker)return !state.issue;
  try{
    const had=db.exists;
    const {filtered}=db.write(edit,held);
    state.signature=marker;
    if(filtered)notify(view,state,"filtered");
    else delete state.issue;
    if(had!==db.exists) {
      s.chat.draft=db.exists;
      s.j.save(true);
    }
    // A brand new empty default conversation has no persistent ID until
    // its first metadata save. The draft itself never enters settings.
    if(db.exists && view.plugin.unsavedSessions?.has(conv)) {
      view.plugin.unsavedSessions.delete(conv);
      void saveViewState(view.plugin).then(ok=>{if(ok===false)view.plugin.unsavedSessions.add(conv);});
    }
    return !filtered;
  }catch(e){
    if(e.message==="changed_record")state.blocked=true;
    notify(view,state,e.message);
    return false;
  }
}
function dirtyDraft(view,conv=view._composerOwner) {
  const state=currentDraft(view,conv);
  if(!state || view._closed || !state.s.j.data.recovery)return;
  if(!state.timer)state.timer=setTimeout(()=>flushDraft(view,conv),320);
}
function mountDraft(view,conv=view._composerOwner) {
  if(!conv || !view.plugin?.journal || view._closed)return;
  const s=currentScope(view,{conv});
  if(!s)return;
  const old=currentDraft(view,conv);
  if(old && old.s.wsId===s.wsId && old.s.id===s.id)return;
  if(old) {
    if(!flushDraft(view,conv) && (view.inputEl?.value || view.pendingAttachments?.length))return;
    if(s.j.data.recovery && (old.db?.exists || !view.inputEl?.value && !view.pendingAttachments.length)) {
      setInput(view,null);
      view.resetInputHistoryNav?.();
    }
  }
  const state={s,held:[],name:nameOf(s.wsId,s.chatId)};
  table(view).set(conv,state);
  (view.plugin.recoveryViews ||= new Set()).add(view);
  if(!s.j.store || !s.j.data.recovery)return;
  try {
    const db=state.db=openDraft(s.j.store,state.name,{selection:draftSelection,rebind:rebindSelection},s.j.data);
    const {edit,held,broken}=db.restore();
    state.held=held;
    if(edit && !view.inputEl.value && !view.pendingAttachments.length)setInput(view,edit);
    else if(edit)state.held.unshift(edit);
    if(broken){state.blocked=true;notify(view,state,"damaged");}
    if(!view.inputEl.value && !view.pendingAttachments.length && !state.held.length && !db.exists)
      state.signature=signature(editor(view,conv),[]);
  }catch(_){state.blocked=true;notify(view,state,"unavailable");}
}
function recoverHeld(view,index) {
  const state=currentDraft(view);
  if(!state || view.getCurrentConversation()!==state.s.conv || view._closed || index<0 ||
    state.s.wsId!==workspaceKey(view.getActiveWorkspacePath()) || state.s.chat.project!==state.s.id)return;
  const row=state.held[index];
  if(!row)return;
  const current=editor(view,state.s.conv);
  state.held.splice(index,1);
  if(current.text || current.attachments.length)state.held.unshift(current);
  view.resetInputHistoryNav();
  setInput(view,row);
  flushDraft(view);
  view.renderQueueTray();
  view.renderContextRow();
  view.autoResizeTextarea();
  view.inputEl.focus();
}
function flushAll(view,close=false) {
  let ok=true;
  const all=tables.get(view);
  for(const conv of all?.keys() || [])if(!flushDraft(view,conv))ok=false;
  if(close){
    view.plugin.recoveryViews?.delete(view);
    tables.delete(view);
  }
  return ok;
}
function removeDrafts(plugin,vendor,conv) {
  const j=plugin.journal;
  if(!j?.store)return;
  for(const view of plugin.recoveryViews || []){
    const state=currentDraft(view,conv);
    if(state){clearTimeout(state.timer);table(view).delete(conv);}
  }
  const chat=conversationKey(vendor,conv);
  for(const [wsId,ws] of Object.entries(j.data.workspaces)){
    if(!ws.chats[chat])continue;
    try{clearRecord(j.store,nameOf(wsId,chat));}
    catch(_){return false;}
  }
  return true;
}
function changeRecovery(plugin,enabled,filter=false) {
  const j=plugin.journal;
  if(!j?.store)return false;
  let ok=true;
  if(!enabled || filter)for(const [wsId,w] of Object.entries(j.data.workspaces)){
    for(const [chat,c] of Object.entries(w.chats)) {
      try {
        const name=nameOf(wsId,chat);
        clearRecord(j.store,name,filter?j.data:null);
        c.draft=j.store.exists(name);
      }catch(_){ok=false;}
    }
  }
  j.data.recovery=enabled;
  for(const view of plugin.recoveryViews || []) {
    for(const [conv,state] of tables.get(view) || []){
      clearTimeout(state.timer);
      delete state.signature;
      try{
        if(enabled)state.db=openDraft(j.store,state.name,{selection:draftSelection,rebind:rebindSelection},j.data);
        else {state.db=null;delete state.blocked;delete state.issue;}
        if(enabled)flushDraft(view,conv);
      }catch(_){state.blocked=true;ok=false;}
    }
    view.renderQueueTray();
  }
  return j.save(true) && ok;
}

module.exports = { currentDraft, dirtyDraft, flushDraft, flushAll, mountDraft, recoverHeld, removeDrafts, changeRecovery };
