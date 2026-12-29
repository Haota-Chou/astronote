"use strict";

// User choices belong to the current draft. They are consumed when its immutable
// turn context is captured, after the web / note channels select their scope.
const ignored = new WeakMap();
function omissions(conv) {
  if (!ignored.has(conv)) ignored.set(conv,new Set());
  return ignored.get(conv);
}
function takeOmissions(conv) {
  const value = [...(ignored.get(conv) || [])];
  ignored.delete(conv);
  return value;
}
function separateTurn(conv,prompt) {
  if (ignored.get(conv)?.has("*")) return true;
  return /^(?:(?:请|本轮|这次|这条消息|本条|麻烦|please)\s*)*(?:不带(?:任何)?上下文|只发问题|(?:不要|不用|别|请勿)(?:使用|附带|带入|参考|引用|带)?(?:任何|之前的|先前的)?(?:上下文|历史消息|会话历史|聊天历史)|忽略(?:所有|之前的|先前的)?(?:上下文|历史消息|聊天历史)|without (?:any |the |prior )?(?:context|history)\b)/i.test(String(prompt || "").trim());
}
function noBrowser(conv,prompt) {
  return separateTurn(conv,prompt) || ignored.get(conv)?.has("web")===true;
}

module.exports = { omissions, takeOmissions, separateTurn, noBrowser };
