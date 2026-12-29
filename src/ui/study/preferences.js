"use strict";

const { changeRecovery } = require("../../application/sessions/recovery.js");
const { tr } = require("../../i18n/index.js");
const { updateForFact } = require("../../application/study/impact.js");
const { facts, putFact, removeFact, prevent, expiry, precedence } = require("../../core/study/memory.js");
const { addProject, uid } = require("../../core/study/state.js");
const { purgeExcluded } = require("../../core/study/privacy.js");
const { plainVaultPath } = require("../../core/vault-operations.js");
const { studyName, studyDescription, changeStudyMode } = require("../../application/study/options.js");
const { button, heading, line, hint, field, select, toggle, stamp, notice, ok, remove } = require("./widgets.js");

function scopeNames() {
  return {global:tr("Profile","全局偏好"),vault:tr("Vault","知识库"),project:tr("Project","项目"),chat:tr("This chat","当前会话"),task:tr("This task","当前任务")};
}
function showMemory(ui,initial) {
  const {body,s,show,save} = ui, {j} = s;
  const names=scopeNames();
  if(initial) {
    const target=initial.id ? initial:null;
    heading(body,target ? tr("Edit memory","修改记忆") : tr("Add memory","添加记忆"));
    const scope=select(body,tr("Scope","作用范围"),precedence.filter(k=>k!=="global" || j.data.sharing).map(k=>[k,names[k]]),initial.scope || "project");
    if (target) scope.disabled=true;
    const key=field(body,tr("Topic","事项"),initial.key);
    const text=field(body,tr("Preference or fact","偏好或事实"),initial.text,"long");
    key.maxLength=96;text.maxLength=1000;
    const date=initial.until && new Date(initial.until);
    const until=field(body,tr("Expires on · optional","有效至 · 可选"),date ? new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10) : "","date");
    const note=hint(body,tr("Only save what you have verified. Task notes expire when you finish the task.","请只保存你已核实的内容。任务结束后，临时要求自动失效。"));
    const controls=body.createDiv({cls:"mais-study-actions"});
    ok(controls,()=>{
      if (!ui.current()) return;
      if (scope.value==="task" && !s.chat.active) {
        const t={id:uid(),goal:"",memory:[],created:Date.now()};
        s.chat.tasks.push(t);s.chat.active=t.id;
      }
      const r=putFact(j,s,{scope:scope.value,key:key.value.trim(),text:text.value.trim(),until:expiry(until.value),
        source:target?"correction":initial.source || "user",confirmed:true},target?.id);
      if(r.error) {
        note.textContent=r.conflict ? tr("This topic already exists. Edit the previous entry.","这项记忆已存在，请修改原记录。") :
          tr("Check the fields, expiry and privacy exclusions.","请检查内容、有效期和隐私排除项。");
        note.addClass("is-warning");return;
      }
      if(target)updateForFact(s,r.record.key);
      if(save(scope.value==="global"))show("memory");
    });
    button(controls,tr("Cancel","取消"),"",()=>show("memory"));
    return;
  }
  const top=heading(body,tr("Memory","记忆"));
  button(top,tr("Add memory","添加记忆"),"plus",()=>show("memory",{}));
  const rows=facts(j,s);
  const origins={user:tr("User","用户"),correction:tr("Corrected","已更正"),proposal:tr("Model suggestion","模型建议"),selection:tr("From selection","来自选区")};
  const reasons={expired:tr("Expired","已过期"),conflict:tr("Overridden","已被覆盖"),duplicate:tr("Duplicate","重复"),unconfirmed:tr("Unconfirmed","待确认"),muted:tr("Paused","已暂停")};
  if(!rows.length)hint(body,tr("No saved preferences for this project. Only entries you confirm can be used across chats.","本项目暂无记忆。只有你确认过的条目才能跨会话使用。"));
  for(const item of rows) {
    const row=line(body,item.key+" · "+item.text,[names[item.scope],origins[item.source],stamp(item.updated),
      item.until&&new Date(item.until).toLocaleDateString(),reasons[item.reason],names[item.overrides] && tr("Overrides {0}","优先于{0}",names[item.overrides])].filter(Boolean).join(" · "));
    if(item.reason)row.addClass("is-muted");
    button(row,tr("Edit memory","修改记忆"),"pencil",()=>show("memory",item),"",true);
    remove(row,()=>{if(ui.current() && removeFact(j,s,item.scope,item.id)) {save(item.scope==="global");show("memory");}});
  }
  button(body,tr("Privacy and scope","隐私和范围"),"settings-2",()=>show("privacy"),"is-wide");
}

function privacy(ui) {
  const {s,body,show,save}=ui,{j}=s;
  heading(body,tr("Privacy and scope","隐私和范围"));
  toggle(body,tr("Recover unsent drafts","恢复未发草稿"),j.data.recovery && !!j.store,on=>{
    if(!ui.current())return;
    if(!on)return show("disableRecovery");
    if(!changeRecovery(ui.view.plugin,true))notice();
    show("privacy");
  });
  hint(body,tr("Drafts and attachments are encrypted on this device. Queued drafts reopen for editing only.","草稿和附件仅在本机加密保存，排队内容恢复后只供编辑。"));
  toggle(body,tr("Use local context","启用本机上下文"),j.data.enabled,on=>{j.data.enabled=on;save();show("privacy");});
  const setting=toggle(body,studyName(),ui.tracking,async on=>{
    if (!ui.current()) return;
    setting.disabled=true;
    await changeStudyMode(ui.view.plugin,on);
    show("privacy");
  });
  hint(body,studyDescription());
  if (ui.tracking) {
    toggle(body,tr("Check notes after writing","写入后自动检查笔记"),j.data.check,on=>{j.data.check=on;save();});
    toggle(body,tr("Allow shared preferences on this device","允许在本机各库共用全局偏好"),j.data.sharing,on=>{
      if (!j.sharing(on)) notice();
      save();show("privacy");
    });
    hint(body,tr("Only global items can cross vaults. Other vaults must opt in separately.","只有全局条目可以跨库使用，其他库也需要单独开启。"));
  }
  for (const kind of ["excluded","never"]) {
    const isPath=kind==="excluded";
    const name=isPath?tr("Exclude file or folder","排除文件或文件夹"):tr("Do not remember this topic","不记忆此事项");
    const value=field(body,name);
    const action=button(body,isPath?tr("Exclude path","排除路径"):tr("Forget matching local entries","清除匹配的本库记忆"),"ban",()=>{
      const word=value.value.trim().replace(isPath?/[/\\]+$/:/^$/,"");
      if(!ui.current())return;
      if(isPath ? !plainVaultPath(word,ui.view.app.vault.configDir) : !prevent(j,s,word)) {
        value.focus();return;
      }
      if(isPath && !j.data.excluded.includes(word)) {j.data.excluded.push(word);purgeExcluded(j.data);}
      if(j.data.recovery && !changeRecovery(ui.view.plugin,true,true))notice();
      save();show("privacy");
    },"is-wide");
    action.dataset.kind=kind;
    for(const word of j.data[kind]) remove(line(body,word),()=>{
      j.data[kind]=j.data[kind].filter(x=>x!==word);save();show("privacy");
    });
  }
}

function projectPicker(ui) {
  const {body,s,view,save}=ui,{ws}=s;
  const open=async id=>{
    if(!ui.current())return;
    ws.active=id;
    if(!save())return;
    view.closePopover();
    await view.createNewConversation();
  };
  heading(body,tr("Projects","项目"));
  hint(body,tr("Open a fresh chat with the selected project’s pins and preferences.","以所选项目的固定资料和偏好开启新会话。"));
  for (const [id,item] of Object.entries(ws.projects)) {
    const name=item.title || tr("Default project","默认项目");
    const row=line(body,name,item.folder||"",s.id===id?"check":"folder");
    button(row,tr("New chat","新对话"),"plus",()=>open(id),"",true);
  }
  const name=field(body,tr("New project name","新项目名称"));
  const folder=field(body,tr("Folder in vault · optional","库内文件夹 · 可选"));
  const note=hint(body,tr("The folder limits suggestions. File permissions still apply.","文件夹限定资料推荐范围，原文件权限继续生效。"));
  button(body,tr("Create and open","创建并打开"),"folder-plus",async()=>{
    if(!ui.current())return;
    const title=name.value.trim(),root=folder.value.trim().replaceAll("\\","/").replace(/\/+$/,"");
    const exists=!root || plainVaultPath(root,view.app.vault.configDir) && !!view.app.vault.getAbstractFileByPath(root)?.children;
    const id=exists && addProject(ws,title,root);
    if (id) await open(id);
    else {note.textContent=tr("Use a unique name and an existing folder.","请填写不重复的名称和已有文件夹。");note.addClass("is-warning");}
  },"is-primary");
}

module.exports = { showMemory, projectPicker, privacy, scopeNames };
