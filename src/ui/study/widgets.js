"use strict";

const { Notice, setIcon } = require("obsidian");
const { tr } = require("../../i18n/index.js");

function button(parent,name,icon,fn,kind="",compact=false) {
  const b=parent.createEl("button",{cls:"mais-study-btn"+(kind?" "+kind:""),attr:{type:"button","aria-label":name,title:name}});
  if (icon) setIcon(b.createSpan({cls:"mais-study-symbol"}),icon);
  if (!compact) b.createSpan({text:name});
  b.addEventListener("click",async ev=>{
    if (b.disabled || !ev.isTrusted) return;
    b.disabled=true;
    try { await fn(b); }
    catch (_) { new Notice(tr("Could not complete this action. Check the source or reopen the panel.","未完成此操作，请核对来源或重新打开面板。")); }
    finally { b.disabled=false; }
  });
  return b;
}
function heading(parent,name) {
  const row=parent.createDiv({cls:"mais-study-head"});
  row.createEl("strong",{text:name});
  return row;
}
function line(parent,title,sub="",icon="") {
  const row=parent.createDiv({cls:"mais-study-item"});
  if (icon) setIcon(row.createSpan({cls:"mais-study-mark"}),icon);
  const words=row.createDiv({cls:"mais-study-words"});
  words.createDiv({cls:"mais-study-title",text:title});
  if (sub) words.createDiv({cls:"mais-study-meta",text:sub});
  return row;
}
function hint(parent,text,warning=false) {
  return parent.createDiv({cls:"mais-study-hint"+(warning?" is-warning":""),text});
}
function field(parent,name,value="",type="text") {
  const wrap=parent.createEl("label",{cls:"mais-study-field"});
  wrap.createSpan({text:name});
  const input=wrap.createEl(type==="long"?"textarea":"input",{attr:{...(type==="long"?{rows:"3"}:{type}),spellcheck:"false",autocomplete:"off","aria-label":name}});
  input.value=value;
  return input;
}
function select(parent,name,items,selected) {
  const el=parent.createEl("select",{cls:"dropdown mais-study-select",attr:{"aria-label":name}});
  for(const [key,title] of items)el.createEl("option",{text:title,attr:{value:key}});
  el.value=selected;
  return el;
}
function toggle(parent,name,enabled,fn) {
  const row=parent.createEl("label",{cls:"mais-study-toggle"});
  const input=row.createEl("input",{attr:{type:"checkbox","aria-label":name}});
  input.checked=!!enabled;
  row.createSpan({text:name});
  input.addEventListener("change",event=>{
    if (!event.isTrusted || !input.isConnected) {input.checked=!!enabled;return;}
    fn(input.checked);
  });
  return input;
}
function stamp(at) {
  return Number.isFinite(at) ? new Date(at).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}) : "";
}
function notice() {
  new Notice(tr("Local changes could not be saved. Keep this window open.","本机保存失败，请暂时保留此窗口。"));
}
function ok(parent,fn) { return button(parent,tr("Save","保存"),"check",fn,"is-primary"); }
function remove(parent,fn) { return button(parent,tr("Remove","移除"),"x",fn,"",true); }

module.exports = { button, heading, line, hint, field, select, toggle, stamp, notice, ok, remove };
