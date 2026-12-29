"use strict";

const { studyEnabled } = require("../../application/study/mode.js");
const { changeRecovery } = require("../../application/sessions/recovery.js");
const { tr } = require("../../i18n/index.js");
const { referenceFile } = require("../../infrastructure/note-reference.js");
const { foregroundWebView } = require("../../infrastructure/web-viewer.js");
const { sectionAttached } = require("../../core/sections.js");
const { facts } = require("../../core/study/memory.js");
const { workspaceKey } = require("../../core/study/state.js");
const { pinInput, makePacket, intentFor, localClock } = require("../../core/study/context.js");
const { currentScope } = require("../../application/study/journal.js");
const { supplement } = require("../../application/study/continuity.js");
const { focusOf, allowedFile } = require("../../application/study/focus.js");
const { separateTurn, omissions, mayAutoAttach } = require("../../application/turn-options.js");
const { browserTicket } = require("../../application/web-link.js");
const { button, heading, line, hint, toggle, stamp, notice, remove } = require("./widgets.js");
const { showDiagnostics, showFeedback, showUpdate } = require("./diagnostics.js");
const { showTask, editTask, branchForm } = require("./tasks.js");
const { replyActions, clipForm, replySources } = require("./clips.js");
const { related } = require("./related.js");
const { reviewList, showReport } = require("./reviews.js");
const { showCatalog, detail, addClaim, folders } = require("./catalog.js");
const { inspectDocument } = require("./locate.js");
const { projectPicker, showMemory, privacy, scopeNames } = require("./preferences.js");

function preview(view,s) {
  const permission=view.plugin.settings.permissionMode, files=view.pendingAttachments;
  const prompt=view.inputEl?.value || "";
  const tracking=studyEnabled(view.plugin), hidden=omissions(s.conv);
  const vault=workspaceKey(s.root)===workspaceKey(view.getVaultBasePath());
  const ticket=browserTicket(view,prompt,files),online=!!ticket && !ticket.scope?.().localOnly;
  const focus=tracking && focusOf(view,s,{vault,mode:permission,online,selection:intentFor(prompt).wantsSelection});
  const snapshot={focus,skip:separateTurn(s.conv,prompt),ignored:[...hidden],ignoreWeb:hidden.has("web")};
  const plan=tracking && makePacket(s,snapshot,prompt,{vault,online,configDir:view.app.vault.configDir,
    summary:supplement(view,s,prompt,snapshot,vault),privateOnly:permission==="chat-only",exists:path=>allowedFile(view,s,path),attachments:files.length});
  const file = !snapshot.skip && permission!=="chat-only" && view.plugin.settings.includeActiveNote
    ? view.app.workspace.getActiveFile() : null;
  const auto = referenceFile(view.app.vault,file) && !sectionAttached(files,file.path) &&
    mayAutoAttach(view,file.path,s.conv) ? file.path : "";
  return {plan,focus,hidden,vault,auto,tracking,online};
}

function overview(ui) {
  const {view,body,show,s,save}=ui, {j,chat,project}=s;
  const {plan,focus,hidden,vault,auto,tracking,online}=preview(view,s);
  const names=scopeNames();
  const now=tracking && localClock();
  const top=heading(body,tr("Next message","下一条消息"));
  button(top,tr("Refresh","刷新"),"refresh-cw",()=>show("context"),"",true);
  const exclude=key=>{hidden.add(key);view.renderContextRow();show("context");};
  const data=plan?.packet;
  if (data?.local) hint(body,now.today+" · "+now.time+" · "+now.zone);
  if (auto && focus?.path!==auto)remove(line(body,auto,tr("Attached note","附带笔记"),"file-text"),()=>exclude(auto));
  if (focus) {
    const current=data?.current;
    const path=focus.path || focus.url;
    const pinned=project.pins.includes(focus.path);
    const meta=[auto?tr("Attached note","附带笔记"):current?tr("Current","当前"):tr("Available","可选"),focus.page?"p. "+focus.page:"",
      current?.selection?tr("Selection","选区"):"",focus.cursor?"L"+focus.cursor.line+" · "+focus.cursor.column:""].filter(Boolean).join(" · ");
    const row=line(body,path,meta,focus.web?"globe":"file-text");
    if(pinned)button(row,tr("Unpin","取消固定"),"pin-off",()=>{project.pins=project.pins.filter(x=>x!==path);save();show("context");},"",true);
    if (!focus.web && !pinned) button(row,tr("Pin to project","固定到项目"),"pin",()=>{
      if(!ui.current() || !allowedFile(view,s,path))return;
      pinInput(s,path,view.app.vault.configDir);save();show("context");
    },"",true);
    if (current || auto || data?.pinned?.includes(path) || data?.recent?.some(r=>r.path===path)) remove(row,()=>exclude(focus.web?"web":path));
  }
  for(const file of view.pendingAttachments) {
    const row=line(body,file.name || file.sourcePath || file.web?.host || tr("Selection","选区"),tr("Attachment","附件"),"paperclip");
    remove(row,()=>{
      const i=view.pendingAttachments.indexOf(file);
      if(i>=0){view.pendingAttachments.splice(i,1);view.renderContextRow();}
      show("context");
    });
  }
  if(online && !focus?.web) remove(line(body,tr("Automatic web browsing","自动浏览网页"),"","globe"),()=>exclude("web"));
  if(tracking && vault && project.pins.some(x=>x!==focus?.path)) {
    heading(body,tr("Pinned sources","固定资料"));
    for(const path of project.pins.filter(x=>x!==focus?.path)) {
      const row=line(body,path,data?.pinned?.includes(path)?"":tr("Not included","未附带"),"pin");
      button(row,tr("Unpin","取消固定"),"pin-off",()=>{
        project.pins=project.pins.filter(x=>x!==path);save();show("context");
      },"",true);
      if(data?.pinned?.includes(path))remove(row,()=>exclude(path));
    }
  }
  for (const r of data?.recent || [])if(r.path!==focus?.path && !project.pins.includes(r.path))
    remove(line(body,r.path,tr("Recent","最近"),"history"),()=>exclude(r.path));
  if(data?.task)remove(line(body,data.task.originalGoal || tr("This task","当前任务"),tr("Task summary","任务摘要"),"list-checks"),()=>exclude("task"));
  if (tracking) {
    const mem=heading(body,tr("Memory","记忆"));
    button(mem,tr("Add memory","添加记忆"),"plus",()=>show("memory",{}),"",true);
    button(mem,tr("Edit memory","修改记忆"),"settings-2",()=>show("memory"),"",true);
    for(const [i,entry] of (data?.facts || []).entries())
      remove(line(body,entry.key+" · "+entry.value,names[entry.scope]),()=>exclude(plan.ids[i]));
    if(!data?.facts?.length)hint(body,tr("No memory included","本轮未带入记忆"));
  }
  if(hidden.size)button(body,tr("Restore omitted items","恢复本轮移除的条目"),"undo",()=>{hidden.clear();view.renderContextRow();show("context");});
  if(j.data.enabled)toggle(body,tr("Use context in this chat","本会话使用上下文"),!chat.muted,on=>{
    chat.muted=!on;save();show("context");
  });
  if(separateTurn(s.conv,view.inputEl?.value)) {
    hint(body,tr("Separate turn. Selected attachments are included. History stays visible and resumes next turn. CLI settings still apply.",
      "本轮独立发送，保留所选附件。聊天记录仍可查看，下轮回到原会话。CLI 仍遵循自身配置。"));
  } else button(body,tr("Skip context once","本轮不带上下文"),"eye-off",()=>exclude("*"));
  if(tracking && chat.last && j.data.enabled && !chat.muted && !s.conv.messages.at(-1)?._contextFree) {
    const n=chat.last.ids?.length || 0;
    const last=body.createEl("details",{cls:"mais-study-details"});
    last.createEl("summary",{text:tr("Last message","上次发送")+" · "+stamp(chat.last.at)});
    const actual=chat.last;
    for(const name of new Set([actual.current?.path,actual.current?.url,actual.attached,...(actual.pinned || []),
      ...(actual.recent || []).map(r=>r.path),...(actual.attachments || [])].filter(Boolean)))
      line(last,name,name===actual.attached?tr("Attached note","附带笔记"):name===actual.current?.path && actual.current.selection?tr("Selection","选区"):"");
    if(n)hint(last,tr("{0} memories","{0} 条记忆",n));
    const known=facts(j,s);
    for(const ref of actual.used || []) {
      const item=known.find(row=>row.id===ref.id && row.updated===ref.updated);
      if(item)line(last,item.key+" · "+item.text,names[item.scope]);
      else hint(last,tr("Changed or removed","已更改或移除"));
    }
  }
  button(body,tr("Privacy and scope","隐私和范围"),"shield-check",()=>show("privacy"),"is-wide");
}

function openPanel(view,start="context",arg) {
  const s=currentScope(view);
  if(!s || !view.teleCtxGroupEl?.isConnected)return;
  const anchor=view.teleCtxGroupEl;
  let lifetime;
  const close=()=>{lifetime?.abort();anchor.setAttribute("aria-expanded","false");};
  view.openPopover(anchor,{onClose:close,verticalAnchorEl:view.teleBarEl,placement:"top",align:"left",
    minWidth:320,maxWidth:368,maxHeight:560,boundsEl:view.rootEl,popoverClass:"mais-study-panel"},(parent,reposition,pop)=>{
    const header=parent.createDiv({cls:"mais-study-nav"});
    anchor.setAttribute("aria-expanded","true");
    const tabs=parent.createDiv({cls:"mais-study-tabs"});
    const body=parent.createDiv({cls:"mais-study-body"});
    const current=()=>pop.isConnected && !view._closed && view.getCurrentConversation()===s.conv &&
      view.plugin.settings.activeVendor===s.vendor && s.root===view.getActiveWorkspacePath();
    const save=global=>{
      if(!current() || !s.j.save(true,global)) {notice();return false;}
      view.renderContextRow();return true;
    };
    const show=(section,entry)=>{
      if (!current()) return;
      lifetime?.abort();
      lifetime=new AbortController();
      parent.dataset.section=section;
      header.empty();body.empty();body.scrollTop=0;
      tabs.empty();
      const tracking=studyEnabled(view.plugin);
    const pages=[["context",tr("Context","上下文"),"layers"],["sources",tr("Sources","资料"),"library"],["tasks",tr("Tasks","任务"),"list-checks"],["runtime",tr("Runtime","运行"),"activity"]].filter(([id])=>tracking || id==="context" || id==="runtime");
      const home=pages.some(([key])=>key===section);
      tabs.hidden=!home;
      if(home)for(const [key,label,icon] of pages) {
        const tab=button(tabs,label,icon,()=>show(key),section===key?"is-selected":"");
        tab.setAttribute("aria-pressed",String(section===key));
      }
      const back=()=>{
        if(section==="addClaim" || section==="document" && entry?.row?.id)return show("source",entry.row || entry);
        if(section==="clip" || section==="replySources")return show("message",entry.entry);
        if(section==="report")return show("reviews");
        if(section==="reviews" || section==="related")return show("sources");
        if(section==="disableRecovery")return show("privacy");
        if(section==="feedback" || section==="update")return show("runtime");
        if(["editTask","branch","message"].includes(section))return show("tasks");
        show(["source","folders","document"].includes(section)?"sources":"context");
      };
      if(!home)button(header,tr("Back","返回"),"arrow-left",back,"",true);
      if(tracking)button(header,s.project.title || tr("Default project","默认项目"),"folder",()=>show("projects"),"mais-study-project");
      else header.createSpan({cls:"mais-study-title",text:"Astronote"});
      button(header,tr("Close","关闭"),"x",()=>view.closePopover(),"",true);
      if(s.j.error)hint(body,tr("Encrypted storage unavailable. Changes may not persist.","加密存储不可用，更改可能无法保留。"),true);
      const ui={view,s,body,current,save,show,reposition,tracking,signal:lifetime.signal};
      if (section==="projects")projectPicker(ui);
      else if (section==="memory")showMemory(ui,entry);
      else if (section==="privacy")privacy(ui);
      else if(section==="disableRecovery") {
        heading(body,tr("Recover unsent drafts","恢复未发草稿"));
        hint(body,tr("Remove encrypted draft copies for this vault? Keep this sidebar open to retain unsent work.","清除此库的本机加密草稿副本？仍在编辑的内容会保留到关闭侧栏。"),true);
        button(body,tr("Turn off and clear copies","关闭并清除副本"),"trash-2",()=>{
          if(!current())return;
          if(!changeRecovery(view.plugin,false))notice();
          show("privacy");
        });
      }
      else if(section==="related")related(ui,entry);
      else if(section==="reviews")reviewList(ui,entry);
      else if(section==="report")showReport(ui,entry);
      else if(section==="sources")showCatalog(ui,entry);
      else if(section==="folders")folders(ui);
      else if(section==="source")detail(ui,entry);
      else if(section==="addClaim")addClaim(ui,entry);
      else if(section==="document")inspectDocument(ui,entry);
      else if(section==="runtime")showDiagnostics(ui,entry);
      else if(section==="feedback")showFeedback(ui);
      else if(section==="update")showUpdate(ui,entry);
      else if(section==="tasks")showTask(ui);
      else if(section==="editTask")editTask(ui,entry);
      else if(section==="branch")branchForm(ui,entry);
      else if(section==="clip")clipForm(ui,entry);
      else if(section==="replySources")replySources(ui,entry);
      else if(section==="message") {
        replyActions(ui,entry);
        if (tracking) {
          button(body,tr("Branch from here","从此处分支"),"git-branch",()=>show("branch",entry),"is-wide");
          if(s.chat.parent)button(body,tr("Merge into main task","合回主任务"),"git-merge",()=>show("branch",{...entry,merge:true}),"is-wide");
          button(body,tr("Add memory","添加记忆"),"bookmark",()=>show("memory",{source:"proposal",text:entry.excerpt.slice(0,1000)}),"is-wide");
        }
      }
      else overview(ui);
      reposition();
    };
    show(start,arg);
  });
}

function attachPanel(view) {
  const anchor=view.teleCtxGroupEl;
  anchor.setAttribute("role","button");
  anchor.tabIndex=0;
  anchor.setAttribute("aria-label",tr("Context and sources","上下文与来源"));
  anchor.setAttribute("aria-expanded","false");
  anchor.addEventListener("click",()=>openPanel(view));
  anchor.addEventListener("keydown",event=>{
    if(event.key==="Enter" || event.key===" ") {event.preventDefault();openPanel(view);}
  });
}

module.exports = { openPanel, attachPanel, preview };
