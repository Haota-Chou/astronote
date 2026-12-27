"use strict";


const VIEW_TYPE_MULTI_AI = "multi-ai-sidebar-view";

const ASTRAL_ICON = "multi-ai-sidebar-orbit";

const ASTRAL_SVG = `<path fill="none" stroke="currentColor" stroke-width="7.4" stroke-linecap="round" d="M64 18C80 10 92 11 95 22C99 36 85 56 66 68M36 82C20 90 8 89 5 78C1 64 15 44 34 32"/>
<path fill="currentColor" stroke="none" d="M50 6C54 35 56 43 76 50C56 57 54 65 50 94C46 65 44 57 24 50C44 43 46 35 50 6Z"/>`;

const MAX_TOOL_ROUNDS = 6;

const MAX_CODEX_SESSIONS = 40;

const CHAT_PAGE_SIZE = 28;

module.exports = {
  ASTRAL_ICON,
  ASTRAL_SVG,
  CHAT_PAGE_SIZE,
  MAX_CODEX_SESSIONS,
  MAX_TOOL_ROUNDS,
  VIEW_TYPE_MULTI_AI,
};
