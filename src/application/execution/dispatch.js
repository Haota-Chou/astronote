"use strict";

const fs = require("fs");
const { runWithWeb } = require("./cli-web.js");
const os = require("os");
const path = require("path");

async function dispatchTurn(view, {
  conv, vendorId, context, attachmentsToSend, effectivePrompt, activeCtx,
  runToken, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks
}) {
  const extraAttachText = view.formatAttachmentsAsText(attachmentsToSend) + (liveHooks?.runCtx?.browser?.packet || "");
  let reply = { content: "", reasoning: "", toolTrace: [] };
  const cli = invoke => runWithWeb(view, conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, onStreamDelta,
    liveHooks, invoke, liveHooks?.runCtx?.browser?.stopped);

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
      reply = await cli((text, images, stream) => view.runAgyTurn(conv, text, images, setLiveStatus, stream, turnStartMs, liveHooks));
    } else {
      reply = await cli((text, images, stream) => view.runKimiTurn(conv, text, images, setLiveStatus, stream, turnStartMs, liveHooks));
    }
  } else if (vendorId === "claude") {
    if (context.cfg.mode === "cli") {
      reply = await cli((text, images, stream) => view.runClaudeTurn(conv, text, setLiveStatus, stream, liveHooks));
    } else {
      reply = await view.runAnthropicTurn(conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
    }
  } else {
    reply = await view.runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
  }
  return reply;
}

module.exports = { dispatchTurn };
