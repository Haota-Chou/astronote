"use strict";

const { canRefer, workspaceKey, conversationKey } = require("../core/study/state.js");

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

// Privacy exclusions are independent of course tracking. Read existing
// preferences without creating projects or recording the foreground.
function mayAutoAttach(view,path,conv,context,vendor) {
  conv ||= view.getCurrentConversation?.();
  if (!context && (separateTurn(conv) || ignored.get(conv)?.has(path))) return false;
  const data = view.plugin.journal?.data;
  if (!data) return true;
  const workspace = data.workspaces[workspaceKey(context?.workspacePath || view.getActiveWorkspacePath())];
  const chat = conv && workspace?.chats[conversationKey(vendor || view.plugin.settings.activeVendor,conv)];
  if (!data.enabled || chat?.muted) return false;
  const project = workspace?.projects[chat?.project || workspace.active];
  return canRefer(data,project || {},path,view.app.vault.configDir);
}

module.exports = { mayAutoAttach, omissions, takeOmissions, separateTurn, noBrowser };
