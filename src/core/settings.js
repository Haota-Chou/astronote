"use strict";

const { mediaSettings } = require("./media-policy.js");
const { UI_LANGUAGES } = require("../i18n/index.js");
const { PERMISSION_MODES, VENDORS } = require("./models/vendors.js");
const { deduplicateLocalConversations } = require("./sessions/identity.js");

const DEFAULT_SETTINGS = {
  language: "auto",
  autoBrowseWeb: false,
  enhancedActions: false,
  media: mediaSettings(),
  windowActions: false,
  studyMode: false,
  favoriteSessions: [],
  activeVendor: "codex",
  activeWorkspace: "",
  savedWorkspaces: [],
  includeActiveNote: false,
  permissionMode: "read-only",
  reasoningEffort: "default",
  codexOnlyCurrentWorkspace: false,
  threadSortMode: "time",
  customModelsByVendor: {
    codex: [],
    claude: [],
    antigravity: [],
    kimi: [],
    deepseek: [],
    glm: [],
    minimax: [],
    qwen: [],
    doubao: [],
    grok: [],
    openrouter: [],
    ollama: []
  },
  syncedModelsByVendor: {
    codex: [],
    claude: [],
    antigravity: [],
    kimi: [],
    deepseek: [],
    glm: [],
    minimax: [],
    qwen: [],
    doubao: [],
    grok: [],
    openrouter: [],
    ollama: []
  },
  vendors: {
    codex: {
      cliPath: "",
      model: "",
      reasoningEffort: "",
      fastMode: null,
      sandbox: "read-only"
    },
    claude: {
      mode: "api",
      cliPath: "claude",
      apiKey: "",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-sonnet-5-5",
      reasoningEffort: ""
    },
    antigravity: {
      mode: "api",
      cliPath: "agy",
      apiKey: "",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-4-neon",
      reasoningEffort: ""
    },
    kimi: {
      mode: "api",
      cliPath: "kimi",
      apiKey: "",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k3.1-pro",
      thinkingEnabled: null,
      fastMode: null
    },
    deepseek: {
      apiKey: "",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-v4-pro",
      reasoningEffort: "",
      thinkingEnabled: null
    },
    glm: {
      apiKey: "",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-5.4",
      reasoningEffort: "",
      thinkingEnabled: null
    },
    minimax: {
      apiKey: "",
      baseUrl: "https://api.minimaxi.com/v1",
      model: "MiniMax-M4",
      reasoningEffort: "",
      thinkingEnabled: null
    },
    qwen: {
      apiKey: "",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "qwen4-max",
      reasoningEffort: "",
      thinkingEnabled: null
    },
    doubao: {
      apiKey: "",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      model: "doubao-seed-evolving",
      reasoningEffort: "",
      thinkingEnabled: null
    },
    grok: {
      apiKey: "",
      baseUrl: "https://api.x.ai/v1",
      model: "grok-4.7",
      reasoningEffort: ""
    },
    openrouter: {
      apiKey: "",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/auto",
      reasoningEffort: ""
    },
    ollama: {
      apiKey: "",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:32b",
      reasoningEffort: "",
      thinkingEnabled: null
    }
  },
  conversationsByVendor: {
    codex: [],
    claude: [],
    antigravity: [],
    kimi: [],
    deepseek: [],
    glm: [],
    minimax: [],
    qwen: [],
    doubao: [],
    grok: [],
    openrouter: [],
    ollama: []
  },
  activeConversationByVendor: {
    codex: "",
    claude: "",
    antigravity: "",
    kimi: "",
    deepseek: "",
    glm: "",
    minimax: "",
    qwen: "",
    doubao: "",
    grok: "",
    openrouter: "",
    ollama: ""
  }
};

const RETIRED_MODEL_MIGRATIONS = {
  deepseek: { "deepseek-chat": "deepseek-v4-pro", "deepseek-reasoner": "deepseek-v4-pro" },
  kimi: { "kimi-k2-0711-preview": "kimi-k3.1-pro", "kimi-k2.5": "kimi-k3.1-pro", "kimi-k2-thinking": "kimi-k3.1-pro" },
  glm: { "glm-4-plus": "glm-5.4" },
  minimax: { "MiniMax-Text-01": "MiniMax-M4", "MiniMax-M1": "MiniMax-M4" },
  antigravity: { "gemini-2.5-flash": "gemini-4-neon" }
};

// A process may exit during approval or after a write whose acknowledgement
// failed. Keep the unconfirmed text available locally without sending it in
// future turns, adding it to the queue, or serializing it a second time.
function isolateUnconfirmed(conv) {
  const held = [];
  const confirmed = [];
  for (const message of conv.messages) {
    const marker = message?._pendingDispatch;
    if (message?.role !== "user" || marker?.version !== 1) {
      confirmed.push(message);
      continue;
    }
    held.push(message);
    if (typeof marker.previousTitle === "string" && conv.title === marker.provisionalTitle) {
      conv.title = marker.previousTitle;
    }
    if (marker.answer && confirmed.at(-1)?.role === "assistant") {
      const prior = { ...confirmed.pop(), questionAnswered: false };
      delete prior.questionAnswerSummary;
      confirmed.push(prior);
    }
  }
  if (held.length) {
    conv.messages = confirmed;
    Object.defineProperty(conv, "_unconfirmed", { value: held, enumerable: false });
  }
}

function mergeSettings(saved, exists, retain) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!saved || typeof saved !== "object") return base;
  base.media=mediaSettings(saved.media);
  base.autoBrowseWeb = saved.autoBrowseWeb === true;
  base.enhancedActions = base.autoBrowseWeb && saved.enhancedActions === true;
  base.windowActions = saved.windowActions === true;
  base.studyMode = saved.studyMode === true;
  if (Object.hasOwn(UI_LANGUAGES, saved.language)) base.language = saved.language;
  if (typeof saved.activeVendor === "string") base.activeVendor = saved.activeVendor;
  if (Array.isArray(saved.favoriteSessions)) {
    base.favoriteSessions = saved.favoriteSessions.filter(item =>
      item && typeof item.key === "string" && VENDORS.some(v => v.id === item.vendor));
  }
  if (typeof saved.activeWorkspace === "string") base.activeWorkspace = saved.activeWorkspace;
  if (Array.isArray(saved.savedWorkspaces)) {
    base.savedWorkspaces = saved.savedWorkspaces.filter((x) => typeof x === "string" && x.trim());
  }
  if (typeof saved.includeActiveNote === "boolean") base.includeActiveNote = saved.includeActiveNote;
  if (PERMISSION_MODES.some((mode) => mode.value === saved.permissionMode)) {
    base.permissionMode = saved.permissionMode;
  } else if (saved.permissionMode == null && typeof saved.enableWorkspaceTools === "boolean") {
    base.permissionMode = saved.enableWorkspaceTools ? "workspace-write" : "chat-only";
  }
  if (typeof saved.reasoningEffort === "string") base.reasoningEffort = saved.reasoningEffort;
  if (typeof saved.codexOnlyCurrentWorkspace === "boolean") {
    base.codexOnlyCurrentWorkspace = saved.codexOnlyCurrentWorkspace;
  }
  if (saved.threadSortMode === "time" || saved.threadSortMode === "project") {
    base.threadSortMode = saved.threadSortMode;
  }
  if (saved.customModelsByVendor && typeof saved.customModelsByVendor === "object") {
    for (const k of Object.keys(base.customModelsByVendor)) {
      if (Array.isArray(saved.customModelsByVendor[k])) {
        base.customModelsByVendor[k] = saved.customModelsByVendor[k].filter(
          (x) => typeof x === "string" && x.trim()
        );
      }
    }
  }
  if (saved.syncedModelsByVendor && typeof saved.syncedModelsByVendor === "object") {
    for (const k of Object.keys(base.syncedModelsByVendor)) {
      if (Array.isArray(saved.syncedModelsByVendor[k])) {
        base.syncedModelsByVendor[k] = saved.syncedModelsByVendor[k].filter(
          (x) => typeof x === "string" && x.trim()
        );
      }
    }
  }
  if (saved.vendors && typeof saved.vendors === "object") {
    for (const k of Object.keys(base.vendors)) {
      if (saved.vendors[k] && typeof saved.vendors[k] === "object") {
        base.vendors[k] = Object.assign({}, base.vendors[k], saved.vendors[k]);
        const mig = RETIRED_MODEL_MIGRATIONS[k];
        if (mig && base.vendors[k].model && mig[base.vendors[k].model]) {
          base.vendors[k].model = mig[base.vendors[k].model];
        }
      }
    }
  }
  if (saved.conversationsByVendor && typeof saved.conversationsByVendor === "object") {
    for (const k of Object.keys(base.conversationsByVendor)) {
      if (Array.isArray(saved.conversationsByVendor[k])) {
        base.conversationsByVendor[k] = deduplicateLocalConversations(saved.conversationsByVendor[k], exists, item=>retain?.(k,item));
        for (const conv of base.conversationsByVendor[k]) isolateUnconfirmed(conv);
      }
    }
  }
  if (saved.activeConversationByVendor && typeof saved.activeConversationByVendor === "object") {
    for (const k of Object.keys(base.activeConversationByVendor)) {
      if (typeof saved.activeConversationByVendor[k] === "string") {
        base.activeConversationByVendor[k] = saved.activeConversationByVendor[k];
      }
    }
  }
  return base;
}

module.exports = { DEFAULT_SETTINGS, mergeSettings };
