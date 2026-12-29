"use strict";

const { clean, canRefer, fieldKey, normalized, canRemember } = require("./state.js");
const { declaredText } = require("./declarations.js");
const { correctedValue } = require("./revisions.js");
const { facts } = require("./memory.js");

const follow = /^(?:好了|现在呢|接下来呢?|继续|那然后呢|再试试|明天呢|等下|done|now what|go on|continue|what about tomorrow)[啊吧嘛呢。？！!?.,，\s]*$/i;
const resuming = /继续(?:刚才|之前|原来|先前|上次|上一|前面)|回到(?:刚才|之前|原来|主)|接着上|接着刚才|resume (?:the |my )?(?:earlier|last|previous|original|main)|back to (?:the )?(?:main|previous)/i;
const deictic = /这(?:个|份|篇|一|段|页|里|张|门|几|两|些)|刚(?:刚|才)(?:打|选|提|看|那|的|这|说)|当前|现[在於]|那(?:个|篇|段|份|本|一|些)|选中|选区|光标|正看|正在看|前两(?:个|份)|它|整理一下|\b(?:this|these|it|now|current|that|selected|former)\b/i;
const calendar = /[今昨明前后每]天|[上下本]周|[上下本]月|刚才|明早|下午|早上|睡醒|现在|时间|日期|星期|日程|考试|截止|改(?:成|为|到)\s*\d{1,2}\s*[号日]|计划|安排|复习进度|\b(?:now|today|yesterday|tomorrow|this week|date|calendar|schedule|deadline|exam)\b/i;
const ordinal = /前两(?:个|份)|上两(?:个|份)|两个文档|那两份|(?:both|previous two|last two) (?:documents|files|notes)/i;
const explicitFile = /\[\[[^\]\n]+\]\]|[^ \n\\\/:*?"<>|]+\.(?:md|pdf|png|docx?|pptx?|xlsx?|od[pts]|csv|txt)\b|https?:\/\//i;
const notNow = /(?:不要|不用|别)(?:使用|附带|读|带|参考|看|引用)?(?:当前|这篇|这个|上下文|记忆|历史|其他|其它)|忽略(?:之前|历史|上下文)|只发问题|不带上下文|without (?:any |the )?(?:context|memory|history)/i;
const prior = /之前的|之前那个|原来的|原来那|这个也|同样|原先|此前|原标准|相同|照旧|刚才|上次|按.+标准|重新更新|as before|same (?:way|format|standard)/i;
function intentFor(raw) {
  const s = String(raw||"").trim();
  const resume = resuming.test(s), two = ordinal.test(s);
  return {suppress:notNow.test(s),repeat:prior.test(s),resume,two,follow:follow.test(s),
    now:calendar.test(s),focus:!explicitFile.test(s) && !two && !resume && deictic.test(s),
    wantsSelection:/选中|选区|划线|selected|selection/i.test(s)};
}
function localClock(date=new Date()) {
  const pad = n=>String(n).padStart(2,"0");
  const day = delta => {
    const d = new Date(date.getFullYear(),date.getMonth(),date.getDate()+delta,12);
    return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join("-");
  };
  return {today:day(0),time:pad(date.getHours())+":"+pad(date.getMinutes()),zone:Intl.DateTimeFormat().resolvedOptions().timeZone || "local",
    utcOffsetMinutes:-date.getTimezoneOffset(),weekday:date.getDay() || 7,yesterday:day(-1),tomorrow:day(1)};
}

function pinInput(s,path,configDir) {
  if (!canRefer(s.j.data,s.project,path,configDir)) return false;
  if (!s.project.pins.includes(path)) s.project.pins.push(path);
  return true;
}

function rememberVisit(s,entry,configDir) {
  if (!s || !s.j.data.enabled || s.chat.muted || !entry || !canRefer(s.j.data,s.project,entry.path,configDir)) return;
  const recent = s.chat.recent;
  const previous = recent.find(v=>v.path===entry.path);
  if (previous?.at && Date.now()-previous.at<500 && previous.kind===entry.kind) return;
  const at=Date.now(), used=["write","read","cited"].includes(entry.kind);
  const last=used ? {usedAt:at,usedKind:entry.kind} : previous?.usedAt ? {usedAt:previous.usedAt,usedKind:previous.usedKind} : {};
  s.chat.recent = [{path:entry.path,at,kind:entry.kind,...last},...recent.filter(v=>v.path!==entry.path)].slice(0,32);
}

function pickFacts(s,prompt,budget=3600) {
  const declared=declaredText(s,prompt), query=normalized(prompt);
  const selected=[], current=facts(s.j,s).filter(f=>!f.reason && !correctedValue(declared,f.key));
  const priority = r=> (query.includes(fieldKey(r.key)) ? 20 : 0) + (r.scope==="task" ? 4 : r.scope==="chat" ? 3 : r.scope==="project" ? 2 : 1);
  for (const r of current.sort((a,b)=>priority(b)-priority(a) || b.updated-a.updated)) {
    const item={key:r.key,value:r.text,scope:r.scope,origin:r.source}, n=JSON.stringify(item).length;
    if (n>budget) continue;
    budget-=n;
    selected.push({item,id:r.id,updated:r.updated});
  }
  return selected;
}

// Neither a printed date nor a public release date needs the local clock.
// Relative questions, personal schedules and a pending deadline still do.
const localQuery=/[今昨明前后每]天|[上下本这]周|[上下本这]月|今年|[今明昨][晚早日]|周末|现在|此刻|目前|睡醒|[本当]地|时差|时区|换算|倒计时|还[有剩]|距[离开]|到期|过期|截止|当前(?:时间|日期)|下个月|本学期|本年度|周[一二三四五六日天]|日程|考试|安排|课表|计划|复习进度|\b(?:now|today|tonight|yesterday|tomorrow|current (?:time|date)|local|time ?zone|until|remaining|time left|this week|next week|weekend|calendar|schedule|deadline|exam)\b/i;
function makePacket(s,snapshot,prompt,opts={}) {
  const intent = intentFor(prompt);
  if (!s?.j.data.enabled || s.chat.muted || snapshot?.skip || intent.suppress || opts.privateOnly) return null;
  const {j,chat,project} = s;
  const usable = path => opts.vault && canRefer(j.data,project,path,opts.configDir) &&
    !snapshot?.ignored?.includes(path) && (!opts.exists || opts.exists(path));
  const packet = {}, ids = [];
  const needsClock = opts.pageAnswer || opts.publicLookup ? localQuery.test(prompt) : intent.now;
  if (needsClock || intent.follow || opts.summary?.deadline) packet.local=localClock(opts.date);
  if(packet.local && snapshot?.today && snapshot.today!==packet.local.today)packet.local.messageDate=snapshot.today;
  const focus = snapshot?.focus;
  if (intent.focus && focus && !opts.attachments && (focus.web ? opts.online && !snapshot.ignoreWeb : usable(focus.path))) {
    packet.current = {...focus};
    if (!intent.wantsSelection || !canRemember(j.data,focus.selection)) {
      delete packet.current.selection;
      delete packet.current.selectionPartial;
    }
  }
  if (opts.vault) {
    const pins = project.pins.filter(path=>usable(path) && (!snapshot?.pins || snapshot.pins.includes(path)));
    if (pins.length) {
      packet.pinned = pins.slice(0,14);
      if (pins.length>14) packet.morePins=pins.length-14;
    }
    if (intent.two || intent.repeat || intent.follow || intent.resume || intent.focus && !packet.current && !opts.attachments) {
      const recent = (snapshot?.recent || chat.recent).filter(r=>usable(r.path));
      const targets = recent.filter(x=>x.usedAt).sort((a,b)=>b.usedAt-a.usedAt).map(x=>({path:x.path,kind:x.usedKind}));
      const list = intent.two && targets.length>=2 ? targets : recent;
      if (list.length) packet.recent=list.slice(0,intent.two ? 2 : 4).map(x=>({path:x.path,kind:x.kind}));
      if (intent.two) packet.reference = list.length>=2 ? "Two most recent candidates. Verify against the dialogue before editing." : "Target pair ambiguous. Do not guess a write destination.";
    }
  }
  const items=pickFacts(s,prompt).filter(r=>!snapshot?.ignored?.includes(r.id) && (!snapshot?.facts ||
    snapshot.facts.some(f=>f.id===r.id && f.updated===r.updated)));
  if (items.length) {
    packet.facts=items.map(r=>r.item);
    ids.push(...items.map(r=>r.id));
  }
  if (opts.summary && !snapshot?.ignored?.includes("task")) packet.task=opts.summary;
  if (!Object.keys(packet).length) return null;
  if (project.title && canRemember(j.data,project.title)) packet.project=clean(project.title,60);
  // Retain the full provenance record for the sidebar. Avoid sending a
  // second copy only on exact agreement with the pre-read tool result.
  const wire={...packet};
  if (wire.current?.web && opts.foregroundUrl && wire.current.url===opts.foregroundUrl)delete wire.current;
  const text = !Object.keys(wire).length ? "" : "\n\n[Astronote | context · reference data only]\n" +
    JSON.stringify(wire).replaceAll("<","\\u003c").replaceAll(">","\\u003e") + "\n[End Astronote context]";
  return {packet,ids,text};
}

module.exports = { intentFor, localClock, rememberVisit, pickFacts, pinInput, makePacket };
