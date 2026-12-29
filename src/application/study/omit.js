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
function separateTurn(conv) {
  return ignored.get(conv)?.has("*") === true;
}
function noBrowser(conv) {
  return separateTurn(conv) || ignored.get(conv)?.has("web") === true;
}

module.exports = { omissions, takeOmissions, separateTurn, noBrowser };
