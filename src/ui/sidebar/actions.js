"use strict";

const { renderLiveText } = require("../chat/choice-reply.js");
const {
  reconcileMessagesFromSnapshot, resolveConversationDiskTarget, startLiveSessionSync,
  stopLiveSessionSync, syncActiveConversationFromDisk
} = require("../../application/sessions/sync.js");
const {
  createNewConversation, deleteConversationById, deleteCurrentConversation,
  ensureDefaultConversation, getCurrentConversation, loadSessionList, refreshStateAndRender,
  reloadCodexProfile, selectConversation, upgradeCachedCodexTitles
} = require("../../application/sessions/conversations.js");
const {
  clearQueueDrainTimer, clearQueueForConv, editQueuedItem, enqueueCurrentDraft,
  getActiveConvRun, getActiveQueue, getQueueForConv, getRunForConv, getRunningConvCount,
  interruptAndRunPayload, isConvBusy, isViewingConv, moveQueuedItemUp, removeQueuedItem,
  resumeQueueForConv, steerCurrentDraft, steerQueuedItem, syncBusyUiForCurrentConv
} = require("../../application/execution/queue.js");
const { abortConvRun, abortCurrentRun } = require("../../application/execution/cancel.js");
const { captureTurnContext, formatAttachmentsAsText, getActiveNoteContext, prepareTurn } = require("../../application/execution/context.js");
const { spawnCliCommand } = require("../../infrastructure/cli/process.js");
const { runCodexTurn } = require("../../providers/codex/turn.js");
const { runAgyTurn } = require("../../providers/antigravity/turn.js");
const { runKimiTurn } = require("../../providers/kimi/turn.js");
const { runClaudeTurn } = require("../../providers/claude/turn.js");
const { executeWorkspaceTool } = require("../../application/workspace.js");
const { runAnthropicTurn } = require("../../providers/claude/api.js");
const { runOpenAICompatibleTurn } = require("../../providers/openai/api.js");

// Explicit public actions only. Helpers exported by these modules must not
// silently become sidebar methods. Binding happens once on the prototype.
const sidebarActions = {
  resolveConversationDiskTarget, reconcileMessagesFromSnapshot, syncActiveConversationFromDisk,
  stopLiveSessionSync, startLiveSessionSync,
  upgradeCachedCodexTitles, reloadCodexProfile, loadSessionList, refreshStateAndRender,
  ensureDefaultConversation, getCurrentConversation, selectConversation,
  createNewConversation, deleteConversationById, deleteCurrentConversation,
  getRunForConv, isConvBusy, getActiveConvRun, getRunningConvCount, isViewingConv,
  clearQueueDrainTimer, syncBusyUiForCurrentConv, getQueueForConv, getActiveQueue,
  enqueueCurrentDraft, removeQueuedItem, moveQueuedItemUp, editQueuedItem, clearQueueForConv,
  resumeQueueForConv, interruptAndRunPayload, steerCurrentDraft, steerQueuedItem,
  abortConvRun, abortCurrentRun,
  captureTurnContext, prepareTurn, getActiveNoteContext, formatAttachmentsAsText,
  renderLiveChoice: renderLiveText,
  spawnCliCommand, runCodexTurn, runAgyTurn, runKimiTurn, runClaudeTurn, executeWorkspaceTool,
  runAnthropicTurn, runOpenAICompatibleTurn
};

module.exports = { sidebarActions };
