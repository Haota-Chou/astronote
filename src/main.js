"use strict";

const { MultiAISidebarPlugin } = require("./plugin.js");
const { EFFORT_META, MODEL_PRESETS, PERMISSION_MODES, REASONING_EFFORTS, VENDORS } = require("./core/models/vendors.js");
const { DEFAULT_SETTINGS } = require("./core/settings.js");
const { mergeSettings, deduplicateLocalConversations } = require("./infrastructure/storage/settings.js");
const {
  AGY_ERROR,
  RUN_FAILED,
  TRANSLATIONS,
  UI_LANGUAGES,
  UNTITLED_SESSION,
  conversationTitle,
  resolveLanguage,
  tr,
} = require("./i18n/index.js");
const { resolvePathInsideRoot } = require("./infrastructure/paths.js");
const { readCodexConfigDefaults, readCodexModelsCatalog } = require("./providers/codex/catalog.js");
const {
  extractLatestCodexTurnQuestion,
  isCodexInternalChildSession,
  readCodexSessionIndex,
  readCodexSessionMessages,
  readCodexSessionSnapshot,
  readCodexSessionSnapshotAsync,
  scanCodexSessions,
} = require("./providers/codex/history.js");
const { getVendorCatalog, resolveActiveModelProfile, resolveModelContextWindow } = require("./core/models/profiles.js");
const { buildAgyArgs, buildCodexArgs, buildKimiArgs } = require("./providers/arguments.js");
const { getAgentToolsForPermissionMode, getToolsForPermissionMode } = require("./core/tools.js");
const { normalizeQuestionSpec, parseQuestionBlocksFromText } = require("./core/questions.js");
const { bindReplyLinks, replyOrigin } = require("./ui/chat/links.js");
const { normalizeChatMath } = require("./ui/chat/text.js");
const { cliLaunch, resolveAgyBinary, resolveCodexBinary, resolveKimiBinary } = require("./infrastructure/cli/launch.js");
const { copyReply } = require("./ui/clipboard.js");
const { createVendorLogoEl } = require("./ui/shared/logos.js");
const {
  ORBIT_SPEED_DURATIONS,
  attachOrbitEdgeEffect,
  isGeminiCrimsonActive,
  resolveOrbitSpeedTier,
} = require("./ui/shared/orbit.js");
const { computePopoverRect } = require("./ui/shared/geometry.js");
const {
  computeConversationFingerprint,
  groupSessionsByProject,
} = require("./core/sessions/identity.js");
const { listLocalDrives } = require("./infrastructure/folders.js");
const {
  findAgyTranscriptPathBySessionId,
  readAgySessionMessages,
  readAgySessionSnapshot,
  scanAgySessions,
} = require("./providers/antigravity/history.js");
const { readKimiSessionMessages, readKimiSessionSnapshot, scanKimiSessions } = require("./providers/kimi/history.js");
const { readClaudeSessionSnapshot, scanClaudeSessions } = require("./providers/claude/history.js");
const { buildTurnTelemetry, estimateTokensFromText, formatCompactCount, formatTokenSpeed } = require("./core/telemetry.js");
const { bindMessageScroll } = require("./ui/chat/scroll.js");
const { collectMarkdownRevealUnits } = require("./ui/chat/reveal.js");
const { indexNotes, notePickerContext, readNoteQuote } = require("./application/note-quotes.js");
const { MultiAISidebarView } = require("./ui/sidebar.js");
const { MultiAISettingTab } = require("./ui/settings.js");
const { WriteApprovalModal } = require("./ui/modal/approval.js");
const { SessionLibraryModal } = require("./ui/modal/sessions.js");
const { cleanSessionTitle, maybeAppendCliQuestionProtocol, stripCliInjectedFooter } = require("./core/sessions/protocol.js");
const { permissionForUi } = require("./core/permissions.js");
const { applyEditorPlan, editorPlan, lineChanges } = require("./core/review/changes.js");
const { replaceReviewedText } = require("./infrastructure/storage/workspace.js");
const { undoAstralEdit } = require("./ui/review/undo.js");
const { rememberEdit } = require("./core/review/history.js");
const { attachmentSource, quoteDocument, locateExcerpt, sourceLabel, uniqueSources } = require("./core/sources.js");
const { regionSource } = require("./ui/sources/selection.js");
const { markdownSource, researchMarkdown, researchTurns, safeNoteTitle } = require("./core/notes.js");
const { revealSource } = require("./ui/sources/reveal.js");
const { searchSessions, sessionLibrary, toggleFavorite } = require("./application/sessions/library.js");

module.exports = MultiAISidebarPlugin;

module.exports._internals = {
  VENDORS,
  EFFORT_META,
  MODEL_PRESETS,
  REASONING_EFFORTS,
  PERMISSION_MODES,
  DEFAULT_SETTINGS,
  resolveLanguage,
  UI_LANGUAGES,
  mergeSettings,
  resolvePathInsideRoot,
  readCodexConfigDefaults,
  readCodexModelsCatalog,
  readCodexSessionIndex,
  getVendorCatalog,
  resolveActiveModelProfile,
  buildCodexArgs,
  getToolsForPermissionMode,
  getAgentToolsForPermissionMode,
  normalizeQuestionSpec,
  indexNotes, notePickerContext, readNoteQuote,
  bindReplyLinks, replyOrigin, quoteDocument,
  normalizeChatMath,
  parseQuestionBlocksFromText,
  extractLatestCodexTurnQuestion,
  cliLaunch,
  copyReply,
  resolveCodexBinary,
  resolveAgyBinary,
  resolveKimiBinary,
  buildAgyArgs,
  buildKimiArgs,
  createVendorLogoEl,
  ORBIT_SPEED_DURATIONS,
  resolveOrbitSpeedTier,
  isGeminiCrimsonActive,
  attachOrbitEdgeEffect,
  computePopoverRect,
  deduplicateLocalConversations,
  groupSessionsByProject,
  listLocalDrives,
  isCodexInternalChildSession,
  scanCodexSessions,
  scanAgySessions,
  scanKimiSessions,
  scanClaudeSessions,
  readClaudeSessionSnapshot,
  readCodexSessionMessages,
  readAgySessionMessages,
  readKimiSessionMessages,
  readAgySessionSnapshot,
  readCodexSessionSnapshot,
  readCodexSessionSnapshotAsync,
  readKimiSessionSnapshot,
  findAgyTranscriptPathBySessionId,
  resolveModelContextWindow,
  estimateTokensFromText,
  formatCompactCount,
  formatTokenSpeed,
  buildTurnTelemetry,
  computeConversationFingerprint,
  collectMarkdownRevealUnits,
  bindMessageScroll,
  MultiAISidebarView, MultiAISettingTab, WriteApprovalModal, SessionLibraryModal,
  tr, TRANSLATIONS, conversationTitle, maybeAppendCliQuestionProtocol, stripCliInjectedFooter,
  cleanSessionTitle, permissionForUi, RUN_FAILED, AGY_ERROR, UNTITLED_SESSION,
  lineChanges, editorPlan, applyEditorPlan, replaceReviewedText, undoAstralEdit, rememberEdit,
  uniqueSources, attachmentSource, sourceLabel, locateExcerpt, regionSource, markdownSource, revealSource,
  researchMarkdown, researchTurns, safeNoteTitle, sessionLibrary, searchSessions, toggleFavorite
};
