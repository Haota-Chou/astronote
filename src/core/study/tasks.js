"use strict";

const { uid, clean, canRemember, safeText, fieldKey, canRefer } = require("./state.js");
const { transactionId } = require("../vault-operations.js");
const { statements, previewDeadline, primaryGoal, hasDate, updateDeadlines, applyCorrection } = require("./revisions.js");
const { intentFor, localClock } = require("./context.js");

const side=/临时(?:问题|讨论)|先(?:聊|问|讨论|看看|解决)|中途|为什么.{0,16}(?:无法|访问不了|不能)|(?:插件|浏览器|工具|网页).{0,12}(?:权限|故障|问题|读不了|打不开|优化|建议|能力|限制)|(?:修复|排查|反馈|改进)(?:一下)?(?:这个)?(?:插件|浏览器|问题)|\b(?:side question|before that|plugin issue|troubleshoot)\b/i;
const goal=/帮我|要你|目标|整理|创建|更新|复习|编写|编制|阅读|调研|总结|规划|请把|撰写|制作|给我|写入|先.{0,8}再|课程|课件|论文|\b(?:please|plan|prepare|write|build|organize|research|help me|study|summarize|review)\b/i;
const limits=/要求|不要|不能|不可|不允许|保留|只(?:能|读|改|做|用)|必须|务必|别(?:动|碰|改)|至少|最多|不动|保持|标准|格式|优先|限制|禁止|不能|不改|开卷|闭卷|得分|分数|考试|\b(?:must|avoid|never|keep|preserve|do not|only|at least|without|no edits)\b/i;
const correction=/纠正|改为|改成|更正|错了|修正|之前说错|以.{1,24}为准|取消原|改一下|没(?:有)?完成|未完成|没有复习|没复习|重新安排|变为|actually|instead|correct(?:ion)?\b/i;
const choice=/^(?:决定|确定|选(?:择)?[ A-F一二三四五六]|就按|我确认|我的选择|明确要求|采用|用第|I (?:choose|prefer|confirm|decided))/i;
const later=/尚未|未完成|还(?:没|要|需)|接下来|待(?:办|核对|复核|补|完成|做|继续)|之后(?:再)?|后续|[，,；;]再|下一步|tomorrow|remaining|pending|next step|still need|later\b/i;
const restart=/^(?:切换到新任务|开始新任务|新任务[，,：:]|start a new task|new task:)/i;
const complete=/^(?:本任务(?:完成|结束)|完成当前任务|结束当前任务|结束这个任务|finish (?:the |this )?task|mark task complete)[。.!！\s]*$/i;
const privateInput=/(?:口令|账户|账号|验证码|密码|令牌|access token|password|otp|account number|verification code)|(?:[a-zA-Z]:[\\/]|\\\\|[^\s@]+@[^\s@]+\.\w{2,})|(?:\b\d[ -]?){11,}/i;
const labels=["constraints","decisions","corrections","pending","notes","aliases","discussions"];
function safeStatement(s,text,max=480) {
  if(typeof text!=="string" || !canRemember(s.j.data,text) || !safeText(text,3200) || privateInput.test(text))return "";
  return clean(text,max);
}
function activeTask(s) {
  return s?.chat.tasks.find(t=>t.id===s.chat.active && !t.closed);
}
function startTask(s,title="") {
  const task={id:uid(),goal:safeStatement(s,title),created:Date.now(),memory:[],status:"draft",turns:0};
  s.chat.tasks.push(task);
  s.chat.active=task.id;
  return task;
}
function closeTask(s,t) {
  if(!t || t.closed)return;
  t.closed=Date.now();
  t.memory=[];
  t.status="closed";
  if(t.id===s.chat.active)delete s.chat.active;
}
function note(t,k,text,n=12) {
  if(!text)return;
  t[k]=[text,...(t[k] || []).filter(v=>v!==text)].slice(0,n);
}
function decision(s,t,prompt,answer) {
  if(!t || t.closed || s.chat.muted || !s.j.data.enabled || !answer)return;
  const a=safeStatement(s,answer,260);
  if(!a)return;
  const q=safeStatement(s,prompt,120);
  note(t,"decisions",q?q+" → "+a:a,20);
  t.updated=Date.now();
  delete t.awaiting;
}
function beginTask(s,prompt,opts={}) {
  if(!s.j.data.enabled || s.chat.muted)return null;
  let task=activeTask(s);
  const text=safeStatement(s,prompt,880);
  const intent=intentFor(prompt);
  if(complete.test(text)) {closeTask(s,task);return null;}
  if(restart.test(text))task=null;
  if(!task && (!text || !goal.test(text) && !opts.start && !restart.test(text)))return null;
  if(!task)task=startTask(s,primaryGoal(text));
  if(!task.goal && text && !intent.follow && !intent.resume)task.goal=primaryGoal(text);
  const aside=!intent.resume && side.test(text) && task.turns>0;
  task.updated=Date.now();task.turns=(task.turns || 0)+1;
  if(opts.answer)decision(s,task,opts.question,opts.answer);
  if(aside) {
    note(task,"discussions",clean(text,160),6);
    task.asideAt=task.updated;
    return {task,aside:true};
  }
  task.status="running";
  if(intent.resume)task.resumed=task.updated;
  if(text && !opts.answer) {
    const dates=updateDeadlines(task,text,opts.today || localClock().today);
    const declared=statements(text).join(" ");
    applyCorrection(s,task,declared);
    if(dates.length || correction.test(declared) && !hasDate(declared,task)) {
      for(const entry of dates.length?dates:[declared])note(task,"corrections",entry,12);
      task.lastCorrection=task.updated;
    }
    const clauses=declared.split(/[。！？!?\n；;]/g).map(v=>v.trim()).filter(Boolean);
    for(const clause of clauses) {
      if(limits.test(clause) && !hasDate(clause,task) && (!correction.test(clause) || /保留|不要|不能|禁止|不改/.test(clause)))note(task,"constraints",clean(clause,260),18);
      if(choice.test(clause))decision(s,task,"",clause);
      if(later.test(clause))note(task,"pending",clean(clause,320),16);
      const alias=/^(.{1,90}?)(?:暂称|简称|叫作|叫做|下称|代称|记作|以下称为|call it|referred to as)\s*[「“"']?([^，,。；;”」"']{1,32})/i.exec(clause);
      if(alias) {
        const key=fieldKey(alias[2]);
        task.aliases=(task.aliases || []).filter(a=>fieldKey(a.split(" → ")[0])!==key);
        note(task,"aliases",alias[2]+" → "+alias[1]);
      }
    }
  }
  return {task,aside:false};
}
// The event log records the path that was acted on. Only the current lists
// follow a move. Never let a later file with the same name inherit that work.
function changeTaskPath(t,from,to) {
  if(!from || from===to)return false;
  let changed=false;
  for(const key of ["files","outputs"]) {
    if(!t[key]?.includes(from))continue;
    t[key]=[...new Set(t[key].map(p=>p===from?to:p).filter(Boolean))];
    changed=true;
  }
  for(const event of [t.last,t.failure,...(t.events || [])]) {
    if(event?.path===from && !event.pastPath) {event.pastPath=true;changed=true;}
  }
  if(changed)t.pathVersion=(t.pathVersion || 0)+1;
  return changed;
}

function outputEffect(t,row,undo) {
  const path=row.path;
  if(!path || row.aside)return;
  if(row.status==="written" && row.transaction)row.replacedOutput=t.outputs?.includes(path) || false;
  if(row.status==="removed" || row.status==="rolled_back") {
    const previous=transactionId(undo) && t.events?.findLast(e=>e.transaction===undo && e.path===path && !e.aside && !e.pastPath);
    if(previous)previous.reverted=true;
    if(row.status==="removed" || !previous?.replacedOutput) {
      if(t.outputs)t.outputs=t.outputs.filter(p=>p!==path);
    }
  }
}

function noteResult(t,result,aside=false) {
  if(!t || t.closed)return;
  const {action,status,path,code}=result;
  const row={action,status,at:Date.now(),...(path?{path}:{}),...(code?{code}:{}),...(aside?{aside:true}:{})};
  if(transactionId(result.transaction))row.transaction=result.transaction;
  outputEffect(t,row,result.undoOf);
  t.updated=row.at;
  if(!aside)t.last=row;
  t.events ||= [];
  const last=t.events.at(-1);
  if(last && !row.transaction && !last.transaction && !last.pastPath && last.action===action && last.status===status && last.path===path && last.code===code && !!last.aside===aside) {
    last.count=(last.count||1)+1;last.at=row.at;
  } else t.events.push(row);
  if(t.events.length>96)t.events=t.events.slice(-96);
  if(status==="failed")t.failure=row;
  if(!aside && path) {
    const k=status==="written"?"outputs":status==="read"?"files":"";
    if(k)note(t,k,path,64);
  }
}
function taskSummary(s,prompt,opts={}) {
  let t=activeTask(s);
  if(!t || !s.j.data.enabled || s.chat.muted || opts.skip || opts.ignored?.includes("task") ||
      opts.taskId!==undefined && opts.taskId!==t.id)return;
  const intent=intentFor(prompt),long=s.conv?.messages.length>14;
  const alias=t.aliases?.some(a=>prompt.includes(a.split(" → ")[0]));
  const manual=t.edited && t.edited>(t.lastSent || 0);
  if(!opts.force && !intent.resume && !intent.repeat && !intent.follow && !intent.now && !intent.two && !long &&
      !manual && !alias && !s.chat.fold && !s.chat.parent && !t.resuming)return;
  if(intent.suppress || restart.test(prompt))return;
  if(!opts.force && !intent.resume && !intent.follow && side.test(prompt))return;
  t=previewDeadline(t,safeStatement(s,prompt,880),opts.today || localClock().today);
  const used=(key,n)=>t[key]?.map(v=>safeStatement(s,v)).filter(Boolean).slice(0,n);
  const allow=path=>opts.vault && path && (!opts.exists || opts.exists(path)) && canRefer(s.j.data,s.project,path,opts.configDir) && !opts.ignored?.includes(path);
  const keep=result=>{
    if(!result)return;
    const {action,status,path,code}=result;
    return {action,status,...(!result.pastPath && allow(path)?{path}:{}),...(result.reverted?{reverted:true}:{}),...(code?{code}:{})};
  };
  const payload={originalGoal:safeStatement(s,t.goal),status:t.status,
    ...(intent.resume || t.resuming?{resume:true}:{}),...(t.deadline?{deadline:safeStatement(s,t.deadline)}:{})};
  const revisions=used("corrections",4);
  if(revisions?.length)payload.userCorrectionsNewestFirst=revisions;
  // The user can remove an individual reminder. The underlying transcript
  // remains intact. No previous decision is permission for a future action.
  for (const key of ["constraints","decisions","pending","notes","aliases"]) {
    const list=used(key,key==="constraints"?8:5);
    if(list?.length)payload[key]=list;
  }
  if(intent.resume && t.discussions?.length)payload.relatedDiscussion=used("discussions",1);
  if(t.ambiguousDate)payload.ambiguousDeadline=true;
  if(t.inventory)payload.lastCoverage=t.inventory;
  if(t.attachments?.length)payload.priorAttachmentNames=used("attachments",4);
  if(t.awaiting)payload.unresolved=safeStatement(s,t.awaiting);
  if(t.last)payload.lastTool=keep(t.last);
  if(t.failure)payload.lastFailure=keep(t.failure);
  if(t.events?.length)payload.recentActions=t.events.filter(r=>!r.aside).slice(-5).map(keep);
  for(const key of ["outputs","files"]) {
    const items=t[key]?.filter(allow).slice(0,8);
    if(items?.length)payload[key]=items;
  }
  if(s.chat.parent && t.branchText)payload.branchExcerpt={role:t.branchRole,text:safeStatement(s,t.branchText,1300)};
  if(!payload.originalGoal && !payload.branchExcerpt && Object.keys(payload).length<4)return;
  if(t.deadline || intent.now)payload.recordedOn=t.date || localClock().today;
  const reduced=["relatedDiscussion","recentActions","files","aliases","notes","pending","constraints","decisions","outputs","userCorrectionsNewestFirst"];
  for (const key of reduced) {
    while(JSON.stringify(payload).length>4700 && payload[key]?.length>1) {payload[key].pop();payload.partial=true;}
  }
  // Suppress whole fields, never emit invalid JSON or split a path.
  for(const key of ["priorAttachmentNames","recentActions","relatedDiscussion","aliases","files","lastFailure","lastTool",
      "outputs","notes","branchExcerpt","pending","decisions","constraints","userCorrectionsNewestFirst","deadline"]) {
    if(JSON.stringify(payload).length<=4700)break;
    if(payload[key]!==undefined){delete payload[key];payload.partial=true;}
  }
  return payload;
}

module.exports = { changeTaskPath, safeStatement, activeTask, startTask, closeTask, beginTask, decision, note, noteResult, taskSummary, labels };
