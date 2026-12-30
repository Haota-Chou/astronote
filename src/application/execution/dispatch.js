"use strict";

const { studyEnabled } = require("../study/mode.js");
const fs = require("fs");
const { estimateTokensFromText } = require("../../core/token-estimate.js");
const { randomBytes } = require("crypto");
const { installDiagnostics } = require("../study/diagnostics.js");
const { connectTask } = require("../study/continuity.js");
const { installTracker } = require("../study/tracker.js");
const { runAcpTurn, shouldUseAcp } = require("../../providers/acp/turn.js");
const { runWithWeb } = require("./cli-web.js");
const os = require("os");
const path = require("path");

function temporaryImages() {
  const tempImageFiles = [];
  const cleanupTempImages = () => {
    while (tempImageFiles.length > 0) {
      const f = tempImageFiles.pop();
      try {
        if (f && fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) { /* Temporary files may already have been removed. */ }
    }
  };
  return { files: tempImageFiles, clear: cleanupTempImages };
}

async function dispatchTurn(view, {
  conv, vendorId, context, attachmentsToSend, effectivePrompt, activeCtx,
  runToken, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks
}) {
  if (attachmentsToSend.some(a=>a.kind==="file")) await view.bindAttachmentTools?.(attachmentsToSend,liveHooks);
  // A file binding can finish after cancellation has disposed temporary images.
  const stopped = () => liveHooks?.isCurrent && !liveHooks.isCurrent();
  if (stopped()) return;
  const current = liveHooks?.runCtx;
  const study = current?.collectEvidence && studyEnabled(view.plugin) && current.study;
  if (study) {
    installTracker(view,current,attachmentsToSend,activeCtx);
    connectTask(view,current);
  }
  const saveImage = ({mimeType,data}) => {
    if (stopped()) throw Error("Stopped.");
    const ext={"image/jpeg":"jpg","image/png":"png","image/gif":"gif","image/webp":"webp"}[mimeType];
    if (!ext || !data) throw Error("Unsupported image format.");
    const file=path.join(os.tmpdir(),"obsidian-image-"+randomBytes(16).toString("hex")+"."+ext);
    fs.writeFileSync(file,Buffer.from(data,"base64"),{flag:"wx",mode:0o600});
    tempImageFiles.push(file);
    return file;
  };
  const attachmentText=view.formatAttachmentsAsText(attachmentsToSend);
  const extraAttachText = (study?.text || "") + attachmentText + (liveHooks?.runCtx?.browser?.packet || "");
  if (study) try {
    installDiagnostics(view,current,study.scope,
      attachmentsToSend,activeCtx,attachmentText);
  } catch (_) { current.observationIncomplete=true; }
  // Isolated prompts must not resume or replace a native conversation. Only
  // the plugin transcript retains this local island of messages.
  const native = liveHooks?.runCtx?.contextFree ? {id:conv.id} : conv;
  const prompt = effectivePrompt + extraAttachText + activeCtx;
  if (current) current.autoNote=activeCtx;
  if (vendorId === "codex" || context.cfg.mode === "cli" && ["antigravity","kimi","claude"].includes(vendorId)) {
    if (liveHooks?.runCtx) liveHooks.runCtx.inputEstimate=estimateTokensFromText(prompt);
    const images=attachmentsToSend.filter(a=>a.kind==="image" && a.base64).map(a=>({
      mimeType:a.mediaType || "image/png",data:a.base64
    }));
    if (vendorId==="claude") return view.runClaudeTurn(native,prompt,setLiveStatus,onStreamDelta,liveHooks,images);
    const audio=attachmentsToSend.filter(a=>a.kind==="audio" && a.base64).map(a=>({
      type:"audio", mimeType:a.mediaType, data:a.base64, start:a.start, end:a.end
    }));
    const run=liveHooks?.runCtx;
    if (vendorId!=="codex" && shouldUseAcp(native,run)) {
      const reply=await runAcpTurn(view,native,prompt,images,liveHooks,onStreamDelta,audio,runWithWeb);
      if (reply) return reply;
      if (!liveHooks.isCurrent() || run.userAborted || run.browser && !run.browser.current()) throw Error("Stopped.");
    }
    if (audio.length) throw Error("This CLI has no negotiated audio input. Configure a transcription endpoint.");
    for (const image of images) saveImage(image);
    if (vendorId==="codex") return view.runCodexTurn(native,prompt,tempImageFiles,setLiveStatus,onStreamDelta,turnStartMs,liveHooks);
    if (native) native.cliProtocol="legacy";
    const invoke=(text,paths,stream)=>vendorId==="antigravity"
      ? view.runAgyTurn(native,text,paths,setLiveStatus,stream,turnStartMs,liveHooks)
      : view.runKimiTurn(native,text,paths,setLiveStatus,stream,turnStartMs,liveHooks);
    return runWithWeb(view,native,prompt,tempImageFiles,onStreamDelta,liveHooks,invoke,run?.browser?.stopped,saveImage);
  }
  if (vendorId==="claude") return view.runAnthropicTurn(conv,activeCtx,attachmentsToSend,setLiveStatus,turnStartMs,liveHooks);
  return view.runOpenAICompatibleTurn(vendorId,conv,activeCtx,attachmentsToSend,setLiveStatus,turnStartMs,liveHooks);
}

module.exports = { dispatchTurn, temporaryImages };
