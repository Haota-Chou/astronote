"use strict";

const { canKeep, keyFor, underneath } = require("../../core/study/state.js");
const { planSchedule } = require("../../core/study/schedule.js");
const { assertAllowed, assertTarget, failure, noteLimit } = require("../../core/review/vault.js");
const { inspect } = require("../../infrastructure/storage/vault-files.js");
const { getCurrentLanguage } = require("../../i18n/index.js");
const { permitted } = require("./catalog.js");

function projectAllows(view,s,omissions,path,rescan=false) {
  return s.ws.projects[s.id]===s.project && s.j.data.workspaces[s.wsId]===s.ws &&
    s.ws.chats[s.chatId]===s.chat && s.chat.project===s.id &&
    permitted(view,s,path,rescan) && !omissions.includes(s.project.sources[keyFor("vault",path)]?.id) &&
    !omissions.some(x=>x && underneath(path,x));
}

async function noteSnapshot(view,s,omissions,env,path) {
  const allowed=()=>env.allowed() && projectAllows(view,s,omissions,path);
  assertAllowed(allowed);
  const snapshot=await inspect({...env,allowed},path,false);
  assertAllowed(allowed);
  assertTarget(snapshot.file && typeof snapshot.before==="string" && snapshot.path===path);
  if(snapshot.before.length>noteLimit)throw failure("limit","This note exceeds the local review limit.");
  if(!canKeep(s.j.data,snapshot.before) || !canKeep(s.j.data,snapshot.disk))
    throw failure("protected","Project privacy settings exclude this material.");
  const valid=()=>allowed() && canKeep(s.j.data,snapshot.before);
  return {snapshot,valid};
}

async function scheduleNote(view,s,omit,arg,{env,edits,writable}) {
  const {snapshot,valid}=await noteSnapshot(view,s,omit,env,arg.path);
  const {proposal,moves,exams,daily,courses,...r}=planSchedule(snapshot.before,arg,getCurrentLanguage().startsWith("zh"));
  if(!proposal)return r;
  const offset=arg.offset || 0, size=20, page=a=>a.slice(offset,offset+size);
  const compact=({subject,...item})=>({...item,subject:subject.slice(0,96)});
  const result={...r,path:arg.path,count:moves.length,moves:page(moves).map(compact),daily:page(daily),
    courses:page(courses).map(compact),exams:page(exams).map(compact),
    guidance:"Repacked unfinished rows in recognized tables only. Verify assumptions and constraints outside these tables. Task order in the note stays unchanged."};
  if(Math.max(daily.length,courses.length,moves.length,exams.length)>offset+size)result.next={offset:offset+size};
  if(snapshot.before===proposal)return {...result,status:"unchanged"};
  if(!writable())return {...result,readOnly:true};
  const ticket=edits.notePreview(snapshot,proposal,()=>valid() && canKeep(s.j.data,proposal));
  return {...result,...ticket,review:"preview(ref) returns changed lines. batch(ref) applies the latest proposal only."};
}

module.exports = { projectAllows, noteSnapshot, scheduleNote };
