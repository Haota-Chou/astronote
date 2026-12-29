"use strict";

const { normalizePathForCompare } = require("../paths.js");
const { plainVaultPath, invalidNote, privateText } = require("../vault-operations.js");

// These keys only live inside the encrypted record. Typed tuples avoid hash collisions.
const keyFor = (...parts) => JSON.stringify(parts);
let localId = 0;
const uid = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+"-"+(++localId).toString(36)+"-"+Math.random().toString(36).slice(2);
const clean = (s,n=180) => typeof s === "string" && !privateText(s) && !invalidNote(s) ?
  s.replace(/[\u0000-\u001F\u007F\u202a-\u202e\u2066-\u2069\s]+/g," ").trim().slice(0,n).replace(/[\uD800-\uDBFF]$/,"") : "";
const safeText = (s,n=800) => typeof s === "string" && s.length <= n && !!s.trim() && !invalidNote(s) && !privateText(s) &&
  !/[\u202a-\u202e\u2066-\u2069]|https?:\/\/\S*[@?#]\S*/i.test(s);
const normalized = key => String(key ?? "").normalize("NFKC").toLowerCase().replace(/[\s:：]+/g,"");
const fieldKey = key => normalized(clean(key,96));
function canKeep(state,text) {
  return typeof text==="string" && !invalidNote(text) && !privateText(text) &&
    !state.never.some(word=>normalized(text).includes(fieldKey(word)));
}

// A file exclusion applies to references in memory as well as to file lookup.
// Do not substring-match a short folder name against unrelated prose. This is
// deliberately separate from canKeep, used for whole-note validation.
function mentionsExcluded(state,text) {
  if(!state.excluded?.length || !text)return false;
  const normalize=value=>value.normalize("NFKC").toLowerCase().replace(/[\\/]+/g,"/").trim();
  const target=normalize(text);
  const paths=state.excluded.map(normalize);
  const contains=(value,key,folder)=>{
    let i=value.indexOf(key);
    while(i!==-1) {
      const prev=value[i-1] || "", next=value[i+key.length] || "";
      if(!/[a-z0-9_.-]/i.test(prev) && (folder || !/[a-z0-9_-]/i.test(next)))return true;
      i=value.indexOf(key,i+1);
    }
    return false;
  };
  const matches=value=>paths.some(path=>{
    if(!path)return false;
    if(value===path || contains(value,path+"/",true))return true;
    const base=path.endsWith(".md")?path.slice(0,-3):path;
    if(/\.[^./]+$/.test(path) && contains(value,path,false))return true;
    // Obsidian links may drop .md and include an alias or a heading.
    for(const key of [path,base]) {
      const pattern="[["+key;
      let pos=value.indexOf(pattern);
      while(pos!==-1) {
        if(/[\]#|]/.test(value[pos+pattern.length] || ""))return true;
        pos=value.indexOf(pattern,pos+1);
      }
    }
    return false;
  });
  if(matches(target))return true;
  if(!/%[0-9a-f]{2}/i.test(target))return false;
  const decoded=target.replace(/(?:%[0-9a-f]{2})+/ig,encoded=>{
    try{return decodeURIComponent(encoded);}catch(_){return encoded;}
  });
  return matches(normalize(decoded));
}
function canRemember(state,text) {
  return canKeep(state,text) && !mentionsExcluded(state,text);
}

// Automatic note excerpts can point back to a file the user just excluded.
// Remove whole affected lines without reading the linked file or changing the
// original note. Keep line endings and never pull text past the original cap.
function filterExcerpt(state,text,cap) {
  if(!state || !text || !state.never?.length && !state.excluded?.length)return text;
  if(canRemember(state,text))return text;
  let value="",visible=false;
  for(const line of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    if(line.index>=cap)break;
    const raw=line[0];
    if(!raw)break;
    if(canRemember(state,raw)) {
      if(raw.trim())visible=true;
      value+=raw.slice(0,cap-line.index);
    } else value+="[…]" + (raw.match(/[\n\r]+$/)?.[0] || "");
  }
  return visible && canRemember(state,value)?value:"";
}

function emptyState() {
  return {schema:1,enabled:true,recovery:true,sharing:false,check:true,workspaces:{},vault:[],excluded:[],never:[]};
}

function validState(s) {
  const obj = v => !!v && typeof v === "object" && !Array.isArray(v);
  const list = a => Array.isArray(a) && a.every(obj);
  const strings = a => Array.isArray(a) && a.every(x=>typeof x==="string");
  const records = o=>obj(o) && Object.values(o).every(obj);
  const has = (w,id) => typeof id==="string" && Object.hasOwn(w.projects,id);
  return obj(s) && s.schema === 1 && ["enabled","recovery","sharing","check"].every(k=>typeof s[k]==="boolean") &&
    list(s.vault) && strings(s.excluded) && strings(s.never) &&
    obj(s.workspaces) && Object.entries(s.workspaces).every(([id,w])=>id.startsWith('["workspace",') &&
      obj(w) && obj(w.projects) && obj(w.chats) && has(w,w.active) &&
      Object.entries(w.projects).every(([k,p])=>!Object.hasOwn(Object.prototype,k) && obj(p) &&
        typeof p.title==="string" && typeof p.folder==="string" && list(p.memory) && strings(p.pins) &&
        records(p.sources) && Object.values(p.sources).every(r=>typeof r.id==="string" && typeof r.name==="string" &&
          records(r.pages) && Object.values(r.pages).every(page=>Array.isArray(page.ranges) &&
            page.ranges.every(a=>Array.isArray(a) && a.length===2 && a.every(Number.isFinite)))) &&
        records(p.outputs) && list(p.dependencies) && list(p.checklist)) &&
      Object.entries(w.chats).every(([key,c])=>key.startsWith('["conversation",') && obj(c) && has(w,c.project) &&
        typeof c.muted==="boolean" && list(c.memory) && list(c.tasks) && c.tasks.every(t=>list(t.memory) &&
          ["aliases","constraints","pending","decisions","notes","attachments","files","outputs","corrections","discussions"].every(k=>!t[k] || strings(t[k])) &&
          (!t.events || list(t.events)) && (!t.dates || list(t.dates))) &&
        list(c.recent) && list(c.branches)));
}

function workspaceKey(root) {
  // Windows host paths are case insensitive. Preserve case on Linux.
  const id = /^(?:[a-z]:|\\\\)/i.test(root) ? normalizePathForCompare(root) : String(root || "").replace(/\/+$/,"");
  return keyFor("workspace",id);
}

function conversationKey(vendor,conv) {
  return keyFor("conversation",vendor,conv.id);
}

function newProject(title="",folder="") {
  return {title,folder,memory:[],pins:[],sources:{},outputs:{},dependencies:[],checklist:[],created:Date.now()};
}
function scopeOf(state,root,vendor,conv) {
  const wsId = workspaceKey(root), chatId = conversationKey(vendor,conv);
  const ws = state.workspaces[wsId] ||= {projects:{},chats:{},active:"default"};
  const chat = ws.chats[chatId] ||= {project:conv.messages?.length || conv.sessionId ? "default" : ws.active,muted:false,memory:[],recent:[],tasks:[],branches:[]};
  const id = chat.project;
  const project = ws.projects[id] ||= newProject();
  return {wsId,chatId,ws,project,id,chat};
}

// A project change starts a new context. Reusing the old transcript or an
// existing provider session would leak the previous project's history.
function addProject(ws,title,folder="") {
  if (!safeText(title,60) || folder && !plainVaultPath(folder)) return null;
  if (Object.values(ws.projects).some(p => fieldKey(p.title) === fieldKey(title))) return null;
  const id = uid();
  ws.projects[id] = newProject(clean(title,60),folder);
  return id;
}

function underneath(path,folder) {
  const norm = s=>String(s || "").replace(/\\/g,"/").normalize("NFKC").toLowerCase();
  return !folder || norm(path) === norm(folder) || norm(path).startsWith(norm(folder)+"/");
}

// A local scan may recognize protected material behind an ordinary filename.
// Suppress that path from subsequent suggestions, pins, inventories and derived
// context. Keep it off disk. Only a successful local rescan can clear the mark.
const withheld=new WeakMap();
const caseKey=path=>String(path || "").replaceAll("\\","/").normalize("NFKC").toLowerCase();
function protectPath(state,path,protect=true) {
  if(!state || !path)return;
  if(!withheld.has(state))withheld.set(state,new Set());
  const set=withheld.get(state);
  if(protect)set.add(caseKey(path));
  else set.delete(caseKey(path));
}
function protectedPath(state,path) {
  return withheld.get(state)?.has(caseKey(path)) || false;
}
function canRefer(state,project,path,configDir,rescan=false) {
  return (rescan || !protectedPath(state,path)) && plainVaultPath(path,configDir) && underneath(path,project.folder) && !state.excluded.some(x=>underneath(path,x))
    && canKeep(state,path);
}

module.exports = { filterExcerpt, canRemember, protectPath, protectedPath, keyFor, uid, clean, safeText, normalized, canKeep, fieldKey, emptyState, validState, workspaceKey, conversationKey, newProject, scopeOf, addProject, underneath, canRefer };
