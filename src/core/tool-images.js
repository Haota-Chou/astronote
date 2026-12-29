"use strict";

// This concerns a negative acknowledgement of an input modality, not
// transient errors or an invalid/oversized file. Never retry an unknown 4xx.
function rejectsImages(status, message) {
  if (![400,415,422].includes(status) || typeof message !== "string" || message.length > 1000) return false;
  const text = message.trim();
  if (/format|mime|dimensions?|size|encoding|resolution|base64|bytes|格式|大小|分辨率|尺寸|编码/i.test(text)) return false;
  return /\b(?:does not|doesn't|cannot|can't) (?:support|accept|process) (?:image(?:s| inputs?|_url)?|vision|multimodal inputs?)(?:[.!]|$)/i.test(text) ||
    /\b(?:images?|image inputs?|vision|image_url) (?:is|are) (?:not supported(?: (?:by|for|with) (?:the |this )?model)?|only supported by certain models)\b/i.test(text) ||
    /模型(?:暂时|暂|目前)?不支持(?:图像|图片|视觉|多模态)(?:输入)?(?:[，。,.!！]|$)/.test(text);
}

// Track the exact objects created for tool output in this inference turn.
// Never remove an attachment, resend an accepted image, or execute tools here.
function toolImages(session, attachments) {
  let disabled = (!session?.enhanced && !session?.attachmentTool) || (attachments || []).some(a => a.kind === "image");
  const pending = [];
  let group;
  return {
    record(target, result) {
      if (!disabled) pending.push({target,result});
    },
    group(message) {
      if (!disabled) group = message;
    },
    accepted() {
      if (pending.length) {
        disabled = true;
        pending.length = 0;
        group = null;
      }
    },
    recover(messages,status,detail) {
      if (disabled || !pending.length || !rejectsImages(status,detail) ||
          (group && messages.at(-1) !== group) || !session.current() || !session.useTextOnly?.()) return false;
      disabled = true;
      if (group) messages.pop();
      for (const {target,result} of pending) {
        const {contentType,...text} = result;
        target.content = JSON.stringify({...text,
          imageUnavailable:"This model cannot see the requested image. Use only extracted text. If insufficient, say so. Never repeat a completed action."});
      }
      pending.length = 0;
      group = null;
      return true;
    }
  };
}

module.exports = { toolImages };
