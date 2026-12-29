"use strict";

const fs = require("fs");
const { estimateTokensFromText } = require("../../core/token-estimate.js");
const { randomBytes } = require("crypto");
const { installDiagnostics } = require("../study/diagnostics.js");
const { currentScope } = require("../study/journal.js");
const { connectTask } = require("../study/continuity.js");
const { installTracker } = require("../study/tracker.js");
const { runAcpTurn, shouldUseAcp } = require("../../providers/acp/turn.js");
const { runWithWeb } = require("./cli-web.js");
const os = require("os");
const path = require("path");

async function dispatchTurn(view, {
  conv, vendorId, context, attachmentsToSend, effectivePrompt, activeCtx,
  runToken, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks
}) {
  if (attachmentsToSend.some(a=>a.kind==="file")) await view.bindAttachmentTools?.(attachmentsToSend,liveHooks);
  installTracker(view,liveHooks?.runCtx,attachmentsToSend,activeCtx);
  connectTask(view,liveHooks?.runCtx);
  const saveImage = ({mimeType,data}) => {
    const ext={"image/jpeg":"jpg","image/png":"png","image/gif":"gif","image/webp":"webp"}[mimeType];
    if (!ext || !data) throw Error("Unsupported image format.");
    const file=path.join(os.tmpdir(),"obsidian-image-"+randomBytes(16).toString("hex")+"."+ext);
    fs.writeFileSync(file,Buffer.from(data,"base64"),{flag:"wx",mode:0o600});
    tempImageFiles.push(file);
    return file;
  };
  const attachmentText=view.formatAttachmentsAsText(attachmentsToSend);
  const extraAttachText = (liveHooks?.runCtx?.study?.text || "") + attachmentText + (liveHooks?.runCtx?.browser?.packet || "");
  try {
    installDiagnostics(view,liveHooks?.runCtx,currentScope(view,{conv,vendor:vendorId,root:context.workspacePath}),
      attachmentsToSend,activeCtx,attachmentText);
  } catch (_) { if(liveHooks?.runCtx)liveHooks.runCtx.observationIncomplete=true; }
  // Isolated prompts must not resume or replace a native conversation. Only
  // the plugin transcript retains this local island of messages.
  const native = liveHooks?.runCtx?.contextFree ? {id:conv.id} : conv;
  const prompt = effectivePrompt + extraAttachText + activeCtx;
  if (vendorId === "codex" || context.cfg.mode === "cli" && ["antigravity","kimi","claude"].includes(vendorId)) {
    if (liveHooks?.runCtx) liveHooks.runCtx.inputEstimate=estimateTokensFromText(prompt);
    const images=attachmentsToSend.filter(a=>a.kind==="image" && a.base64).map(a=>({
      mimeType:a.mediaType || "image/png",data:a.base64
    }));
    if (vendorId==="claude") return view.runClaudeTurn(native,prompt,setLiveStatus,onStreamDelta,liveHooks,images);
    const run=liveHooks?.runCtx;
    if (vendorId!=="codex" && shouldUseAcp(native,run,prompt,images)) {
      const reply=await runAcpTurn(view,native,prompt,images,liveHooks,onStreamDelta);
      if (reply) return reply;
      if (!liveHooks.isCurrent() || run.userAborted || run.browser && !run.browser.current()) throw Error("Stopped.");
    }
    for (const image of images) saveImage(image);
    if (vendorId==="codex") return view.runCodexTurn(native,prompt,tempImageFiles,setLiveStatus,onStreamDelta,turnStartMs,liveHooks);
    const invoke=(text,paths,stream)=>vendorId==="antigravity"
      ? view.runAgyTurn(native,text,paths,setLiveStatus,stream,turnStartMs,liveHooks)
      : view.runKimiTurn(native,text,paths,setLiveStatus,stream,turnStartMs,liveHooks);
    return runWithWeb(view,native,prompt,tempImageFiles,onStreamDelta,liveHooks,invoke,run?.browser?.stopped,saveImage);
  }
  if (vendorId==="claude") return view.runAnthropicTurn(conv,activeCtx,attachmentsToSend,setLiveStatus,turnStartMs,liveHooks);
  return view.runOpenAICompatibleTurn(vendorId,conv,activeCtx,attachmentsToSend,setLiveStatus,turnStartMs,liveHooks);
}

module.exports = { dispatchTurn };
