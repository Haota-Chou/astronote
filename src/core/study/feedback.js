"use strict";

const { eventOf } = require("./diagnostics.js");

function feedbackIntent(text) {
  const t=String(text || "").trim().replace(/[，。！？、,.!?\s“”]+/gu,"");
  return /^(?:请|帮我|请帮我)?(?:把(?:刚才|刚刚|本次|这次)(?:遇到)?的?问题整理成(?:一份)?反馈(?:报告|给开发者|给维护者)?|总结一下本次任务中插件有哪些需要优化的地方|给维护者生成一份可以直接使用的开发提示词|生成(?:插件|本次|故障)?反馈报告|\/feedback)$/iu.test(t);
}

const stamp=raw=>Number.isSafeInteger(raw) && raw>0 && raw<1e14?new Date(raw).toISOString():"—";
const version=raw=>typeof raw==="string" && /^\d+\.\d+\.\d+(?:-preview\.\d+)?$/.test(raw)?raw:"—";
const toolLabels=["list_files","read_file","read_range","search_files","write_file","obsidian_vault","obsidian_browser",
  "obsidian_computer","ask_user_question","read_attachment","mcp_tool_call","command_execution","web_search","file_change","skill","api","cli"];
const names=["codex","claude","kimi","openai","ollama","antigravity","deepseek","glm","minimax","qwen","gemini","openrouter"];
function sanitize(e) {
  const r=eventOf(e?.tool,{...e?.parameters,action:e?.action},e?.ok===true ? {}:{error:e?.error||true,code:e?.code});
  if(e?.tool==="api" || e?.tool==="cli")r.tool=e.tool;
  const status=e?.parameters?.status;
  if(r.tool==="api" && Number.isInteger(status) && status>=400 && status<600){r.parameters.status=status;r.code="http";}
  return r;
}

// Project the structured, local action log again at the point of export.
// A persisted record is never trusted to supply arbitrary Markdown or text.
function feedbackMarkdown(row,environment={},zh=true) {
  const f=(cn,en)=>zh?cn:en;
  const flag=b=>b===true?"on":b===false?"off":"?";
  const actions=(Array.isArray(row?.events)?row.events:[]).slice(-40).map(sanitize);
  const index=actions.findIndex(t=>!t.ok);
  const fault=actions[index];
  const tool=fault?.tool || actions[0]?.tool;
  const target=tool==="obsidian_browser"?f("查阅或操作内置网页","Use the internal web viewer"):
    tool==="obsidian_computer"?f("观察或操作当前窗口","Inspect the current window"):
    tool==="read_attachment"?f("读取指定附件","Read an attachment"):
    tool==="ask_user_question"?f("获得必要决策","Resolve a decision"):
    toolLabels.includes(tool) && /vault|file|range/.test(tool)?f("处理库内资料","Work with vault sources"):
    f("完成当前助手任务","Complete an assistant task");
  const lines=["# Astronote · "+f("本机故障报告","Local issue report"),"",
    f("## 环境","## Environment"),
    "- "+stamp(row?.at)+" · Astronote "+version(environment.plugin)+" · Obsidian "+version(environment.host)+" · "+
      (["Windows","macOS","Linux"].includes(environment.os)?environment.os:"—"),
    "- "+(names.includes(row?.vendor)?row.vendor:"—")+" · "+(row?.cli?"CLI":"API")+(row?.cli?" · CLI "+version(row?.cliInfo?.version):""),
    "- "+(["read-only","workspace-write","workspace-ask","full-access","chat-only","full"].includes(row?.mode)?row.mode:"—")+
    " · autoBrowseWeb="+flag(row?.auto)+" · enhancedActions="+flag(row?.enhanced)+" · windowActions="+flag(row?.window),"",
    f("## 意图与结果","## Intent and result"),
    f("- 原任务（已概括）　","- Task · ")+target,
    f("- 预期　授权内返回可核验的结果。条件不满足时说明原因。","- Expected · Return verifiable evidence or a clear reason why unavailable."),
    fault?f("- 实际　以下步骤有错误，操作结果不能由回复文本代替。","- Observed · One or more steps failed. A response alone cannot certify completion."):
      f("- 实际　当前记录未发现工具错误。请补充复现条件。","- Observed · No tool failure recorded. Please add reproduction conditions."),"",
    f("## 复现步骤和参数","## Steps and safe parameters"),
    f("使用隔离库和等价测试资料，匹配上方权限。以下仅保留最近 40 步，省略原文、标识符、网址和路径。","Use an isolated vault and synthetic data with the same permissions. Last 40 steps only. Text, identifiers, URLs and paths are omitted.")];
  if(fault?.code==="no_viewer")lines.push(f("在前台仅打开普通笔记，要求读取网页。","Keep only a note visible and request a web read."));
  for(const [i,t] of actions.entries()){
    const op=t.tool+(t.action?"."+t.action:"");
    lines.push((i+1)+". "+op+" "+JSON.stringify(t.parameters)+" → "+(t.ok?"OK":t.code+" · "+(t.error ||
      f("未知错误原文已隐藏","Unrecognized error text withheld"))));
  }
  const retry=fault?actions.slice(index+1):[];
  const recovered=!!fault && retry.some(t=>t.ok && t.tool===fault.tool && t.action===fault.action);
  const protection=fault && ["protected","disabled","denied","login_required","captcha","restricted","stopped"].includes(fault.code);
  lines.push("",f("## 证据与影响","## Evidence and impact"),
    f("- 已尝试恢复　","- Recovery observed · ")+(retry.length?retry.map(t=>t.tool+(t.action?"."+t.action:"")).join(" → "):f("未记录后续工具步骤","No subsequent tool step recorded")),
    f("- 影响　","- Impact · ")+(fault?(recovered?f("同类操作后续返回成功，仍需核对原目标。","A similar later step succeeded. Check the original goal."):
      f("失败步骤缺少验证，可能阻塞后续任务。","The failed step is unverified and may block dependent work.")):f("待用户说明","To be confirmed")),
    f("- 已确认　","- Confirmed · ")+(fault?fault.tool+" · "+fault.code:f("无错误证据","No recorded error")),
    f("- 技术原因　未证实。权限拒绝、宿主不可用、目标状态和工具缺陷应分开验证。","- Cause · Unconfirmed. Distinguish access policy, host availability, target state and tool faults."),"",
    f("## 给维护者的开发要求","## Engineering request"),
    fault?.code==="no_viewer"?f("- 功能　清楚区分没有活动网页、没有打开网页和网页正文读取失败，提供选择现有标签或打开测试地址的入口。","- Feature · Distinguish inactive tabs, missing tabs and unreadable content. Offer a tab picker or test URL."):
    protection?f("- 功能　展示拒绝原因，保留授权和停止机制。","- Feature · Show the reason and preserve permissions and stop controls."):
      f("- 功能　保留失败步骤与进度，提供安全的恢复入口。","- Feature · Preserve the failed step and progress with a safe recovery path."),
    f("- 协议　区分工具注册、调用结果和证据，遇拒绝不得换工具重试。","- Protocol · Separate registration from evidence. Never retry a denied action via another tool."),
    f("- 验收　隔离复现原状态，核对授权范围、撤权与停止。正常条件下取得证据，失败时保持任务和批注、不重复写入。","- Acceptance · Reproduce in isolation. Check success evidence, revocation and stop. Failure must preserve progress and annotations without duplicate writes."));
  return lines.join("\n")+"\n";
}

module.exports = { feedbackIntent, feedbackMarkdown };
