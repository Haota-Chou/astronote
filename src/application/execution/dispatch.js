"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

async function dispatchTurn(view, {
  conv, vendorId, context, attachmentsToSend, effectivePrompt, activeCtx,
  runToken, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks
}) {
  const extraAttachText = view.formatAttachmentsAsText(attachmentsToSend) + (liveHooks?.runCtx?.browser?.packet || "");
  let reply = { content: "", reasoning: "", toolTrace: [] };

  if (vendorId === "codex" || ((vendorId === "antigravity" || vendorId === "kimi") && context.cfg.mode === "cli")) {
    for (const att of attachmentsToSend) {
      if (att.kind === "image" && att.base64) {
        const ext = att.mediaType && att.mediaType.includes("jpeg") ? "jpg" : att.mediaType && att.mediaType.includes("webp") ? "webp" : "png";
        const tmpImg = path.join(os.tmpdir(), `obsidian-${vendorId}-img-${Date.now()}-${runToken}-${tempImageFiles.length}.${ext}`);
        fs.writeFileSync(tmpImg, Buffer.from(att.base64, "base64"));
        tempImageFiles.push(tmpImg);
      }
    }
    if (vendorId === "codex") {
      reply = await view.runCodexTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
    } else if (vendorId === "antigravity") {
      reply = await view.runAgyTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
    } else {
      reply = await view.runKimiTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
    }
  } else if (vendorId === "claude") {
    if (context.cfg.mode === "cli") {
      reply = await view.runClaudeTurn(conv, effectivePrompt + extraAttachText + activeCtx, setLiveStatus, onStreamDelta, liveHooks);
    } else {
      reply = await view.runAnthropicTurn(conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
    }
  } else {
    reply = await view.runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
  }
  return reply;
}

module.exports = { dispatchTurn };
