"use strict";

const fs = require("fs");
const { randomBytes } = require("crypto");
const { installDiagnostics } = require("../study/diagnostics.js");
const { currentScope } = require("../study/journal.js");
const { connectTask } = require("../study/continuity.js");
const { installTracker } = require("../study/tracker.js");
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
  const compact = context.cfg.mode === "cli" && ["kimi","antigravity"].includes(vendorId);
  const attachmentText=view.formatAttachmentsAsText(attachmentsToSend,compact);
  const extraAttachText = (liveHooks?.runCtx?.study?.text || "") + attachmentText + (liveHooks?.runCtx?.browser?.packet || "");
  try {
    installDiagnostics(view,liveHooks?.runCtx,currentScope(view,{conv,vendor:vendorId,root:context.workspacePath}),
      attachmentsToSend,activeCtx,attachmentText,compact);
  } catch (_) { if(liveHooks?.runCtx)liveHooks.runCtx.observationIncomplete=true; }
  let reply = { content: "", reasoning: "", toolTrace: [] };
  // Isolated prompts must not resume or replace a native conversation. Only
  // the plugin transcript retains this local island of messages.
  const native = liveHooks?.runCtx?.contextFree ? {id:conv.id} : conv;
  const cli = invoke => runWithWeb(view, native, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, onStreamDelta,
    liveHooks, invoke, liveHooks?.runCtx?.browser?.stopped,saveImage);

  if (vendorId === "codex" || context.cfg.mode === "cli") {
    for (const att of attachmentsToSend) {
      if (att.kind === "image" && att.base64) saveImage({mimeType:att.mediaType || "image/png",data:att.base64});
    }
  }
  if (vendorId === "codex" || ((vendorId === "antigravity" || vendorId === "kimi") && context.cfg.mode === "cli")) {
    if (vendorId === "codex") {
      reply = await view.runCodexTurn(native, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
    } else if (vendorId === "antigravity") {
      reply = await cli((text, images, stream) => view.runAgyTurn(native, text, images, setLiveStatus, stream, turnStartMs, liveHooks));
    } else {
      reply = await cli((text, images, stream) => view.runKimiTurn(native, text, images, setLiveStatus, stream, turnStartMs, liveHooks));
    }
  } else if (vendorId === "claude") {
    if (context.cfg.mode === "cli") {
      reply = await cli((text, images, stream) => view.runClaudeTurn(native,
        text + (images.length ? "\n\n[Local paths of user-selected images. Inspect only as requested.]\n"+JSON.stringify(images) : ""),
        setLiveStatus,stream,liveHooks));
    } else {
      reply = await view.runAnthropicTurn(conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
    }
  } else {
    reply = await view.runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
  }
  return reply;
}

module.exports = { dispatchTurn };
