"use strict";

const { tr } = require("../../i18n/index.js");
const { usesCli } = require("../../core/permissions.js");
const { activeTask, startTask, closeTask, safeStatement, taskSummary } = require("../../core/study/tasks.js");
const { clean } = require("../../core/study/state.js");
const { localConversation, fork, mergeNote } = require("../../application/study/branches.js");
const { button, heading, line, hint, field, ok, stamp } = require("./widgets.js");
const { reveal } = require("./locate.js");

function taskNames() {
  return {
    goal:tr("Goal","目标"),deadline:tr("Deadline","截止时间"),constraints:tr("Requirements","要求"),
    decisions:tr("Confirmed decisions","已确认的决定"),corrections:tr("Corrections, newest first","纠正记录，最新在前"),
    pending:tr("To do","待办"),notes:tr("Notes","备注"),aliases:tr("Aliases","临时名称"),
    discussions:tr("Side discussions","临时讨论"),files:tr("Sources","资料"),outputs:tr("Outputs","产出"),
    draft:tr("Draft","草稿"),running:tr("Running","运行中"),paused:tr("Paused","已暂停"),
    answered:tr("Replied","已答复"),awaiting:tr("Waiting for a decision","等待决定"),
    stopped:tr("Stopped","已停止"),failed:tr("Failed","失败"),interrupted:tr("Interrupted","已中断"),
    written:tr("Written","已写入"),removed:tr("Removed","已移除"),read:tr("Read","已读取"),
    rendered:tr("Rendered","已渲染"),returned:tr("Returned","已返回"),preview:tr("Preview","预览"),
    unchanged:tr("Unchanged","未改变"),rolled_back:tr("Rolled back","已回滚"),closed:tr("Finished","已结束")
  };
}
function inactive(ui) {
  if(!ui.s.j.data.enabled || ui.s.chat.muted) {hint(ui.body,tr("Paused","已暂停"));return true;}
  return false;
}
function showDeadlines(body,t,label) {
  const dates=t.dates;
  if(t.ambiguousDate)hint(body,tr("Date unclear. Review the course and date before rescheduling.","日期不明确，请核对课程和日期后再调整。"),true);
  if(!t.deadline)return;
  if(!dates?.length || dates.map(d=>d.value).join(" · ")!==t.deadline) {
    line(body,t.deadline,label,"calendar");return;
  }
  const list=body.createDiv({cls:"mais-study-dates",attr:{role:"list","aria-label":label}});
  for(const d of dates) {
    const item=list.createDiv({cls:"mais-study-due",attr:{role:"listitem"}});
    const name=[d.subject,d.kind].filter(Boolean).join(" ");
    const value=name && d.value.startsWith(name+" ") ? d.value.slice(name.length+1) : d.value;
    item.createSpan({text:name || label});
    const when=item.createSpan({cls:"mais-study-when"});
    const parts=/^((?:\d{4}[-./年]\s*)?\d{1,2}\s*(?:月|[-./])\s*\d{1,2}(?:\s*[日号])?)(.*)$/.exec(value);
    if(parts) {
      when.createSpan({text:parts[1]});
      const detail=parts[2].replace(/^[，,\s]+/,"");
      if(detail)when.createSpan({text:detail});
    } else when.setText(value);
  }
}

function editTask(ui,newTask=false) {
  const {s,body,show,save}=ui;
  const t=!newTask && activeTask(s), dict=taskNames();
  heading(body,t?tr("Edit summary","编辑摘要"):tr("New task","新任务"));
  const goal=field(body,dict.goal,t?.goal || "","long");goal.maxLength=480;
  const deadline=field(body,dict.deadline,t?.deadline || "",t?.deadline?.length>35?"long":"text");deadline.maxLength=480;
  const keys=["constraints","decisions","corrections","pending","aliases","notes"];
  const lists=keys.map(k=>field(body,dict[k],(t?.[k] || []).join("\n"),"long"));
  const warning=hint(body,tr("One item per line. Editing this summary leaves your messages intact.","每行一项。编辑摘要不会修改聊天原文。"));
  ok(body,()=>{
    if(!ui.current() || t && activeTask(s)!==t)return;
    const goalValue=safeStatement(s,goal.value),due=deadline.value===t?.deadline?t.deadline:safeStatement(s,deadline.value,480);
    const rows=lists.map(f=>f.value.split("\n").map(v=>v.trim()).filter(Boolean));
    if(!goalValue || deadline.value && !due || rows.some(a=>a.some(v=>!safeStatement(s,v,950) || v.length>950))) {
      warning.textContent=tr("Check the fields, expiry and privacy exclusions.","请检查内容、有效期和隐私排除项。");
      warning.addClass("is-warning");return;
    }
    const active=t||startTask(s,goalValue);
    if(active.deadline!==due){delete active.dates;delete active.ambiguousDate;}
    delete active.longRequest;
    active.goal=goalValue;active.deadline=due;active.edited=Date.now();
    for(const [i,key] of keys.entries())active[key]=rows[i];
    if(save())show("tasks");
  });
}
function branchForm(ui,entry) {
  const {body,view,s}=ui;
  if(inactive(ui))return;
  const t=activeTask(s), msg=s.conv.messages[entry.index];
  const title=entry.merge?tr("Merge into main task","合回主任务"):entry.inherit?tr("Continue in new chat","在新会话继续"):tr("Branch from here","从此处分支");
  heading(body,title);
  const name=!entry.merge && field(body,tr("Chat title","会话标题"),clean(entry.inherit?t?.goal:entry.excerpt,45));
  if(name)name.maxLength=65;
  const excerpt=!entry.inherit && field(body,entry.merge?tr("Conclusion","结论"):tr("Excerpt","片段"),
    clean(entry.excerpt || msg?.content,entry.merge?950:1300),"long");
  if(excerpt) {excerpt.maxLength=entry.merge?950:1300;excerpt.rows=6;}
  const note=hint(body,entry.merge ?
    tr("Only this text will be added to the parent task’s notes.","只把这段文字加入主任务备注。"):
    entry.inherit?tr("Carry over the task summary and project. Start with a fresh provider session.","继承任务摘要和项目，开启新的模型会话。"):
    tr("Only this excerpt and project context will carry over. No actions will run.","仅继承这段文字和项目上下文，不执行任何操作。"));
  button(body,title,entry.merge?"git-merge":"git-branch",async()=>{
    if(!ui.current())return;
    const done=entry.merge?mergeNote(view,s,excerpt.value):await fork(view,s,{...entry,title:name.value,excerpt:excerpt?.value});
    if(!done) {
      note.textContent=tr("Check privacy settings and make sure the original task is available.","请检查隐私设置，确认原任务仍然可用。");
      note.addClass("is-warning");return;
    }
    view.closePopover();
    if(entry.merge)await view.selectConversation("local:"+s.chat.parent.id);
  },"is-primary");
}
function showTask(ui) {
  const {s,body,view,save,show}=ui;
  const dict=taskNames(),t=activeTask(s);
  if(inactive(ui))return;
  const top=heading(body,tr("Task summary","任务摘要"));
  if(t)button(top,tr("Edit summary","编辑摘要"),"pencil",()=>show("editTask"),"",true);
  button(top,tr("New task","新任务"),"plus",()=>show("editTask",true),"",true);
  if(t) {
    line(body,t.goal || dict.goal,[dict[t.status],stamp(t.updated || t.created)].filter(Boolean).join(" · "),"target");
    showDeadlines(body,t,dict.deadline);
    if(t.longRequest)hint(body,tr("Only key points from long messages are shown. Edit the summary to add anything missing.","长消息只摘录要点。漏掉的要求可在编辑摘要中补充。"));
    if(t.awaiting)hint(body,t.awaiting,true);
    for(const key of ["pending","decisions","corrections","constraints","aliases","notes","discussions"]) {
      if(!t[key]?.length)continue;
      const block=body.createEl("details",{cls:"mais-study-details"});
      const visibleDates=key==="corrections" && t[key].every(value=>t.dates?.some(d=>d.value===value));
      block.open=!visibleDates && ["pending","decisions","corrections"].includes(key);
      block.createEl("summary",{text:dict[key]+" · "+t[key].length});
      for(const value of t[key])line(block,value);
    }
    const summary=taskSummary(s,"",{force:true,vault:true,configDir:view.app.vault.configDir});
    for(const key of ["outputs","files"])for(const path of summary?.[key] || []) {
      const item=line(body,path,dict[key],"file-text");
      button(item,tr("Open source","打开来源"),"arrow-up-right",()=>reveal(ui,{path}),"",true);
    }
    if(t.events?.length) {
      const block=body.createEl("details",{cls:"mais-study-details"});
      block.createEl("summary",{text:tr("Recent actions","最近操作")});
      for(const event of t.events.slice(-16).reverse())line(block,event.action+(event.count?" × "+event.count:""),
        [dict[event.status],event.path,event.code,stamp(event.at)].filter(Boolean).join(" · "));
    }
    if(t.branchText)line(body,t.branchText,tr("Excerpt","片段"));
    const controls=body.createDiv({cls:"mais-study-actions"});
    button(controls,tr("Resume task","接续任务"),"play",()=>{
      t.resuming=true;save();view.closePopover();
      if(!view.inputEl.value.trim())view.inputEl.value=tr("Continue the previous task","继续之前的任务");
      view.inputEl.dispatchEvent(new Event("input",{bubbles:true}));view.inputEl.focus();
    });
    if(!view.isConvBusy(s.conv.id))button(controls,tr("Finish task","结束任务"),"check",()=>{
      closeTask(s,t);delete s.chat.fold;save();show("tasks");
    });
    button(body,tr("Continue in new chat","在新会话继续"),"git-branch",()=>show("branch",{inherit:true}),"is-wide");
    if(s.conv.messages.length && !usesCli(s.vendor,view.plugin.settings.vendors[s.vendor])) {
      button(body,s.chat.fold?tr("Restore history","恢复历史上下文"):tr("Compact earlier messages","压缩早期讨论"),"archive",()=>{
        if(s.chat.fold)delete s.chat.fold;
        else {s.chat.fold=s.conv.messages.length;s.chat.manualFoldAt=Date.now();t.edited=Date.now();}
        save();show("tasks");
      },"is-wide");
      if(s.chat.fold)hint(body,tr("Earlier messages stay visible. Only the summary and later messages are sent.","早期聊天原文仍可查看，只发送摘要和之后的消息。"));
    }
  } else hint(body,tr("Add a goal or describe the task in chat.","添加目标，或在聊天中说明要做的任务。"));
  for(const item of s.chat.tasks.slice().reverse().filter(row=>row!==t && !row.closed)) {
    const row=line(body,item.goal || dict.goal,dict[item.status]);
    button(row,tr("Resume task","接续任务"),"play",()=>{s.chat.active=item.id;item.resuming=true;save();show("tasks");},"",true);
  }
  const links=[...(s.chat.parent?[s.chat.parent]:[]),...s.chat.branches];
  for(const link of links) {
    const target=localConversation(s,view,link.id);
    if(!target)continue;
    const row=line(body,target.conv.title,link===s.chat.parent?tr("Parent chat","原会话"):tr("Branch","分支"),"git-branch");
    button(row,tr("Open chat","打开会话"),"arrow-up-right",async()=>{
      view.closePopover();await view.selectConversation("local:"+link.id);
    },"",true);
  }
}
module.exports = { showTask, editTask, branchForm, taskNames };
