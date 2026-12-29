"use strict";

const { uid, clean, safeText, fieldKey, canKeep } = require("./state.js");

const precedence = ["global","vault","project","chat","task"];
const origin = new Set(["user","correction","selection","proposal"]);

function validateFact(input) {
  return typeof input === "object" && input && safeText(input.key,96) && fieldKey(input.key) &&
    safeText(input.text,1000) && precedence.includes(input.scope) && origin.has(input.source) &&
    (!input.until || Number.isSafeInteger(input.until) && input.until > 0);
}

function lists(j,s) {
  return {global:j.data.sharing ? j.shared : null,vault:j.data.vault,project:s.project.memory,
    chat:s.chat.memory,task:s.chat.tasks.find(t=>t.id===s.chat.active)?.memory};
}

function forbidden(data,record) {
  return !canKeep(data,record.key+" "+record.text);
}

function putFact(j,s,input,replaceId) {
  const all = lists(j,s), list = all[input?.scope];
  if (!validateFact(input) || !list || forbidden(j.data,input) || input.until && input.until<=Date.now()) return {error:"invalid"};
  if (input.source === "proposal" && input.confirmed!==true) return {error:"needs_confirmation"};
  const same = row => fieldKey(row.key) === fieldKey(input.key);
  const old = replaceId && list.find(r=>r.id===replaceId);
  if (replaceId && !old) return {error:"missing"};
  const conflict = list.find(r=>r!==old && same(r) && (!r.until || r.until>Date.now()));
  if (conflict) return {error:"conflict",conflict};
  const record = {id:old?.id || uid(),key:clean(input.key,96),text:input.text.trim(),scope:input.scope,
    source:input.source,updated:Math.max(Date.now(),(old?.updated || 0)+1),confirmed:input.source!=="proposal" || input.confirmed===true,
    ...(input.until ? {until:input.until} : {}),...(old ? {correctedAt:Date.now()} : {})};
  if (old) list.splice(list.indexOf(old),1,record);
  else list.push(record);
  return {record};
}

function removeFact(j,s,scope,id) {
  const list = lists(j,s)[scope];
  const i = list?.findIndex(r=>r.id===id) ?? -1;
  if (i<0) return false;
  list.splice(i,1);
  return true;
}

function facts(j,s,now=Date.now()) {
  const available = lists(j,s), rows = [], chosen = new Map();
  for (const k of precedence) {
    for (const record of (available[k] || []).slice().sort((a,b)=>a.updated-b.updated)) {
      if (record.scope !== k || !validateFact(record) || forbidden(j.data,record)) continue;
      const id = fieldKey(record.key);
      const reason = record.until && record.until<=now ? "expired" : !record.confirmed ? "unconfirmed" :
        !j.data.enabled || s.chat.muted || j.disabled?.has(record.id) ? "muted" : "";
      const row = {...record,reason};
      rows.push(row);
      if (reason) continue;
      const old = chosen.get(id);
      if (old) {
        old.reason = old.text===record.text ? "duplicate" : "conflict";
        if (old.reason==="conflict") row.overrides=old.scope;
      }
      chosen.set(id,row);
    }
  }
  return rows.reverse();
}

function prevent(j,s,word) {
  if (!safeText(word,96) || !fieldKey(word)) return false;
  if (!j.data.never.includes(word)) j.data.never.push(word);
  // Scope-wide opt-out removes local preferences; shared preferences remain
  // independently controlled in other vaults and are suppressed in this one.
  const scrub = rows => rows?.filter(r=>!forbidden(j.data,r)) || [];
  j.data.vault = scrub(j.data.vault);
  for (const w of Object.values(j.data.workspaces)) {
    for (const p of Object.values(w.projects)) p.memory = scrub(p.memory);
    for (const c of Object.values(w.chats)) {
      c.memory = scrub(c.memory);
      for (const task of c.tasks) task.memory = scrub(task.memory);
    }
  }
  return true;
}

function expiry(iso) {
  if (!iso) return 0;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return -1;
  const d = new Date(iso+"T23:59:59.999");
  return Number.isFinite(d.getTime()) && d.getMonth()+1===Number(iso.slice(5,7)) &&
    d.getDate()===Number(iso.slice(8,10)) ? d.getTime() : -1;
}

module.exports = { putFact, removeFact, facts, prevent, forbidden, expiry, precedence };
