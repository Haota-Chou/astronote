"use strict";

const { apiVersion } = require("obsidian");
const { tr, getCurrentLanguage } = require("../../i18n/index.js");
const { discoverMediaTools } = require("../../infrastructure/media-tools.js");
const { sessionInfo } = require("../shared/session-info.js");
const { features, installedCli } = require("../../infrastructure/cli/diagnostics.js");
const { resolveCodexBinary } = require("../../infrastructure/cli/launch.js");
const { saveFeedback } = require("../../infrastructure/storage/local-records.js");
const { latest } = require("../../application/study/diagnostics.js");
const { updateStatus } = require("../../application/study/update.js");
const { selfCheck } = require("../../application/study/preflight.js");
const { activeTask } = require("../../core/study/tasks.js");
const { feedbackMarkdown } = require("../../core/study/feedback.js");
const { button, heading, line, hint, field, stamp } = require("./widgets.js");

function details(parent,text,open=false) {
  const section=parent.createEl("details",{cls:"mais-study-details"});
  section.createEl("summary",{text});
  section.open=open;
  return section;
}
function status(key) {
  const labels={
    ok:tr("Verified","已验证"),missing:tr("No active note","没有活动笔记"),no_viewer:tr("No visible web page","没有可见网页"),
    disabled:tr("Permission off or out of scope","未授权或超出范围"),denied:tr("Declined","已拒绝"),
    changed_tab:tr("Active view changed","活动视图已切换"),stale_element:tr("View changed","画面已变化"),
    restricted:tr("Blocked by the site or host","网站或宿主限制"),busy:tr("Task in progress","任务进行中"),
    protected:tr("Protected content","受保护内容"),unavailable:tr("Runtime unavailable","运行时不可用"),
    withheld:tr("Failed","失败"),login_required:tr("Sign-in required","需登录"),captcha:tr("Verification required","需要验证"),
    stopped:tr("Stopped","已停止"),loading:tr("Loading","加载中"),network_timeout:tr("Timed out","已超时"),
    no_progress:tr("No progress","没有新进展"),segment_complete:tr("Checkpoint reached","已到断点")
  };
  return labels[key] || key || tr("Unknown","未知");
}
const count=n=>Number.isFinite(n)?n.toLocaleString():tr("Unknown","未知");
function meter(ui,row) {
  const {s,body}=ui;
  const section=details(body,tr("Context and usage","上下文和用量"));
  section.addClass("mais-study-pairs");
  const used=row.lastInput ?? row.estimatedInput;
  const max=row.actualWindow || row.windowSize;
  if(Number.isFinite(used) && max) {
    const pct=100*used/max;
    const bar=section.createEl("progress",{cls:"mais-study-capacity",attr:{value:String(used),max:String(max)}});
    bar.setAttribute("aria-label",tr("Context","上下文"));
    line(section,(row.actualWindow && !row.estimated?"":"≈ ")+pct.toFixed(1)+"% · "+count(used)+" / "+count(max),
      tr("Remaining","剩余")+" ≈ "+count(Math.max(0,max-used)));
  } else if(max)line(section,tr("Context window","上下文窗口"),(row.actualWindow?"":"≈ ")+count(max));
  if(!row.cli)line(section,tr("Last request","最后一次请求"),"↑ "+count(row.lastInput)+"  ↓ "+count(row.lastOutput));
  const complete=row.metered && row.responded===row.metered && (row.cli || row.requests===row.metered);
  line(section,tr("Turn total","本轮合计"),row.metered ? (complete?"":"≥ ")+"↑ "+count(row.totalIn)+"  ↓ "+count(row.totalOut):
    row.estimated?"≈ ↑ "+count(row.estimatedInput)+"  ↓ "+count(row.estimatedOutput):tr("Unknown","未知"));
  hint(section,tr("Text estimates overlap. Images and hidden CLI context are excluded.","文字估算有重叠，不含图片和 CLI 隐藏上下文。"));
  const cost=row.cost;
  for(const [k,v] of [["system",tr("System instructions","系统指令")],["guide",tr("Tool guide","工具说明")],["schemas",tr("Tool definitions","工具定义")],
    ["history",tr("Chat history","会话历史")],["context",tr("Context","上下文")],["active",tr("Attached note","附带笔记")],
    ["attachments",tr("Attachments","附件")],["returns",tr("Tool results","工具返回")]]) {
    if(cost[k]!==undefined && cost[k]!==0)line(section,v,"≈ "+count(cost[k]));
  }
  if(cost.images)line(section,tr("Images","图片"),"× "+cost.images);
  for(const f of cost.files || [])line(section,f.name || "#"+f.index,f.size!=null?"≈ "+count(f.size):tr("Unknown","未知"),"paperclip");
  if(row.cli)line(section,"CLI · "+tr("Last compression","上次压缩"),tr("Unknown","未知"));
  else {
    if(Number.isInteger(row.historyCount))line(section,tr("Prior messages included","带入的历史消息"),count(row.historyCount));
    if(s.chat.manualFoldAt)line(section,tr("Last manual compaction","上次手动压缩"),stamp(s.chat.manualFoldAt));
    const previous=s.chat.lastReduction;
    const reduced=row.compactedAt || (previous?.project===s.id && previous.at);
    if(reduced)line(section,tr("Tool results compacted","工具结果压缩"),stamp(reduced));
  }
  button(section,tr("Manage context","管理上下文"),"layers",()=>ui.show("context"));
  button(section,tr("Tasks","任务"),"list-checks",()=>ui.show("tasks"));
}
function showDiagnostics(ui,tests) {
  const {view,s,body,show}=ui;
  const cfg=view.plugin.settings.vendors[s.vendor] || {};
  const now=view.plugin.settings;
  const row=ui.tracking && latest(s),task=ui.tracking && activeTask(s);
  const codex=s.vendor==="codex",cli=codex || cfg.mode==="cli";
  const unknown=tr("Unknown","未知"),unverified=tr("Untested","未验证");
  const flag=b=>b?tr("On","开启"):tr("Off","关闭");
  const info=codex?installedCli(cfg.cliPath):null;
  const label=s.vendor+" · "+(cli?"CLI":"API")+(info?.version?" "+info.version:"");
  const top=heading(body,label);
  button(top,tr("Refresh","刷新"),"refresh-cw",()=>show("runtime"),"",true);
  const profile=view.getActiveModelProfile(s.vendor);
  line(body,profile?.modelId || cfg.model || unknown,tr("Configured","当前配置")+" · "+(profile?.effectiveEffort || unknown),"settings-2");
  const actions=body.createDiv({cls:"mais-study-actions"});
  const test=button(actions,tr("Check locally","本机自检"),"activity",async()=>{
    const result=await selfCheck(ui);
    if(ui.current() && !ui.signal.aborted)show("runtime",result);
  });
  test.disabled=view.isConvBusy(s.conv.id);
  button(actions,tr("Feedback","反馈"),"message-square",()=>show("feedback"));
  button(actions,tr("Update check","更新检查"),"package-check",async()=>{
    const result=await updateStatus(view.plugin);
    if(ui.current() && !ui.signal.aborted)show("update",result);
  });
  hint(body,tr("Checks the active view locally. Nothing is sent to the model.","只在本机检查活动视图，不发送给模型。"));
  const tools=details(body,tr("Audio and video","音频与视频"));
  tools.addClass("mais-study-pairs","mais-media-tools");
  const found=tr("Found on disk","已找到文件"),missing=tr("Not detected","未检测到");
  void discoverMediaTools(now.media || {},ui.signal).then(state=>{
    if (!tools.isConnected || !ui.current() || ui.signal.aborted) return;
    for (const [key,title] of [["ytDlp","yt-dlp"],["ffmpeg","ffmpeg"],["ffprobe","ffprobe"]]) {
      const present=!!state[key]?.available;
      line(tools,title,present ? found : missing,present ? "file-check" : "minus");
    }
    line(tools,tr("Transcribe audio","转写音频"),now.media?.asrBase ? tr("Configured","当前配置") : missing);
    hint(tools,tr("Files are checked without running commands. Missing tools use the built-in player.","这里只检查文件。执行命令前会确认，工具缺失时使用内置播放器。"));
  }).catch(()=>{if (tools.isConnected) hint(tools,unverified);});
  if(tests) {
    const results=details(body,tr("Local checks","本机自检结果"),true);
    results.addClass("mais-study-pairs");
    for(const [k,n] of [["vault",tr("Vault","知识库")],["file",tr("Read note","读取笔记")],["browser",tr("Web content","网页正文")],["capture",tr("Screenshot","截图")]])
      if(tests[k])line(results,n,status(tests[k]),tests[k]==="ok"?"check":"info").toggleClass("is-verified",tests[k]==="ok");
    line(results,tr("Model vision","模型视觉理解"),unverified);
  }
  if(row) {
    const time=stamp(row.at);
    heading(body,tr("Last turn","上轮运行")+" · "+time);
    line(body,row.reported || unknown,tr("Reported model and effort","回报的模型与推理强度")+" · "+(row.effort || unknown),"cpu");
    line(body,row.requested || unknown,tr("Requested","已请求")+" · "+(row.requestedEffort || unknown)+" · "+(row.cli?"CLI":"API"));
    const fail=row.events.filter(e=>!e.ok).at(-1);
    if(fail)line(body,fail.tool+(fail.action?" · "+fail.action:""),fail.error || status(fail.code),"alert-circle");
    meter(ui,row);
    const tools=details(body,tr("Tools","工具")+" · "+row.calls+"   ·   "+tr("Failed","失败")+" "+row.failures);
    const set=new Set([...row.offered,...row.succeeded,...row.failed]);
    const auth={obsidian_browser:row.auto,obsidian_vault:(row.enhanced || row.window) && row.mode!=="chat-only",obsidian_computer:row.window && row.mode!=="chat-only"};
    for(const name of new Set([...set,...Object.keys(auth)])) {
      const last=row.events.findLast(r=>r.tool===name);
      const good=row.succeeded.includes(name);
      const label=last && !last.ok?status(last.code):good?tr("Called successfully","调用成功"):
        row.offered.includes(name)?(row.cli?tr("Listed by MCP","MCP 已列出"):tr("Included in request","已随请求提供"))+" · "+unverified:
        !auth[name]?flag(false):row.cli && !row.listed?unverified:tr("Not registered","未注册");
      line(tools,name,label,good && last?.ok!==false?"check":"minus");
    }
    for(const name of row.external)line(tools,name,tr("Observed","已观测"));
    line(tools,"MCP",row.servers.join(" · ") || unknown);
    line(tools,tr("Skills","技能"),row.skills.join(" · ") || unknown);
    if(row.cli)hint(tools,tr("Only reported events are visible.","仅显示运行时回报的事件。"));
    const policy=details(body,tr("Active protocol","生效协议"));
    line(policy,row.decisionProtocol==="native"?"App Server":"mais-question",row.decisionProtocol==="native"?"request_user_input":row.decisionProtocol==="session"?tr("Session","会话"):row.decisionProtocol==="api"?
      tr("Tool definitions","工具定义"):row.decisionProtocol==="new"?tr("Session start","会话初始化"):unknown);
    const channel=row.cliInfo;
    if (channel?.action) line(policy,channel.protocol==="acp"?"ACP":"App Server",sessionInfo({sessionAction:channel.action}));
    line(policy,tr("Tool guide","工具说明"),flag(row.guide));
    line(policy,tr("Context","上下文"),flag(row.study));
    if(row.incomplete)hint(policy,tr("Partial record","记录不完整"),true);
  } else hint(body,tr("No turn recorded yet","还没有运行记录"));
  const permission=details(body,tr("Current permissions","当前权限"),!row);
  line(permission,now.permissionMode,"Obsidian "+apiVersion+" · Astronote "+(view.plugin.buildInfo?.version || view.plugin.manifest.version));
  for(const key of ["autoBrowseWeb","enhancedActions","windowActions"])line(permission,key,flag(now[key]));
  if(row?.cliInfo)line(permission,"CLI · "+stamp(row.at),row.cliInfo.version || unknown);
  if(cli)line(permission,tr("CLI entry","CLI 入口"),codex?resolveCodexBinary(cfg.cliPath):cfg.cliPath || unknown);
  if(codex) {
    const flags=details(body,tr("CLI feature flags","CLI 功能开关"));
    flags.addClass("mais-study-pairs");
    hint(flags,tr("Base configuration only. A flag does not grant access.","只检查基础配置，开启开关不代表已取得访问权。"));
    for(const k of features)line(flags,k,typeof tests?.features?.[k]==="boolean"?flag(tests.features[k]):unknown);
  }
  if(task) {
    const b=heading(body,tr("This task","当前任务"));
    button(b,tr("Tasks","任务"),"arrow-right",()=>show("tasks"),"",true);
    line(body,task.goal || "—",task.pending?.join(" · ") || "");
  }
}
function showFeedback(ui) {
  const {view,s,body}=ui;
  const row=ui.tracking ? latest(s) : null;
  const fault=row?.failures?row:ui.tracking && s.j.data.enabled && !s.chat.muted && s.chat.lastFault?.project===s.id?s.chat.lastFault:row;
  const os={win32:"Windows",darwin:"macOS",linux:"Linux"}[process.platform];
  const md=feedbackMarkdown(fault,{plugin:view.plugin.buildInfo?.version || view.plugin.manifest.version,host:apiVersion,os},getCurrentLanguage().startsWith("zh"));
  heading(body,tr("Local feedback draft","本地反馈草稿"));
  hint(body,tr("Review before exporting. Saved on this device as plain Markdown. Never submitted automatically.","请先审阅，导出为本机 Markdown 明文文件，不会自动提交。"));
  const text=field(body,"Markdown",md,"long");
  text.addClass("mais-study-report");
  const status=hint(body,"");
  button(body,tr("Export Markdown","导出 Markdown"),"download",()=>{
    if(!ui.current() || !text.value.trim())return;
    body.querySelector(".mais-study-location")?.remove();
    const file=saveFeedback(text.value);
    status.textContent=file;
    status.addClass("mais-study-saved");
    ui.reposition();
    button(body,tr("Show in folder","在文件夹中显示"),"folder-open",()=>require("electron").shell.showItemInFolder(file),"mais-study-location");
  },"is-primary");
}

function showUpdate(ui,data) {
  const {body}=ui,b=data.build;
  const mark=flag=>flag===undefined?tr("Unknown","未知"):flag?tr("Verified","已验证"):tr("Check required","需检查");
  heading(body,tr("Update check","更新检查"));
  hint(body,data.ready?tr("Idle and saved. Back up before updating.","当前空闲且已保存，请先备份再更新。"):
    tr("Keep this session open. Check active work, saved data and installed files.","请暂时保留本次会话，核对运行任务、保存状态和安装文件。"),!data.ready);
  const box=body.createDiv({cls:"mais-study-pairs mais-study-build"});
  line(box,tr("Loaded build","实际运行构建"),(b.version || "—")+" · "+(b.id || "—"));
  line(box,tr("Installed version","磁盘版本"),b.disk || "—");
  line(box,"manifest.json",mark(b.manifest));
  line(box,"main.js",mark(b.main));
  line(box,"styles.css",mark(b.styles));
  line(box,"data.json",mark(data.settings));
  line(box,tr("Local context","本机上下文"),mark(data.local));
  line(box,tr("Drafts","草稿"),count(data.drafts)+" · "+mark(data.safe));
  line(box,tr("Running","运行中"),count(data.running)+(data.loading?" · "+tr("Loading","加载中"):""));
  line(box,tr("Queue","队列"),count(data.queued));
  line(box,tr("Checkpoints","检查点"),count(data.checkpoints));
  hint(body,tr("No installation or restart. Reopening never resumes a task automatically.","此检查不会安装或重启，重开不会自动恢复执行。"));
}

module.exports = { showDiagnostics, showFeedback, showUpdate };
