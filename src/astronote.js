"use strict";

// Isolate plugin helpers from the host and other plugins.
(function () {
const {
  ItemView,
  addIcon,
  removeIcon,
  getLanguage,
  loadMathJax,
  renderMath,
  finishRenderMath,
  MarkdownRenderer,
  MarkdownView,
  Modal,
  Notice,
  Plugin: ObsidianPlugin,
  PluginSettingTab,
  Setting,
  normalizePath,
  SecretComponent,
  requestUrl,
  setIcon
} = require("obsidian");
const { spawn } = require("child_process");
const { StringDecoder } = require("string_decoder");
const fs = require("fs");
const os = require("os");
const path = require("path");

const VIEW_TYPE_MULTI_AI = "multi-ai-sidebar-view";
const ASTRAL_ICON = "multi-ai-sidebar-orbit";
const ASTRAL_SVG = `<path fill="none" stroke="currentColor" stroke-width="7.4" stroke-linecap="round" d="M64 18C80 10 92 11 95 22C99 36 85 56 66 68M36 82C20 90 8 89 5 78C1 64 15 44 34 32"/>
<path fill="currentColor" stroke="none" d="M50 6C54 35 56 43 76 50C56 57 54 65 50 94C46 65 44 57 24 50C44 43 46 35 50 6Z"/>`;
const MAX_TOOL_ROUNDS = 6;
const MAX_CODEX_SESSIONS = 40;
const CHAT_PAGE_SIZE = 28;

// Language choices and their native names are shared by the selector and locale resolver.
const UI_LANGUAGES = Object.freeze({
  en: "English",
  zh: "简体中文",
  "zh-Hant": "繁體中文",
  ja: "日本語",
  ko: "한국어",
  es: "Español",
  fr: "Français",
  de: "Deutsch"
});
const TRANSLATIONS = createTranslations();

function resolveLanguage(preference = "auto") {
  if (Object.hasOwn(UI_LANGUAGES, preference)) return preference;
  const host = (typeof getLanguage === "function" && getLanguage()) ||
    (typeof activeDocument !== "undefined" && activeDocument.documentElement?.lang) ||
    (typeof navigator !== "undefined" && navigator.language) || "en";
  const [base, ...parts] = String(host).trim().toLowerCase().split(/[-_]/);
  if (base === "zh") {
    if (parts.includes("hans")) return "zh";
    return parts.some((part) => ["hant", "tw", "hk", "mo", "cht"].includes(part)) ? "zh-Hant" : "zh";
  }
  return Object.hasOwn(UI_LANGUAGES, base) ? base : "en";
}

// Resolve on load so changing the preference never interrupts a turn or draft.
let uiLanguage = resolveLanguage();

function translatedText(language, en, zh) {
  if (language === "en") return en;
  if (language === "zh") return zh;
  // Existing Chinese labels can differ for the same English text (e.g. long and short forms).
  if (language === "zh-Hant") return TRANSLATIONS[language][zh] ?? zh;
  return TRANSLATIONS[language]?.[en] ?? en;
}

function tr(en, zh, ...values) {
  const text = translatedText(uiLanguage, en, zh);
  // Substitute once. A value can contain arbitrary note text, paths or model output.
  return values.length ? text.replace(/\{(\d+)\}/g, (_, index) => String(values[index])) : text;
}

// Recognize generated labels from older sessions even after a language switch.
function labelPattern(en, zh, prefix = (text) => text) {
  const labels = Object.keys(UI_LANGUAGES).map((lang) => prefix(translatedText(lang, en, zh)));
  return [...new Set(labels)].map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
}

const NEW_CHAT = new RegExp("^(?:" + labelPattern("New chat", "新对话") + ")(?:\\s*(\\d+))?$", "i");
const RUN_FAILED = new RegExp("^(?:" + labelPattern("**Run failed**: {0}", "**执行失败**：{0}",
  (text) => text.slice(0, text.lastIndexOf("**") + 2)) + ")", "i");
const AGY_ERROR = new RegExp("^(?:" + labelPattern("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}",
  (text) => text.split("{0}")[0].trimEnd()) + ")\\s*ERROR", "i");
const UNTITLED_SESSION = new RegExp("^(?:" + labelPattern("Untitled session ({0})", "未命名会话 ({0})",
  (text) => text.split("(")[0].trimEnd()) + ")\\s*\\(", "i");

function conversationTitle(conv) {
  const title = conv?.title || "";
  const placeholder = !conv?.messages?.length && NEW_CHAT.exec(title);
  if (placeholder?.[1]) return tr("New chat {0}", "新对话 {0}", placeholder[1]);
  return !title || placeholder ? tr("New chat", "新对话") : title;
}

const VENDORS = [
  { id: "codex", label: "Codex (OpenAI)", shortLabel: "Codex", badge: "CLI", modeType: "cli" },
  { id: "claude", label: "Claude (Anthropic)", shortLabel: "Claude", badge: "API", modeType: "hybrid" },
  { id: "antigravity", label: "Gemini (Google)", shortLabel: "Gemini", badge: "CLI/API", modeType: "hybrid" },
  { id: "kimi", label: "Kimi (Moonshot)", shortLabel: "Kimi", badge: "CLI/API", modeType: "hybrid" },
  { id: "deepseek", get label() { return tr("DeepSeek", "DeepSeek (深度求索)"); }, shortLabel: "DeepSeek", badge: "API", modeType: "api" },
  { id: "glm", get label() { return tr("GLM (Z.ai)", "GLM (智谱 AI)"); }, shortLabel: "GLM", badge: "API", modeType: "api" },
  { id: "minimax", get label() { return tr("MiniMax", "MiniMax (稀宇科技)"); }, shortLabel: "MiniMax", badge: "API", modeType: "api" },
  { id: "qwen", get label() { return tr("Qwen (Alibaba Cloud)", "Qwen (阿里云)"); }, shortLabel: "Qwen", badge: "API", modeType: "api" },
  { id: "doubao", get label() { return tr("Doubao (ByteDance)", "豆包 (字节跳动)"); }, get shortLabel() { return tr("Doubao", "豆包"); }, badge: "API", modeType: "api" },
  { id: "grok", label: "Grok (xAI)", shortLabel: "Grok", badge: "API", modeType: "api" },
  { id: "openrouter", get label() { return tr("OpenRouter", "OpenRouter (聚合网关)"); }, shortLabel: "OpenRouter", badge: "API", modeType: "api" },
  { id: "ollama", get label() { return tr("Ollama (local)", "Ollama (本机离线)"); }, shortLabel: "Ollama", get badge() { return tr("Local", "本地"); }, modeType: "api", noKeyRequired: true }
];

const EFFORT_META = {
  none: { value: "none", label: "Off", shortTick: "Off", zh: "关闭", tone: "muted" },
  minimal: { value: "minimal", label: "Minimal", shortTick: "Min", zh: "极低", tone: "muted" },
  low: { value: "low", label: "Low", shortTick: "Low", zh: "低", tone: "low" },
  medium: { value: "medium", label: "Medium", shortTick: "Med", zh: "中", tone: "medium" },
  adaptive: { value: "adaptive", label: "Adaptive", shortTick: "Auto", zh: "自适应", tone: "medium" },
  high: { value: "high", label: "High", shortTick: "High", zh: "高", tone: "high" },
  enabled: { value: "enabled", label: "Always On", shortTick: "On", zh: "常开", tone: "high" },
  xhigh: { value: "xhigh", label: "Extra High", shortTick: "XHigh", zh: "极高", tone: "xhigh" },
  max: { value: "max", label: "Max", shortTick: "Max", zh: "最大", tone: "max" },
  ultra: { value: "ultra", label: "Ultra", shortTick: "Ultra", zh: "极限", tone: "ultra" }
};

const FALLBACK_CODEX_MODELS = [
  {
    value: "gpt-6.2-sol",
    label: "GPT-6.2 Sol",
    defaultEffort: "low",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "2x speed, increased usage"
  },
  {
    value: "gpt-6.2-astra",
    label: "GPT-6.2 Astra",
    defaultEffort: "low",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "2x speed, increased usage"
  },
  {
    value: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    defaultEffort: "low",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "1.5x speed"
  },
  {
    value: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    defaultEffort: "low",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "2x speed, increased usage"
  },
  {
    value: "gpt-6-astra",
    label: "GPT-6 Astra",
    defaultEffort: "medium",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "2x speed, increased usage"
  },
  {
    value: "gpt-6-sol",
    label: "GPT-6 Sol",
    defaultEffort: "medium",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "1.5x speed"
  },
  {
    value: "gpt-6-luna",
    label: "GPT-6 Luna",
    defaultEffort: "medium",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "1.5x speed"
  },
  {
    value: "gpt-5.6-luna",
    label: "GPT-5.6 Luna",
    defaultEffort: "medium",
    reasoningMode: "slider",
    levels: ["low", "medium", "high", "xhigh", "max"],
    supportsFastMode: true,
    fastTierId: "priority",
    fastDesc: "1.5x speed, increased usage"
  }
];

const STATIC_VENDOR_MODELS = {
  claude: [
    {
      value: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: false,
      get desc() { return tr("Coding and long-running agents · 1M", "旗舰编程与长程 Agent · 1M"); }
    },
    {
      value: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: false,
      get desc() { return tr("Balanced speed and reasoning · 1M", "速度与智能最佳均衡 · 1M"); }
    },
    {
      value: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: false,
      get desc() { return tr("Research and mathematics · 1M", "深度科研与数学推理 · 1M"); }
    },
    {
      value: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      defaultEffort: "low",
      reasoningMode: "slider",
      levels: ["low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Low latency · 1M", "超快低延迟 · 1M"); }
    }
  ],
  antigravity: [
    {
      value: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      get desc() { return tr("Flagship · 1M · Low–XHigh", "旗舰 1M · Low–XHigh"); }
    },
    {
      value: "gemini-4-neon",
      label: "Gemini 4 Neon",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      get desc() { return tr("Efficient reasoning · Low–XHigh", "高智能高效 · Low–XHigh"); }
    },
    {
      value: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      defaultEffort: "low",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      get desc() { return tr("Fast and lightweight · Low–XHigh", "高速轻量 · Low–XHigh"); }
    },
    {
      value: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["minimal", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Long-context Flash · Minimal–High", "长程 Flash · Minimal–High"); }
    },
    {
      value: "gemini-3.6-flash",
      label: "Gemini 3.6 Flash",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["minimal", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Multimodal · Minimal–High", "稳定多模态 · Minimal–High"); }
    },
    {
      value: "gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite",
      defaultEffort: "minimal",
      reasoningMode: "slider",
      levels: ["minimal", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Fast, low cost · Minimal–High", "超快低成本 · Minimal–High"); }
    },
    {
      value: "gemini-3.1-pro-preview",
      label: "Gemini 3.1 Pro Preview",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Pro reasoning preview · Low–High", "Pro 推理预览 · Low–High"); }
    }
  ],
  kimi: [
    {
      value: "kimi-k3.1-pro",
      label: "Kimi K3.1 Pro",
      reasoningMode: "toggle",
      defaultThinking: true,
      supportsFastMode: true,
      fastModelId: "kimi-k3.1-pro-highspeed",
      get fastDesc() { return tr("2–3× speed (highspeed)", "2–3× 极速版 (highspeed)"); },
      get desc() { return tr("3T flagship · 1M context · Reasoning toggle", "3T 旗舰 · 1M 上下文 · 思考开关"); }
    },
    {
      value: "kimi-k3.1-pro-highspeed",
      label: "Kimi K3.1 Pro Highspeed",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("K3.1 Pro · 2–3× speed", "K3.1 Pro 2–3× 极速版"); }
    },
    {
      value: "kimi-k3",
      label: "Kimi K3",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("2.8T flagship · 1M context", "2.8T 旗舰 · 1M 上下文"); }
    }
  ],
  deepseek: [
    {
      value: "deepseek-v4-pro",
      label: "DeepSeek V4 Pro",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["none", "low", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("V4 flagship · 1M · Off/Low/High/Max", "V4 旗舰 1M · Off/Low/High/Max"); }
    },
    {
      value: "deepseek-flash",
      label: "DeepSeek Flash",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["none", "low", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("V4.1 Flash · 1M · Fast multimodal", "V4.1 Flash 1M · 多模态高速"); }
    }
  ],
  glm: [
    {
      value: "glm-5.4",
      label: "GLM-5.4",
      defaultEffort: "max",
      reasoningMode: "slider",
      levels: ["low", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("Flagship reasoning · Low/High/Max", "旗舰推理 · Low/High/Max"); }
    },
    {
      value: "glm-5.3",
      label: "GLM-5.3",
      defaultEffort: "max",
      reasoningMode: "slider",
      levels: ["high", "max"],
      supportsFastMode: false,
      get desc() { return tr("Deep reasoning · High/Max", "深度推理 · High/Max"); }
    },
    {
      value: "glm-5.3-flash",
      label: "GLM-5.3 Flash",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["low", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("Fast reasoning · Low/High/Max", "极速推理 · Low/High/Max"); }
    },
    {
      value: "glm-5",
      label: "GLM-5",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("General purpose · Reasoning toggle", "通用旗舰 · 可开关思考"); }
    },
    {
      value: "glm-4.7",
      label: "GLM-4.7",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Coding · Reasoning toggle", "经典编程 · 可开关思考"); }
    }
  ],
  minimax: [
    {
      value: "MiniMax-M4",
      label: "MiniMax M4",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("2.74T flagship · Off–Max", "2.74T 旗舰 · Off–Max"); }
    },
    {
      value: "MiniMax-M3.1-Flash",
      label: "MiniMax M3.1 Flash",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high", "max"],
      supportsFastMode: false,
      get desc() { return tr("High speed · Off–Max", "极速版 · Off–Max"); }
    },
    {
      value: "MiniMax-M3",
      label: "MiniMax M3",
      defaultEffort: "adaptive",
      reasoningMode: "slider",
      levels: ["none", "adaptive", "enabled"],
      supportsFastMode: false,
      get desc() { return tr("1M multimodal · Off/Adaptive/On", "1M 多模态 · 关闭/自适应/开启"); }
    },
    {
      value: "MiniMax-M2.7",
      label: "MiniMax M2.7",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Engineering and agents · Reasoning toggle", "工程与 Agent · 思考开关"); }
    },
    {
      value: "MiniMax-M2.5",
      label: "MiniMax M2.5",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Legacy compatibility · Reasoning toggle", "经典兼容 · 思考开关"); }
    }
  ],
  qwen: [
    {
      value: "qwen4-max",
      label: "Qwen4 Max",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Alibaba flagship · Reasoning toggle", "阿里旗舰通用大模型 · 思考开关"); }
    },
    {
      value: "qwen3.8-max",
      label: "Qwen3.8 Max",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Reasoning and coding · Reasoning toggle", "复杂推理与工程编码 · 思考开关"); }
    },
    {
      value: "qwen3.7-plus",
      label: "Qwen3.7 Plus",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Long documents · Reasoning toggle", "高性价比长文本 · 思考开关"); }
    },
    {
      value: "qwen-plus",
      label: "Qwen Plus",
      reasoningMode: "toggle",
      defaultThinking: false,
      get desc() { return tr("Everyday tasks · Reasoning toggle", "平衡日常任务 · 思考开关"); }
    },
    {
      value: "qwen3.8-flash",
      label: "Qwen3.8 Flash",
      reasoningMode: "toggle",
      defaultThinking: false,
      get desc() { return tr("Fast responses · Reasoning toggle", "极速轻量响应 · 思考开关"); }
    }
  ],
  doubao: [
    {
      value: "doubao-seed-evolving",
      label: "Doubao Seed Evolving",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("1024K multimodal and coding · Reasoning toggle", "1024K 多模态与代码 Agent · 思考开关"); }
    },
    {
      value: "doubao-seed-2-1-pro-260915",
      label: "Doubao Seed 2.1 Pro",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("ByteDance multimodal · Reasoning toggle", "字节旗舰多模态推理 · 思考开关"); }
    },
    {
      value: "doubao-seed-2-1-lite-260915",
      label: "Doubao Seed 2.1 Lite",
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("High throughput · Reasoning toggle", "高并发轻量化推理 · 思考开关"); }
    },
    {
      value: "doubao-seed-2-1-turbo-260628",
      label: "Doubao Seed 2.1 Turbo",
      reasoningMode: "toggle",
      defaultThinking: false,
      get desc() { return tr("Fast, low cost · Reasoning toggle", "高速低成本主力 · 思考开关"); }
    }
  ],
  grok: [
    {
      value: "grok-4.7",
      label: "Grok 4.7",
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      get desc() { return tr("xAI multimodal · Low–Extra High", "xAI 旗舰多模态推理 · Low–Extra High"); }
    },
    {
      value: "grok-4.6",
      label: "Grok 4.6",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      get desc() { return tr("Engineering and search · Low–Extra High", "均衡工程与检索 · Low–Extra High"); }
    },
    {
      value: "grok-4-fast",
      label: "Grok 4 Fast",
      defaultEffort: "low",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("2M context · Off–High", "2M 超长上下文 · Off–High"); }
    }
  ],
  openrouter: [
    {
      value: "openrouter/auto",
      label: "OpenRouter Auto",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Automatic routing · Off–High", "智能聚合路由 · Off–High"); }
    },
    {
      value: "anthropic/claude-sonnet-5.5",
      label: "OR · Claude Sonnet 5.5",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Anthropic via OpenRouter", "聚合直连 Anthropic"); }
    },
    {
      value: "openai/gpt-6-astra",
      label: "OR · GPT-6 Astra",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("OpenAI via OpenRouter", "聚合直连 OpenAI"); }
    },
    {
      value: "google/gemini-3.5-pro",
      label: "OR · Gemini 3.5 Pro",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("Google via OpenRouter", "聚合直连 Google"); }
    },
    {
      value: "x-ai/grok-4.7",
      label: "OR · Grok 4.7",
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      get desc() { return tr("xAI via OpenRouter", "聚合直连 xAI"); }
    }
  ],
  ollama: [
    {
      value: "qwen3:32b",
      get label() { return tr("Qwen3 32B (local)", "Qwen3 32B (本地)"); },
      reasoningMode: "toggle",
      defaultThinking: true,
      get desc() { return tr("Local inference · Reasoning toggle", "本地隐私推理 · 思考开关"); }
    },
    {
      value: "deepseek-r1:14b",
      get label() { return tr("DeepSeek R1 14B (local)", "DeepSeek R1 14B (本地)"); },
      reasoningMode: "fixed-on",
      get desc() { return tr("Local inference · Reasoning always on", "本地常开深度推理"); }
    },
    {
      value: "llama4:scout",
      get label() { return tr("Llama 4 Scout (local)", "Llama 4 Scout (本地)"); },
      reasoningMode: "none",
      get desc() { return tr("Local inference · Long context", "本地长上下文主力"); }
    },
    {
      value: "gemma3:27b",
      get label() { return tr("Gemma 3 27B (local)", "Gemma 3 27B (本地)"); },
      reasoningMode: "none",
      get desc() { return tr("Lightweight local model", "本地轻量化通用模型"); }
    }
  ]
};

const MODEL_PRESETS = {
  codex: FALLBACK_CODEX_MODELS.map(({ value, label }) => ({ value, label })),
  claude: STATIC_VENDOR_MODELS.claude.map(({ value, label }) => ({ value, label })),
  antigravity: STATIC_VENDOR_MODELS.antigravity.map(({ value, label }) => ({ value, label })),
  kimi: STATIC_VENDOR_MODELS.kimi.map(({ value, label }) => ({ value, label })),
  deepseek: STATIC_VENDOR_MODELS.deepseek.map(({ value, label }) => ({ value, label })),
  glm: STATIC_VENDOR_MODELS.glm.map(({ value, label }) => ({ value, label })),
  minimax: STATIC_VENDOR_MODELS.minimax.map(({ value, label }) => ({ value, label })),
  qwen: STATIC_VENDOR_MODELS.qwen.map(({ value, label }) => ({ value, label })),
  doubao: STATIC_VENDOR_MODELS.doubao.map(({ value, label }) => ({ value, label })),
  grok: STATIC_VENDOR_MODELS.grok.map(({ value, label }) => ({ value, label })),
  openrouter: STATIC_VENDOR_MODELS.openrouter.map(({ value, label }) => ({ value, label })),
  get ollama() { return STATIC_VENDOR_MODELS.ollama.map(({ value, label }) => ({ value, label })); }
};

const REASONING_EFFORTS = [
  { value: "default", get label() { return tr("Default (config.toml)", "默认 (config.toml)"); }, get shortLabel() { return tr("Default", "默认"); } },
  { value: "none", label: "Off (none)", shortLabel: "Off" },
  { value: "minimal", label: "Minimal", shortLabel: "Minimal" },
  { value: "low", label: "Low", shortLabel: "Low" },
  { value: "medium", label: "Medium", shortLabel: "Medium" },
  { value: "high", label: "High", shortLabel: "High" },
  { value: "xhigh", label: "Extra High", shortLabel: "Extra High" },
  { value: "max", label: "Max", shortLabel: "Max" },
  { value: "ultra", label: "Ultra", shortLabel: "Ultra" }
];

const PERMISSION_MODES = [
  {
    value: "chat-only",
    get label() { return tr("Chat only", "纯聊天 (无文件)"); },
    get shortLabel() { return tr("Chat only", "纯聊天"); },
    icon: "message-square",
    get desc() { return tr("Disable workspace file tools", "不读写工作空间文件"); }
  },
  {
    value: "read-only",
    get label() { return tr("Read only", "只读模式"); },
    get shortLabel() { return tr("Read only", "只读"); },
    icon: "eye",
    get desc() { return tr("Allow reading and searching. Block changes.", "允许读取与检索，禁止修改"); }
  },
  {
    value: "workspace-ask",
    get label() { return tr("Confirm before writing", "读写 · 写前确认"); },
    get shortLabel() { return tr("Ask to write", "写前确认"); },
    icon: "file-pen",
    get desc() { return tr("Review each file write before it runs", "写入文件或改笔记前弹窗确认"); }
  },
  {
    value: "workspace-write",
    get label() { return tr("Workspace write", "工作区读写"); },
    get shortLabel() { return tr("Workspace write", "工作区读写"); },
    icon: "shield-check",
    get desc() { return tr("Allow automatic reads and writes in the workspace", "可在当前工作空间自动读写"); }
  },
  {
    value: "full-access",
    get label() { return tr("Full access", "完全访问"); },
    get shortLabel() { return tr("Full access", "完全访问"); },
    icon: "shield-alert",
    get desc() { return tr("Allow file writes and, with a CLI, potentially unrestricted commands", "高权限模式，允许完整命令与写入"); }
  }
];

const DEFAULT_SETTINGS = {
  language: "auto",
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

function mergeSettings(saved) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!saved || typeof saved !== "object") return base;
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
        base.conversationsByVendor[k] = deduplicateLocalConversations(saved.conversationsByVendor[k]);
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

function getVendorMeta(vendorId) {
  return VENDORS.find((v) => v.id === vendorId) || VENDORS[0];
}

function stripWindowsExtendedPrefix(p) {
  return String(p || "").replace(/^\\\\\?\\/, "");
}

function normalizePathForCompare(p) {
  return stripWindowsExtendedPrefix(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

// Stop walking as soon as the caller has enough matches. Skip protected
// folders before inspecting their children.
function* markdownInFolder(folder, configDir, stopped) {
  for (const child of folder.children) {
    if (stopped()) return;
    if (protectedFolder(child.name || path.basename(child.path), configDir)) continue;
    if (Array.isArray(child.children)) {
      yield* markdownInFolder(child, configDir, stopped);
    } else if (child.extension?.toLowerCase() === "md") {
      yield child;
    }
  }
}

async function copyReply(text) {
  try {
    await navigator.clipboard.writeText(text);
    new Notice(tr("Copied to clipboard", "已复制到剪贴板"));
    return true;
  } catch {
    new Notice(tr("Copy failed. Select the reply and copy it manually.", "复制失败，请选中回复后手动复制。"));
    return false;
  }
}

function protectedFolder(name, configDir) {
  // Also protect the stock config directory when exploring another vault as a folder.
  return /^(?:\.git|\.obsidian)$/i.test(name) ||
    Boolean(configDir && String(name).toLowerCase() === configDir.toLowerCase());
}

function resolvePathInsideRoot(rootDir, rawRelPath, configDir) {
  if (!rootDir || typeof rootDir !== "string") {
    return { ok: false, error: tr("No workspace selected", "工作空间目录未配置") };
  }
  if (!rawRelPath || typeof rawRelPath !== "string") {
    return { ok: false, error: tr("Enter a path", "路径不能为空") };
  }
  const cleaned = rawRelPath.replace(/\\/g, "/").trim();
  if (!cleaned) return { ok: false, error: tr("Enter a path", "路径不能为空") };
  if (/[:\0]/.test(cleaned) || cleaned.startsWith("/")) {
    return { ok: false, error: tr("Use a relative path inside the selected workspace", "只允许当前工作空间内的相对路径，禁止绝对路径") };
  }
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === ".." || p === ".")) {
    return { ok: false, error: tr("Path segments \".\" and \"..\" are not allowed", "禁止使用 .. 或 . 越界路径") };
  }
  if (parts.some(name => protectedFolder(name, configDir))) {
    return { ok: false, error: tr("Access to configuration and Git folders is blocked", "禁止访问配置目录和 Git 目录") };
  }

  const rootAbs = path.resolve(rootDir);
  const targetAbs = path.resolve(rootAbs, ...parts);
  const relFromRoot = path.relative(rootAbs, targetAbs);
  if (!relFromRoot || relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    return { ok: false, error: tr("The target is outside the selected workspace", "目标路径超出当前工作空间边界") };
  }

  return {
    ok: true,
    relPath: normalizePath(parts.join("/")),
    absPath: targetAbs
  };
}

function formatCodexDisplayName(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s
    .replace(/^gpt-/i, "GPT-")
    .replace(/(GPT-[0-9]+(?:\.[0-9]+)*)-([A-Za-z])/g, "$1 $2");
}

function readCodexConfigDefaults() {
  const cfgPath = path.join(os.homedir(), ".codex", "config.toml");
  const out = { model: "", reasoningEffort: "", serviceTier: "default", fastMode: false };
  if (!fs.existsSync(cfgPath)) return out;
  try {
    const raw = fs.readFileSync(cfgPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("[")) break;
      if (!trimmed || trimmed.startsWith("#")) continue;
      const mModel = trimmed.match(/^model\s*=\s*"([^"]+)"/);
      if (mModel) out.model = mModel[1].trim();
      const mEffort = trimmed.match(/^model_reasoning_effort\s*=\s*"([^"]+)"/);
      if (mEffort) out.reasoningEffort = mEffort[1].trim();
      const mTier = trimmed.match(/^service_tier\s*=\s*"([^"]+)"/);
      if (mTier) {
        out.serviceTier = mTier[1].trim();
        out.fastMode = out.serviceTier === "fast" || out.serviceTier === "priority";
      }
    }
  } catch (_) { /* Keep the defaults if the CLI config is unavailable. */ }
  return out;
}

function readCodexModelsCatalog() {
  const codexDir = path.join(os.homedir(), ".codex");
  const candidates = [
    path.join(codexDir, "models_cache.json"),
    path.join(codexDir, "models_cache.codex_work_desktop.json")
  ];

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const rawList = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.models) ? parsed.models : [];
      const mapped = rawList
        .filter((m) => m && (m.slug || m.id) && m.visibility !== "hide")
        .sort((a, b) => Number(a.priority ?? 999) - Number(b.priority ?? 999))
        .map((m) => {
          const slug = String(m.slug || m.id).trim();
          const levels = Array.isArray(m.supported_reasoning_levels)
            ? m.supported_reasoning_levels
                .map((item) => (typeof item === "string" ? item : item && item.effort))
                .filter(Boolean)
            : [];
          const tiers = Array.isArray(m.service_tiers) ? m.service_tiers : [];
          const firstMeta = levels.length > 0 ? EFFORT_META[levels[0]] : null;
          const lastMeta = levels.length > 0 ? EFFORT_META[levels[levels.length - 1]] : null;
          return {
            value: slug,
            label: formatCodexDisplayName(m.display_name || slug),
            defaultEffort: m.default_reasoning_level || levels[0] || "medium",
            reasoningMode: levels.length > 0 ? "slider" : "none",
            levels,
            contextWindow: Number(m.context_window || 0),
            supportsFastMode: tiers.length > 0,
            fastTierId: (tiers[0] && tiers[0].id) || "priority",
            fastDesc: (tiers[0] && tiers[0].description) || "Fast mode",
            desc:
              firstMeta && lastMeta
                ? `${firstMeta.label}–${lastMeta.label}${tiers.length > 0 ? " · Fast" : ""}`
                : ""
          };
        });
      if (mapped.length > 0) return mapped;
    } catch (_) { /* Try the next model catalog. */ }
  }

  return FALLBACK_CODEX_MODELS.map((m) => ({
    ...m,
    desc: `${EFFORT_META[m.levels[0]]?.label || m.levels[0]}–${EFFORT_META[m.levels[m.levels.length - 1]]?.label || m.levels[m.levels.length - 1]} · Fast`
  }));
}

function buildDynamicModelSpec(vendorId, id, source) {
  const isCustom = source === "custom";
  const isSynced = source === "synced";
  const badgeLabel = isCustom ? tr("Custom", "自定义") : tr("Synced", "同步");
  if (vendorId === "codex") {
    return {
      value: id,
      label: formatCodexDisplayName(id),
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["low", "medium", "high", "xhigh", "max", "ultra"],
      supportsFastMode: true,
      fastTierId: "priority",
      fastDesc: "Fast mode",
      isCustom,
      isSynced,
      desc: tr("{0} Codex model", "{0} Codex 模型", badgeLabel)
    };
  }
  if (vendorId === "claude") {
    const isHaiku = /haiku/i.test(id);
    return {
      value: id,
      label: id,
      defaultEffort: isHaiku ? "low" : "medium",
      reasoningMode: "slider",
      levels: isHaiku ? ["low", "medium", "high"] : ["low", "medium", "high", "xhigh", "max"],
      supportsFastMode: false,
      isCustom,
      isSynced,
      desc: tr("{0} Claude model", "{0} Claude 模型", badgeLabel)
    };
  }
  if (vendorId === "antigravity") {
    const isFlash3 = /3\.[5-8]/.test(id) || /flash/i.test(id);
    return {
      value: id,
      label: id,
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: isFlash3 ? ["minimal", "low", "medium", "high"] : ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      isCustom,
      isSynced,
      desc: tr("{0} Gemini model", "{0} Gemini 模型", badgeLabel)
    };
  }
  if (vendorId === "deepseek") {
    if (/reasoner/i.test(id)) {
      return { value: id, label: id, reasoningMode: "fixed-on", isCustom, isSynced, desc: tr("{0} reasoning model", "{0} 推理模型", badgeLabel) };
    }
    return {
      value: id,
      label: id,
      defaultEffort: "high",
      reasoningMode: "slider",
      levels: ["none", "low", "high", "max"],
      supportsFastMode: false,
      isCustom,
      isSynced,
      desc: tr("{0} DeepSeek model", "{0} DeepSeek 模型", badgeLabel)
    };
  }
  if (vendorId === "glm") {
    if (/glm-5\.[2-9]/i.test(id)) {
      return {
        value: id,
        label: id,
        defaultEffort: "high",
        reasoningMode: "slider",
        levels: ["low", "high", "max"],
        supportsFastMode: false,
        isCustom,
        isSynced,
        desc: tr("{0} GLM reasoning model", "{0} 智谱推理模型", badgeLabel)
      };
    }
    return {
      value: id,
      label: id,
      reasoningMode: "toggle",
      defaultThinking: true,
      isCustom,
      isSynced,
      desc: tr("{0} GLM model · Reasoning toggle", "{0} GLM 模型 · 思考开关", badgeLabel)
    };
  }
  if (vendorId === "minimax") {
    if (/m3\.1|m4/i.test(id)) {
      return {
        value: id,
        label: id,
        defaultEffort: "high",
        reasoningMode: "slider",
        levels: ["none", "low", "medium", "high", "max"],
        supportsFastMode: false,
        isCustom,
        isSynced,
        desc: tr("{0} MiniMax model", "{0} MiniMax 模型", badgeLabel)
      };
    }
    if (/m3/i.test(id)) {
      return {
        value: id,
        label: id,
        defaultEffort: "adaptive",
        reasoningMode: "slider",
        levels: ["none", "adaptive", "enabled"],
        supportsFastMode: false,
        isCustom,
        isSynced,
        desc: tr("{0} MiniMax model", "{0} MiniMax 模型", badgeLabel)
      };
    }
    return {
      value: id,
      label: id,
      reasoningMode: "toggle",
      defaultThinking: true,
      isCustom,
      isSynced,
      desc: tr("{0} MiniMax model", "{0} MiniMax 模型", badgeLabel)
    };
  }
  if (vendorId === "qwen") {
    return {
      value: id,
      label: id,
      reasoningMode: "toggle",
      defaultThinking: !/flash/i.test(id),
      isCustom,
      isSynced,
      desc: tr("{0} Qwen model · Reasoning toggle", "{0} Qwen 模型 · 思考开关", badgeLabel)
    };
  }
  if (vendorId === "doubao") {
    return {
      value: id,
      label: id,
      reasoningMode: "toggle",
      defaultThinking: !/turbo/i.test(id),
      isCustom,
      isSynced,
      desc: tr("{0} Doubao model · Reasoning toggle", "{0} 豆包模型 · 思考开关", badgeLabel)
    };
  }
  if (vendorId === "grok") {
    const isFast = /fast/i.test(id);
    return {
      value: id,
      label: id,
      defaultEffort: isFast ? "low" : "medium",
      reasoningMode: "slider",
      levels: isFast ? ["none", "low", "medium", "high"] : ["low", "medium", "high", "xhigh"],
      supportsFastMode: false,
      isCustom,
      isSynced,
      desc: tr("{0} xAI model", "{0} xAI 模型", badgeLabel)
    };
  }
  if (vendorId === "openrouter") {
    return {
      value: id,
      label: id,
      defaultEffort: "medium",
      reasoningMode: "slider",
      levels: ["none", "low", "medium", "high"],
      supportsFastMode: false,
      isCustom,
      isSynced,
      desc: tr("{0} OpenRouter model", "{0} OpenRouter 模型", badgeLabel)
    };
  }
  if (vendorId === "ollama") {
    if (/r1|qwq|thinking/i.test(id)) {
      return { value: id, label: id, reasoningMode: "fixed-on", isCustom, isSynced, desc: tr("{0} local reasoning model", "{0} 本地推理模型", badgeLabel) };
    }
    if (/qwen3/i.test(id)) {
      return { value: id, label: id, reasoningMode: "toggle", defaultThinking: true, isCustom, isSynced, desc: tr("{0} local model · Reasoning toggle", "{0} 本地模型 · 思考开关", badgeLabel) };
    }
    return { value: id, label: id, reasoningMode: "none", isCustom, isSynced, desc: tr("{0} local Ollama model", "{0} 本地 Ollama 模型", badgeLabel) };
  }
  return {
    value: id,
    label: id,
    reasoningMode: "toggle",
    defaultThinking: true,
    isCustom,
    isSynced,
    desc: tr("{0} model · Reasoning toggle", "{0}模型 · 支持思考开关", badgeLabel)
  };
}

function resolveModelContextWindow(vendorId, modelId, codexCatalog, reportedWindow) {
  const rep = Number(reportedWindow || 0);
  if (Number.isFinite(rep) && rep > 0) return Math.round(rep);

  const id = String(modelId || "").trim();
  if (Array.isArray(codexCatalog)) {
    const found = codexCatalog.find((m) => m && m.value === id && Number(m.contextWindow) > 0);
    if (found) return Number(found.contextWindow);
  }

  if (vendorId === "antigravity") return 1000000;
  if (vendorId === "claude") return /5-5|5-2|1m/i.test(id) ? 1000000 : 200000;
  if (vendorId === "codex") return /sol|terra/i.test(id) ? 500000 : 272000;
  if (vendorId === "kimi") return /256k/i.test(id) ? 256000 : 1000000;
  if (vendorId === "deepseek") return /v4|flash/i.test(id) ? 1000000 : 128000;
  if (vendorId === "grok") return /fast/i.test(id) ? 2000000 : 256000;
  if (vendorId === "minimax") return /m3|m4/i.test(id) ? 1000000 : 256000;
  if (vendorId === "doubao") return /seed/i.test(id) ? 1000000 : 256000;
  if (vendorId === "glm") return 200000;
  if (vendorId === "qwen") return 256000;
  return 128000;
}

function estimateTokensFromText(text) {
  const s = String(text || "");
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e80) cjk++;
  }
  const nonCjk = s.length - cjk;
  return Math.max(1, Math.round(cjk / 1.5 + nonCjk / 4));
}

function formatCompactCount(num) {
  const n = Number(num || 0);
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1000000) {
    const v = n / 1000000;
    return v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)}M` : `${v.toFixed(1)}M`;
  }
  if (n >= 1000) {
    const v = n / 1000;
    return v >= 100 ? `${Math.round(v)}K` : `${v.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(n));
}

function formatTokenSpeed(tps) {
  const v = Number(tps || 0);
  if (!Number.isFinite(v) || v <= 0) return "--";
  if (v >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k/s`;
  if (v >= 100) return `${Math.round(v)}/s`;
  return `${v.toFixed(1).replace(/\.0$/, "")}/s`;
}

function buildTurnTelemetry({
  vendorId,
  modelId,
  codexCatalog,
  inputTokens = 0,
  cacheReadTokens = 0,
  cacheIncludedInInput = false,
  outputTokens = 0,
  reasoningTokens = 0,
  contextWindow = 0,
  startMs = 0,
  firstTokenMs = 0,
  endMs = 0,
  estimated = false
} = {}) {
  const inTok = Math.max(0, Math.round(Number(inputTokens) || 0));
  const cacheTok = Math.max(0, Math.round(Number(cacheReadTokens) || 0));
  const outTok = Math.max(0, Math.round(Number(outputTokens) || 0));
  const reasonTok = Math.max(0, Math.round(Number(reasoningTokens) || 0));
  const ctxUsed = cacheIncludedInInput ? inTok : inTok + cacheTok;
  const ctxMax = resolveModelContextWindow(vendorId, modelId, codexCatalog, contextWindow);
  const ctxPct = ctxMax > 0 ? Math.min(100, Math.max(0, (ctxUsed / ctxMax) * 100)) : 0;

  const sMs = Number(startMs || 0);
  const fMs = Number(firstTokenMs || 0);
  const eMs = Number(endMs || 0);
  const durationSec = sMs > 0 && eMs > sMs ? Math.max(0.05, (eMs - sMs) / 1000) : 0;
  const ttftSec = sMs > 0 && fMs > sMs ? Math.max(0.05, (fMs - sMs) / 1000) : 0;
  const genSec = sMs > 0 && fMs > sMs && eMs > fMs ? Math.max(0.05, (eMs - fMs) / 1000) : durationSec;

  const outTokPerSec = genSec > 0 && outTok > 0 ? Math.min(9999, outTok / genSec) : 0;
  const inDenom = ttftSec > 0 ? ttftSec : durationSec;
  const inTokPerSec = inDenom > 0 && ctxUsed > 0 ? Math.min(999999, ctxUsed / inDenom) : 0;

  return {
    modelId: String(modelId || ""),
    inputTokens: inTok,
    cacheReadTokens: cacheTok,
    outputTokens: outTok,
    reasoningTokens: reasonTok,
    ctxUsed,
    ctxMax,
    ctxPct,
    durationSec,
    ttftSec,
    outTokPerSec,
    inTokPerSec,
    estimated: Boolean(estimated),
    updatedAt: eMs || Date.now()
  };
}

function getVendorCatalog(vendorId, codexCatalog, customModels, syncedModels) {
  const baseList =
    vendorId === "codex"
      ? Array.isArray(codexCatalog) && codexCatalog.length > 0
        ? codexCatalog
        : FALLBACK_CODEX_MODELS
      : STATIC_VENDOR_MODELS[vendorId] || [];

  const list = baseList.map((m) => ({ ...m }));
  const seen = new Set(list.map((m) => m.value));

  for (const rawId of syncedModels || []) {
    const id = String(rawId || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push(buildDynamicModelSpec(vendorId, id, "synced"));
  }

  for (const rawId of customModels || []) {
    const id = String(rawId || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push(buildDynamicModelSpec(vendorId, id, "custom"));
  }
  return list;
}

function clampEffortToLevels(requested, levels, preferredDefault) {
  if (!Array.isArray(levels) || levels.length === 0) return "";
  if (requested && requested !== "default" && levels.includes(requested)) return requested;
  if (preferredDefault && levels.includes(preferredDefault)) return preferredDefault;
  return levels[0];
}

function resolveActiveModelProfile(vendorId, settings, codexCatalog, codexDefaults) {
  const cfg = (settings && settings.vendors && settings.vendors[vendorId]) || {};
  const customList =
    (settings && settings.customModelsByVendor && settings.customModelsByVendor[vendorId]) || [];
  const syncedList =
    (settings && settings.syncedModelsByVendor && settings.syncedModelsByVendor[vendorId]) || [];
  const catalog = getVendorCatalog(vendorId, codexCatalog, customList, syncedList);

  let modelId = (cfg.model || "").trim();
  if (!modelId) {
    if (vendorId === "codex" && codexDefaults && codexDefaults.model) {
      modelId = codexDefaults.model;
    } else if (catalog.length > 0) {
      modelId = catalog[0].value;
    }
  }

  let modelSpec = catalog.find((m) => m.value === modelId);
  if (!modelSpec) {
    modelSpec = modelId ? buildDynamicModelSpec(vendorId, modelId, "custom") : {
      value: "",
      label: tr("Default model", "默认模型"),
      reasoningMode: "none",
      levels: [],
      supportsFastMode: false
    };
  }

  const reasoningMode = modelSpec.reasoningMode || "none";
  const levels = Array.isArray(modelSpec.levels) ? modelSpec.levels : [];
  let effectiveEffort = "";
  let effortMeta = null;
  let thinkingEnabled = false;
  let fastMode = false;
  let stateText = "";
  let stateTone = "";

  if (reasoningMode === "slider" && levels.length > 0) {
    const rawEffort =
      (cfg.reasoningEffort && cfg.reasoningEffort.trim()) ||
      (vendorId === "codex" && codexDefaults && codexDefaults.reasoningEffort) ||
      (vendorId === "codex" && settings && settings.reasoningEffort !== "default" ? settings.reasoningEffort : "") ||
      modelSpec.defaultEffort;
    effectiveEffort = clampEffortToLevels(rawEffort, levels, modelSpec.defaultEffort);
    effortMeta = EFFORT_META[effectiveEffort] || {
      value: effectiveEffort,
      label: effectiveEffort,
      shortTick: effectiveEffort,
      zh: effectiveEffort,
      tone: "medium"
    };
    stateText = effortMeta.label;
    stateTone = effortMeta.tone;
  } else if (reasoningMode === "toggle") {
    thinkingEnabled =
      typeof cfg.thinkingEnabled === "boolean" ? cfg.thinkingEnabled : Boolean(modelSpec.defaultThinking);
    stateText = thinkingEnabled ? tr("Deep reasoning", "深度思考") : tr("Standard", "标准");
    stateTone = thinkingEnabled ? "high" : "muted";
  } else if (reasoningMode === "fixed-on") {
    thinkingEnabled = true;
    stateText = tr("Reasoning", "推理");
    stateTone = "high";
  }

  if (modelSpec.supportsFastMode) {
    fastMode =
      typeof cfg.fastMode === "boolean"
        ? cfg.fastMode
        : Boolean(vendorId === "codex" && codexDefaults && codexDefaults.fastMode);
  }

  return {
    vendorId,
    modelId,
    modelLabel: modelSpec.label || modelId,
    modelSpec,
    reasoningMode,
    levels,
    effectiveEffort,
    effortMeta,
    thinkingEnabled,
    supportsFastMode: Boolean(modelSpec.supportsFastMode),
    fastMode,
    fastTierId: modelSpec.fastTierId || "priority",
    fastDesc: modelSpec.fastDesc || "Fast mode",
    stateText,
    stateTone,
    catalog
  };
}

function parseExtensionVersionParts(dirName) {
  const m = /^openai\.chatgpt-(\d+(?:\.\d+)*)/.exec(dirName || "");
  if (!m) return [];
  return m[1].split(".").map((n) => Number.parseInt(n, 10) || 0);
}

function compareDescVersionNames(a, b) {
  const pa = parseExtensionVersionParts(a);
  const pb = parseExtensionVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

// Pass argv directly whenever possible. Only literal, individually quoted
// arguments can go through a Windows batch file.
function cliLaunch(bin, args, env) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(bin)) return { bin, args };
  const npmDir = env.APPDATA && path.join(env.APPDATA, "npm");
  if (npmDir && path.resolve(bin).toLowerCase() === path.join(npmDir, "codex.cmd").toLowerCase()) {
    const entry = path.join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.js");
    const node = [npmDir, ...(env.PATH || "").split(";")].filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, "node.exe")).find(file => fs.existsSync(file) && fs.statSync(file).isFile());
    if (node && fs.existsSync(entry)) return { bin: node, args: [entry, ...args] };
  }
  const values = [bin, ...args].map(String);
  if (values.some(value => /[\p{Cc}"%!&|<>^()]/u.test(value))) {
    throw new Error(tr("Unsafe batch arguments. Choose the CLI executable.", "批处理参数不安全，请选择 CLI 可执行文件。"));
  }
  const command = values.map(value => '"' + value + '"').join(" ");
  return {
    bin: path.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"),
    args: ["/d", "/v:off", "/s", "/c", '"' + command + '"'],
    windowsVerbatimArguments: true
  };
}

function resolveCodexBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom) return custom;
  if (process.platform === "win32") {
    // Prefer the standalone CLI the user updates via npm. Run the native binary
    // directly so cmd.exe does not reinterpret paths or quoted TOML values.
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const npmDir = path.join(appData, "npm");
    const npmCmd = path.join(npmDir, "codex.cmd");
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    const pkg = `codex-win32-${process.arch}`;
    const npmScope = path.join(npmDir, "node_modules", "@openai");
    const cliDir = path.join(npmScope, "codex");
    for (const root of [path.join(cliDir, "node_modules", "@openai", pkg), path.join(npmScope, pkg), cliDir]) {
      const exe = path.join(root, "vendor", `${arch}-pc-windows-msvc`, "bin", "codex.exe");
      if (fs.existsSync(exe)) return exe;
    }

    const extRoot = path.join(os.homedir(), ".vscode", "extensions");
    try {
      if (fs.existsSync(extRoot)) {
        const candidates = fs
          .readdirSync(extRoot, { withFileTypes: true })
          .filter((ent) => ent.isDirectory() && !ent.name.startsWith(".") && ent.name.startsWith("openai.chatgpt-"))
          .map((ent) => ({
            name: ent.name,
            exePath: path.join(extRoot, ent.name, "bin", "windows-x86_64", "codex.exe")
          }))
          .filter((item) => fs.existsSync(item.exePath))
          .sort((a, b) => compareDescVersionNames(a.name, b.name));
        if (candidates.length > 0) return candidates[0].exePath;
      }
    } catch {
      // Ignore extension scan failures and fall back to npm codex.cmd
    }
    if (fs.existsSync(npmCmd)) return npmCmd;
  }
  return "codex";
}

function resolveAgyBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom && (custom !== "agy" || path.isAbsolute(custom))) return custom;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join(localAppData, "agy", "bin", "agy.exe"),
      path.join(os.homedir(), ".local", "bin", "agy.exe"),
      path.join(os.homedir(), ".gemini", "antigravity", "bin", "agy.exe")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } else {
    const localBin = path.join(os.homedir(), ".local", "bin", "agy");
    if (fs.existsSync(localBin)) return localBin;
  }
  return custom || "agy";
}

function resolveKimiBinary(configuredPath) {
  const custom = (configuredPath || "").trim();
  if (custom && (custom !== "kimi" || path.isAbsolute(custom))) return custom;
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join(os.homedir(), ".kimi-code", "bin", "kimi.exe"),
      path.join(os.homedir(), ".kimi-code", "kimi.exe"),
      path.join(localAppData, "Programs", "kimi", "kimi.exe"),
      path.join(os.homedir(), ".local", "bin", "kimi.exe"),
      path.join(appData, "npm", "kimi.cmd")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } else {
    const candidates = [
      path.join(os.homedir(), ".kimi-code", "bin", "kimi"),
      path.join(os.homedir(), ".local", "bin", "kimi")
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return custom || "kimi";
}

function mapAgyCliModelId(modelId) {
  const m = String(modelId || "").trim();
  if (!m) return "";
  if (
    /^gemini-4-(neon|carbon|hydrogen)(?:-(low|medium|high|xhigh|max))?$/i.test(m) ||
    /^gemini-pro-orchestrator/i.test(m) ||
    /^claude-(opus|sonnet)-5-5(?:-(low|medium|high))?$/i.test(m)
  ) {
    return m;
  }
  return "";
}

function mapKimiCliModelId(modelId) {
  const m = String(modelId || "").trim();
  if (!m) return "";
  if (m.startsWith("kimi-code/")) return m;
  if (m === "kimi-k3.1-pro") return "kimi-code/k3.1-pro";
  if (m === "kimi-k3.1-pro-highspeed") return "kimi-code/k3.1-pro-highspeed";
  if (m === "kimi-k3") return "kimi-code/k3";
  if (m === "kimi-k3-256k") return "kimi-code/k3-256k";
  return m;
}

function buildAgyArgs({
  prompt,
  model,
  reasoningEffort,
  permissionMode,
  sessionId,
  outputFormat = "stream-json"
}) {
  const args = [];
  if (sessionId) {
    args.push("--conversation", sessionId);
  }
  const cliModel = mapAgyCliModelId(model);
  if (cliModel) {
    args.push("--model", cliModel);
  }
  if (reasoningEffort && reasoningEffort !== "default") {
    const mappedEffort = reasoningEffort === "minimal" ? "low" : reasoningEffort;
    if (["low", "medium", "high", "xhigh", "max"].includes(mappedEffort)) {
      args.push("--effort", mappedEffort);
    }
  }
  if (permissionMode === "workspace-write") {
    args.push("--mode", "accept-edits");
  } else if (permissionMode !== "full-access") {
    args.push("--mode", "plan");
  } else if (permissionMode === "full-access") {
    args.push("--dangerously-skip-permissions");
  }
  args.push("-p", prompt || "", "--output-format", outputFormat || "stream-json");
  return args;
}

function buildKimiArgs({
  permissionMode = "read-only",
  prompt,
  model,
  sessionId,
  outputFormat = "stream-json"
}) {
  const args = [];
  if (permissionMode !== "workspace-write" && permissionMode !== "full-access") args.push("--plan");
  if (sessionId) {
    args.push("--session", sessionId);
  }
  const cliModel = mapKimiCliModelId(model);
  if (cliModel) {
    args.push("-m", cliModel);
  }
  args.push("-p", prompt || "", "--output-format", outputFormat || "stream-json");
  return args;
}

function permissionToCodexSandbox(permissionMode) {
  if (permissionMode === "full-access") return "danger-full-access";
  return permissionMode === "workspace-write" ? "workspace-write" : "read-only";
}

function buildCodexArgs({
  workspacePath,
  sessionId,
  model,
  reasoningEffort,
  fastMode,
  fastTierId,
  permissionMode,
  imagePaths,
  tmpOut
}) {
  const sandbox = permissionToCodexSandbox(permissionMode);
  const args = ["exec"];

  if (sessionId) {
    args.push(
      "resume",
      "--skip-git-repo-check",
      "-c",
      `sandbox_mode="${sandbox}"`,
      "--json",
      "-o",
      tmpOut
    );
    if (model && model.trim()) args.push("-m", model.trim());
    if (reasoningEffort && reasoningEffort !== "default") {
      args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
    }
    if (fastMode === true) {
      args.push("-c", `service_tier="${fastTierId || "priority"}"`);
    } else if (fastMode === false) {
      args.push("-c", 'service_tier="default"');
    }
    for (const imgPath of imagePaths || []) {
      if (imgPath && fs.existsSync(imgPath)) {
        args.push("-i", imgPath);
      }
    }
    args.push(sessionId, "-");
  } else {
    args.push(
      "-C",
      workspacePath,
      "--skip-git-repo-check",
      "-s",
      sandbox,
      "--json",
      "-o",
      tmpOut
    );
    if (model && model.trim()) args.push("-m", model.trim());
    if (reasoningEffort && reasoningEffort !== "default") {
      args.push("-c", `model_reasoning_effort="${reasoningEffort}"`);
    }
    if (fastMode === true) {
      args.push("-c", `service_tier="${fastTierId || "priority"}"`);
    } else if (fastMode === false) {
      args.push("-c", 'service_tier="default"');
    }
    for (const imgPath of imagePaths || []) {
      if (imgPath && fs.existsSync(imgPath)) {
        args.push("-i", imgPath);
      }
    }
    args.push("-");
  }
  return args;
}

const WORKSPACE_TOOLS_DEF = [
  {
    type: "function",
    function: {
      name: "list_files",
      get description() { return tr("List files and subdirectories in a workspace folder. Defaults to the workspace root.", "列出当前工作空间指定目录下的文件与子目录（默认列出根目录）"); },
      parameters: {
        type: "object",
        properties: {
          folder: { type: "string", get description() { return tr("Relative directory path. Use an empty string for the workspace root.", "工作空间内相对目录路径，空字符串表示根目录"); } }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read_file",
      get description() { return tr("Read the contents of a Markdown or text file in the workspace.", "读取当前工作空间中指定 Markdown 或文本文件的内容"); },
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", get description() { return tr("Relative file path, e.g. Home.md", "工作空间内相对文件路径，如 主页.md"); } }
        },
        required: ["path"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "search_files",
      get description() { return tr("Search paths and contents of Markdown and text files in this workspace.", "按关键词搜索当前工作空间中的所有文本/Markdown 文件路径与内容"); },
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", get description() { return tr("Search term", "搜索关键词"); } },
          folder: { type: "string", get description() { return tr("Optional relative folder to narrow the search.", "限定搜索范围的相对目录（可选）。"); } }
        },
        required: ["query"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "write_file",
      get description() { return tr("Create or update a workspace file outside configuration and Git folders.", "在工作空间中创建或更新文件，配置目录和 Git 目录除外。"); },
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", get description() { return tr("Relative path, e.g. Projects/New note.md", "目标相对路径，如 30-知识库/新笔记.md"); } },
          content: { type: "string", get description() { return tr("Complete file contents", "完整文件内容"); } }
        },
        required: ["path", "content"]
      }
    }
  }
];

const ASK_USER_QUESTION_TOOL = {
  type: "function",
  function: {
    name: "ask_user_question",
    get description() { return tr("Ask the user to choose between options when a decision, preference, or more information is needed.", "当存在方案分支、偏好取舍或信息不足时，向用户展示可点击的交互式选项卡片获取回答。"); },
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", get description() { return tr("Question for the user", "要向用户确认的问题"); } },
        multi_select: { type: "boolean", get description() { return tr("Allow multiple selections. Defaults to false.", "是否允许多选，默认 false"); } },
        options: {
          type: "array",
          get description() { return tr("Two to six selectable options", "2 到 6 个可点击候选项"); },
          items: {
            type: "object",
            properties: {
              label: { type: "string", get description() { return tr("Short option label", "选项短标题"); } },
              description: { type: "string", get description() { return tr("Optional details", "补充说明（可选）"); } }
            },
            required: ["label"]
          }
        }
      },
      required: ["question", "options"]
    }
  }
};

function getToolsForPermissionMode(permissionMode) {
  if (permissionMode === "chat-only" || !PERMISSION_MODES.some((p) => p.value === permissionMode)) return [];
  if (permissionMode === "read-only") {
    return WORKSPACE_TOOLS_DEF.filter((t) => t.function.name !== "write_file");
  }
  return WORKSPACE_TOOLS_DEF;
}

function getAgentToolsForPermissionMode(permissionMode) {
  return [...getToolsForPermissionMode(permissionMode), ASK_USER_QUESTION_TOOL];
}

function normalizeSingleQuestionItem(item) {
  if (!item || typeof item !== "object") return null;
  const q = String(item.question || item.title || item.prompt || "").trim();
  const rawOpts = Array.isArray(item.options) ? item.options : [];
  const options = rawOpts
    .map((o) => {
      let lbl = "";
      let desc = "";
      if (typeof o === "string") {
        lbl = o.trim();
      } else if (o && typeof o === "object") {
        lbl = String(o.label || o.title || o.text || "").trim();
        desc = o.description ? String(o.description).trim() : "";
      }
      if (!lbl) return "";
      let recommended = Boolean(o && typeof o === "object" && o.recommended);
      const recPrefix = lbl.match(/^\s*(?:\(Recommended\)|（推荐）|\[推荐\])\s*/i);
      if (recPrefix) {
        recommended = true;
        lbl = lbl.slice(recPrefix[0].length).trim();
      }
      return { label: lbl, ...(desc ? { description: desc } : {}), ...(recommended ? { recommended: true } : {}) };
    })
    .filter(Boolean);
  if (!q || options.length === 0) return null;
  return {
    question: q,
    options,
    multi_select: Boolean(item.multi_select ?? item.is_multi_select)
  };
}

function normalizeQuestionSpec(raw) {
  if (!raw || typeof raw !== "object") return null;
  let items = [];
  if (typeof raw.questions === "string") {
    try {
      const parsedQuestions = JSON.parse(raw.questions);
      if (Array.isArray(parsedQuestions)) items = parsedQuestions;
    } catch (_) { /* Leave the question list empty for validation. */ }
  } else if (Array.isArray(raw.questions)) {
    items = raw.questions;
  } else {
    items = [raw];
  }
  const normalizedList = items.map(normalizeSingleQuestionItem).filter(Boolean);
  if (normalizedList.length === 0) return null;
  const first = normalizedList[0];
  return {
    question: first.question,
    options: first.options,
    multi_select: first.multi_select,
    ...(normalizedList.length > 1 ? { questions: normalizedList } : {})
  };
}

const CHAT_TOKENS = new RegExp([
  /^[ \t]*(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\k<fence>[ \t]*\r?$|(?![\s\S]))/.source,
  /(?<ticks>`+)[^\n]*?\k<ticks>|\\\\|\\\$/.source,
  /\\\((?<inline>.+?)\\\)|\\\[(?<block>[\s\S]+?)\\\]/.source,
  /\$\$(?<display>[\s\S]+?)\$\$|\$(?![\s$])(?<single>[^\n$]*?[^\s$])\$(?!\d)/.source
].join("|"), "gm");

function normalizeChatMath(text) {
  return text.replace(CHAT_TOKENS, (raw, ...args) => {
    const { inline, block } = args.at(-1);
    if (inline?.trim()) return "$" + inline.trim() + "$";
    if (block?.trim()) return "$$" + block.trim() + "$$";
    return raw;
  });
}

async function renderPlainChatText(el, text) {
  el.setText(text);
  if (!/[\\$]/.test(text)) return;
  const fragment = el.ownerDocument.createDocumentFragment();
  let start = 0;
  try {
    for (const match of text.matchAll(CHAT_TOKENS)) {
      const { inline, block, display, single } = match.groups;
      const formula = (inline ?? block ?? display ?? single)?.trim();
      if (!formula) continue;
      if (start === 0) await loadMathJax();
      if (el.textContent !== text) return;
      fragment.append(text.slice(start, match.index), renderMath(formula, !!(block || display)));
      start = match.index + match[0].length;
    }
    if (!start) return;
    fragment.append(text.slice(start));
    el.replaceChildren(fragment);
    await finishRenderMath();
  } catch (_) {
    return;
  }
}

function parseQuestionBlocksFromText(text) {
  const raw = String(text || "");
  const re = /```(?:mais-question|question)\s*\r?\n([\s\S]*?)```/i;
  const m = raw.match(re);
  if (!m) return { cleanText: raw, questionSpec: null };
  try {
    const parsed = normalizeQuestionSpec(JSON.parse(m[1].trim()));
    if (parsed) {
      const cleanText = raw.replace(m[0], "").trim();
      return { cleanText, questionSpec: parsed };
    }
  } catch (_) { /* Preserve the original message when the block is malformed. */ }
  return { cleanText: raw, questionSpec: null };
}

function extractQuestionFromToolCall(name, rawArgs) {
  const n = String(name || "").toLowerCase();
  if (!n) return null;
  if (n !== "ask_question" && n !== "ask_user_question" && n !== "request_user_input" && n !== "request_user_input_async") {
    return null;
  }
  let argObj = rawArgs;
  if (typeof argObj === "string") {
    try {
      argObj = JSON.parse(argObj);
    } catch (_) {
      return null;
    }
  }
  return normalizeQuestionSpec(argObj);
}

const CLI_QUESTION_PROTOCOL_TAG = "[Obsidian 侧栏交互协议：";
const CLI_QUESTION_PROTOCOL_TAG_EN = "[Obsidian sidebar protocol: ";

function maybeAppendCliQuestionProtocol(promptText) {
  const txt = String(promptText || "");
  if (!txt.trim() || txt.includes(CLI_QUESTION_PROTOCOL_TAG) || txt.includes(CLI_QUESTION_PROTOCOL_TAG_EN)) {
    return txt;
  }
  return tr("{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]", "{0}\n\n{1}当前为非交互 CLI 通道，原生 ask_question / request_user_input 会立即返回空白而非等待用户。存在方案选型或需确认时，严禁假设默认推荐项自行修改文件——请简述分析后输出 ```mais-question JSON 块（单题 {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} 或多题 {\"questions\":[...]}）并立即结束本轮回复，等待用户点选后再续跑。]", txt, uiLanguage === "zh" ? CLI_QUESTION_PROTOCOL_TAG : CLI_QUESTION_PROTOCOL_TAG_EN);
}

function stripCliInjectedFooter(text) {
  return String(text || "")
    .replace(/\n*\[Obsidian (?:侧栏交互协议：|sidebar protocol:)[\s\S]*$/m, "")
    .replace(/\n*\[Obsidian 侧栏交互提示：[\s\S]*$/m, "")
    .trim();
}

function isSystemInjectedText(txt) {
  const s = (txt || "").trim();
  if (!s) return true;
  return (
    s.startsWith("<environment_context>") ||
    s.startsWith("<user_instructions>") ||
    s.startsWith("# AGENTS.md") ||
    s.startsWith("<INSTRUCTIONS>") ||
    s.startsWith("<permissions instructions>") ||
    s.startsWith("<copilot-context>") ||
    s.startsWith("[当前正在浏览的笔记]") || s.startsWith("[Current note]")
  );
}

function cleanSessionTitle(raw) {
  const cleaned = stripCliInjectedFooter(String(raw || ""))
    .replace(/<copilot-context>[\s\S]*?<\/copilot-context>/gi, " ")
    .replace(/\[(?:当前正在浏览的笔记|Current note)\][\s\S]*$/m, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 46);
}

async function readCodexSessionIndex() {
  const idxPath = path.join(os.homedir(), ".codex", "session_index.jsonl");
  const map = new Map();
  try {
    const raw = await fs.promises.readFile(idxPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (obj && obj.id && obj.thread_name) {
          map.set(String(obj.id), {
            threadName: String(obj.thread_name).trim(),
            updatedAt: obj.updated_at || ""
          });
        }
      } catch (_) { /* Skip incomplete index entries. */ }
    }
  } catch (_) { /* An absent index still permits scanning session files. */ }
  return map;
}

function extractTextFromCodexContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (item && typeof item.text === "string") parts.push(item.text);
  }
  return parts.join("\n").trim();
}

async function readSessionLines(filePath, maxBytes = 524288, offset = 0) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, offset);
    return buf.toString("utf8", 0, bytesRead).split(/\r?\n/);
  } catch (_) {
    return [];
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

// Keep I/O bounded even when years of CLI history are present.
async function forEachSessionFile(files, visit) {
  const batchSize = 16;
  for (let i = 0; i < files.length; i += batchSize) {
    await Promise.all(files.slice(i, i + batchSize).map(visit));
  }
}

const rolloutCache = new Map();
function rememberRollout(id, filePath) {
  if (!id) return;
  rolloutCache.delete(id);
  if (rolloutCache.size >= 128) rolloutCache.delete(rolloutCache.keys().next().value);
  rolloutCache.set(id, { filePath, checkedAt: Date.now() });
}

function isCodexInternalChildSession(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.source && typeof payload.source === "object" && Boolean(payload.source.subagent)) return true;
  if (payload.thread_source === "subagent" || payload.thread_source === "guardian_review") return true;
  if (payload.parent_thread_id) return true;
  if (payload.agent_path && payload.agent_path !== "/root") return true;
  return false;
}

async function scanCodexSessions(limit = MAX_CODEX_SESSIONS) {
  const sessionsRoot = path.join(os.homedir(), ".codex", "sessions");
  const sessionIndex = await readCodexSessionIndex();
  const foundFiles = [];
  async function walk(dir, depth) {
    if (depth > 5) return;
    let entries = [];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    const files = [];
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full, depth + 1);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) files.push({ full, name: ent.name });
    }
    await forEachSessionFile(files, async (file) => {
      try {
        const { mtimeMs } = await fs.promises.stat(file.full);
        foundFiles.push({ ...file, mtimeMs });
      } catch (_) { /* The CLI may have rotated the file. */ }
    });
  }
  await walk(sessionsRoot, 0);
  foundFiles.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  const results = [];
  const seenIds = new Set();
  for (const f of foundFiles) {
    if (results.length >= limit) break;

    const headLines = await readSessionLines(f.full, 131072);
    let sessionId = "";
    let cwd = "";
    let timestamp = "";
    let isSubagent = false;

    for (const line of headLines) {
      if (!line || !line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        continue;
      }
      if (!timestamp && obj.timestamp) timestamp = obj.timestamp;
      if (obj.type === "session_meta") {
        const p = obj.payload || {};
        if (!sessionId && (p.id || p.session_id)) sessionId = String(p.id || p.session_id);
        if (!cwd && p.cwd) cwd = stripWindowsExtendedPrefix(p.cwd);
        if (isCodexInternalChildSession(p)) {
          isSubagent = true;
        }
        break;
      }
    }

    if (isSubagent) continue;

    if (!sessionId) {
      const m = f.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
      if (m) sessionId = m[1];
    }
    if (!sessionId || seenIds.has(sessionId)) continue;

    const indexed = sessionIndex.get(sessionId);
    let title = indexed && indexed.threadName ? cleanSessionTitle(indexed.threadName) : "";

    if (!title || !cwd || !timestamp) {
      const lines = await readSessionLines(f.full, 524288);
      for (const line of lines) {
        if (!line || !line.trim()) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch (_) {
          continue;
        }
        const p = obj.payload || {};
        if (obj.type === "session_meta") {
          if (isCodexInternalChildSession(p)) {
            isSubagent = true;
            break;
          }
          if (!cwd && p.cwd) cwd = stripWindowsExtendedPrefix(p.cwd);
          if (!timestamp && obj.timestamp) timestamp = obj.timestamp;
        } else if (!title && obj.type === "response_item" && p.role === "user") {
          const txt = extractTextFromCodexContent(p.content);
          if (!isSystemInjectedText(txt)) {
            title = cleanSessionTitle(txt);
          }
        } else if (!title && obj.type === "event_msg" && p.type === "user_message" && p.message) {
          const txt = String(p.message);
          if (!isSystemInjectedText(txt)) {
            title = cleanSessionTitle(txt);
          }
        }
        if (title && cwd) break;
      }
    }
    if (isSubagent) continue;
    seenIds.add(sessionId);
    rememberRollout(sessionId, f.full);

    const dateLabel = new Date(f.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    results.push({
      id: sessionId,
      cwd,
      timestamp,
      mtimeMs: f.mtimeMs,
      dateLabel,
      title: title || tr("Untitled session ({0})", "未命名会话 ({0})", dateLabel),
      filePath: f.full
    });
  }
  return results;
}

function readTailTextUtf8(filePath, maxBytes = 1048576) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const stat = fs.statSync(filePath);
    if (!stat.size) return "";
    if (stat.size <= maxBytes) {
      return fs.readFileSync(filePath, "utf8");
    }
    const fd = fs.openSync(filePath, "r");
    try {
      const readLen = Math.min(stat.size, maxBytes);
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = fs.readSync(fd, buf, 0, readLen, stat.size - readLen);
      let str = buf.toString("utf8", 0, bytesRead);
      const firstNl = str.indexOf("\n");
      if (firstNl !== -1) str = str.slice(firstNl + 1);
      return str;
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return "";
  }
}

function findAgyTranscriptPathBySessionId(sessionId) {
  const sid = String(sessionId || "").trim();
  if (!sid) return "";
  const roots = [
    path.join(os.homedir(), ".gemini", "antigravity", "brain"),
    path.join(os.homedir(), ".gemini", "antigravity-cli", "brain")
  ];
  for (const rootDir of roots) {
    const candidate = path.join(rootDir, sid, ".system_generated", "logs", "transcript.jsonl");
    if (fs.existsSync(candidate)) return candidate;
  }
  return "";
}

function formatAgyToolLabel(toolName) {
  const map = {
    read_file: tr("Read file", "读取文件"),
    edit_file: tr("Edit file", "修改文件"),
    write_file: tr("Write file", "写入文件"),
    run_command: tr("Run command", "执行命令"),
    search_web: tr("Search the web", "网页检索"),
    ask_question: tr("Ask a question", "交互选项卡片"),
    update_steps: tr("Update plan", "更新步骤"),
    update_focus: tr("Update status", "更新状态"),
    invoke_subagent: tr("Call subagent", "调用子智能体"),
    call_mcp_tool: tr("Call MCP tool", "调用 MCP 工具")
  };
  return map[toolName] || String(toolName || tr("Tool", "工具"));
}

function formatWorkspaceToolLabel(name) {
  const map = {
    list_files: tr("List folder", "浏览目录"),
    read_file: tr("Read file", "读取文件"),
    write_file: tr("Write file", "写入文件"),
    search_notes: tr("Search workspace", "检索工作空间"),
    search_files: tr("Search workspace", "检索工作空间"),
    ask_user_question: tr("Ask user", "向用户确认")
  };
  return map[name] || formatAgyToolLabel(name);
}

function inferLiveStepKind(raw) {
  const s = String(raw || "").toLowerCase();
  if (!s) return "tool";
  if (/command|bash|shell|exec|terminal|cli/.test(s)) return "command";
  if (/write|edit|patch|file_change|update/.test(s)) return "file";
  if (/read|view|list_files|open/.test(s)) return "read";
  if (/search|grep|find|web|fetch|browse/.test(s)) return "search";
  if (/think|reason/.test(s)) return "think";
  if (/question|ask/.test(s)) return "question";
  if (/plan|step|focus|init|round/.test(s)) return "plan";
  return "tool";
}

function getLiveStepKindIcon(kind) {
  const map = {
    command: "terminal",
    file: "edit-3",
    read: "file-text",
    search: "search",
    think: "brain",
    question: "sparkles",
    plan: "sparkles",
    tool: "wrench"
  };
  return map[kind] || "wrench";
}

function formatToolArgsPreview(args) {
  if (args == null) return "";
  if (typeof args === "string") {
    const clean = args.replace(/\s+/g, " ").trim();
    return clean.length > 96 ? `${clean.slice(0, 93)}...` : clean;
  }
  if (typeof args !== "object") return String(args);
  const picked = args.path || args.file_path || args.folder || args.query || args.command || args.question;
  if (picked) {
    const clean = String(picked).replace(/\s+/g, " ").trim();
    return clean.length > 96 ? `${clean.slice(0, 93)}...` : clean;
  }
  try {
    const raw = JSON.stringify(args).replace(/\s+/g, " ").trim();
    if (!raw || raw === "{}") return "";
    return raw.length > 96 ? `${raw.slice(0, 93)}...` : raw;
  } catch (_) {
    return "";
  }
}

function formatToolResultPreview(result) {
  if (result == null) return "";
  if (typeof result === "string") {
    const clean = result.replace(/\s+/g, " ").trim();
    return clean.length > 100 ? `${clean.slice(0, 97)}...` : clean;
  }
  if (typeof result !== "object") return String(result);
  if (result.error) {
    const clean = String(result.error).replace(/\s+/g, " ").trim();
    return tr("Error: {0}", "错误: {0}", clean.length > 90 ? `${clean.slice(0, 87)}...` : clean);
  }
  if (Array.isArray(result.entries)) {
    return tr("Items: {0}", "共 {0} 项", result.entries.length);
  }
  if (result.status && result.path) {
    return `${result.status}: ${result.path}`;
  }
  if (typeof result.content === "string") {
    return tr("Characters read: {0}", "读取 {0} 字符", result.content.length);
  }
  try {
    const raw = JSON.stringify(result).replace(/\s+/g, " ").trim();
    if (!raw || raw === "{}") return "";
    return raw.length > 100 ? `${raw.slice(0, 97)}...` : raw;
  } catch (_) {
    return "";
  }
}

function extractCodexFileChangeSummary(item) {
  if (!item || typeof item !== "object") return tr("Update workspace files", "更新工作区文件");
  const paths = [];
  if (Array.isArray(item.changes)) {
    for (const c of item.changes) {
      if (typeof c === "string" && c.trim()) {
        paths.push(c.trim());
      } else if (c && typeof c === "object") {
        const p = c.path || c.file_path || c.target_path;
        if (p) paths.push(String(p));
      }
    }
  }
  if (paths.length === 0) {
    const direct = item.path || item.file_path;
    if (direct) paths.push(String(direct));
  }
  if (paths.length === 0) return tr("Update workspace files", "更新工作区文件");
  if (paths.length <= 2) return paths.join(", ");
  return tr("{0} and others ({1} files)", "{0} 等 {1} 个文件", paths.slice(0, 2).join(", "), paths.length);
}

function readAgySessionSnapshot(filePath, maxMessages = 28, codexCatalog = []) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const raw = readTailTextUtf8(filePath, 1048576);
  if (!raw) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: stat.mtimeMs || 0, size: stat.size || 0 };
  }

  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  const msgs = [];
  let curTurn = null;
  let lastPlanner = null;
  let lastPlannerPrevMs = 0;
  let prevTimestampMs = 0;
  let activeFocusText = "";

  const flushTurn = () => {
    if (!curTurn) return;
    if (curTurn.content || curTurn.questionSpec) {
      msgs.push({
        role: "assistant",
        content: curTurn.content || tr("Choose an option below.", "请在下方选项卡片中确认："),
        ...(curTurn.reasoning ? { reasoning: curTurn.reasoning } : {}),
        ...(curTurn.toolTrace.length > 0 ? { toolTrace: curTurn.toolTrace } : {}),
        ...(curTurn.questionSpec ? { questionSpec: curTurn.questionSpec } : {}),
        ...(curTurn.telemetry ? { telemetry: curTurn.telemetry } : {})
      });
    }
    curTurn = null;
  };

  for (let i = 0; i < events.length; i++) {
    const obj = events[i];
    if (!obj || typeof obj !== "object") continue;
    const evMs = obj.created_at ? Date.parse(obj.created_at) || 0 : 0;

    if (obj.type === "USER_INPUT" && obj.content) {
      flushTurn();
      const txt = stripAgyUserWrapper(obj.content);
      if (txt) {
        msgs.push({ role: "user", content: txt });
        curTurn = {
          startMs: evMs,
          reasoning: "",
          toolTrace: [],
          content: "",
          questionSpec: null,
          telemetry: null,
          pendingAskQuestion: false,
          pendingToolNames: []
        };
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (obj.type === "PLANNER_RESPONSE") {
      if (!curTurn) {
        curTurn = {
          startMs: evMs,
          reasoning: "",
          toolTrace: [],
          content: "",
          questionSpec: null,
          telemetry: null,
          pendingAskQuestion: false,
          pendingToolNames: []
        };
      }
      if (obj.thinking && String(obj.thinking).trim()) {
        curTurn.reasoning = String(obj.thinking).trim();
      }
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      const callNames = [];
      let askedInThisStep = false;
      for (const tc of calls) {
        if (!tc || !tc.name) continue;
        const tName = String(tc.name);
        if (tName === "update_focus" && tc.args && tc.args.focus) {
          activeFocusText = String(tc.args.focus).trim().replace(/^["']|["']$/g, "");
          continue;
        }
        if (tName === "update_steps") continue;
        if (tName === "ask_question" && tc.args) {
          const spec = normalizeQuestionSpec(tc.args);
          if (spec) {
            curTurn.questionSpec = spec;
            curTurn.pendingAskQuestion = true;
            askedInThisStep = true;
          }
          continue;
        }
        callNames.push(tName);
        curTurn.toolTrace.push(tr("Using tool: {0}", "调用工具: {0}", tName));
      }
      curTurn.pendingToolNames = callNames;

      const stepPrevMs = prevTimestampMs || curTurn.startMs || (evMs > 2000 ? evMs - 2000 : 0);
      const stepTelemetry =
        Number(obj.input_tokens || 0) > 0 || Number(obj.output_tokens || 0) > 0
          ? buildTurnTelemetry({
              vendorId: "antigravity",
              modelId: obj.model || "",
              codexCatalog,
              inputTokens: Number(obj.input_tokens || 0),
              cacheReadTokens: Number(obj.cache_read_tokens || 0),
              cacheIncludedInInput: false,
              outputTokens: Number(obj.output_tokens || 0),
              startMs: stepPrevMs,
              endMs: evMs,
              estimated: false
            })
          : null;
      if (stepTelemetry) {
        curTurn.telemetry = stepTelemetry;
        lastPlanner = obj;
        lastPlannerPrevMs = stepPrevMs;
      }

      if (obj.content && String(obj.content).trim()) {
        curTurn.content = String(obj.content).trim();
        if (!askedInThisStep) {
          curTurn.pendingAskQuestion = false;
        }
        curTurn.pendingToolNames = [];
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (obj.type === "GENERIC" && curTurn) {
      const gTxt = typeof obj.content === "string" ? obj.content : "";
      const isBlankAskResult = /^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:A\d+:\s*(?:\n|$))+$/i.test(gTxt.trim());
      if (!isBlankAskResult) {
        curTurn.pendingAskQuestion = false;
      }
      if (evMs > 0) prevTimestampMs = evMs;
      continue;
    }

    if (evMs > 0) prevTimestampMs = evMs;
  }

  let liveActivity = null;
  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const lastEvent = events.length > 0 ? events[events.length - 1] : null;
  if (curTurn && curTurn.pendingAskQuestion && curTurn.questionSpec) {
    msgs.push({
      role: "assistant",
      content: curTurn.content || tr("Select an option below.", "请在下方交互卡片中选择："),
      ...(curTurn.reasoning ? { reasoning: curTurn.reasoning } : {}),
      ...(curTurn.toolTrace.length > 0 ? { toolTrace: curTurn.toolTrace } : {}),
      questionSpec: curTurn.questionSpec,
      ...(curTurn.telemetry ? { telemetry: curTurn.telemetry } : {})
    });
    curTurn = null;
    if (ageMs < 120000) {
      liveActivity = {
        active: true,
        statusText: tr("Waiting for your choice…", "等待你在交互卡片中确认…"),
        thinking: "",
        tools: []
      };
    }
  } else {
    const isMidTurn =
      Boolean(curTurn) &&
      !curTurn.content &&
      ageMs < 45000 &&
      lastEvent &&
      (lastEvent.type === "USER_INPUT" ||
        lastEvent.type === "GENERIC" ||
        lastEvent.type === "PLANNER_RESPONSE");
    if (isMidTurn) {
      const lastTools = curTurn.pendingToolNames.length > 0 ? curTurn.pendingToolNames : curTurn.toolTrace.slice(-3);
      const primaryTool = curTurn.pendingToolNames[curTurn.pendingToolNames.length - 1] || "";
      const statusText = activeFocusText
        ? `Gemini · ${activeFocusText}`
        : primaryTool
        ? tr("Gemini · {0}…", "Gemini 正在{0}…", formatAgyToolLabel(primaryTool))
        : tr("Gemini is thinking…", "Gemini 正在思考并处理…");
      liveActivity = {
        active: true,
        statusText,
        thinking: curTurn.reasoning ? curTurn.reasoning.slice(-260) : "",
        tools: lastTools.slice(-4)
      };
    } else if (curTurn && ageMs >= 45000 && curTurn.toolTrace.length > 0 && !curTurn.content) {
      // Completed tool turn with partial trace but no final text yet — surface trace quietly if present
    }
    flushTurn();
  }

  let latestTelemetry = null;
  if (lastPlanner) {
    const endMs = lastPlanner.created_at ? Date.parse(lastPlanner.created_at) || 0 : 0;
    latestTelemetry = buildTurnTelemetry({
      vendorId: "antigravity",
      modelId: lastPlanner.model || "",
      codexCatalog,
      inputTokens: Number(lastPlanner.input_tokens || 0),
      cacheReadTokens: Number(lastPlanner.cache_read_tokens || 0),
      cacheIncludedInInput: false,
      outputTokens: Number(lastPlanner.output_tokens || 0),
      startMs: lastPlannerPrevMs,
      endMs,
      estimated: false
    });
  }

  return {
    messages: msgs.slice(-maxMessages),
    telemetry: latestTelemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

function* readCodexLines(filePath, start, end) {
  if (start >= end) return;
  const buffer = Buffer.allocUnsafe(Math.min(end - start, 256 * 1024));
  const decoder = new StringDecoder("utf8");
  const fd = fs.openSync(filePath, "r");
  try {
    let rest = "";
    let offset = start;
    while (offset < end) {
      const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset);
      if (!count) throw new Error(tr("The session file changed while it was being read", "会话文件在读取期间已发生变化"));
      offset += count;
      const lines = (rest + decoder.write(buffer.subarray(0, count))).split("\n");
      rest = lines.pop();
      yield* lines;
    }
    if (rest) yield rest + decoder.end();
  } finally {
    fs.closeSync(fd);
  }
}

function readCodexSessionSnapshot(filePath, maxMessages = CHAT_PAGE_SIZE, codexCatalog = [], cache = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const reuse = cache.filePath === filePath && cache.ino === stat.ino &&
    (stat.size > cache.size || (stat.size === cache.size && stat.mtimeMs === cache.mtimeMs));
  const prior = reuse ? cache : {};
  const msgs = prior.messages ? prior.messages.slice() : [];
  let { modelId = "", latestTokenInfo = null, lastTurnStartMs = 0, lastTokenMs = 0,
    lastEventKind = "", pendingQuestion = null } = prior;
  let complete = true;

  const pushDedup = (role, content, extra) => {
    const txt = String(content || "").trim();
    if (!txt) return;
    const prev = msgs[msgs.length - 1];
    if (prev && prev.role === role && prev.content === txt) return;
    msgs.push({ role, content: txt, ...(extra || {}) });
  };

  const consume = (obj) => {
    const p = obj.payload || {};
    const evMs = obj.timestamp ? Date.parse(obj.timestamp) || 0 : 0;

    if (obj.type === "turn_context" && p.model) {
      modelId = String(p.model);
    }
    if (obj.type === "response_item" && (p.role === "user" || p.role === "assistant")) {
      const txt = extractTextFromCodexContent(p.content);
      if (p.role === "user") {
        if (!isSystemInjectedText(txt)) {
          pushDedup("user", stripCliInjectedFooter(txt));
          pendingQuestion = null;
          lastTurnStartMs = evMs || lastTurnStartMs;
          lastEventKind = "user";
        }
      } else if (txt) {
        pushDedup("assistant", txt);
        lastEventKind = "assistant";
      }
    } else if (
      obj.type === "response_item" &&
      p.type === "function_call" &&
      (p.name === "request_user_input_async" || p.name === "request_user_input" || p.name === "ask_user_question") &&
      p.arguments
    ) {
      try {
        const argObj = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
        const spec = normalizeQuestionSpec(argObj);
        if (spec) pendingQuestion = spec;
      } catch (_) { /* Ignore an incomplete question payload. */ }
    } else if (obj.type === "event_msg" && p.type === "user_message" && p.message) {
      if (!isSystemInjectedText(p.message)) {
        pushDedup("user", stripCliInjectedFooter(p.message));
        pendingQuestion = null;
        lastTurnStartMs = evMs || lastTurnStartMs;
        lastEventKind = "user";
      }
    } else if (obj.type === "event_msg" && p.type === "agent_message" && p.message) {
      pushDedup("assistant", String(p.message));
      lastEventKind = "assistant";
    } else if (obj.type === "event_msg" && p.type === "token_count" && p.info) {
      latestTokenInfo = p.info;
      if (evMs > 0) lastTokenMs = evMs;
    } else if (obj.type === "event_msg" && (p.type === "task_started" || p.type === "turn.started")) {
      lastTurnStartMs = evMs || lastTurnStartMs;
      lastEventKind = "working";
    } else if (obj.type === "event_msg" && (p.type === "task_complete" || p.type === "turn.completed")) {
      lastEventKind = "done";
    }
  };

  try {
    for (const line of readCodexLines(filePath, prior.size || 0, stat.size)) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        complete = false;
        continue;
      }
      if (obj) consume(obj);
    }
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }

  if (complete) {
    Object.assign(cache, {
      filePath, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, messages: msgs,
      modelId, latestTokenInfo, lastTurnStartMs, lastTokenMs, lastEventKind, pendingQuestion
    });
  }
  const messages = msgs.slice(-maxMessages);
  if (pendingQuestion && messages.length > 0) {
    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role === "assistant") {
      messages[messages.length - 1] = { ...lastMsg, questionSpec: pendingQuestion };
    } else {
      messages.push({ role: "assistant", content: tr("Choose an option below.", "请在下方选项卡片中确认："), questionSpec: pendingQuestion });
    }
  }

  let telemetry = null;
  if (latestTokenInfo) {
    const lastUsage = latestTokenInfo.last_token_usage || latestTokenInfo.total_token_usage || {};
    telemetry = buildTurnTelemetry({
      vendorId: "codex",
      modelId,
      codexCatalog,
      inputTokens: Number(lastUsage.input_tokens || 0),
      cacheReadTokens: Number(lastUsage.cached_input_tokens || 0),
      cacheIncludedInInput: true,
      outputTokens: Number(lastUsage.output_tokens || 0),
      reasoningTokens: Number(lastUsage.reasoning_output_tokens || 0),
      contextWindow: Number(latestTokenInfo.model_context_window || 0),
      startMs: lastTurnStartMs,
      endMs: lastTokenMs || stat.mtimeMs || 0,
      estimated: false
    });
  }

  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const liveActivity =
    ageMs < 25000 && (lastEventKind === "user" || lastEventKind === "working")
      ? { active: true, statusText: tr("Codex is working…", "Codex 正在处理中…"), thinking: "", tools: [] }
      : null;

  return {
    messages,
    telemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

function readKimiSessionSnapshot(wirePath, maxMessages = 28, codexCatalog = []) {
  if (!wirePath || !fs.existsSync(wirePath)) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  let stat = null;
  try {
    stat = fs.statSync(wirePath);
  } catch (_) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: 0, size: 0 };
  }
  const raw = readTailTextUtf8(wirePath, 524288);
  if (!raw) {
    return { messages: [], telemetry: null, liveActivity: null, mtimeMs: stat.mtimeMs || 0, size: stat.size || 0 };
  }

  const msgs = [];
  let latestTokens = 0;
  let lastTimeMs = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (obj.type === "context.append_message" && obj.message) {
      const role = obj.message.role;
      if (role !== "user" && role !== "assistant") continue;
      const rawTxt = extractKimiWireText(obj.message.content).trim();
      const txt = role === "user" ? stripCliInjectedFooter(rawTxt) : rawTxt;
      if (txt) msgs.push({ role, content: txt });
    } else if (obj.type === "token_counting.turn_recorded" && Number(obj.tokens) > 0) {
      latestTokens = Number(obj.tokens);
      lastTimeMs = Number(obj.time || 0);
    }
  }

  const telemetry =
    latestTokens > 0
      ? buildTurnTelemetry({
          vendorId: "kimi",
          modelId: "",
          codexCatalog,
          inputTokens: latestTokens,
          cacheReadTokens: 0,
          cacheIncludedInInput: false,
          outputTokens: msgs.length > 0 && msgs[msgs.length - 1].role === "assistant" ? estimateTokensFromText(msgs[msgs.length - 1].content) : 0,
          startMs: 0,
          endMs: lastTimeMs || stat.mtimeMs || 0,
          estimated: true
        })
      : null;

  const ageMs = Date.now() - (stat.mtimeMs || 0);
  const lastRole = msgs.length > 0 ? msgs[msgs.length - 1].role : "";
  const liveActivity =
    ageMs < 20000 && lastRole === "user"
      ? { active: true, statusText: tr("Kimi is working…", "Kimi 正在处理中…"), thinking: "", tools: [] }
      : null;

  return {
    messages: msgs.slice(-maxMessages),
    telemetry,
    liveActivity,
    mtimeMs: stat.mtimeMs || 0,
    size: stat.size || 0
  };
}

function readCodexSessionMessages(filePath, maxMessages = 16) {
  return readCodexSessionSnapshot(filePath, maxMessages).messages;
}

function readAgySessionMessages(filePath, maxMessages = 16) {
  return readAgySessionSnapshot(filePath, maxMessages).messages;
}

function computeConversationFingerprint(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return "0";
  const tail = messages.slice(-4).map((m) => {
    const q = m.questionSpec ? m.questionSpec.question : "";
    const qa = m.questionAnswered ? "1" : "0";
    const c = typeof m.content === "string" ? m.content : "";
    return `${m.role}:${c.length}:${c.slice(-48)}:${q}:${qa}`;
  });
  return `${messages.length}|${tail.join("|")}`;
}

function splitTextIntoRevealLines(text) {
  const raw = String(text || "").replace(/\r\n/g, "\n");
  if (!raw.trim()) return [];
  const rawLines = raw.split("\n");
  const out = [];
  for (const line of rawLines) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    if (trimmed.length <= 32) {
      out.push(trimmed);
      continue;
    }
    const clauses = trimmed.match(/[^。！？；.!?\n]+[。！？；.!?\s]*/g) || [trimmed];
    let buf = "";
    for (const clause of clauses) {
      if ((buf + clause).length > 28 && buf) {
        out.push(buf.trimEnd());
        buf = clause;
      } else {
        buf += clause;
      }
      while (buf.length > 36) {
        out.push(buf.slice(0, 28));
        buf = buf.slice(28);
      }
    }
    if (buf.trim()) out.push(buf.trimEnd());
  }
  return out;
}

function collectMarkdownRevealUnits(bodyEl) {
  if (!bodyEl) return [];
  const units = [];
  for (const child of Array.from(bodyEl.children || [])) {
    const tag = (child.tagName || "").toUpperCase();
    if (tag === "UL" || tag === "OL") {
      const items = Array.from(child.children || []).filter((li) => (li.tagName || "").toUpperCase() === "LI");
      if (items.length > 0) units.push(...items);
      else units.push(child);
    } else if (tag === "TABLE") {
      const rows = Array.from(child.querySelectorAll("thead > tr, tbody > tr, tr"));
      if (rows.length > 0) units.push(...rows);
      else units.push(child);
    } else {
      units.push(child);
    }
  }
  return units;
}

function findCodexRolloutPathBySessionId(sessionId) {
  if (!sessionId) return "";
  const sessionsRoot = path.join(os.homedir(), ".codex", "sessions");
  if (!fs.existsSync(sessionsRoot)) return "";
  const targetId = String(sessionId).trim();
  if (!targetId) return "";
  const cached = rolloutCache.get(targetId);
  if (cached?.filePath && fs.existsSync(cached.filePath)) return cached.filePath;
  if (cached && !cached.filePath && Date.now() - cached.checkedAt < 1500) return "";
  let found = "";
  function walk(dir, depth) {
    if (depth > 5 || found) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (found) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl") && ent.name.includes(targetId)) {
        found = full;
        return;
      }
    }
  }
  walk(sessionsRoot, 0);
  rememberRollout(targetId, found);
  return found;
}

function extractLatestCodexTurnQuestion(sessionId) {
  const filePath = findCodexRolloutPathBySessionId(sessionId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  let raw = "";
  try {
    const stat = fs.statSync(filePath);
    const tailLen = Math.min(stat.size, 131072);
    if (tailLen <= 0) return null;
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(tailLen);
      fs.readSync(fd, buf, 0, tailLen, stat.size - tailLen);
      raw = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch (_) {
    return null;
  }

  const parsedEvents = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      parsedEvents.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  let lastUserIdx = -1;
  for (let i = parsedEvents.length - 1; i >= 0; i--) {
    const obj = parsedEvents[i];
    const p = obj && obj.payload ? obj.payload : {};
    if (
      (obj.type === "event_msg" && p.type === "user_message") ||
      (obj.type === "event_msg" && p.type === "item_completed" && p.item && p.item.type === "UserMessage") ||
      (obj.type === "response_item" && p.role === "user" && !isSystemInjectedText(extractTextFromCodexContent(p.content)))
    ) {
      lastUserIdx = i;
      break;
    }
  }

  let latestSpec = null;
  for (let i = Math.max(0, lastUserIdx + 1); i < parsedEvents.length; i++) {
    const obj = parsedEvents[i];
    const p = obj && obj.payload ? obj.payload : {};
    if (
      obj.type === "response_item" &&
      p.type === "function_call" &&
      (p.name === "request_user_input_async" || p.name === "request_user_input" || p.name === "ask_user_question") &&
      p.arguments
    ) {
      try {
        const argObj = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments;
        const spec = normalizeQuestionSpec(argObj);
        if (spec) latestSpec = spec;
      } catch (_) { /* Keep the last complete question. */ }
    } else if (
      obj.type === "event_msg" &&
      p.type === "item_completed" &&
      p.item &&
      Array.isArray(p.item.questions) &&
      p.item.questions.length > 0
    ) {
      const spec = normalizeQuestionSpec({ questions: p.item.questions });
      if (spec) latestSpec = spec;
    }
  }
  return latestSpec;
}

function extractLatestAgyPendingQuestion(sessionId, afterMs = 0) {
  const filePath = findAgyTranscriptPathBySessionId(sessionId);
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = readTailTextUtf8(filePath, 131072);
  if (!raw) return null;

  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch (_) { /* Ignore an incomplete log line. */ }
  }

  let lastUserIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const obj = events[i];
    if (obj && obj.type === "USER_INPUT" && obj.content && stripAgyUserWrapper(obj.content)) {
      lastUserIdx = i;
      break;
    }
  }

  let pendingEntry = null;
  for (let i = Math.max(0, lastUserIdx + 1); i < events.length; i++) {
    const obj = events[i];
    if (!obj || typeof obj !== "object") continue;
    const evMs = obj.created_at ? Date.parse(obj.created_at) || 0 : 0;
    if (afterMs > 0 && evMs > 0 && evMs < afterMs - 2000) continue;

    if (obj.type === "PLANNER_RESPONSE") {
      let askedInThisStep = false;
      const calls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      for (const tc of calls) {
        if (!tc || !tc.name) continue;
        const spec = extractQuestionFromToolCall(tc.name, tc.args);
        if (spec) {
          askedInThisStep = true;
          pendingEntry = {
            spec,
            content: obj.content ? String(obj.content).trim() : ""
          };
        }
      }
      if (!askedInThisStep && obj.content && String(obj.content).trim()) {
        pendingEntry = null;
      }
    } else if (obj.type === "GENERIC") {
      const gTxt = typeof obj.content === "string" ? obj.content : "";
      const isBlankAskResult = /^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:A\d+:\s*(?:\n|$))+$/i.test(gTxt.trim());
      if (!isBlankAskResult) {
        pendingEntry = null;
      }
    } else if (obj.type === "USER_INPUT") {
      pendingEntry = null;
    }
  }
  return pendingEntry;
}

function stripAgyUserWrapper(raw) {
  let s = String(raw || "");
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (m && m[1]) s = m[1];
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*$/i, "");
  return stripCliInjectedFooter(s);
}

async function scanAgySessions(limit = 30) {
  const roots = [
    path.join(os.homedir(), ".gemini", "antigravity-cli", "brain"),
    path.join(os.homedir(), ".gemini", "antigravity", "brain")
  ];
  const candidates = [];
  const seen = new Set();

  for (const rootDir of roots) {
    let ents = [];
    try {
      ents = await fs.promises.readdir(rootDir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    await forEachSessionFile(ents, async (ent) => {
      if (!ent.isDirectory() || ent.name.startsWith(".") || seen.has(ent.name)) return;
      const transcriptPath = path.join(rootDir, ent.name, ".system_generated", "logs", "transcript.jsonl");
      try {
        const { mtimeMs } = await fs.promises.stat(transcriptPath);
        seen.add(ent.name);
        candidates.push({ id: ent.name, transcriptPath, mtimeMs });
      } catch (_) { /* No transcript yet. */ }
    });
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const results = [];
  for (const c of candidates.slice(0, limit)) {
    let title = "";
    let cwd = "";
    let isSubagentTranscript = false;
    const lines = await readSessionLines(c.transcriptPath, 131072);
    for (const line of lines) {
      if (!line || !line.trim()) continue;
      try {
        const obj = JSON.parse(line);
        if (
          obj &&
          Number(obj.step_index) === 0 &&
          (obj.source === "SYSTEM" || obj.type === "SYSTEM_MESSAGE")
        ) {
          isSubagentTranscript = true;
          break;
        }
        if (!cwd && obj && typeof obj.content === "string") {
          const uriMatch = obj.content.match(/file:\/\/\/([a-zA-Z]%3A\/[^\s"'\]<>]+|[a-zA-Z]:\/[^\s"'\]<>]+)/i);
          if (uriMatch && uriMatch[1]) {
            const decoded = decodeURIComponent(uriMatch[1]).replace(/\//g, "\\");
            if (
              !/\.gemini[\\/]/i.test(decoded) &&
              (await fs.promises.stat(decoded).catch(() => null))?.isDirectory()
            ) {
              cwd = decoded;
            }
          }
        }
        if (!title && obj && obj.type === "USER_INPUT" && obj.content) {
          const clean = stripAgyUserWrapper(obj.content);
          if (clean) {
            title = cleanSessionTitle(clean);
          }
        }
        if (title && cwd) break;
      } catch (_) { /* Continue scanning for a title and workspace. */ }
    }
    if (isSubagentTranscript) continue;
    const dateLabel = c.mtimeMs
      ? new Date(c.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        })
      : "";
    results.push({
      id: c.id,
      cwd,
      mtimeMs: c.mtimeMs,
      dateLabel,
      title: title || `Gemini (${dateLabel || c.id.slice(0, 8)})`,
      filePath: c.transcriptPath
    });
  }
  return results;
}

const CLAUDE_SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function claudeProjectsDir() {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return path.join(dir && path.isAbsolute(dir) ? dir : path.join(os.homedir(), ".claude"), "projects");
}

// Only the main transcript, never nested subagent logs or a path from saved settings outside projects.
function isClaudeTranscript(file, id) {
  if (!file || !CLAUDE_SESSION_ID.test(id) || path.basename(file) !== id + ".jsonl") return false;
  const folder = path.dirname(file);
  if (path.dirname(folder) !== claudeProjectsDir()) return false;
  try {
    return fs.lstatSync(folder).isDirectory() && fs.lstatSync(file).isFile();
  } catch (_) { return false; }
}

function claudeText(event) {
  if (!event || event.isSidechain || event.isMeta || event.isCompactSummary || event.toolUseResult ||
      !["user", "assistant"].includes(event.type) || event.message?.role !== event.type) return "";
  const parts = event.message.content;
  if (Array.isArray(parts) && parts.some(p => p?.type === "tool_result")) return "";
  const text = typeof parts === "string" ? parts : Array.isArray(parts)
    ? parts.filter(p => p?.type === "text" && typeof p.text === "string").map(p => p.text).join("\n") : "";
  if (event.type === "assistant") return text.trim();
  if (/^\s*<(?:local-command-|command-name>|command-message>|system-reminder>|task-notification>|teammate-message)/.test(text)) return "";
  return stripCliInjectedFooter(text).split(/\n\n\[(?:Attached note|随消息附带的笔记)\]\r?\n/)[0].trim();
}

function* claudeEvents(lines, id) {
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch (_) { continue; } // A running CLI may have a partial last line.
    if (event?.sessionId === id && !event.isSidechain) yield event;
  }
}

async function scanClaudeSessions(limit = MAX_CODEX_SESSIONS) {
  const root = claudeProjectsDir();
  let projects;
  try { projects = await fs.promises.readdir(root, { withFileTypes: true }); }
  catch (err) { if (err.code === "ENOENT") return []; throw err; }
  const files = [];
  await forEachSessionFile(projects.filter(p => p.isDirectory()), async project => {
    const dir = path.join(root, project.name);
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (_) { return; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const id = entry.name.slice(0, -6);
      if (CLAUDE_SESSION_ID.test(id)) files.push({ id, filePath: path.join(dir, entry.name) });
    }
  });
  await forEachSessionFile(files, async file => {
    try {
      const { size, mtimeMs } = await fs.promises.stat(file.filePath);
      file.size = size;
      file.mtimeMs = mtimeMs;
    }
    catch (_) { file.mtimeMs = 0; }
  });
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sessions = new Map();
  for (const file of files) {
    if (sessions.size >= limit) break;
    if (!file.mtimeMs || sessions.has(file.id)) continue;
    const chunk = 131072;
    const head = await readSessionLines(file.filePath, chunk);
    // Renames are appended, often well after the first turn.
    const lines = file.size > chunk ? head.concat(await readSessionLines(file.filePath, chunk, file.size - chunk)) : head;
    let title = "", cwd = "";
    for (const event of claudeEvents(lines, file.id)) {
      if (!cwd && typeof event.cwd === "string" && path.isAbsolute(event.cwd)) cwd = stripWindowsExtendedPrefix(event.cwd);
      if (event.type === "custom-title" && typeof event.customTitle === "string") title = cleanSessionTitle(event.customTitle);
      if (!title && event.type === "user") title = cleanSessionTitle(claudeText(event));
    }
    if (!cwd) continue;
    const dateLabel = new Date(file.mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
    sessions.set(file.id, { id: file.id, filePath: file.filePath, mtimeMs: file.mtimeMs,
      cwd, dateLabel, title: title || "Claude Code (" + dateLabel + ")" });
  }
  return [...sessions.values()];
}

function readClaudeSessionSnapshot(filePath, id) {
  const messages = [];
  if (!isClaudeTranscript(filePath, id)) return { messages };
  const lines = readTailTextUtf8(filePath, 4 * 1024 * 1024).split(/\r?\n/);
  for (const event of claudeEvents(lines, id)) {
    const content = claudeText(event);
    if (content) messages.push({ role: event.type, content });
  }
  return { messages: messages.slice(-CHAT_PAGE_SIZE) };
}

async function scanKimiSessions(limit = 30) {
  const sessionsRoot = path.join(os.homedir(), ".kimi-code", "sessions");
  const scanJsonPath = path.join(sessionsRoot, ".index-cache", "scan.json");
  let parsed = null;
  try {
    parsed = JSON.parse(await fs.promises.readFile(scanJsonPath, "utf8"));
  } catch (_) {
    return [];
  }
  const sessionsObj = parsed && parsed.sessions ? parsed.sessions : parsed;
  if (!sessionsObj || typeof sessionsObj !== "object") return [];

  const list = [];
  for (const [sid, entry] of Object.entries(sessionsObj)) {
    if (!entry || typeof entry !== "object") continue;
    const sum = entry.summary || {};
    if (sum.archived) continue;
    const id = sum.id || sid;
    const ws = entry.ws || sum.workspaceId || "";
    const wirePath = ws ? path.join(sessionsRoot, ws, id, "agents", "main", "wire.jsonl") : "";
    const mtimeMs = Number(sum.updatedAt || entry.mtimeMs || sum.createdAt || 0);
    const cwd = stripWindowsExtendedPrefix(sum.cwd || entry.primaryDir || "");
    const rawTitle = (sum.title || "").trim() || cleanSessionTitle(sum.lastPrompt || "");
    const dateLabel = mtimeMs
      ? new Date(mtimeMs).toLocaleString(tr("en-US", "zh-CN"), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        })
      : "";
    list.push({
      id,
      cwd,
      mtimeMs,
      dateLabel,
      title: cleanSessionTitle(rawTitle) || `Kimi (${dateLabel || id.slice(0, 8)})`,
      filePath: wirePath
    });
  }
  list.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return list.slice(0, limit);
}

function extractKimiWireText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        if (!p) return "";
        if (typeof p === "string") return p;
        if (p.type === "text" && p.text) return p.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function readKimiSessionMessages(wirePath, maxMessages = 16) {
  return readKimiSessionSnapshot(wirePath, maxMessages).messages;
}

function deduplicateLocalConversations(list) {
  if (!Array.isArray(list)) return [];
  const bySid = new Map();
  const res = [];
  let keptEmptyIdx = -1;

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const sid = (item.sessionId || "").trim();
    const msgs = Array.isArray(item.messages) ? item.messages : [];
    const title = (item.title || "").trim();

    if (sid) {
      if (bySid.has(sid)) {
        const prev = bySid.get(sid);
        const prevMsgs = Array.isArray(prev.messages) ? prev.messages : [];
        if (msgs.length > prevMsgs.length) {
          prev.messages = msgs;
        }
        if ((!prev.sourceCwd || !fs.existsSync(prev.sourceCwd)) && item.sourceCwd) {
          prev.sourceCwd = item.sourceCwd;
        }
        if ((!prev.title || NEW_CHAT.test(prev.title)) && title && !NEW_CHAT.test(title)) {
          prev.title = title;
        }
        if (Number(item.updatedAt || 0) > Number(prev.updatedAt || 0)) {
          prev.updatedAt = item.updatedAt;
        }
        continue;
      }
      const copy = { ...item, messages: msgs };
      bySid.set(sid, copy);
      res.push(copy);
      continue;
    }

    const isBlankPlaceholder = msgs.length === 0 && (!title || NEW_CHAT.test(title));
    if (isBlankPlaceholder) {
      if (keptEmptyIdx !== -1) continue;
      keptEmptyIdx = res.length;
    }
    res.push({ ...item, messages: msgs });
  }
  return res;
}

let logoSvgSeq = 0;

function createVendorLogoEl(vendorId, size = 15) {
  const ns = "http://www.w3.org/2000/svg";
  const el = (tag, attrs) => {
    const node = activeDocument.createElementNS(ns, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    }
    return node;
  };
  const svg = el("svg", {
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    "aria-hidden": "true",
    class: `mais-brand-svg mais-brand-${vendorId}`
  });
  const uid = ++logoSvgSeq;

  if (vendorId === "codex") {
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("fill-rule", "evenodd");
    svg.appendChild(
      el("path", {
        d: "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
      })
    );
    return svg;
  }

  if (vendorId === "claude") {
    svg.appendChild(
      el("path", {
        d: "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z",
        fill: "#D97757",
        "fill-rule": "nonzero"
      })
    );
    return svg;
  }

  if (vendorId === "antigravity") {
    const dGem = "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";
    const g0 = `mais-gem0-${uid}`, g1 = `mais-gem1-${uid}`, g2 = `mais-gem2-${uid}`;
    const defs = el("defs");
    const lg0 = el("linearGradient", { id: g0, x1: "7", y1: "15.5", x2: "11", y2: "12", gradientUnits: "userSpaceOnUse" });
    lg0.appendChild(el("stop", { "stop-color": "#08B962" }));
    lg0.appendChild(el("stop", { offset: "1", "stop-color": "#08B962", "stop-opacity": "0" }));
    const lg1 = el("linearGradient", { id: g1, x1: "8", y1: "5.5", x2: "11.5", y2: "11", gradientUnits: "userSpaceOnUse" });
    lg1.appendChild(el("stop", { "stop-color": "#F94543" }));
    lg1.appendChild(el("stop", { offset: "1", "stop-color": "#F94543", "stop-opacity": "0" }));
    const lg2 = el("linearGradient", { id: g2, x1: "3.5", y1: "13.5", x2: "17.5", y2: "12", gradientUnits: "userSpaceOnUse" });
    lg2.appendChild(el("stop", { "stop-color": "#FABC12" }));
    lg2.appendChild(el("stop", { offset: ".46", "stop-color": "#FABC12", "stop-opacity": "0" }));
    defs.append(lg0, lg1, lg2);
    svg.appendChild(defs);
    svg.appendChild(el("path", { d: dGem, fill: "#3186FF" }));
    svg.appendChild(el("path", { d: dGem, fill: `url(#${g0})` }));
    svg.appendChild(el("path", { d: dGem, fill: `url(#${g1})` }));
    svg.appendChild(el("path", { d: dGem, fill: `url(#${g2})` }));
    return svg;
  }

  if (vendorId === "kimi") {
    svg.appendChild(
      el("path", {
        d: "M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z",
        fill: "#1783FF"
      })
    );
    svg.appendChild(
      el("path", {
        d: "M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z",
        fill: "currentColor"
      })
    );
    return svg;
  }

  if (vendorId === "deepseek") {
    svg.appendChild(
      el("path", {
        d: "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z",
        fill: "#4D6BFE"
      })
    );
    return svg;
  }

  if (vendorId === "glm") {
    svg.appendChild(
      el("path", {
        d: "M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z",
        fill: "#3859FF",
        "fill-rule": "nonzero"
      })
    );
    return svg;
  }

  if (vendorId === "minimax") {
    const gradId = `mais-mm-${uid}`;
    const defs = el("defs");
    const lg = el("linearGradient", { id: gradId, x1: "0%", y1: "50.057%", x2: "100.182%", y2: "50.057%" });
    lg.appendChild(el("stop", { offset: "0%", "stop-color": "#E2167E" }));
    lg.appendChild(el("stop", { offset: "100%", "stop-color": "#FE603C" }));
    defs.appendChild(lg);
    svg.appendChild(defs);
    svg.appendChild(
      el("path", {
        d: "M16.278 2c1.156 0 2.093.927 2.093 2.07v12.501a.74.74 0 00.744.709.74.74 0 00.743-.709V9.099a2.06 2.06 0 012.071-2.049A2.06 2.06 0 0124 9.1v6.561a.649.649 0 01-.652.645.649.649 0 01-.653-.645V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v7.472a2.037 2.037 0 01-2.048 2.026 2.037 2.037 0 01-2.048-2.026v-12.5a.785.785 0 00-.788-.753.785.785 0 00-.789.752l-.001 15.904A2.037 2.037 0 0113.441 22a2.037 2.037 0 01-2.048-2.026V18.04c0-.356.292-.645.652-.645.36 0 .652.289.652.645v1.934c0 .263.142.506.372.638.23.131.514.131.744 0a.734.734 0 00.372-.638V4.07c0-1.143.937-2.07 2.093-2.07zm-5.674 0c1.156 0 2.093.927 2.093 2.07v11.523a.648.648 0 01-.652.645.648.648 0 01-.652-.645V4.07a.785.785 0 00-.789-.78.785.785 0 00-.789.78v14.013a2.06 2.06 0 01-2.07 2.048 2.06 2.06 0 01-2.071-2.048V9.1a.762.762 0 00-.766-.758.762.762 0 00-.766.758v3.8a2.06 2.06 0 01-2.071 2.049A2.06 2.06 0 010 12.9v-1.378c0-.357.292-.646.652-.646.36 0 .653.29.653.646V12.9c0 .418.343.757.766.757s.766-.339.766-.757V9.099a2.06 2.06 0 012.07-2.048 2.06 2.06 0 012.071 2.048v8.984c0 .419.343.758.767.758.423 0 .766-.339.766-.758V4.07c0-1.143.937-2.07 2.093-2.07z",
        fill: `url(#${gradId})`,
        "fill-rule": "nonzero"
      })
    );
    return svg;
  }

  if (vendorId === "qwen") {
    svg.appendChild(
      el("path", {
        d: "M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z",
        fill: "#082dff"
      })
    );
    return svg;
  }

  if (vendorId === "doubao") {
    svg.appendChild(
      el("path", {
        d: "M5.31 15.756c.172-3.75 1.883-5.999 2.549-6.739-3.26 2.058-5.425 5.658-6.358 8.308v1.12C1.501 21.513 4.226 24 7.59 24a6.59 6.59 0 002.2-.375c.353-.12.7-.248 1.039-.378.913-.899 1.65-1.91 2.243-2.992-4.877 2.431-7.974.072-7.763-4.5l.002.001z",
        fill: "#1E37FC"
      })
    );
    svg.appendChild(
      el("path", {
        d: "M22.57 10.283c-1.212-.901-4.109-2.404-7.397-2.8.295 3.792.093 8.766-2.1 12.773a12.782 12.782 0 01-2.244 2.992c3.764-1.448 6.746-3.457 8.596-5.219 2.82-2.683 3.353-5.178 3.361-6.66a2.737 2.737 0 00-.216-1.084v-.002z",
        fill: "#37E1BE"
      })
    );
    svg.appendChild(
      el("path", {
        d: "M14.303 1.867C12.955.7 11.248 0 9.39 0 7.532 0 5.883.677 4.545 1.807 2.791 3.29 1.627 5.557 1.5 8.125v9.201c.932-2.65 3.097-6.25 6.357-8.307.5-.318 1.025-.595 1.569-.829 1.883-.801 3.878-.932 5.746-.706-.222-2.83-.718-5.002-.87-5.617h.001z",
        fill: "#A569FF"
      })
    );
    svg.appendChild(
      el("path", {
        d: "M17.305 4.961a199.47 199.47 0 01-1.08-1.094c-.202-.213-.398-.419-.586-.622l-1.333-1.378c.151.615.648 2.786.869 5.617 3.288.395 6.185 1.898 7.396 2.8-1.306-1.275-3.475-3.487-5.266-5.323z",
        fill: "#1E37FC"
      })
    );
    return svg;
  }

  if (vendorId === "grok") {
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("fill-rule", "evenodd");
    svg.appendChild(
      el("path", {
        d: "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"
      })
    );
    return svg;
  }

  if (vendorId === "openrouter") {
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("fill-rule", "evenodd");
    svg.appendChild(
      el("path", {
        d: "M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z"
      })
    );
    return svg;
  }

  if (vendorId === "ollama") {
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("fill-rule", "evenodd");
    svg.appendChild(
      el("path", {
        d: "M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"
      })
    );
    return svg;
  }

  svg.appendChild(el("circle", { cx: "12", cy: "12", r: "7", stroke: "currentColor", "stroke-width": "1.8" }));
  return svg;
}

function groupSessionsByProject(items, activeWorkspacePath) {
  const activeNorm = activeWorkspacePath ? normalizePathForCompare(activeWorkspacePath) : "";
  const map = new Map();

  for (const item of items || []) {
    if (!item) continue;
    const rawCwd = stripWindowsExtendedPrefix(item.cwd || item.sourceCwd || "").trim();
    const norm = rawCwd ? normalizePathForCompare(rawCwd) : "__global__";
    if (!map.has(norm)) {
      const isGlobal = norm === "__global__";
      const label = isGlobal ? tr("Global / no folder", "全局 / 未绑定目录") : path.basename(rawCwd) || rawCwd;
      map.set(norm, {
        key: norm,
        cwd: rawCwd,
        label,
        isGlobal,
        isCurrentWorkspace: !isGlobal && Boolean(activeNorm) && norm === activeNorm,
        latestMtime: 0,
        items: []
      });
    }
    const g = map.get(norm);
    g.items.push(item);
    const ts = Number(item.mtimeMs || 0);
    if (ts > g.latestMtime) g.latestMtime = ts;
  }

  const groups = Array.from(map.values());
  for (const g of groups) {
    g.items.sort((a, b) => Number(b.mtimeMs || 0) - Number(a.mtimeMs || 0));
  }
  groups.sort((a, b) => {
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    if (a.isGlobal !== b.isGlobal) return a.isGlobal ? 1 : -1;
    if (b.latestMtime !== a.latestMtime) return b.latestMtime - a.latestMtime;
    return a.label.localeCompare(b.label, tr("en-US", "zh-CN"));
  });
  return groups;
}

const ORBIT_SPEED_DURATIONS = {
  muted: { card: 7.4, pill: 5.8, twinkle: 2.35 },
  low: { card: 5.6, pill: 4.4, twinkle: 1.95 },
  medium: { card: 4.2, pill: 3.3, twinkle: 1.65 },
  high: { card: 2.9, pill: 2.25, twinkle: 1.32 },
  xhigh: { card: 2.0, pill: 1.55, twinkle: 1.05 },
  max: { card: 1.45, pill: 1.12, twinkle: 0.85 },
  ultra: { card: 1.05, pill: 0.82, twinkle: 0.7 }
};

function resolveOrbitSpeedTier(effortOrTone) {
  const key = String(effortOrTone || "").toLowerCase();
  if (key === "ultra") return "ultra";
  if (key === "max") return "max";
  if (key === "xhigh") return "xhigh";
  if (key === "high" || key === "enabled" || key === "on") return "high";
  if (key === "low") return "low";
  if (key === "none" || key === "minimal" || key === "muted" || key === "off") return "muted";
  return "medium";
}

function isGeminiCrimsonActive(vendorId, effort) {
  return vendorId === "antigravity" && String(effort || "").toLowerCase() === "xhigh";
}

function attachOrbitEdgeEffect(el, tone = "default", variant = "card", opts = {}) {
  if (!el) return;
  el.classList.add("mais-orbit-card");
  if (variant === "pill") {
    el.classList.add("mais-orbit-pill");
  } else {
    el.classList.remove("mais-orbit-pill");
  }
  el.setAttribute("data-orbit-tone", tone || "default");

  const speedTier = resolveOrbitSpeedTier(opts && opts.speed ? opts.speed : tone);
  el.setAttribute("data-orbit-speed", speedTier);
  if (opts && opts.vendorId) {
    el.setAttribute("data-vendor", opts.vendorId);
  }
  if (opts && opts.geminiCrimson) {
    el.setAttribute("data-gemini-crimson", "true");
  } else {
    el.removeAttribute("data-gemini-crimson");
  }

  const speedCfg = ORBIT_SPEED_DURATIONS[speedTier] || ORBIT_SPEED_DURATIONS.medium;
  const orbitSec = variant === "pill" ? speedCfg.pill : speedCfg.card;
  if (el.style && typeof el.style.setProperty === "function") {
    el.style.setProperty("--mais-orbit-dur", `${orbitSec}s`);
    el.style.setProperty("--mais-orbit-twinkle-dur", `${speedCfg.twinkle}s`);
  }

  const updateParticleTimings = (ringNode) => {
    if (!ringNode || !ringNode.querySelectorAll) return;
    ringNode.setAttribute("data-orbit-speed", speedTier);
    const dots = ringNode.querySelectorAll(".mais-orbit-particle");
    for (const dot of dots) {
      const phaseAttr = dot.getAttribute ? dot.getAttribute("data-phase") : null;
      const phase = Number(phaseAttr || 0);
      if (dot.style && typeof dot.style.setProperty === "function") {
        dot.style.setProperty("--p-dur", `${orbitSec}s`);
        dot.style.setProperty("--p-delay", `${(phase * orbitSec).toFixed(3)}s`);
      }
    }
  };

  const existing = el.querySelector(":scope > .mais-orbit-ring");
  if (
    existing &&
    existing.getAttribute("data-variant") === variant &&
    existing.querySelector(".mais-orbit-border")
  ) {
    updateParticleTimings(existing);
    return;
  }
  if (existing) {
    existing.remove();
  }

  const ring = activeDocument.createElement("div");
  ring.className = "mais-orbit-ring";
  ring.setAttribute("aria-hidden", "true");
  ring.setAttribute("data-variant", variant);
  ring.setAttribute("data-orbit-speed", speedTier);

  // Each stroke follows the rounded edge, leaving the center transparent.
  const svg = "http://www.w3.org/2000/svg";
  const border = activeDocument.createElementNS(svg, "svg");
  border.setAttribute("class", "mais-orbit-border");
  border.setAttribute("focusable", "false");
  for (const segment of ["head", "mid", "tail"]) {
    const stroke = activeDocument.createElementNS(svg, "rect");
    stroke.setAttribute("class", "mais-orbit-spinner is-" + segment);
    stroke.setAttribute("width", "100%");
    stroke.setAttribute("height", "100%");
    stroke.setAttribute("rx", variant === "pill" ? "13" : "16");
    stroke.setAttribute("pathLength", "100");
    border.appendChild(stroke);
  }
  const glow = border.cloneNode(true);
  glow.classList.add("is-glow");
  ring.append(border, glow);

  const particles =
    variant === "pill"
      ? [
          { phase: -0.0, size: "3.0px", alpha: "0.96", star: true },
          { phase: -0.078, size: "2.2px", alpha: "0.78" },
          { phase: -0.194, size: "1.8px", alpha: "0.54", alt: true },
          { phase: -0.347, size: "2.1px", alpha: "0.70" },
          { phase: -0.5, size: "3.0px", alpha: "0.94", star: true },
          { phase: -0.583, size: "2.1px", alpha: "0.74" },
          { phase: -0.722, size: "1.8px", alpha: "0.52", alt: true },
          { phase: -0.867, size: "2.3px", alpha: "0.76" }
        ]
      : [
          { phase: -0.0, size: "3.6px", alpha: "1.0", star: true },
          { phase: -0.048, size: "2.7px", alpha: "0.84" },
          { phase: -0.104, size: "2.0px", alpha: "0.62" },
          { phase: -0.187, size: "2.5px", alpha: "0.78", alt: true },
          { phase: -0.278, size: "1.9px", alpha: "0.55" },
          { phase: -0.365, size: "3.0px", alpha: "0.88", star: true },
          { phase: -0.435, size: "2.0px", alpha: "0.60" },
          { phase: -0.5, size: "3.6px", alpha: "1.0", star: true },
          { phase: -0.548, size: "2.6px", alpha: "0.80" },
          { phase: -0.617, size: "1.9px", alpha: "0.56" },
          { phase: -0.709, size: "2.5px", alpha: "0.80", alt: true },
          { phase: -0.8, size: "3.0px", alpha: "0.90", star: true },
          { phase: -0.87, size: "2.1px", alpha: "0.62" },
          { phase: -0.939, size: "2.4px", alpha: "0.74", alt: true }
        ];
  for (const p of particles) {
    const dot = activeDocument.createElement("span");
    dot.className = `mais-orbit-particle${p.star ? " is-star" : ""}${p.alt ? " is-alt" : ""}`;
    dot.setAttribute("data-phase", String(p.phase));
    dot.style.setProperty("--p-delay", `${(p.phase * orbitSec).toFixed(3)}s`);
    dot.style.setProperty("--p-size", p.size);
    dot.style.setProperty("--p-alpha", p.alpha);
    dot.style.setProperty("--p-dur", `${orbitSec}s`);
    ring.appendChild(dot);
  }
  el.appendChild(ring);
}

function clearPopContentKeepingOrbit(target) {
  if (!target) return;
  if (target.classList && target.classList.contains("mais-popover-viewport")) {
    while (target.firstChild) {
      target.removeChild(target.firstChild);
    }
    return;
  }
  if (target._viewportEl) {
    while (target._viewportEl.firstChild) {
      target._viewportEl.removeChild(target._viewportEl.firstChild);
    }
    return;
  }
  for (const ch of Array.from(target.children)) {
    if (!ch.classList || !ch.classList.contains("mais-orbit-ring")) {
      target.removeChild(ch);
    }
  }
}

function computePopoverRect({
  anchorRect,
  verticalAnchorRect,
  boundsRect,
  viewport,
  naturalWidth = 240,
  naturalHeight = 260,
  opts = {}
}) {
  const vw = Math.max(240, Number(viewport && viewport.width) || 1280);
  const vh = Math.max(200, Number(viewport && viewport.height) || 800);
  const aRect = anchorRect || { left: 16, top: 60, right: 120, bottom: 90, width: 104, height: 30 };
  const vRect = verticalAnchorRect || aRect;
  const hasBounds = boundsRect && boundsRect.width > 40 && boundsRect.height > 40;
  const pad = boundsRect && boundsRect.width < 260 ? 6 : 8;

  const minLeft = hasBounds ? Math.max(pad, boundsRect.left + pad) : pad;
  const maxRight = hasBounds ? Math.min(vw - pad, boundsRect.right - pad) : vw - pad;
  const minTop = hasBounds ? Math.max(pad, boundsRect.top + pad) : pad;
  const maxBottom = hasBounds ? Math.min(vh - pad, boundsRect.bottom - pad) : vh - pad;

  const rawAvailW = Math.max(120, Math.floor(maxRight - minLeft));
  const availW = Math.min(vw - pad * 2, Math.max(168, rawAvailW));
  const availH = Math.max(140, Math.floor(maxBottom - minTop));
  const gap = opts && typeof opts.gap === "number" ? opts.gap : 6;

  let width = null;
  let minWidth = null;
  let maxWidth = availW;

  if (opts && opts.matchAnchorWidth && vRect.width > 40) {
    const cap = opts.maxMatchWidth ? Math.min(vRect.width, opts.maxMatchWidth) : vRect.width;
    width = Math.round(Math.min(cap, availW));
    maxWidth = availW;
  } else {
    const reqMax = opts && opts.maxWidth ? opts.maxWidth : 300;
    const reqMin = opts && opts.minWidth ? opts.minWidth : 200;
    maxWidth = Math.round(Math.min(reqMax, availW));
    minWidth = Math.round(Math.min(reqMin, maxWidth));
  }

  const spaceAbove = Math.max(0, vRect.top - gap - minTop);
  const spaceBelow = Math.max(0, maxBottom - (vRect.bottom + gap));
  const preferTop = Boolean(opts && opts.placement === "top");
  const estH = Math.max(60, Math.round(naturalHeight || 200));

  let actualPlacement = preferTop ? "top" : "bottom";
  if (preferTop && spaceAbove < estH && spaceBelow > spaceAbove && spaceBelow >= 120) {
    actualPlacement = "bottom";
  } else if (!preferTop && spaceBelow < estH && spaceAbove > spaceBelow && spaceAbove >= 120) {
    actualPlacement = "top";
  }

  const sideSpace = actualPlacement === "top" ? spaceAbove : spaceBelow;
  const reqMaxH = opts && opts.maxHeight ? opts.maxHeight : 360;
  const maxHeight = Math.floor(Math.max(120, Math.min(reqMaxH, sideSpace > 110 ? sideSpace : availH, availH)));

  const effectiveAvailW = Math.max(120, Math.floor(maxRight - minLeft));
  const popW = Math.min(
    width !== null ? width : Math.max(minWidth || 0, Math.min(naturalWidth || maxWidth, maxWidth)),
    effectiveAvailW
  );
  const popH = Math.min(estH, maxHeight, availH);

  let left;
  if (opts && opts.align === "right") {
    const refRight = opts.verticalAnchorEl && vRect.right ? vRect.right : aRect.right;
    left = refRight - popW;
  } else if (opts && opts.align === "center") {
    const refRect = vRect.width >= popW ? vRect : hasBounds ? boundsRect : aRect;
    left = refRect.left + (refRect.width - popW) / 2;
  } else {
    left = opts && opts.matchAnchorWidth ? vRect.left : aRect.left;
  }
  const maxLeftAllowed = Math.max(minLeft, maxRight - popW);
  left = Math.round(Math.max(minLeft, Math.min(left, maxLeftAllowed)));

  let top = actualPlacement === "top" ? vRect.top - popH - gap : vRect.bottom + gap;
  const maxTopAllowed = Math.max(minTop, maxBottom - popH);
  top = Math.round(Math.max(minTop, Math.min(top, maxTopAllowed)));

  const anchorCenterX = aRect.left + (aRect.width || 0) / 2;
  const originX = Math.round(Math.max(14, Math.min(Math.max(14, popW - 14), anchorCenterX - left)));
  const originY = actualPlacement === "top" ? Math.round(popH) : 0;

  return {
    left,
    top,
    width,
    minWidth,
    maxWidth,
    maxHeight,
    popW: Math.round(popW),
    popH: Math.round(popH),
    actualPlacement,
    originX,
    originY,
    bounds: { minLeft, maxRight, minTop, maxBottom, availW, availH }
  };
}

function listLocalDrives() {
  if (process.platform !== "win32") return ["/"];
  const drives = [];
  for (let code = 67; code <= 90; code++) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(root)) drives.push(root);
    } catch (_) { /* Skip inaccessible drives. */ }
  }
  return drives.length > 0 ? drives : ["C:\\"];
}

async function pickFolderViaElectron(defaultPath) {
  try {
    let dialog = null;
    try {
      const electron = require("electron");
      dialog = (electron && electron.remote && electron.remote.dialog) || (electron && electron.dialog);
    } catch (_) { /* Try the host dialog bridge below. */ }
    if (!dialog && typeof window !== "undefined" && window.electron && window.electron.remote) {
      dialog = window.electron.remote.dialog;
    }
    if (!dialog || typeof dialog.showOpenDialog !== "function") {
      return { supported: false, path: "" };
    }
    const res = await dialog.showOpenDialog({
      title: tr("Choose a workspace folder", "选择工作空间文件夹"),
      defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : os.homedir(),
      properties: ["openDirectory"]
    });
    if (res && !res.canceled && Array.isArray(res.filePaths) && res.filePaths[0]) {
      return { supported: true, path: res.filePaths[0] };
    }
    return { supported: true, path: "" };
  } catch (_) {
    return { supported: false, path: "" };
  }
}

function pickFolderViaWindowsDialog(defaultPath) {
  if (process.platform !== "win32") return Promise.resolve("");
  return new Promise((resolve) => {
    const start = defaultPath && fs.existsSync(defaultPath) ? String(defaultPath) : os.homedir();
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;",
      tr("$dlg.Description = 'Choose a workspace folder';", "$dlg.Description = '选择工作空间文件夹';"),
      "$dlg.UseDescriptionForTitle = $true;",
      "$dlg.SelectedPath = $env:ASTRONOTE_FOLDER;",
      "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }"
    ].join(" ");
    const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(powershell, ["-NoProfile", "-STA", "-Command", psScript], {
      env: { ...process.env, ASTRONOTE_FOLDER: start }, shell: false, windowsHide: true
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
    });
    child.on("close", () => resolve(out.trim()));
    child.on("error", () => resolve(""));
  });
}

function styleModal(modal, variant) {
  modal.modalEl.addClass("mais-dialog");
  modal.contentEl.addClass("mais-modal");
  if (variant) {
    modal.modalEl.addClass(variant + "-dialog");
    modal.contentEl.addClass(variant);
  }
}

class WorkspacePickerModal extends Modal {
  constructor(app, { defaultPath, vaultPath, onSelect }) {
    super(app);
    this.vaultPath = vaultPath || os.homedir();
    this.currentDir =
      defaultPath && fs.existsSync(defaultPath) && fs.statSync(defaultPath).isDirectory()
        ? path.resolve(defaultPath)
        : path.resolve(this.vaultPath);
    this.onSelect = onSelect;
    this.filterQuery = "";
    this.pathInputEl = null;
    this.upBtnEl = null;
    this.listEl = null;
    this.selectedPathEl = null;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this, "mais-folder-modal");
    contentEl.createEl("h3", { text: tr("Choose a workspace folder", "选择工作空间文件夹") });

    // Quick-jump bar + Native system dialog trigger
    const quickBar = contentEl.createDiv({ cls: "mais-folder-quick" });
    const addQuick = (label, dirPath, primary) => {
      if (!dirPath || !fs.existsSync(dirPath)) return;
      const btn = quickBar.createEl("button", {
        cls: `mais-folder-chip${primary ? " is-highlight" : ""}`,
        attr: { type: "button", title: dirPath },
        text: label
      });
      btn.addEventListener("click", () => this.navigateTo(dirPath));
    };

    addQuick(tr("Current vault", "当前仓库"), this.vaultPath, false);
    addQuick(tr("Desktop", "桌面"), path.join(os.homedir(), "Desktop"), false);
    addQuick(tr("Documents", "文档"), path.join(os.homedir(), "Documents"), false);
    addQuick(tr("Home", "主目录"), os.homedir(), false);
    for (const d of listLocalDrives()) {
      addQuick(d.replace(/\\$/, ""), d, false);
    }

    if (process.platform === "win32") {
      const sysBtn = quickBar.createEl("button", {
        cls: "mais-folder-chip is-highlight",
        attr: { type: "button", title: tr("Open the Windows folder picker", "打开 Windows 原生文件夹选择对话框") }
      });
      const sysIcon = sysBtn.createSpan({ cls: "mais-folder-chip-icon" });
      setIcon(sysIcon, "folder-open");
      sysBtn.createSpan({ text: tr("System picker", "系统选择框") });
      sysBtn.addEventListener("click", async () => {
        const chosen = await pickFolderViaWindowsDialog(this.currentDir);
        if (chosen && fs.existsSync(chosen)) {
          this.close();
          if (this.onSelect) this.onSelect(chosen);
        }
      });
    }

    // Path navigation bar
    const navRow = contentEl.createDiv({ cls: "mais-folder-nav" });
    this.upBtnEl = navRow.createEl("button", {
      cls: "mais-btn mais-folder-up-btn",
      attr: { type: "button", title: tr("Go to parent folder", "返回上一级目录"), "aria-label": tr("Up", "返回上一级") }
    });
    setIcon(this.upBtnEl, "arrow-up");
    this.upBtnEl.addEventListener("click", () => {
      const parent = path.dirname(this.currentDir);
      if (parent && parent !== this.currentDir) {
        this.navigateTo(parent);
      }
    });

    this.pathInputEl = navRow.createEl("input", {
      cls: "mais-modal-input mais-folder-path-input",
      attr: { type: "text", placeholder: tr("Path…", "路径…") }
    });
    this.pathInputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.navigateFromInput();
      }
    });

    const goBtn = navRow.createEl("button", {
      cls: "mais-btn",
      attr: { type: "button" },
      text: tr("Go", "进入")
    });
    goBtn.addEventListener("click", () => this.navigateFromInput());

    // Subfolder filter
    const filterInput = contentEl.createEl("input", {
      cls: "mais-modal-input mais-folder-filter-input",
      attr: { type: "text", placeholder: tr("Filter subfolders…", "筛选当前目录下的子文件夹…") }
    });
    filterInput.addEventListener("input", () => {
      this.filterQuery = (filterInput.value || "").trim().toLowerCase();
      this.renderFolders();
    });

    this.listEl = contentEl.createDiv({ cls: "mais-folder-list" });

    // Footer actions
    const footer = contentEl.createDiv({ cls: "mais-folder-footer" });
    this.selectedPathEl = footer.createDiv({ cls: "mais-folder-selected" });

    const actions = footer.createDiv({ cls: "mais-modal-actions" });
    const cancelBtn = actions.createEl("button", {
      cls: "mais-btn",
      attr: { type: "button" },
      text: tr("Cancel", "取消")
    });
    cancelBtn.addEventListener("click", () => this.close());
    const chooseBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      attr: { type: "button" },
      text: tr("Select folder", "选择此文件夹")
    });
    chooseBtn.addEventListener("click", () => {
      if (fs.existsSync(this.currentDir) && fs.statSync(this.currentDir).isDirectory()) {
        this.close();
        if (this.onSelect) this.onSelect(this.currentDir);
      }
    });

    this.renderFolders();
  }

  navigateFromInput() {
    const raw = (this.pathInputEl && this.pathInputEl.value ? this.pathInputEl.value : "").trim();
    if (!raw) return;
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) {
      this.navigateTo(raw);
    } else {
      new Notice(tr("Folder not found: {0}", "目录不存在：{0}", raw));
    }
  }

  navigateTo(dirPath) {
    try {
      const resolved = path.resolve(dirPath);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        this.currentDir = resolved;
        this.renderFolders();
      }
    } catch (_) { /* Keep the current directory if the target disappeared. */ }
  }

  renderFolders() {
    if (this.pathInputEl) this.pathInputEl.value = this.currentDir;
    if (this.selectedPathEl) this.selectedPathEl.setText(tr("Selected: {0}", "当前选定：{0}", this.currentDir));
    if (this.upBtnEl) {
      this.upBtnEl.disabled = path.dirname(this.currentDir) === this.currentDir;
    }
    if (!this.listEl) return;
    this.listEl.empty();

    let subDirs = [];
    try {
      subDirs = fs
        .readdirSync(this.currentDir, { withFileTypes: true })
        .filter((ent) => ent.isDirectory() && (!this.filterQuery || ent.name.toLowerCase().includes(this.filterQuery)))
        .sort((a, b) => a.name.localeCompare(b.name, tr("en-US", "zh-CN")));
    } catch (err) {
      this.listEl.createDiv({
        cls: "mais-pop-empty",
        text: tr("Cannot read folder: {0}", "无法读取该目录：{0}", err && err.message ? err.message : tr("Permission denied", "权限不足"))
      });
      return;
    }

    if (subDirs.length === 0) {
      this.listEl.createDiv({
        cls: "mais-pop-empty",
        text: this.filterQuery ? tr("No matching subfolders", "没有匹配的子文件夹") : tr("No subfolders. Click “Select folder” to use this folder.", "当前目录下没有子文件夹（可直接点击右下角“选择此文件夹”）")
      });
      return;
    }

    for (const ent of subDirs.slice(0, 200)) {
      const fullPath = path.join(this.currentDir, ent.name);
      const itemBtn = this.listEl.createEl("button", {
        cls: "mais-folder-item",
        attr: { type: "button", title: fullPath }
      });
      const fIcon = itemBtn.createSpan({ cls: "mais-pop-item-icon" });
      setIcon(fIcon, "folder");
      itemBtn.createSpan({ cls: "mais-folder-item-name", text: ent.name });
      const chev = itemBtn.createSpan({ cls: "mais-chevron" });
      setIcon(chev, "chevron-right");
      itemBtn.addEventListener("click", () => this.navigateTo(fullPath));
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class TextInputModal extends Modal {
  constructor(app, { title, placeholder, defaultValue, hint, confirmText, onSubmit }) {
    super(app);
    this.opts = { title, placeholder, defaultValue, hint, confirmText, onSubmit };
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this);
    contentEl.createEl("h3", { text: this.opts.title });
    if (this.opts.hint) {
      contentEl.createDiv({ cls: "mais-modal-hint", text: this.opts.hint });
    }
    const input = contentEl.createEl("input", {
      cls: "mais-modal-input",
      attr: { type: "text", placeholder: this.opts.placeholder || "" }
    });
    input.value = this.opts.defaultValue || "";

    const actions = contentEl.createDiv({ cls: "mais-modal-actions" });
    const cancelBtn = actions.createEl("button", { cls: "mais-btn", text: tr("Cancel", "取消") });
    cancelBtn.addEventListener("click", () => this.close());
    const okBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      text: this.opts.confirmText || tr("OK", "确定")
    });
    const submit = () => {
      const val = (input.value || "").trim();
      this.close();
      if (this.opts.onSubmit) this.opts.onSubmit(val);
    };
    okBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submit();
      }
    });
    window.setTimeout(() => input.focus(), 30);
  }

  onClose() {
    this.contentEl.empty();
  }
}

function usesCli(vendorId, cfg) {
  return vendorId === "codex" || (["antigravity", "kimi", "claude"].includes(vendorId) && cfg.mode === "cli");
}

function permissionForUi(mode, vendorId, cfg) {
  if (!usesCli(vendorId, cfg)) return mode;
  if (mode.value === "workspace-ask") {
    return { ...mode, shortLabel: tr("Ask per turn", "本轮确认"), label: tr("Confirm before running", "运行前确认"), desc: tr("Approve the whole CLI turn. Individual writes cannot be reviewed.", "每轮启动 CLI 前确认，无法逐文件审批") };
  }
  if (mode.value === "chat-only") {
    return { ...mode, desc: tr("API only. A CLI may still read files.", "仅 API 支持。CLI 无法保证不读文件") };
  }
  if (mode.value === "read-only" && vendorId !== "codex") {
    return { ...mode, shortLabel: tr("Plan mode", "计划模式"), label: tr("Plan mode", "计划模式"), desc: tr("Ask the CLI to use its native plan mode. The CLI enforces the limits.", "使用 CLI 原生计划模式，实际限制由 CLI 执行") };
  }
  if (mode.value === "workspace-write" && vendorId !== "codex") {
    return { ...mode, desc: tr("Use the CLI's editing mode. The CLI controls the scope.", "使用 CLI 的编辑模式，执行范围由 CLI 自身控制") };
  }
  return mode;
}

function getVendorKey(app, cfg) {
  if (!cfg.apiKeySecret) return (cfg.apiKey || "").trim();
  try {
    return (app.secretStorage.getSecret(cfg.apiKeySecret) || "").trim();
  } catch (_) {
    return "";
  }
}

function restrictPermission(original, current) {
  const rank = (value) => PERMISSION_MODES.findIndex((p) => p.value === value);
  const index = Math.min(rank(original), rank(current));
  return index < 0 ? "chat-only" : PERMISSION_MODES[index].value;
}

// Review operations are tied to a fixed target and a snapshot, never the active leaf at apply time.
function astralButton(parent, label, icon, action, cls = "mais-btn", iconOnly = false) {
  const button = parent.createEl("button", { cls, attr: { type: "button", title: label, "aria-label": label } });
  if (icon) setIcon(button.createSpan({ cls: "mais-tool-icon" }), icon);
  if (!iconOnly) button.createSpan({ text: label });
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    button.disabled = true;
    try { await action(button); }
    catch (error) { new Notice(error.message || String(error)); }
    finally { button.disabled = false; }
  });
  return button;
}

function changedFileError() {
  return new Error(tr("The target changed. Review it again.", "目标已更改，请重新预览。"));
}

// Trim matching ends, then use a bounded LCS. On large rewrites show the entire changed
// middle as deletions and additions instead of allocating a quadratic matrix.
function lineChanges(before, after) {
  const lines = (s) => s === "" ? [] : s.split("\n");
  const a = lines(before), b = lines(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const rows = [];
  let i = start, j = start;
  const emit = (op) => {
    const oldLine = op === "+" ? null : ++i;
    const newLine = op === "-" ? null : ++j;
    rows.push({ op, oldLine, newLine, text: oldLine === null ? b[j - 1] : a[i - 1] });
  };
  for (let k = Math.max(0, start - 3); k < start; k++) {
    rows.push({ op: " ", oldLine: k + 1, newLine: k + 1, text: a[k] });
  }
  const n = endA - start, m = endB - start, stride = m + 1;
  if (n && m && (n + 1) * stride <= 1000000) {
    const dp = new Uint32Array((n + 1) * stride);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        const pos = x * stride + y;
        dp[pos] = a[start + x] === b[start + y] ? 1 + dp[pos + stride + 1] : Math.max(dp[pos + 1], dp[pos + stride]);
      }
    }
    while (i < endA && j < endB) {
      const pos = (i - start) * stride + (j - start);
      emit(a[i] === b[j] ? " " : dp[pos + stride] >= dp[pos + 1] ? "-" : "+");
    }
  }
  while (i < endA) emit("-");
  while (j < endB) emit("+");
  while (i < Math.min(a.length, endA + 3)) emit(" ");
  return rows;
}

function mountDiff(container, before, after) {
  container.empty();
  const rows = lineChanges(before, after);
  const bar = container.createDiv({ cls: "mais-review-totals" });
  const added = rows.filter(r => r.op === "+").length, removed = rows.filter(r => r.op === "-").length;
  bar.createSpan({ text: "+" + added, cls: "mais-diff-add" });
  bar.createSpan({ text: "−" + removed, cls: "mais-diff-del" });
  const viewport = container.createDiv({ cls: "mais-diff-view", attr: { tabindex: "0" } });
  const pages = Math.max(1, Math.ceil(rows.length / 120));
  let page = 0, prev, next, status;
  const draw = () => {
    viewport.empty();
    for (const r of rows.slice(page * 120, (page + 1) * 120)) {
      const row = viewport.createDiv({ cls: "mais-diff-line" + (r.op === "+" ? " mais-diff-add" : r.op === "-" ? " mais-diff-del" : "") });
      row.createSpan({ cls: "mais-diff-location", text: String(r.oldLine || "·") + " " + String(r.newLine || "·") });
      row.createSpan({ text: r.op });
      row.createSpan({ text: r.text.replace(/\r$/, "␍") || "\u00a0" });
    }
    viewport.scrollTop = 0;
    if (status) {
      status.setText((page + 1) + " / " + pages);
      prev.disabled = page === 0;
      next.disabled = page === pages - 1;
    }
  };
  if (pages > 1) {
    const nav = (delta) => { page = Math.max(0, Math.min(pages - 1, page + delta)); draw(); };
    prev = bar.createEl("button", { text: "‹", attr: { type: "button", "aria-label": tr("Previous page", "上一页") } });
    status = bar.createSpan({ attr: { "aria-live": "polite" } });
    next = bar.createEl("button", { text: "›", attr: { type: "button", "aria-label": tr("Next page", "下一页") } });
    prev.onclick = () => nav(-1);
    next.onclick = () => nav(1);
  }
  draw();
}

function rememberEdit(plugin, change) {
  const edits = plugin.recentEdits || (plugin.recentEdits = []);
  edits.push(change);
  while (edits.length > 8 || (edits.length > 1 && edits.reduce((n, e) => n + e.before.length + e.after.length, 0) > 4000000)) edits.shift();
  plugin.updateUndo?.();
}

function openMarkdown(app, file) {
  const matches = (view) => view?.file === file && view?.editor;
  const active = app.workspace.getActiveViewOfType?.(MarkdownView);
  if (matches(active)) return active;
  return app.workspace.getLeavesOfType?.("markdown").map(l => l.view).find(matches) || null;
}

function editorPlan(editor, mode, insertion) {
  const before = editor.getValue();
  const from = editor.posToOffset(editor.getCursor("from"));
  const to = editor.posToOffset(editor.getCursor("to"));
  const start = mode === "replace" ? from : to;
  const text = mode === "after" && from !== to ? "\n\n" + insertion : insertion;
  return { before, after: before.slice(0, start) + text + before.slice(to), start, end: to, text };
}

// Use a single editor transaction, keeping the native Undo command intact.
function applyEditorPlan(editor, plan) {
  if (editor.getValue() !== plan.before) throw changedFileError();
  editor.replaceRange(plan.text, editor.offsetToPos(plan.start), editor.offsetToPos(plan.end));
}

class InsertReviewModal extends Modal {
  constructor(plugin, view, content) {
    super(plugin.app);
    this.plugin = plugin;
    this.view = view;
    this.content = content;
  }
  onOpen() {
    const { contentEl: root, view, plugin } = this;
    const { editor, file } = view;
    const target = file.path;
    const keep = editorPlan(editor, "after", this.content);
    const replace = editorPlan(editor, "replace", this.content);
    let selected = keep;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Review changes", "预览修改") });
    root.createDiv({ cls: "mais-modal-path", text: target });
    const diff = root.createDiv();
    if (keep.start !== replace.start) {
      const choice = root.createEl("select", { cls: "mais-modal-input", attr: { "aria-label": tr("Insert into note", "插入笔记") } });
      choice.createEl("option", { text: tr("Keep selection and insert below", "保留选区并在下方插入"), attr: { value: "after" } });
      choice.createEl("option", { text: tr("Replace selection", "替换选区"), attr: { value: "replace" } });
      root.insertBefore(choice, diff);
      choice.onchange = () => {
        selected = choice.value === "replace" ? replace : keep;
        mountDiff(diff, selected.before, selected.after);
      };
    }
    mountDiff(diff, keep.before, keep.after);
    const actions = root.createDiv({ cls: "mais-modal-actions" });
    const cancel = astralButton(actions, tr("Cancel", "取消"), "", () => this.close());
    astralButton(actions, tr("Apply changes", "应用修改"), "check", () => {
      if (view.file !== file || file.path !== target || view.editor !== editor || openMarkdown(this.app, file) !== view) throw changedFileError();
      applyEditorPlan(editor, selected);
      rememberEdit(plugin, { file, target, before: selected.before, after: editor.getValue() });
      this.close();
      new Notice(tr("Inserted at the cursor", "已插入到当前笔记光标处"));
    }, "mais-btn mais-btn-primary");
    cancel.focus();
  }
  onClose() { this.contentEl.empty(); }
}

async function loadWriteTarget(app, context, check) {
  const requireText = (value) => {
    if (value.includes("\0") || value.includes("\ufffd")) throw new Error(tr("Only UTF-8 text can be edited.", "仅可编辑 UTF-8 文本。"));
    return value;
  };
  if (context.useObsidianVault) {
    const file = app.vault.getAbstractFileByPath(check.relPath);
    if (file?.children) throw changedFileError();
    const view = file && openMarkdown(app, file);
    const before = !file ? "" : view ? view.editor.getValue() : await app.vault.read(file);
    return { file, before: requireText(before), created: !file };
  }
  const exists = fs.existsSync(check.absPath);
  const before = exists ? await fs.promises.readFile(check.absPath, "utf8") : "";
  return { external: check.absPath, before: requireText(before), created: !exists };
}

async function replaceReviewedText(app, edit, expected, next, allowed) {
  const guard = (value) => {
    if (!allowed() || expected !== value) throw changedFileError();
    return next;
  };
  if (edit.external) {
    guard(await fs.promises.readFile(edit.external, "utf8"));
    await fs.promises.writeFile(edit.external, next, "utf8");
    return;
  }
  const file = edit.file;
  if (!file || file.path !== edit.target || app.vault.getAbstractFileByPath(edit.target) !== file) throw changedFileError();
  const view = openMarkdown(app, file);
  if (view) {
    const editor = view.editor;
    guard(editor.getValue());
    editor.replaceRange(next, { line: 0, ch: 0 }, editor.offsetToPos(expected.length));
  } else {
    await app.vault.process(file, guard);
  }
}

async function undoAstralEdit(plugin) {
  const edits = plugin.recentEdits;
  const edit = edits?.at(-1);
  if (!edit) return new Notice(tr("Nothing to undo", "没有可撤销的修改"));
  const allowed = () => plugin.recentEdits?.at(-1) === edit;
  const ok = await new Promise(resolve => new WriteApprovalModal(plugin.app, {
    workspacePath: edit.root || plugin.app.vault.getName(), relPath: edit.target,
    before: edit.after, contentPreview: edit.before, undo: true, remove: edit.created, onResolve: resolve
  }).open());
  if (!ok) return;
  const { app } = plugin;
  if (!allowed()) throw changedFileError();
  if (edit.external) await verifyDiskTarget(edit.root, { absPath: edit.external });
  if (!edit.created) {
    await replaceReviewedText(app, edit, edit.after, edit.before, allowed);
  } else if (edit.external) {
    if (await fs.promises.readFile(edit.external, "utf8") !== edit.after || !allowed()) throw changedFileError();
    const shell = require("electron").shell;
    if (!shell?.trashItem) throw new Error(tr("Source unavailable", "来源不可用"));
    await shell.trashItem(edit.external);
  } else {
    const file = app.vault.getAbstractFileByPath(edit.target);
    if (!file || file !== edit.file || file.path !== edit.target) throw changedFileError();
    const view = openMarkdown(app, file);
    if ((view && view.editor.getValue() !== edit.after) || await app.vault.read(file) !== edit.after || !allowed()) throw changedFileError();
    await app.vault.trash(file, false);
  }
  if (allowed()) edits.pop();
  plugin.updateUndo?.();
  new Notice(tr("Change undone", "已撤销修改"));
}

// Defend disk operations against linked directories, including Windows junctions.
async function verifyDiskTarget(root, check) {
  const physicalRoot = await fs.promises.realpath(root);
  let target = check.absPath;
  while (!fs.existsSync(target)) {
    const parent = path.dirname(target);
    if (parent === target) throw changedFileError();
    target = parent;
  }
  const real = await fs.promises.realpath(target);
  const rel = path.relative(physicalRoot, real);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel) ||
      path.relative(physicalRoot, real) !== path.relative(path.resolve(root), target)) throw changedFileError();
}

async function writeWorkspaceChange(view, check, content, runCtx, mode, stillAllowed) {
  const context = runCtx.context;
  const { workspacePath: root, useObsidianVault } = context;
  const { app, plugin } = view;
  const target = check.relPath;
  const stopped = () => ({ error: tr("Permissions changed or task stopped. Write canceled.", "权限已更改或任务已停止，已取消写入") });
  if (!useObsidianVault) await verifyDiskTarget(root, check);
  const snapshot = await loadWriteTarget(app, context, check);
  if (!stillAllowed()) return stopped();
  if (!snapshot.created && content === snapshot.before) return { status: "unchanged", path: target };
  if (mode === "workspace-ask") {
    const ok = await view.requestWriteConfirmation(root, target, content, runCtx, false, snapshot.before);
    if (!ok) return { error: tr("User denied write to {0}", "用户拒绝写入文件：{0}", target) };
  }
  if (!stillAllowed()) return stopped();
  const edit = { ...snapshot, root, target, after: content };
  if (!useObsidianVault) await verifyDiskTarget(root, check);
  if (!snapshot.created) {
    await replaceReviewedText(app, edit, snapshot.before, content, stillAllowed);
  } else if (useObsidianVault) {
    const parts = target.split("/").slice(0, -1);
    let curr = "";
    for (const part of parts) {
      curr = curr ? curr + "/" + part : part;
      if (!app.vault.getAbstractFileByPath(curr)) await app.vault.createFolder(curr);
      if (!stillAllowed()) return stopped();
    }
    if (app.vault.getAbstractFileByPath(target)) throw changedFileError();
    edit.file = await app.vault.create(target, content);
  } else {
    await fs.promises.mkdir(path.dirname(check.absPath), { recursive: true });
    await verifyDiskTarget(root, check);
    if (!stillAllowed()) return stopped();
    await fs.promises.writeFile(check.absPath, content, { flag: "wx", encoding: "utf8" });
  }
  rememberEdit(plugin, edit);
  return { status: snapshot.created ? "created" : "updated", path: target };
}

// Only attach locations supplied by the editor, PDF viewer or a successful file tool.
// Model-generated paths are never promoted to source buttons.
function validSource(source) {
  const p = source?.path;
  return typeof p === "string" && !!p && !/^[\\/]|[:\0\r\n]|(?:^|[\\/])(?:\.\.?|\.obsidian|\.git)(?:[\\/]|$)/i.test(p);
}

function uniqueSources(items) {
  const seen = new Set();
  return items.filter(s => {
    if (!validSource(s)) return false;
    const key = JSON.stringify([s.external, s.path, s.line, s.ch, s.page, s.box, s.excerpt]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function recordSource(run, source) {
  if (!validSource(source)) return;
  const refs = run.sources || (run.sources = []);
  if (refs.length < 160) refs.push(source);
}

function attachmentSource(att) {
  if (att.source && validSource(att.source)) return att.source;
  if (att.kind === "quote" && /\.md$/i.test(att.sourcePath || "")) {
    return { path: att.sourcePath, excerpt: String(att.text || "").slice(0, 240) };
  }
  return null;
}

function sourceLabel(s) {
  const place = s.page ? " · p. " + s.page : s.line ? " · L" + s.line : "";
  return path.basename(s.path) + place;
}

function locateExcerpt(text, source) {
  const excerpt = (source.excerpt || "").trim().replace(/\r\n/g, "\n");
  const line = Math.max(0, (source.line || 1) - 1);
  if (!excerpt) return { line, ch: 0, length: 0 };
  // Match logical lines, but return a span in the original text's code units.
  const original = text;
  if (excerpt.includes("\n")) text = text.replace(/\r\n/g, "\n");
  const pos = text.indexOf(excerpt);
  if (pos < 0) return null;
  let found = pos;
  if (text.indexOf(excerpt, pos + 1) >= 0) {
    const expected = text.split("\n", line + 1);
    if (!source.line || expected.length <= line) return null;
    const offset = expected.slice(0, line).reduce((sum, t) => sum + t.length + 1, 0);
    if (Number.isInteger(source.ch) && source.ch >= 0 && source.ch <= expected[line].length &&
        text.startsWith(excerpt, offset + source.ch)) {
      found = offset + source.ch;
    } else {
      found = text.indexOf(excerpt, offset);
      const next = text.indexOf(excerpt, found + 1);
      const end = offset + expected[line].length;
      if (found < 0 || found > end || (next >= 0 && next <= end)) return null;
    }
  }
  const preceding = text.slice(0, found);
  const startLine = preceding.split("\n").length - 1;
  let length = excerpt.length;
  if (text !== original) {
    const endLine = startLine + excerpt.split("\n").length - 1;
    const lines = original.split("\n", endLine);
    for (let i = startLine; i < endLine; i++) {
      if (lines[i].endsWith("\r")) length++;
    }
  }
  return { line: startLine, ch: found - preceding.lastIndexOf("\n") - 1, length };
}

function sourceFromView(view, text = "") {
  if (!view?.file) return null;
  const source = { path: view.file.path };
  if (text) {
    source.excerpt = text.trim().slice(0, 240);
    const selection = view.editor?.getSelection?.();
    if (selection && selection.trim() === text.trim()) {
      const from = view.editor.getCursor("from");
      const prefix = selection.slice(0, selection.length - selection.trimStart().length).split("\n");
      source.line = from.line + prefix.length;
      source.ch = (prefix.length === 1 ? from.ch : 0) + prefix.at(-1).length;
    }
  }
  return source;
}

function viewUnderNode(app, node) {
  let view;
  app.workspace.iterateAllLeaves?.(leaf => {
    if (leaf.view?.file && leaf.view.containerEl?.contains(node)) view = leaf.view;
  });
  return view;
}

function validBox(box) {
  return Array.isArray(box) && box.length === 4 && box.every(n => Number.isInteger(n) && n >= 0 && n <= 10000) &&
    box[0] < box[2] && box[1] < box[3];
}

function regionSource(app, node, rect, text = "") {
  const view = viewUnderNode(app, node);
  const page = node?.closest?.(".page[data-page-number]");
  if (!page) return view?.file?.extension === "pdf" ? null : sourceFromView(view, text);
  const embed = page.closest(".internal-embed[src]");
  const embedded = embed && app.metadataCache?.getFirstLinkpathDest(embed.getAttribute("src").split("#")[0], view?.file?.path || "");
  const file = embed ? embedded : view?.file;
  const number = Number(page.getAttribute("data-page-number"));
  if (!/\.pdf$/i.test(file?.path || "") || !Number.isInteger(number) || number < 1) return null;
  const bounds = page.getBoundingClientRect();
  const source = { path: file.path, page: number };
  if (text) source.excerpt = text.trim().slice(0, 240);
  if (bounds.width && bounds.height) {
    const x = (v) => Math.round(Math.min(1, Math.max(0, (v - bounds.left) / bounds.width)) * 10000);
    const y = (v) => Math.round(Math.min(1, Math.max(0, (v - bounds.top) / bounds.height)) * 10000);
    source.box = [x(rect.left), y(rect.top), x(rect.right), y(rect.bottom)];
  }
  return source;
}

// Crop the PDF's own rendered pixels. The viewer may be scaled or on a HiDPI screen.
function cropPdfPage(node, rect) {
  const canvas = node?.closest?.(".page[data-page-number]")?.querySelector("canvas");
  if (!canvas?.width || !canvas?.height) return "";
  const b = canvas.getBoundingClientRect();
  if (!b.width || !b.height || rect.left < b.left || rect.right > b.right || rect.top < b.top || rect.bottom > b.bottom) return "";
  const sx = canvas.width / b.width, sy = canvas.height / b.height;
  const w = rect.width * sx, h = rect.height * sy;
  const scale = Math.min(1, 2400 / Math.max(w, h));
  const out = canvas.ownerDocument.createElement("canvas");
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  try {
    out.getContext("2d").drawImage(canvas, (rect.left - b.left) * sx, (rect.top - b.top) * sy, w, h, 0, 0, out.width, out.height);
    return out.toDataURL("image/png");
  } catch (_) { return ""; }
}

async function revealSource(view, s) {
  if (!validSource(s)) return;
  const { workspace, vault } = view.app;
  const missing = tr("Source unavailable", "来源不可用");
  if (s.external) {
    const root = view.getActiveWorkspacePath();
    if (root !== s.external || !["read-only", "workspace-ask", "workspace-write", "full-access"].includes(view.plugin.settings.permissionMode)) throw new Error(missing);
    const check = resolvePathInsideRoot(root, s.path, vault.configDir);
    if (!check.ok) throw new Error(missing);
    await verifyDiskTarget(root, check);
    const text = await fs.promises.readFile(check.absPath, "utf8");
    const pos = locateExcerpt(text, s);
    const modal = new Modal(view.app);
    modal.contentEl.createEl("h3", { text: sourceLabel(s) });
    const block = modal.contentEl.createEl("pre", { cls: "mais-modal-preview", attr: { tabindex: "0" } });
    const offset = pos ? text.split("\n", pos.line).reduce((sum, t) => sum + t.length + 1, 0) + pos.ch : 0;
    block.append(text.slice(Math.max(0, offset - 400), offset));
    block.createEl("mark", { text: text.slice(offset, offset + (pos?.length || 0)) });
    block.append(text.slice(offset + (pos?.length || 0), offset + 12000));
    modal.open();
    return;
  }
  if (s.path.split(/[\\/]/).some(part => protectedFolder(part, vault.configDir))) throw new Error(missing);
  const file = vault.getAbstractFileByPath(s.path);
  if (!file || file.children) throw new Error(missing);
  const pdfPage = /\.pdf$/i.test(s.path) && Number.isSafeInteger(s.page) && s.page > 0 ? s.page : 0;
  if (pdfPage) {
    await workspace.openLinkText(file.path + "#page=" + pdfPage, "", "tab");
    if (!validBox(s.box)) return;
    const recent = workspace.getMostRecentLeaf?.(workspace.rootSplit);
    const pdf = recent?.view?.file === file ? recent : workspace.getLeavesOfType("pdf").filter(l => l.view.file === file).at(-1);
    for (let attempt = 0; attempt < 30 && pdf?.view?.file === file; attempt++) {
      const el = pdf.view.containerEl.querySelector('.page[data-page-number="' + pdfPage + '"]');
      if (el && el.clientHeight && el.querySelector("canvas")) {
        const [x, y, x2, y2] = s.box;
        const marker = el.createDiv({ cls: "mais-pdf-marker" });
        marker.setCssProps({ left: x / 100 + "%", top: y / 100 + "%", width: (x2 - x) / 100 + "%", height: (y2 - y) / 100 + "%" });
        marker.scrollIntoView({ block: "center", inline: "nearest" });
        window.setTimeout(() => marker.remove(), 4200);
        return;
      }
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
    return;
  }
  const needsSelection = Boolean(s.excerpt || s.line);
  const leaf = workspace.getLeavesOfType("markdown").find(l => l.view.file === file &&
    (!needsSelection || l.view.getMode?.() !== "preview")) || workspace.getLeaf("tab");
  if (leaf.view.file !== file) await leaf.openFile(file, needsSelection ? { state: { mode: "source" } } : {});
  await workspace.revealLeaf(leaf);
  const editor = leaf.view.editor;
  if (!needsSelection || !editor || leaf.view.file !== file) return;
  const pos = locateExcerpt(editor.getValue(), s);
  if (!pos) return new Notice(tr("Source text changed or is ambiguous. Opened the file.", "原文已变化或存在多处匹配，已打开文件。"));
  const from = { line: pos.line, ch: pos.ch };
  const to = editor.offsetToPos(editor.posToOffset(from) + pos.length);
  editor.setSelection(from, to);
  editor.scrollIntoView({ from, to }, true);
}

function renderAttachmentImage(app, parent, att) {
  const label = att.source?.page ? sourceLabel(att.source) : att.name || tr("Image", "图片");
  if (!/^data:image\/[\w+.-]+;base64,/i.test(att.dataUrl)) {
    parent.createSpan({ text: label });
    return;
  }
  if (att.source?.page) parent.addClass("mais-region-thumb");
  const button = parent.createEl("button", { cls: "mais-image-open", attr: {
    type: "button", title: label, "aria-label": label
  } });
  const attr = { src: att.dataUrl, alt: label };
  button.createEl("img", { attr });
  if (att.source?.page) button.createSpan({ text: label });
  button.addEventListener("click", () => {
    const modal = new Modal(app);
    styleModal(modal, "mais-review");
    modal.contentEl.addClass("mais-image-preview");
    modal.contentEl.createEl("h3", { text: label });
    modal.contentEl.createEl("img", { attr });
    modal.open();
  });
}

function renderSources(view, parent, sources) {
  const unique = uniqueSources(sources || []);
  if (!unique.length) return;
  const area = parent.createEl("details", { cls: "mais-sources" });
  area.open = unique.length <= 3;
  area.createEl("summary", { text: tr("Sources for this turn · {0}", "本轮材料 · {0}", unique.length) });
  const links = area.createDiv({ cls: "mais-source-links" });
  for (const s of unique) {
    const button = astralButton(links, sourceLabel(s), s.page ? "book-open" : s.search ? "search" : "file-text",
      () => revealSource(view, s), "mais-source-link");
    button.title = [s.path, s.excerpt || ""].filter(Boolean).join("\n");
  }
}

function markdownSource(s) {
  const loc = s.page ? "#page=" + s.page : "";
  const label = sourceLabel(s).replace(/[[\]|]/g, " ");
  const link = s.external || /[#|[\]^]/.test(s.path)
    ? label : "[[" + s.path + loc + "|" + label + "]]";
  const excerpt = (s.excerpt || "").replace(/\s+/g, " ").slice(0, 240);
  const region = s.page && validBox(s.box)
    ? " · (" + s.box.slice(0, 2).map(n => n / 100 + "%").join(", ") + ")–(" + s.box.slice(2).map(n => n / 100 + "%").join(", ") + ")" : "";
  return "- " + link + region + (excerpt ? " — " + excerpt.replace(/([\\*_[\]<>!])/g, "\\$1") : "");
}

function researchTurns(conv) {
  const turns = [];
  let turn;
  for (const msg of conv.messages || []) {
    if (!msg || !["user", "assistant"].includes(msg.role)) continue;
    if (msg.role === "user" || !turn) {
      turn = { question: "", answers: [], sources: [] };
      turns.push(turn);
    }
    const text = String(msg.content || "").trim();
    if (msg.role === "user") {
      turn.question = text;
      turn.sources.push(...(msg.attachments || []).map(attachmentSource));
    } else if (!RUN_FAILED.test(text)) {
      const clean = parseQuestionBlocksFromText(text).cleanText.trim();
      if (clean) turn.answers.push(clean);
      turn.sources.push(...(msg.sources || []));
    }
  }
  return turns.filter(t => t.answers.length > 0).map(t => ({ ...t, sources: uniqueSources(t.sources) }));
}

function turnSummary(t, index) {
  const label = (t.question || t.answers[0]).replace(/\s+/g, " ").replace(/[#[\]|<>*^~]/g, "").trim().slice(0, 62);
  return String(index + 1) + ". " + label;
}

// Local conversion only. Never serialize API keys, CLI paths, traces, hidden reasoning or image bytes.
function researchMarkdown(title, turns) {
  const lines = ["# " + title, ""];
  const links = uniqueSources(turns.flatMap(t => t.sources));
  if (links.length) lines.push("## " + tr("Related sources", "相关来源"), "", ...links.map(markdownSource), "");
  if (turns.length > 1) {
    lines.push("## " + tr("Questions", "问题索引"), "");
    turns.forEach((t, i) => lines.push("- [[#" + turnSummary(t, i) + "]]"));
    lines.push("");
  }
  turns.forEach((t, i) => {
    lines.push("## " + turnSummary(t, i), "");
    if (t.question) lines.push(...t.question.split(/\r?\n/).map(s => "> " + s), "");
    lines.push(...t.answers, "");
    if (t.sources.length && turns.length > 1) lines.push(...t.sources.map(markdownSource), "");
  });
  return lines.join("\n");
}

function safeNoteTitle(value) {
  const title = String(value || "").replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, " ").replace(/\s+/g, " ")
    .trim().slice(0, 88).replace(/\.md$/i, "").replace(/^\.+|[. ]+$/g, "").trim();
  return title && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(title) ? title : "Astronote";
}

class ResearchNoteModal extends Modal {
  constructor(plugin, conv, index) {
    super(plugin.app);
    this.plugin = plugin;
    this.title = safeNoteTitle(conversationTitle(conv));
    this.turns = researchTurns(index === undefined ? conv : { messages: conv.messages.slice(
      conv.messages[index - 1]?.role === "user" ? index - 1 : index, index + 1) });
  }
  onOpen() {
    const root = this.contentEl;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Save research note", "整理为研究笔记") });
    if (!this.turns.length) {
      root.createDiv({ text: tr("No replies to save", "暂无可保存的回复") });
      return;
    }
    const name = root.createEl("input", { cls: "mais-modal-input", attr: { "aria-label": tr("Note title", "笔记标题"), maxlength: "88" } });
    name.value = this.title;
    const choices = root.createEl("details", { cls: "mais-pick-turns" });
    const summary = choices.createEl("summary");
    const items = choices.createDiv({ cls: "mais-turn-list" });
    const checks = this.turns.map((turn, i) => {
      const label = items.createEl("label");
      const check = label.createEl("input", { attr: { type: "checkbox" } });
      check.checked = true;
      label.createSpan({ text: turnSummary(turn, i) });
      return check;
    });
    const body = root.createEl("textarea", { cls: "mais-note-draft", attr: { "aria-label": tr("Markdown preview", "Markdown 预览") } });
    const actions = root.createDiv({ cls: "mais-modal-actions" });
    astralButton(actions, tr("Cancel", "取消"), "", () => this.close());
    const save = astralButton(actions, tr("Create note", "创建笔记"), "file-plus", async () => {
      const { vault, workspace } = this.app;
      const content = body.value;
      if (!content.trim()) return;
      const prefix = safeNoteTitle(name.value);
      const folder = this.app.fileManager.getNewFileParent("").path.replace(/^\/$|\/$/g, "");
      let filePath, suffix = 0;
      do {
        filePath = (folder ? folder + "/" : "") + prefix + (suffix ? " " + suffix : "") + ".md";
        suffix++;
      } while (vault.getAbstractFileByPath(filePath));
      const file = await vault.create(filePath, content);
      rememberEdit(this.plugin, { file, target: file.path, created: true, before: "", after: content });
      this.close();
      await workspace.getLeaf("tab").openFile(file);
    }, "mais-btn mais-btn-primary");
    const render = () => {
      const selected = this.turns.filter((_, i) => checks[i].checked);
      summary.setText(tr("Include replies · {0}/{1}", "选入笔记 · {0}/{1}", selected.length, checks.length));
      body.value = selected.length ? researchMarkdown(safeNoteTitle(name.value), selected) : "";
      save.disabled = !selected.length;
    };
    name.oninput = () => {
      if (body.dataset.edited) {
        body.value = body.value.replace(/^# [^\n]*/, () => "# " + safeNoteTitle(name.value));
      } else render();
    };
    choices.onchange = render;
    body.oninput = () => {
      body.dataset.edited = "1";
      save.disabled = !body.value.trim();
      // Keep hand edits intact when the user changes the file name.
      for (const c of checks) c.disabled = true;
      choices.open = false;
      summary.setText(tr("Edited draft · selection locked", "草稿已编辑，选入范围已锁定"));
    };
    render();
    name.focus();
    name.select();
  }
  onClose() { this.contentEl.empty(); }
}

const NATIVE_HISTORY = { codex: "codexSessions", antigravity: "agySessions", kimi: "kimiSessions", claude: "claudeSessions" };

function historyPrefix(vendor) {
  return (vendor === "antigravity" ? "agy" : vendor) + "_hist:";
}

function nativeSnapshot(view, vendor, filePath, sid) {
  if (vendor === "codex") return readCodexSessionSnapshot(filePath, Infinity, view.codexModels, view._codexLog);
  if (vendor === "antigravity") return readAgySessionSnapshot(filePath, CHAT_PAGE_SIZE, view.codexModels);
  if (vendor === "kimi") return readKimiSessionSnapshot(filePath, CHAT_PAGE_SIZE, view.codexModels);
  if (vendor === "claude") return readClaudeSessionSnapshot(filePath, sid);
  return { messages: [] };
}

function sessionLibrary(view) {
  const { settings } = view.plugin;
  const records = new Map();
  for (const { id: vendor } of VENDORS) {
    const field = NATIVE_HISTORY[vendor];
    for (const entry of (field && view[field]) || []) {
      const key = vendor + ":sid:" + entry.id;
      records.set(key, { key, vendor, sid: entry.id, title: entry.title, cwd: entry.cwd || "",
        mtimeMs: entry.mtimeMs || 0, date: entry.dateLabel, meta: entry });
    }
    for (const c of settings.conversationsByVendor[vendor] || []) {
      const sid = c.sessionId;
      const key = vendor + (sid ? ":sid:" + sid : ":local:" + c.id);
      const previous = records.get(key);
      records.set(key, { key, vendor, sid, local: c, title: conversationTitle(c),
        cwd: c.sourceCwd || previous?.cwd || "", mtimeMs: Math.max(c.updatedAt || 0, previous?.mtimeMs || 0),
        date: previous?.date || "", meta: previous?.meta });
    }
  }
  for (const favorite of settings.favoriteSessions) {
    if (!records.has(favorite.key) && favorite.meta && NATIVE_HISTORY[favorite.vendor]) {
      records.set(favorite.key, { ...favorite, missing: true });
    }
    const item = records.get(favorite.key) || [...records.values()].find(r => r.vendor === favorite.vendor && r.local && r.local.id === favorite.localId);
    if (item) item.favoriteKey = favorite.key;
  }
  return [...records.values()].sort((a, b) => Number(!!b.favoriteKey) - Number(!!a.favoriteKey) || b.mtimeMs - a.mtimeMs);
}

function searchSessions(records, query, favorites) {
  const words = String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  return records.filter(item => {
    if (favorites && !item.favoriteKey) return false;
    const fields = [getVendorMeta(item.vendor).label, item.vendor, item.title, item.cwd, item.date].join(" ").toLowerCase();
    return words.every(q => fields.includes(q) || item.local?.messages?.some(m => String(m.content || "").toLowerCase().includes(q)));
  });
}

async function toggleFavorite(plugin, item) {
  const list = plugin.settings.favoriteSessions;
  const index = list.findIndex(f => f.key === (item.favoriteKey || item.key));
  if (index !== -1) list.splice(index, 1);
  else {
    const { key, vendor, sid, title, cwd, mtimeMs, date } = item;
    list.push({ key, vendor, sid, title, cwd, mtimeMs, date, localId: item.local?.id,
      meta: item.meta ? { id: sid, filePath: item.meta.filePath, cwd, title, mtimeMs, dateLabel: date } : null });
  }
  await plugin.saveSettings();
}

class SessionLibraryModal extends Modal {
  constructor(view) {
    super(view.app);
    this.view = view;
  }
  onOpen() {
    const root = this.contentEl, view = this.view;
    styleModal(this, "mais-review");
    root.createEl("h3", { text: tr("Session library", "会话库") });
    const tools = root.createDiv({ cls: "mais-library-tools" });
    const label = tr("Search projects, titles and saved messages", "搜索项目、标题和已保存的消息");
    const input = tools.createEl("input", { cls: "mais-modal-input", attr: { type: "search", placeholder: label, "aria-label": label } });
    let favorites = false, grouped = false;
    const star = astralButton(tools, tr("Favorites", "收藏"), "star", () => {
      favorites = !favorites;
      star.setAttribute("aria-pressed", String(favorites));
      draw();
    }, "mais-btn", true);
    const group = astralButton(tools, tr("Project", "项目"), "folder", () => {
      grouped = !grouped;
      group.setAttribute("aria-pressed", String(grouped));
      draw();
    }, "mais-btn", true);
    star.setAttribute("aria-pressed", "false");
    group.setAttribute("aria-pressed", "false");
    const refresh = astralButton(tools, tr("Refresh local history", "刷新本机历史"), "refresh-cw", () => load(true), "mais-btn", true);
    const status = root.createDiv({ cls: "mais-modal-hint", attr: { "aria-live": "polite" } });
    const list = root.createDiv({ cls: "mais-library-list" });
    let records = sessionLibrary(view);
    const row = (entry) => {
      const wrap = list.createDiv({ cls: "mais-library-row" });
      const caption = [getVendorMeta(entry.vendor).shortLabel || entry.vendor,
        entry.cwd ? path.basename(entry.cwd) || entry.cwd : "", entry.mtimeMs ? new Date(entry.mtimeMs).toLocaleDateString() : ""].filter(Boolean).join(" · ");
      const open = astralButton(wrap, entry.title, "", () => this.resume(entry), "mais-library-open");
      open.title = [entry.title, entry.cwd, caption].join("\n");
      open.createSpan({ text: caption, cls: "mais-library-meta" });
      const pin = astralButton(wrap, entry.favoriteKey ? tr("Remove favorite", "取消收藏") : tr("Add favorite", "收藏会话"),
        "star", async () => {
          const top = list.scrollTop;
          await toggleFavorite(view.plugin, entry);
          records = sessionLibrary(view);
          draw();
          list.scrollTop = top;
          const index = records.findIndex(r => r.key === entry.key);
          (list.querySelector('[data-index="' + index + '"]') || input).focus();
        }, "mais-btn mais-pin", true);
      pin.dataset.index = String(records.indexOf(entry));
      pin.setAttribute("aria-pressed", String(!!entry.favoriteKey));
    };
    const draw = () => {
      list.empty();
      const matches = searchSessions(records, input.value, favorites);
      status.setText(tr("Chats · {0}", "会话 · {0}", matches.length));
      if (!matches.length) list.createDiv({ cls: "mais-modal-hint", text: tr("No matching chats", "没有匹配的对话") });
      if (grouped) {
        for (const g of groupSessionsByProject(matches, view.getActiveWorkspacePath())) {
          list.createDiv({ cls: "mais-library-group", text: g.label, attr: { title: g.cwd } });
          g.items.forEach(row);
        }
      } else matches.forEach(row);
    };
    const load = async (force) => {
      refresh.disabled = true;
      const results = await Promise.allSettled(Object.keys(NATIVE_HISTORY).map(k => view.loadSessionList(k, force)));
      if (this.closed || view._closed) return;
      refresh.disabled = false;
      records = sessionLibrary(view);
      draw();
      if (results.some(r => r.status === "rejected")) new Notice(tr("Could not refresh local sessions. The previous list is still available.", "本地会话刷新失败，已保留原有列表。"));
    };
    input.oninput = () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(draw, 100);
    };
    input.onkeydown = ev => {
      if (ev.key === "Enter" && !ev.isComposing) {
        window.clearTimeout(this.timer);
        draw();
        list.querySelector("button.mais-library-open")?.click();
      }
    };
    draw();
    void load(false);
    input.focus();
  }
  async resume(item) {
    return SessionLibraryModal.resumeSession(this.view, item, this);
  }
  static async resumeSession(view, item, library = null) {
    const { plugin } = view;
    const settings = plugin.settings;
    const field = NATIVE_HISTORY[item.vendor];
    if (!item.local && (!item.meta?.filePath || !fs.existsSync(item.meta.filePath))) throw new Error(tr("Source unavailable", "来源不可用"));
    const useCli = !!(item.sid && field && !usesCli(item.vendor, settings.vendors[item.vendor]));
    const changeFolder = !!(item.cwd && (item.vendor === "claude"
      ? path.relative(view.getActiveWorkspacePath(), item.cwd) !== ""
      : normalizePathForCompare(item.cwd) !== normalizePathForCompare(view.getActiveWorkspacePath())));
    if (changeFolder || useCli) {
      const ok = await new Promise(resolve => {
        const prompt = new Modal(view.app);
        styleModal(prompt);
        prompt.contentEl.createEl("h3", { text: tr("Resume session", "继续会话") });
        prompt.contentEl.createDiv({ cls: "mais-modal-path", text: item.title });
        if (changeFolder) prompt.contentEl.createDiv({ cls: "mais-modal-path", text: tr("Workspace: {0}", "工作空间：{0}", item.cwd) });
        if (useCli) prompt.contentEl.createDiv({ cls: "mais-modal-hint", text: tr("Switch {0} to CLI mode", "将 {0} 切换为 CLI 模式", getVendorMeta(item.vendor).label) });
        const actions = prompt.contentEl.createDiv({ cls: "mais-modal-actions" });
        astralButton(actions, tr("Cancel", "取消"), "", () => prompt.close());
        astralButton(actions, tr("Resume session", "继续会话"), "", () => { resolve(true); prompt.close(); }, "mais-btn mais-btn-primary");
        prompt.onClose = () => resolve(false);
        prompt.open();
      });
      if (!ok || library?.closed || view._closed) return;
      if (changeFolder && (!fs.existsSync(item.cwd) || !fs.statSync(item.cwd).isDirectory())) throw new Error(tr("Source unavailable", "来源不可用"));
    }
    if (library?.closed || view._closed) return;
    let snapshot;
    if (item.vendor === "claude" && !item.local) {
      snapshot = readClaudeSessionSnapshot(item.meta.filePath, item.sid);
      if (!snapshot.messages.length) throw new Error(tr("Source unavailable", "来源不可用"));
    }
    if (!item.local && !view[field].some(m => m.id === item.sid)) view[field].push(item.meta);
    if (useCli) settings.vendors[item.vendor].mode = "cli";
    if (changeFolder) settings.activeWorkspace = item.cwd;
    settings.activeVendor = item.vendor;
    library?.close();
    await view.selectConversation(item.local ? "local:" + item.local.id : historyPrefix(item.vendor) + item.sid, snapshot);
  }
  onClose() { this.closed = true; window.clearTimeout(this.timer); this.contentEl.empty(); }
}

class WriteApprovalModal extends Modal {
  constructor(app, opts) {
    super(app);
    this.opts = opts;
    this.resolved = false;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    styleModal(this, "mais-review");
    const title = this.opts.undo
      ? this.opts.remove ? tr("Undo file creation?", "撤销新建文件？") : tr("Undo last Astronote change", "撤销上次 Astronote 修改")
      : this.opts.cli ? tr("Allow this CLI turn?", "允许本轮 CLI 运行？") : tr("Confirm file write", "确认写入文件");
    contentEl.createEl("h3", { text: title });
    contentEl.createDiv({
      cls: "mais-modal-hint",
      text: tr("Workspace: {0}", "工作空间：{0}", this.opts.workspacePath)
    });
    contentEl.createDiv({
      cls: "mais-modal-path",
      text: this.opts.cli ? tr("Local CLI: {0}", "本机 CLI：{0}", this.opts.relPath) : tr("Target file: {0}", "目标文件：{0}", this.opts.relPath)
    });
    if (this.opts.cli) {
      contentEl.createEl("pre", { cls: "mais-modal-preview" }).setText(this.opts.contentPreview);
    } else {
      if (this.opts.remove) contentEl.createDiv({ cls: "mais-modal-hint", text: tr("Move the unchanged file to trash.", "将未改变的文件移入回收站。") });
      mountDiff(contentEl.createDiv(), this.opts.before || "", this.opts.contentPreview);
    }

    const actions = contentEl.createDiv({ cls: "mais-modal-actions" });
    const denyBtn = actions.createEl("button", { cls: "mais-btn", text: this.opts.cli ? tr("Cancel run", "取消运行") : tr("Deny write", "拒绝写入") });
    denyBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.opts.onResolve(false);
    });
    const allowBtn = actions.createEl("button", {
      cls: "mais-btn mais-btn-primary",
      text: this.opts.cli ? tr("Allow this turn", "仅允许本轮") : tr("Allow write", "允许写入")
    });
    if (this.opts.undo) {
      denyBtn.setText(tr("Cancel", "取消"));
      allowBtn.setText(tr("Undo", "撤销"));
    }
    denyBtn.focus();
    allowBtn.addEventListener("click", () => {
      this.resolved = true;
      this.close();
      this.opts.onResolve(true);
    });
  }

  onClose() {
    this.contentEl.empty();
    if (!this.resolved && this.opts.onResolve) {
      this.opts.onResolve(false);
    }
  }
}

class MultiAISidebarView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.isBusy = false;
    this.activeAbort = null;
    this.activeChild = null;
    this.codexSessions = [];
    this.agySessions = [];
    this.kimiSessions = [];
    this.claudeSessions = [];
    this.rootEl = null;
    this._sessionCache = new Map();
    this._sessionLoads = new Map();
    this.codexDefaults = {};
    this.codexModels = [];
    this.pendingAttachments = [];
    this.pendingQuestionReject = null;

    this.headerEl = null;
    this.vendorBtnEl = null;
    this.vendorLogoEl = null;
    this.vendorDotEl = null;
    this.vendorTextEl = null;
    this.threadBtnEl = null;
    this.threadTextEl = null;
    this.messagesEl = null;
    this.composerCardEl = null;
    this.dropOverlayEl = null;
    this.contextRowEl = null;
    this.fileInputEl = null;
    this.inputEl = null;
    this.modelPillBtnEl = null;
    this.fastBoltEl = null;
    this.modelNameEl = null;
    this.modelStateEl = null;
    this.cropBtnEl = null;
    this.attachBtnEl = null;
    this.stopBtnEl = null;
    this.steerBtnEl = null;
    this.sendBtnEl = null;
    this.queueTrayEl = null;
    this.messageQueuesByConv = new Map();
    this.queuePausedByConv = new Map();
    this.activeRunsByConv = new Map();
    this.queueDrainTimersByConv = new Map();
    this._runTokenSeq = 0;
    this._activeRunToken = 0;
    this._activeRunConvId = "";
    this._activeLivePanelEl = null;
    this._activeLiveStreamEl = null;
    this._activeLiveController = null;
    this._activeQuestionCardEl = null;
    this._activeLiveQuestionStop = null;
    this._activeLiveStreamTextGetter = null;
    this._userAbortedRun = false;
    this._inputHistoryIndex = -1;
    this._inputHistoryDraft = "";
    this._inputHistoryConvId = "";
    this._inputHistoryBrowsing = false;
    this.wsBtnEl = null;
    this.wsDotEl = null;
    this.wsTextEl = null;
    this.permBtnEl = null;
    this.permIconEl = null;
    this.permTextEl = null;

    this.syncPillEl = null;
    this.syncDotEl = null;
    this.syncLabelEl = null;
    this.teleBarEl = null;
    this.teleCtxGroupEl = null;
    this.teleRingArcEl = null;
    this.teleCtxPctEl = null;
    this.teleCtxDetailEl = null;
    this.teleInSpeedEl = null;
    this.teleOutSpeedEl = null;
    this.teleSyncChipEl = null;
    this.teleSyncDotEl = null;
    this.teleSyncTextEl = null;

    this.activePopoverEl = null;
    this.activePopoverAnchor = null;
    this.popoverCleanup = null;
    this._closingPopovers = new Set();
    this._animLifecycleCleanup = null;
    this._isViewVisible = true;
    this._renderSeq = 0;
    this._codexLog = {};
    this._historyConvId = "";
    this._visibleMessages = CHAT_PAGE_SIZE;

    this._liveSyncTimer = null;
    this._liveWatcher = null;
    this._liveWatchDebounce = null;
    this._liveSyncInFlight = false;
    this._lastSyncSaveAt = 0;
    this._lastDiskMtimeMs = 0;
    this._lastDiskSize = 0;
    this._lastWatchedPath = "";
    this._lastWatchedConvId = "";
    this.externalLiveState = null;
    this._externalLiveRowEl = null;
    this._revealCleanup = null;
  }

  getViewType() {
    return VIEW_TYPE_MULTI_AI;
  }

  getDisplayText() {
    return "Astronote";
  }

  getIcon() {
    return ASTRAL_ICON;
  }

  getVaultBasePath() {
    const adapter = this.app && this.app.vault && this.app.vault.adapter;
    if (adapter && typeof adapter.basePath === "string" && adapter.basePath) {
      return adapter.basePath;
    }
    return os.homedir();
  }

  getActiveWorkspacePath() {
    const configured = (this.plugin.settings.activeWorkspace || "").trim();
    return configured || this.getVaultBasePath();
  }

  isUsingVaultWorkspace() {
    return (
      normalizePathForCompare(this.getActiveWorkspacePath()) ===
      normalizePathForCompare(this.getVaultBasePath())
    );
  }

  syncAnimationPauseState() {
    const hidden = typeof activeDocument !== "undefined" && Boolean(activeDocument.hidden);
    const paused = hidden || !this._isViewVisible;
    if (this.rootEl) {
      this.rootEl.classList.toggle("mais-anim-paused", paused);
    }
    if (this.activePopoverEl) {
      this.activePopoverEl.classList.toggle("mais-anim-paused", paused);
    }
    if (!hidden && this._isViewVisible && !this.isConvBusy(this.getCurrentConversation().id)) {
      this.syncActiveConversationFromDisk({ force: false });
    }
  }

  setupAnimationLifecycle() {
    if (this._animLifecycleCleanup) {
      try {
        this._animLifecycleCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._animLifecycleCleanup = null;
    }
    const hostDoc = this.rootEl?.ownerDocument || activeDocument;
    const onStateChange = () => this.syncAnimationPauseState();
    const onFocusRefresh = () => {
      const hidden = typeof hostDoc !== "undefined" && Boolean(hostDoc.hidden);
      if (!hidden && this._isViewVisible && !this.isConvBusy(this.getCurrentConversation().id)) {
        this.syncActiveConversationFromDisk({ force: false });
      }
    };
    hostDoc.addEventListener("visibilitychange", onStateChange);
    window.addEventListener("focus", onFocusRefresh);

    let observer = null;
    if (typeof IntersectionObserver !== "undefined" && this.rootEl) {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries && entries[0];
          this._isViewVisible = entry ? entry.isIntersecting : true;
          this.syncAnimationPauseState();
        },
        { threshold: 0.01 }
      );
      observer.observe(this.rootEl);
    }

    this._animLifecycleCleanup = () => {
      hostDoc.removeEventListener("visibilitychange", onStateChange);
      window.removeEventListener("focus", onFocusRefresh);
      if (observer) {
        try {
          observer.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
    };
    this.syncAnimationPauseState();
  }

  async onOpen() {
    this._closed = false;
    this.buildShell();
    this.setupAnimationLifecycle();
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => {
        this.renderContextRow();
      })
    );
    await this.refreshStateAndRender();
  }

  cancelProgressiveReveal() {
    if (this._revealCleanup) {
      try {
        this._revealCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._revealCleanup = null;
    }
  }

  startProgressiveReveal(wrap, bodyEl, cleanText, deferredEls, container, followScroll) {
    this.cancelProgressiveReveal();
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion || !wrap || !bodyEl) return;

    const units = collectMarkdownRevealUnits(bodyEl);
    const plainText = String(cleanText || "").trim();
    const useStructured = units.length >= 3;
    const lines = useStructured ? [] : splitTextIntoRevealLines(plainText);
    if (!useStructured && (lines.length < 2 || plainText.length <= 48)) {
      return;
    }

    let timer = null;
    let finished = false;

    if (useStructured) {
      for (const u of units) u.classList.add("mais-reveal-hidden");
      for (const d of deferredEls) d.classList.add("mais-reveal-hidden");

      const cursorEl = bodyEl.createSpan({ cls: "mais-reveal-cursor", attr: { "aria-hidden": "true" } });
      let idx = 0;
      const batchSize = units.length > 48 ? 2 : 1;
      const stepMs = units.length <= 10 ? 55 : units.length <= 24 ? 42 : 30;

      const finish = () => {
        if (finished) return;
        finished = true;
        if (timer) window.clearTimeout(timer);
        timer = null;
        if (cursorEl && cursorEl.isConnected) cursorEl.remove();
        for (const u of units) u.classList.remove("mais-reveal-hidden");
        for (const d of deferredEls) {
          d.classList.remove("mais-reveal-hidden");
          d.classList.add("mais-line-enter");
        }
        this._revealCleanup = null;
        if (followScroll && container && container.isConnected) {
          container.scrollTop = container.scrollHeight;
        }
      };

      this._revealCleanup = finish;

      const step = () => {
        if (finished || !bodyEl.isConnected) {
          finish();
          return;
        }
        const nearBottom =
          container && container.isConnected
            ? container.scrollHeight - container.scrollTop - container.clientHeight < 120
            : false;

        for (let k = 0; k < batchSize && idx < units.length; k++) {
          const u = units[idx++];
          u.classList.remove("mais-reveal-hidden");
          u.classList.add("mais-line-enter");
        }
        if (cursorEl.isConnected) {
          bodyEl.appendChild(cursorEl);
        }
        if ((followScroll || nearBottom) && container && container.isConnected) {
          container.scrollTop = container.scrollHeight;
        }
        if (idx >= units.length) {
          finish();
        } else {
          timer = window.setTimeout(step, stepMs);
        }
      };

      timer = window.setTimeout(step, 16);
      return;
    }

    bodyEl.classList.add("mais-reveal-hidden");
    for (const d of deferredEls) d.classList.add("mais-reveal-hidden");
    const box = activeDocument.createElement("div");
    box.className = "mais-typewriter-box";
    wrap.insertBefore(box, bodyEl);
    const cursorEl = activeDocument.createElement("span");
    cursorEl.className = "mais-reveal-cursor";
    cursorEl.setAttribute("aria-hidden", "true");
    box.appendChild(cursorEl);

    let lineIdx = 0;
    const stepMs = lines.length <= 8 ? 50 : 36;

    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (box && box.isConnected) box.remove();
      bodyEl.classList.remove("mais-reveal-hidden");
      bodyEl.classList.add("mais-line-enter");
      for (const d of deferredEls) {
        d.classList.remove("mais-reveal-hidden");
        d.classList.add("mais-line-enter");
      }
      this._revealCleanup = null;
      if (followScroll && container && container.isConnected) {
        container.scrollTop = container.scrollHeight;
      }
    };

    this._revealCleanup = finish;

    const step = () => {
      if (finished || !wrap.isConnected) {
        finish();
        return;
      }
      const nearBottom =
        container && container.isConnected
          ? container.scrollHeight - container.scrollTop - container.clientHeight < 120
          : false;

      const lineEl = activeDocument.createElement("div");
      lineEl.className = "mais-typewriter-line mais-line-enter";
      lineEl.textContent = lines[lineIdx++];
      box.insertBefore(lineEl, cursorEl);

      if ((followScroll || nearBottom) && container && container.isConnected) {
        container.scrollTop = container.scrollHeight;
      }
      if (lineIdx >= lines.length) {
        timer = window.setTimeout(finish, 90);
      } else {
        timer = window.setTimeout(step, stepMs);
      }
    };

    timer = window.setTimeout(step, 16);
  }

  async onClose() {
    this._closed = true;
    this.cancelProgressiveReveal();
    this.stopLiveSessionSync();
    this.closePopover({ immediate: true });
    if (this._closingPopovers && this._closingPopovers.size > 0) {
      for (const item of Array.from(this._closingPopovers)) {
        window.clearTimeout(item.timer);
        if (item.el && item.el.isConnected) item.el.remove();
      }
      this._closingPopovers.clear();
    }
    if (this._animLifecycleCleanup) {
      try {
        this._animLifecycleCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this._animLifecycleCleanup = null;
    }
    if (this.queueDrainTimersByConv) {
      for (const timer of Array.from(this.queueDrainTimersByConv.values())) {
        window.clearTimeout(timer);
      }
      this.queueDrainTimersByConv.clear();
    }
    this.abortCurrentRun({ fromClose: true });
    this.contentEl.empty();
  }

  createTelemetryRingSvg() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = activeDocument.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "mais-ctx-ring-svg");

    const bg = activeDocument.createElementNS(ns, "circle");
    bg.setAttribute("class", "mais-ctx-ring-bg");
    bg.setAttribute("cx", "8");
    bg.setAttribute("cy", "8");
    bg.setAttribute("r", "5.8");

    const arc = activeDocument.createElementNS(ns, "circle");
    arc.setAttribute("class", "mais-ctx-ring-arc");
    arc.setAttribute("cx", "8");
    arc.setAttribute("cy", "8");
    arc.setAttribute("r", "5.8");
    arc.setAttribute("stroke-dasharray", "36.442");
    arc.setAttribute("stroke-dashoffset", "36.442");

    svg.appendChild(bg);
    svg.appendChild(arc);
    return { svg, arc };
  }

  createTriggerChevron(parent) {
    const chev = parent.createSpan({ cls: "mais-chevron" });
    setIcon(chev, "chevron-down");
    return chev;
  }

  buildShell() {
    const root = this.contentEl;
    root.empty();
    root.addClass("mais-root");
    this.rootEl = root;

    // 1. Single-row ghost header
    const header = root.createDiv({ cls: "mais-header" });
    this.headerEl = header;
    const headerLeft = header.createDiv({ cls: "mais-header-left" });

    this.vendorBtnEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-vendor-trigger",
      attr: { type: "button", title: tr("Switch provider", "切换 AI 厂商") }
    });
    this.vendorLogoEl = this.vendorBtnEl.createSpan({ cls: "mais-vendor-logo" });
    this.vendorTextEl = this.vendorBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.vendorDotEl = this.vendorBtnEl.createSpan({ cls: "mais-vendor-dot" });
    this.createTriggerChevron(this.vendorBtnEl);
    this.vendorBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openVendorMenu(this.vendorBtnEl);
    });

    headerLeft.createSpan({ cls: "mais-header-sep", attr: { "aria-hidden": "true" } });

    this.threadBtnEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-thread-trigger",
      attr: { type: "button", title: tr("Find or switch conversations", "切换或搜索历史对话") }
    });
    this.threadTextEl = this.threadBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.threadBtnEl);
    this.threadBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openThreadMenu(this.threadBtnEl);
    });

    this.syncPillEl = headerLeft.createEl("button", {
      cls: "mais-trigger mais-sync-pill is-hidden",
      attr: { type: "button", title: tr("Sync with local agent sessions now", "点击立即与本机 Agent 会话日志同步") }
    });
    this.syncDotEl = this.syncPillEl.createSpan({ cls: "mais-sync-dot" });
    this.syncPillEl.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      await this.syncActiveConversationFromDisk({ force: true, notify: true, animateNew: true });
    });

    const headerActions = header.createDiv({ cls: "mais-header-actions" });
    astralButton(headerActions, tr("Session library", "会话库"), "library", () => {
      this.closePopover();
      new SessionLibraryModal(this).open();
    }, "mais-icon-btn", true);
    astralButton(headerActions, tr("Save research note", "整理为研究笔记"), "notebook-pen", () => {
      this.closePopover();
      new ResearchNoteModal(this.plugin, this.getCurrentConversation()).open();
    }, "mais-icon-btn", true);
    this.undoBtnEl = astralButton(headerActions, tr("Undo last Astronote change", "撤销上次 Astronote 修改"), "undo-2",
      () => undoAstralEdit(this.plugin), "mais-icon-btn", true);
    this.undoBtnEl.classList.toggle("is-hidden", !this.plugin.recentEdits?.length);

    const newBtn = headerActions.createEl("button", {
      cls: "mais-icon-btn",
      attr: { type: "button", title: tr("New chat", "新建对话"), "aria-label": tr("New chat", "新建对话") }
    });
    setIcon(newBtn, "square-pen");
    newBtn.addEventListener("click", () => {
      this.closePopover();
      this.createNewConversation();
    });

    const settingsBtn = headerActions.createEl("button", {
      cls: "mais-icon-btn",
      attr: { type: "button", title: tr("Open settings", "打开设置"), "aria-label": tr("Open settings", "打开设置") }
    });
    setIcon(settingsBtn, "settings");
    settingsBtn.addEventListener("click", () => {
      this.closePopover();
      if (this.app.setting) {
        this.app.setting.open();
        this.app.setting.openTabById(this.plugin.manifest.id);
      }
    });

    // 2. Open conversation canvas
    this.messagesEl = root.createDiv({ cls: "mais-messages" });

    // 3. Bottom Telemetry Strip + Composer Dock + Footer Strip
    const dock = root.createDiv({ cls: "mais-dock" });

    this.teleBarEl = dock.createDiv({ cls: "mais-telemetry-bar" });
    this.teleCtxGroupEl = this.teleBarEl.createDiv({ cls: "mais-tele-ctx" });
    const ring = this.createTelemetryRingSvg();
    this.teleCtxGroupEl.appendChild(ring.svg);
    this.teleRingArcEl = ring.arc;
    this.teleCtxPctEl = this.teleCtxGroupEl.createSpan({ cls: "mais-tele-pct", text: "0%" });
    this.teleCtxDetailEl = this.teleCtxGroupEl.createSpan({ cls: "mais-tele-ctx-detail", text: "0/1M" });

    this.teleBarEl.createSpan({ cls: "mais-tele-sep", attr: { "aria-hidden": "true" } });

    const speedsWrap = this.teleBarEl.createDiv({ cls: "mais-tele-speeds" });
    const inBadge = speedsWrap.createSpan({ cls: "mais-tele-metric is-in", attr: { title: tr("Input processing speed", "输入/预处理吞吐速度") } });
    inBadge.createSpan({ cls: "mais-tele-arrow", text: "↑" });
    this.teleInSpeedEl = inBadge.createSpan({ cls: "mais-tele-val", text: "--" });

    const outBadge = speedsWrap.createSpan({ cls: "mais-tele-metric is-out", attr: { title: tr("Output speed", "输出生成速度") } });
    outBadge.createSpan({ cls: "mais-tele-arrow", text: "↓" });
    this.teleOutSpeedEl = outBadge.createSpan({ cls: "mais-tele-val", text: "--" });

    this.teleSyncChipEl = this.teleBarEl.createEl("button", {
      cls: "mais-tele-sync",
      attr: { type: "button", title: tr("Local session sync. Click to refresh.", "会话实时同步状态（点击立即刷新）") }
    });
    this.teleSyncDotEl = this.teleSyncChipEl.createSpan({ cls: "mais-tele-sync-dot" });
    this.teleSyncTextEl = this.teleSyncChipEl.createSpan({ cls: "mais-tele-sync-text", text: tr("Idle", "待命") });
    this.teleSyncChipEl.addEventListener("click", async () => {
      await this.syncActiveConversationFromDisk({ force: true, notify: true, animateNew: true });
    });

    this.queueTrayEl = dock.createDiv({ cls: "mais-queue-tray is-hidden" });

    this.composerCardEl = dock.createDiv({ cls: "mais-composer-card" });

    this.dropOverlayEl = this.composerCardEl.createDiv({
      cls: "mais-drop-overlay",
      text: tr("Drop images, notes, or code files here", "松开添加到对话（支持图片 / 笔记 / 代码文件）")
    });

    this.fileInputEl = this.composerCardEl.createEl("input", {
      cls: "mais-hidden-file-input",
      attr: {
        type: "file",
        multiple: "multiple",
        accept: "image/*,.md,.txt,.json,.csv,.yaml,.yml,.toml,.py,.js,.ts,.tsx,.jsx,.tex,.html,.css"
      }
    });
    this.fileInputEl.addEventListener("change", async () => {
      if (this.fileInputEl.files && this.fileInputEl.files.length > 0) {
        await this.addAttachmentFiles(this.fileInputEl.files);
        this.fileInputEl.value = "";
      }
    });

    this.composerCardEl.addEventListener("dragover", (ev) => {
      if (ev.dataTransfer && (ev.dataTransfer.types.includes("Files") || ev.dataTransfer.files.length > 0)) {
        ev.preventDefault();
        this.composerCardEl.addClass("is-dragover");
      }
    });
    this.composerCardEl.addEventListener("dragleave", (ev) => {
      if (!this.composerCardEl.contains(ev.relatedTarget)) {
        this.composerCardEl.removeClass("is-dragover");
      }
    });
    this.composerCardEl.addEventListener("drop", async (ev) => {
      this.composerCardEl.removeClass("is-dragover");
      if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length > 0) {
        ev.preventDefault();
        await this.addAttachmentFiles(ev.dataTransfer.files);
      }
    });

    this.contextRowEl = this.composerCardEl.createDiv({ cls: "mais-context-row is-hidden" });

    this.inputEl = this.composerCardEl.createEl("textarea", {
      cls: "mais-textarea",
      attr: {
        rows: "2",
        placeholder: tr("Ask a question, paste an image, or drop a file…", "输入指令，或直接粘贴图片 / 拖拽文件（Enter 发送）…")
      }
    });
    this.inputEl.addEventListener("input", () => {
      this.resetInputHistoryNav();
      this.autoResizeTextarea();
    });
    this.inputEl.addEventListener("mousedown", () => {
      this._inputHistoryBrowsing = false;
    });
    this.inputEl.addEventListener("paste", async (ev) => {
      const cd = ev.clipboardData;
      if (!cd) return;
      const files = [];
      if (cd.items) {
        for (const item of cd.items) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      } else if (cd.files && cd.files.length > 0) {
        for (const f of cd.files) files.push(f);
      }
      if (files.length > 0) {
        ev.preventDefault();
        await this.addAttachmentFiles(files);
      }
    });
    this.inputEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        if (this.isBusy && (ev.ctrlKey || ev.metaKey)) {
          this.steerCurrentDraft();
        } else {
          this.handleSend();
        }
        return;
      }
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End") {
        this._inputHistoryBrowsing = false;
        return;
      }
      if (
        (ev.key === "ArrowUp" || ev.key === "ArrowDown") &&
        !ev.isComposing &&
        !ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey
      ) {
        this.handleComposerHistoryKey(ev);
      }
    });

    const composerBar = this.composerCardEl.createDiv({ cls: "mais-composer-bar" });
    const composerLeft = composerBar.createDiv({ cls: "mais-composer-left" });

    this.modelPillBtnEl = composerLeft.createEl("button", {
      cls: "mais-trigger mais-model-pill",
      attr: { type: "button", title: tr("Choose a model, reasoning level, or fast mode", "切换模型、思考强度与快速模式") }
    });
    this.fastBoltEl = this.modelPillBtnEl.createSpan({ cls: "mais-fast-bolt" });
    setIcon(this.fastBoltEl, "zap");
    this.modelNameEl = this.modelPillBtnEl.createSpan({ cls: "mais-model-pill-name" });
    this.modelStateEl = this.modelPillBtnEl.createSpan({ cls: "mais-model-pill-state" });
    this.createTriggerChevron(this.modelPillBtnEl);
    this.modelPillBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openModelControlPopover(this.modelPillBtnEl);
    });

    const composerRight = composerBar.createDiv({ cls: "mais-composer-right" });

    this.cropBtnEl = composerRight.createEl("button", {
      cls: "mais-icon-btn mais-crop-btn",
      attr: { type: "button", title: tr("Select a region to ask about", "框选主栏区域截图询问"), "aria-label": tr("Capture region", "框选区域截图") }
    });
    setIcon(this.cropBtnEl, "crop");
    this.cropBtnEl.addEventListener("click", () => {
      this.closePopover();
      this.plugin.startRegionBoxSelect();
    });

    this.attachBtnEl = composerRight.createEl("button", {
      cls: "mais-icon-btn mais-attach-btn",
      attr: { type: "button", title: tr("Attach an image, file, or the current note", "上传图片/文件或附带当前笔记"), "aria-label": tr("Add attachment", "添加附件") }
    });
    setIcon(this.attachBtnEl, "paperclip");
    this.attachBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openAttachMenu(this.attachBtnEl);
    });

    this.stopBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle mais-stop-circle is-stop is-hidden",
      attr: { type: "button", title: tr("Stop current task", "停止当前任务"), "aria-label": tr("Stop current task", "停止当前任务") }
    });
    setIcon(this.stopBtnEl, "square");
    this.stopBtnEl.addEventListener("click", () => {
      this.abortCurrentRun();
    });

    this.steerBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle mais-steer-circle is-empty is-hidden",
      attr: { type: "button", title: tr("Interrupt and run now (Ctrl+Enter)", "打断当前并立即插入执行（Ctrl+Enter）"), "aria-label": tr("Run now", "立即插入执行") }
    });
    setIcon(this.steerBtnEl, "zap");
    this.steerBtnEl.addEventListener("click", () => {
      this.steerCurrentDraft();
    });

    this.sendBtnEl = composerRight.createEl("button", {
      cls: "mais-send-circle is-empty",
      attr: { type: "button", title: tr("Send", "发送"), "aria-label": tr("Send", "发送") }
    });
    setIcon(this.sendBtnEl, "arrow-up");
    this.sendBtnEl.addEventListener("click", () => {
      this.handleSend();
    });

    // Codex Footer Strip: Workspace (left) & Permission (right)
    const footer = dock.createDiv({ cls: "mais-footer" });

    this.wsBtnEl = footer.createEl("button", {
      cls: "mais-trigger mais-footer-trigger",
      attr: { type: "button", title: tr("Switch workspace", "切换工作空间目录") }
    });
    this.wsDotEl = this.wsBtnEl.createSpan({ cls: "mais-ws-status-dot" });
    this.wsTextEl = this.wsBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.wsBtnEl);
    this.wsBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openWorkspaceMenu(this.wsBtnEl);
    });

    this.permBtnEl = footer.createEl("button", {
      cls: "mais-trigger mais-footer-trigger mais-perm-trigger",
      attr: { type: "button", title: tr("Change file access and approvals", "切换读写与审批权限") }
    });
    this.permIconEl = this.permBtnEl.createSpan({ cls: "mais-footer-icon" });
    this.permTextEl = this.permBtnEl.createSpan({ cls: "mais-trigger-text" });
    this.createTriggerChevron(this.permBtnEl);
    this.permBtnEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.openPermissionMenu(this.permBtnEl);
    });
  }

  autoResizeTextarea() {
    const el = this.inputEl;
    if (!el) return;
    el.style.removeProperty("height");
    const nextH = Math.max(44, Math.min(el.scrollHeight, 160));
    el.style.height = `${nextH}px`;
    const hasContent = Boolean((el.value || "").trim()) || this.pendingAttachments.length > 0;
    if (this.sendBtnEl) {
      this.sendBtnEl.classList.toggle("is-empty", !hasContent);
    }
    if (this.steerBtnEl) {
      this.steerBtnEl.classList.toggle("is-empty", !hasContent);
    }
  }

  resetInputHistoryNav() {
    this._inputHistoryIndex = -1;
    this._inputHistoryDraft = "";
    this._inputHistoryConvId = "";
    this._inputHistoryBrowsing = false;
  }

  getCurrentConvInputHistory() {
    const conv = this.getCurrentConversation();
    if (!conv) return [];
    const list = [];
    for (const m of conv.messages || []) {
      if (!m || m.role !== "user") continue;
      const txt = String(m.content || "").trim();
      if (!txt) continue;
      if (list[list.length - 1] !== txt) list.push(txt);
    }
    const queue = typeof this.getQueueForConv === "function" ? this.getQueueForConv(conv.id) : [];
    for (const item of queue || []) {
      const txt = String((item && (item.rawPrompt || item.effectivePrompt)) || "").trim();
      if (!txt) continue;
      if (list[list.length - 1] !== txt) list.push(txt);
    }
    return list;
  }

  handleComposerHistoryKey(ev) {
    const ta = this.inputEl;
    if (!ta) return;
    if (ta.selectionStart !== ta.selectionEnd) return;

    const conv = this.getCurrentConversation();
    const convId = conv ? conv.id : "";
    if (this._inputHistoryConvId && this._inputHistoryConvId !== convId) {
      this.resetInputHistoryNav();
    }

    const history = this.getCurrentConvInputHistory();
    if (history.length === 0) return;

    const val = ta.value || "";
    const pos = ta.selectionStart || 0;

    if (ev.key === "ArrowUp") {
      const canStepUp =
        this._inputHistoryBrowsing ||
        val.length === 0 ||
        pos === 0 ||
        (this._inputHistoryIndex === -1 &&
          val.slice(0, pos).indexOf("\n") === -1 &&
          val.indexOf("\n") === -1 &&
          val.length <= 28);
      if (!canStepUp) return;

      ev.preventDefault();
      if (this._inputHistoryIndex === -1) {
        this._inputHistoryDraft = val;
        this._inputHistoryConvId = convId;
        this._inputHistoryIndex = history.length - 1;
      } else if (this._inputHistoryIndex > 0) {
        this._inputHistoryIndex -= 1;
      } else {
        this._inputHistoryIndex = 0;
        this._inputHistoryBrowsing = true;
        ta.setSelectionRange(val.length, val.length);
        return;
      }

      const nextVal = history[this._inputHistoryIndex];
      ta.value = nextVal;
      this._inputHistoryBrowsing = true;
      this.autoResizeTextarea();
      ta.setSelectionRange(nextVal.length, nextVal.length);
      return;
    }

    if (ev.key === "ArrowDown") {
      if (this._inputHistoryIndex === -1) return;
      const canStepDown = this._inputHistoryBrowsing || pos === val.length;
      if (!canStepDown) return;

      ev.preventDefault();
      if (this._inputHistoryIndex < history.length - 1) {
        this._inputHistoryIndex += 1;
        const nextVal = history[this._inputHistoryIndex];
        ta.value = nextVal;
        this._inputHistoryBrowsing = true;
        this.autoResizeTextarea();
        ta.setSelectionRange(nextVal.length, nextVal.length);
      } else {
        const draft = this._inputHistoryDraft || "";
        this.resetInputHistoryNav();
        ta.value = draft;
        this.autoResizeTextarea();
        ta.setSelectionRange(draft.length, draft.length);
      }
    }
  }

  readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error(tr("Could not read file", "读取文件失败")));
      reader.readAsDataURL(file);
    });
  }

  readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error(tr("Could not read text", "读取文本失败")));
      reader.readAsText(file, "utf-8");
    });
  }

  async addAttachmentFiles(fileList) {
    let added = 0;
    for (const file of Array.from(fileList || [])) {
      if (!file) continue;
      const name = file.name || tr("Pasted-image-{0}.png", "粘贴图片-{0}.png", Date.now());
      const isImage =
        (file.type && file.type.startsWith("image/")) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);

      if (isImage) {
        if (file.size > 10 * 1024 * 1024) {
          new Notice(tr("Image {0} exceeds the 10 MiB limit", "图片 {0} 超过 10 MB 上限", name));
          continue;
        }
        try {
          const dataUrl = await this.readFileAsDataUrl(file);
          this.addImageDataUrlAttachment(dataUrl, name, false);
          added++;
        } catch (err) {
          new Notice(tr("Could not read image: {0}", "读取图片失败：{0}", err && err.message ? err.message : name));
        }
      } else {
        if (file.size > 512 * 1024) {
          new Notice(tr("File {0} exceeds the 512 KiB text limit", "文件 {0} 超过 512 KB 文本直传上限", name));
          continue;
        }
        try {
          const txt = await this.readFileAsText(file);
          const trimmed = txt.length > 16000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", txt.slice(0, 16000)) : txt;
          this.pendingAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: "file",
            name,
            textContent: trimmed
          });
          added++;
        } catch (_) {
          new Notice(tr("Could not read {0} as text", "无法按文本读取 {0}", name));
        }
      }
    }
    if (added > 0) {
      this.renderContextRow();
      if (this.inputEl) this.inputEl.focus();
    }
  }

  addImageDataUrlAttachment(dataUrl, name = tr("Screenshot.png", "截图.png"), shouldFocus = true, source = null) {
    const raw = String(dataUrl || "");
    const m = raw.match(/^data:([^;]+);base64,(.*)$/);
    if (!m) {
      new Notice(tr("Invalid image data", "无效的图片数据"));
      return;
    }
    if (m[2].length > Math.ceil(10 * 1024 * 1024 / 3) * 4) {
      new Notice(tr("Image exceeds 10 MiB", "图片超过 10 MiB"));
      return;
    }
    this.pendingAttachments.push({
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: "image",
      name,
      source,
      mediaType: m[1] || "image/png",
      base64: m[2],
      dataUrl: raw
    });
    this.renderContextRow();
    if (shouldFocus && this.inputEl) this.inputEl.focus();
  }

  addQuoteAttachment({ text, sourcePath, lineInfo, source }) {
    const clean = String(text || "").trim();
    if (!clean) return;
    this.pendingAttachments.push({
      id: `quote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: "quote",
      source,
      sourcePath: sourcePath || "",
      lineInfo: lineInfo || (source?.page ? "p. " + source.page : source?.line ? "L" + source.line : ""),
      text: clean.length > 6000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", clean.slice(0, 6000)) : clean
    });
    this.renderContextRow();
    if (this.inputEl) this.inputEl.focus();
  }

  async askWithQuote({ text, sourcePath, lineInfo, source, prompt }) {
    if (text) {
      this.addQuoteAttachment({ text, sourcePath, lineInfo, source });
    }
    if (this.inputEl) {
      this.inputEl.value = prompt || tr("Please explain the quoted passage.", "请解释或分析上述引用内容。");
      this.autoResizeTextarea();
    }
    await this.handleSend();
  }

  openAttachMenu(anchorEl) {
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "right",
        minWidth: 210,
        maxWidth: 256,
        maxHeight: 280,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      const activeFile = this.app.workspace.getActiveFile();
      const noteSub = activeFile ? activeFile.name : tr("No note open", "当前无打开的笔记");

      this.createPopItem(list, {
        title: tr("Attach current note", "附带当前笔记"),
        sub: activeFile ? tr("{0} · Send the path and first 6,000 characters", "{0} · 发送路径和前 6,000 字符", noteSub) : noteSub,
        icon: "file-text",
        active: Boolean(this.plugin.settings.includeActiveNote),
        onClick: async () => {
          this.plugin.settings.includeActiveNote = !this.plugin.settings.includeActiveNote;
          await this.plugin.saveSettings();
          this.renderContextRow();
          this.closePopover();
        }
      });

      this.createPopItem(list, {
        title: tr("Upload an image or file…", "上传图片或文件…"),
        sub: tr("Paste with Ctrl+V or drag and drop", "支持直接 Ctrl+V 粘贴或拖拽"),
        icon: "image-plus",
        onClick: () => {
          this.closePopover();
          if (this.fileInputEl) this.fileInputEl.click();
        }
      });

      this.createPopItem(list, {
        title: tr("Ask about a region", "框选区域截图询问"),
        sub: tr("Select a chart, equation, or part of a PDF", "拖动框选图表、公式或 PDF 区域"),
        icon: "crop",
        onClick: () => {
          this.closePopover();
          this.plugin.startRegionBoxSelect();
        }
      });
    });
  }

  updateActiveNoteChip() {
    this.renderContextRow();
  }

  renderContextRow() {
    if (!this.contextRowEl || !this.attachBtnEl) return;
    const enabled = this.plugin.settings.includeActiveNote && this.plugin.settings.permissionMode !== "chat-only";
    this.attachBtnEl.classList.toggle("is-active", enabled || this.pendingAttachments.length > 0);
    this.contextRowEl.empty();

    const activeFile = this.app.workspace.getActiveFile();
    const hasNote = enabled && activeFile?.extension === "md";
    if (!hasNote && this.pendingAttachments.length === 0) {
      this.contextRowEl.addClass("is-hidden");
      this.autoResizeTextarea();
      return;
    }

    this.contextRowEl.removeClass("is-hidden");

    if (hasNote) {
      const chip = this.contextRowEl.createDiv({
        cls: "mais-note-chip",
        attr: { title: tr("Note attached: {0}", "随消息附带笔记：{0}", activeFile.path) }
      });
      const iconSpan = chip.createSpan({ cls: "mais-note-chip-icon" });
      setIcon(iconSpan, "file-text");
      chip.createSpan({ cls: "mais-note-chip-name", text: activeFile.name });
      const closeBtn = chip.createEl("button", {
        cls: "mais-note-chip-close",
        attr: { type: "button", title: tr("Exclude this note for this turn", "本轮不附带当前笔记"), "aria-label": tr("Remove current note", "移除当前笔记") }
      });
      setIcon(closeBtn, "x");
      closeBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        this.plugin.settings.includeActiveNote = false;
        await this.plugin.saveSettings();
        this.renderContextRow();
      });
    }

    for (const att of this.pendingAttachments) {
      if (att.kind === "image") {
        const thumbWrap = this.contextRowEl.createDiv({
          cls: "mais-att-thumb",
          attr: { title: att.name }
        });
        renderAttachmentImage(this.app, thumbWrap, att);
        const rmBtn = thumbWrap.createEl("button", {
          cls: "mais-att-thumb-close",
          attr: { type: "button", title: tr("Remove image", "移除图片"), "aria-label": tr("Remove image", "移除图片") }
        });
        setIcon(rmBtn, "x");
        rmBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.pendingAttachments = this.pendingAttachments.filter((x) => x.id !== att.id);
          this.renderContextRow();
        });
      } else {
        const isQuote = att.kind === "quote";
        const chip = this.contextRowEl.createDiv({
          cls: isQuote ? "mais-note-chip mais-quote-chip" : "mais-note-chip mais-att-chip",
          attr: { title: isQuote ? att.text : att.name }
        });
        const iconSpan = chip.createSpan({ cls: "mais-note-chip-icon" });
        setIcon(iconSpan, isQuote ? "quote" : "file-code");
        const label = isQuote
          ? `${att.sourcePath ? `${att.source ? sourceLabel(att.source) : path.basename(att.sourcePath)}：` : ""}${att.text.replace(/\s+/g, " ").slice(0, 24)}`
          : att.name;
        chip.createSpan({ cls: "mais-note-chip-name", text: label });
        const rmBtn = chip.createEl("button", {
          cls: "mais-note-chip-close",
          attr: { type: "button", title: tr("Remove attachment", "移除附件"), "aria-label": tr("Remove attachment", "移除附件") }
        });
        setIcon(rmBtn, "x");
        rmBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.pendingAttachments = this.pendingAttachments.filter((x) => x.id !== att.id);
          this.renderContextRow();
        });
      }
    }

    this.autoResizeTextarea();
  }

  closePopover(opts = {}) {
    if (this.popoverCleanup) {
      try {
        this.popoverCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.popoverCleanup = null;
    }
    if (this.activePopoverAnchor) {
      this.activePopoverAnchor.classList.remove("is-open");
      this.activePopoverAnchor = null;
    }
    const pop = this.activePopoverEl;
    this.activePopoverEl = null;
    if (!pop) return;

    const reduceMotion =
      Boolean(opts && opts.immediate) ||
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    if (reduceMotion || !pop.isConnected) {
      pop.remove();
      return;
    }

    pop.classList.remove("is-open");
    pop.classList.add("is-closing");

    const finishClose = () => {
      for (const entry of Array.from(this._closingPopovers)) {
        if (entry.el === pop) {
          window.clearTimeout(entry.timer);
          this._closingPopovers.delete(entry);
        }
      }
      pop.removeEventListener("animationend", onAnimEnd);
      if (pop.isConnected) pop.remove();
    };
    const onAnimEnd = (ev) => {
      if (ev.target === pop) finishClose();
    };
    pop.addEventListener("animationend", onAnimEnd);
    const timer = window.setTimeout(finishClose, 210);
    this._closingPopovers.add({ el: pop, timer });
  }

  openPopover(anchorEl, opts, renderFn) {
    if (this.activePopoverAnchor === anchorEl && this.activePopoverEl) {
      this.closePopover();
      return;
    }
    this.closePopover({ immediate: true });

    const hostDoc = anchorEl?.ownerDocument || activeDocument;
    const pop = hostDoc.createElement("div");
    pop.className = "mais-popover";
    if (opts && opts.popoverClass) pop.classList.add(opts.popoverClass);

    const viewportEl = hostDoc.createElement("div");
    viewportEl.className = "mais-popover-viewport";
    viewportEl._outerPopover = pop;
    pop._viewportEl = viewportEl;
    pop.appendChild(viewportEl);
    hostDoc.body.appendChild(pop);

    const reposition = () => {
      if (!pop.isConnected || pop.classList.contains("is-closing")) return;
      if (!anchorEl || !anchorEl.isConnected) {
        this.closePopover({ immediate: true });
        return;
      }
      const anchorRect = anchorEl.getBoundingClientRect();
      if (anchorRect.width === 0 && anchorRect.height === 0) {
        this.closePopover({ immediate: true });
        return;
      }
      const vEl = (opts && opts.verticalAnchorEl && opts.verticalAnchorEl.isConnected) ? opts.verticalAnchorEl : anchorEl;
      const vRect = vEl.getBoundingClientRect();
      const boundsEl = (opts && opts.boundsEl) || this.rootEl || this.contentEl;
      const bRect = boundsEl && boundsEl.getBoundingClientRect ? boundsEl.getBoundingClientRect() : null;

      // Measure natural dimensions inside initial bounds before clamping
      const prelim = computePopoverRect({
        anchorRect,
        verticalAnchorRect: vRect,
        boundsRect: bRect,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        naturalWidth: pop.offsetWidth || 240,
        naturalHeight: pop.offsetHeight || 220,
        opts
      });

      if (prelim.width !== null) {
        pop.style.width = `${prelim.width}px`;
        pop.style.minWidth = "";
      } else {
        pop.style.width = "";
        pop.style.minWidth = `${prelim.minWidth}px`;
      }
      pop.style.maxWidth = `${prelim.maxWidth}px`;
      pop.style.maxHeight = `${prelim.maxHeight}px`;

      const measuredW = pop.offsetWidth || pop.getBoundingClientRect().width;
      const measuredH = pop.offsetHeight || pop.getBoundingClientRect().height;
      const finalRect = computePopoverRect({
        anchorRect,
        verticalAnchorRect: vRect,
        boundsRect: bRect,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        naturalWidth: measuredW,
        naturalHeight: measuredH,
        opts
      });

      pop.style.left = `${finalRect.left}px`;
      pop.style.top = `${finalRect.top}px`;
      pop.style.transformOrigin = `${finalRect.originX}px ${finalRect.originY}px`;
      pop.style.setProperty("--mais-genie-y", finalRect.actualPlacement === "top" ? "10px" : "-10px");
      pop.setAttribute("data-placement", finalRect.actualPlacement);
    };

    renderFn(viewportEl, reposition, pop);
    reposition();
    void pop.offsetWidth;
    pop.classList.add("is-open");

    anchorEl.classList.add("is-open");
    this.activePopoverEl = pop;
    this.activePopoverAnchor = anchorEl;
    this.syncAnimationPauseState();

    const onMouseDown = (ev) => {
      if (!pop.contains(ev.target) && !anchorEl.contains(ev.target)) {
        this.closePopover();
      }
    };
    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        this.closePopover();
      }
    };

    let rafId = 0;
    const scheduleReposition = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        reposition();
      });
    };

    let resizeObserver = null;
    if (typeof ResizeObserver !== "undefined" && (this.rootEl || this.contentEl)) {
      resizeObserver = new ResizeObserver(scheduleReposition);
      resizeObserver.observe(this.rootEl || this.contentEl);
    }

    const timer = window.setTimeout(() => {
      hostDoc.addEventListener("mousedown", onMouseDown);
      hostDoc.addEventListener("keydown", onKeyDown);
      window.addEventListener("resize", scheduleReposition);
    }, 0);

    this.popoverCleanup = () => {
      window.clearTimeout(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
      hostDoc.removeEventListener("mousedown", onMouseDown);
      hostDoc.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", scheduleReposition);
      if (resizeObserver) {
        try {
          resizeObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
    };
  }

  createPopElement(parent, tag, cls, text) {
    const el = activeDocument.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  }

  createPopItem(listEl, { title, sub, icon, customIconEl, badge, active, danger, onClick, onDelete }) {
    const row = this.createPopElement(
      listEl,
      "div",
      `mais-pop-item${active ? " is-active" : ""}${danger ? " is-danger" : ""}`
    );
    row.setAttribute("role", "button");
    row.tabIndex = 0;

    if (customIconEl) {
      const iconEl = this.createPopElement(row, "span", "mais-pop-item-icon mais-pop-brand-icon");
      iconEl.appendChild(customIconEl);
    } else if (icon) {
      const iconEl = this.createPopElement(row, "span", "mais-pop-item-icon");
      setIcon(iconEl, icon);
    }

    const main = this.createPopElement(row, "span", "mais-pop-item-main");
    this.createPopElement(main, "span", "mais-pop-item-title", title);
    if (sub) {
      this.createPopElement(main, "span", "mais-pop-item-sub", sub);
    }

    if (badge) {
      this.createPopElement(row, "span", "mais-pop-badge", badge);
    }

    if (onDelete) {
      const del = this.createPopElement(row, "button", "mais-pop-del-btn");
      del.type = "button";
      del.title = tr("Delete chat", "删除对话");
      del.setAttribute("aria-label", tr("Delete chat", "删除对话"));
      setIcon(del, "trash-2");
      del.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onDelete();
      });
    }

    if (active) {
      const chk = this.createPopElement(row, "span", "mais-pop-check");
      setIcon(chk, "check");
    }

    row.addEventListener("click", () => {
      if (onClick) onClick();
    });
    row.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        if (onClick) onClick();
      }
    });
    return row;
  }

  openVendorMenu(anchorEl) {
    const activeId = this.plugin.settings.activeVendor;
    this.openPopover(
      anchorEl,
      {
        placement: "bottom",
        align: "left",
        minWidth: 210,
        maxWidth: 274,
        maxHeight: 390,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      for (const v of VENDORS) {
        const cfg = this.plugin.settings.vendors[v.id] || {};
        const modeLabel = v.modeType === "hybrid" ? (cfg.mode === "cli" ? "CLI" : "API") : v.badge;
        this.createPopItem(list, {
          title: v.label,
          customIconEl: createVendorLogoEl(v.id, 16),
          badge: modeLabel,
          active: v.id === activeId,
          onClick: async () => {
            this.closePopover();
            this.plugin.settings.activeVendor = v.id;
            await this.plugin.saveSettings();
            await this.refreshStateAndRender();
          }
        });
      }
    });
  }

  openThreadMenu(anchorEl) {
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.headerEl || anchorEl,
        placement: "bottom",
        align: "left",
        gap: 6,
        minWidth: 224,
        maxWidth: 264,
        maxHeight: 370,
        boundsEl: this.rootEl || this.contentEl,
        popoverClass: "mais-thread-popover"
      },
      (pop) => {
      const initVendorId = this.plugin.settings.activeVendor;
      const vendorLabel = (getVendorMeta(initVendorId) && getVendorMeta(initVendorId).shortLabel) || initVendorId;

      const searchWrap = this.createPopElement(pop, "div", "mais-pop-search-wrap");
      const searchInput = this.createPopElement(searchWrap, "input", "mais-pop-search");
      searchInput.type = "text";
      searchInput.placeholder = tr("Search {0} chats…", "搜索 {0} 对话…", vendorLabel);

      const toolbar = this.createPopElement(pop, "div", "mais-pop-toolbar");
      const toolLeft = this.createPopElement(toolbar, "div", "mais-pop-toolbar-left");
      const newBtn = this.createPopElement(toolLeft, "button", "mais-pop-tool-btn");
      newBtn.type = "button";
      const newIcon = this.createPopElement(newBtn, "span");
      setIcon(newIcon, "plus");
      this.createPopElement(newBtn, "span", "", tr("New chat", "新对话"));
      newBtn.addEventListener("click", async () => {
        this.closePopover();
        await this.createNewConversation();
      });

      const refreshBtn = this.createPopElement(toolLeft, "button", "mais-pop-tool-btn mais-pop-icon-only");
      refreshBtn.type = "button";
      refreshBtn.title = tr("Refresh local history", "刷新本机历史");
      refreshBtn.setAttribute("aria-label", tr("Refresh", "刷新"));
      const refIcon = this.createPopElement(refreshBtn, "span");
      setIcon(refIcon, "refresh-cw");

      const sortSeg = this.createPopElement(toolbar, "div", "mais-sort-seg");
      const sortTimeBtn = this.createPopElement(sortSeg, "button", "mais-sort-btn", tr("Time", "时间"));
      sortTimeBtn.type = "button";
      const sortProjectBtn = this.createPopElement(sortSeg, "button", "mais-sort-btn", tr("Project", "项目"));
      sortProjectBtn.type = "button";

      const syncSortUi = () => {
        const mode = this.plugin.settings.threadSortMode === "project" ? "project" : "time";
        sortTimeBtn.classList.toggle("is-active", mode === "time");
        sortProjectBtn.classList.toggle("is-active", mode === "project");
      };
      syncSortUi();

      let filterBtn = null;
      if (NATIVE_HISTORY[initVendorId]) {
        const subBar = this.createPopElement(pop, "div", "mais-pop-subbar");
        filterBtn = this.createPopElement(
          subBar,
          "button",
          `mais-pop-tool-btn${this.plugin.settings.codexOnlyCurrentWorkspace ? " is-active" : ""}`
        );
        filterBtn.type = "button";
        const flIcon = this.createPopElement(filterBtn, "span");
        setIcon(flIcon, "folder-check");
        this.createPopElement(filterBtn, "span", "", tr("Current workspace only", "仅当前工作空间"));
      }

      const list = this.createPopElement(pop, "div", "mais-pop-list");

      const renderList = () => {
        while (list.firstChild) list.removeChild(list.firstChild);
        const q = (searchInput.value || "").trim().toLowerCase();
        const vendorId = this.plugin.settings.activeVendor;
        const sortMode = this.plugin.settings.threadSortMode === "project" ? "project" : "time";
        const localConvs = this.plugin.settings.conversationsByVendor[vendorId] || [];
        const current = this.getCurrentConversation();
        const activeWsPath = this.getActiveWorkspacePath();
        const wsNorm = normalizePathForCompare(activeWsPath);

        if (
          (vendorId === "codex" || vendorId === "kimi" || vendorId === "claude") &&
          current &&
          current.sourceCwd &&
          fs.existsSync(current.sourceCwd) &&
          normalizePathForCompare(current.sourceCwd) !== wsNorm
        ) {
          this.createPopItem(list, {
            title: tr("Switch to this folder · {0}", "切到当前目录 · {0}", path.basename(current.sourceCwd) || current.sourceCwd),
            sub: current.sourceCwd,
            icon: "folder-sync",
            onClick: async () => {
              this.closePopover();
              await this.addAndActivateWorkspace(current.sourceCwd);
            }
          });
          this.createPopElement(list, "div", "mais-pop-divider");
        }

        const rawPool = this[NATIVE_HISTORY[vendorId]] || [];
        const prefix = historyPrefix(vendorId);
        const onlyCurrent = Boolean(this.plugin.settings.codexOnlyCurrentWorkspace);
        const seenSid = new Set(localConvs.map((c) => (c && c.sessionId ? String(c.sessionId) : "")).filter(Boolean));

        if (sortMode === "project") {
          const combined = [];

          for (const c of localConvs) {
            const cwd = c.sourceCwd || "";
            if (onlyCurrent && cwd && normalizePathForCompare(cwd) !== wsNorm) continue;
            if (q && !(c.title || "").toLowerCase().includes(q) && !cwd.toLowerCase().includes(q)) continue;
            combined.push({
              kind: "local",
              id: c.id,
              title: conversationTitle(c),
              cwd,
              mtimeMs: Number(c.updatedAt || (c.id.match(/(\d{13})$/) ? c.id.match(/(\d{13})$/)[1] : 0)),
              subRight: tr("Messages: {0}", "{0} 条消息", (c.messages || []).length),
              active: Boolean(current && c.id === current.id),
              localConv: c
            });
          }

          for (const s of rawPool || []) {
            if (seenSid.has(s.id)) continue;
            if (onlyCurrent && s.cwd && normalizePathForCompare(s.cwd) !== wsNorm) continue;
            if (
              q &&
              !(s.title || "").toLowerCase().includes(q) &&
              !(s.cwd || "").toLowerCase().includes(q) &&
              !(s.dateLabel || "").toLowerCase().includes(q)
            ) {
              continue;
            }
            combined.push({
              kind: "hist",
              id: s.id,
              title: s.title,
              cwd: s.cwd || "",
              mtimeMs: Number(s.mtimeMs || 0),
              subRight: s.dateLabel,
              active: Boolean(current && current.sessionId === s.id)
            });
          }

          const groups = groupSessionsByProject(combined, activeWsPath);
          for (const g of groups) {
            const headEl = this.createPopElement(list, "div", "mais-pop-project-group");
            const headLeft = this.createPopElement(headEl, "span", "mais-pop-project-name");
            const hIcon = this.createPopElement(headLeft, "span", "mais-pop-project-icon");
            setIcon(hIcon, g.isGlobal ? "globe" : "folder");
            this.createPopElement(headLeft, "span", "", g.label);
            if (g.isCurrentWorkspace) {
              this.createPopElement(headEl, "span", "mais-pop-badge is-ws", tr("Current · {0}", "当前 · {0}", g.items.length));
            } else {
              this.createPopElement(headEl, "span", "mais-pop-project-count", String(g.items.length));
            }

            for (const item of g.items) {
              if (item.kind === "local") {
                const isRunning = this.isConvBusy(item.id);
                const qLen = this.getQueueForConv(item.id).length;
                const badgeText = isRunning
                  ? qLen > 0
                    ? tr("Running · Queued: {0}", "运行中 · 队列 {0}", qLen)
                    : tr("Running", "运行中")
                  : qLen > 0
                  ? tr("Queued: {0}", "队列 {0}", qLen)
                  : "";
                this.createPopItem(list, {
                  title: item.title,
                  sub: item.subRight,
                  badge: badgeText,
                  active: item.active,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`local:${item.id}`);
                  },
                  onDelete: async () => {
                    await this.deleteConversationById(item.id);
                    renderList();
                  }
                });
              } else {
                this.createPopItem(list, {
                  title: item.title,
                  sub: item.subRight,
                  active: item.active,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`${prefix}${item.id}`);
                  }
                });
              }
            }
          }
        } else {
          const filteredLocal = localConvs.filter((c) => {
            if (onlyCurrent && c.sourceCwd && normalizePathForCompare(c.sourceCwd) !== wsNorm) return false;
            if (!q) return true;
            return (c.title || "").toLowerCase().includes(q) || (c.sourceCwd || "").toLowerCase().includes(q);
          });
          if (filteredLocal.length > 0) {
            this.createPopElement(list, "div", "mais-pop-group", tr("In this sidebar", "当前侧栏"));
            for (const c of filteredLocal) {
              const cwdHint = c.sourceCwd
                ? path.basename(stripWindowsExtendedPrefix(c.sourceCwd)) || stripWindowsExtendedPrefix(c.sourceCwd)
                : "";
              const subText = cwdHint ? tr("{0} · Messages: {1}", "{0} · {1} 条消息", cwdHint, (c.messages || []).length) : tr("Messages: {0}", "{0} 条消息", (c.messages || []).length);
              const isRunning = this.isConvBusy(c.id);
              const qLen = this.getQueueForConv(c.id).length;
              const badgeText = isRunning
                ? qLen > 0
                  ? tr("Running · Queued: {0}", "运行中 · 队列 {0}", qLen)
                  : tr("Running", "运行中")
                : qLen > 0
                ? tr("Queued: {0}", "队列 {0}", qLen)
                : "";
              this.createPopItem(list, {
                title: conversationTitle(c),
                sub: subText,
                badge: badgeText,
                active: current && c.id === current.id,
                onClick: async () => {
                  this.closePopover();
                  await this.openThread(`local:${c.id}`);
                },
                onDelete: async () => {
                  await this.deleteConversationById(c.id);
                  renderList();
                }
              });
            }
          }

          if (rawPool && rawPool.length > 0) {
            const groupTitle =
              vendorId === "codex"
                ? tr("Local Codex history", "本机 Codex 历史")
                : vendorId === "antigravity"
                ? tr("Local Gemini history", "本机 Gemini 历史")
                : vendorId === "claude"
                ? tr("Local Claude Code history", "本机 Claude Code 历史")
                : tr("Local Kimi history", "本机 Kimi 历史");

            const sessions = rawPool
              .filter((s) => {
                if (seenSid.has(s.id)) return false;
                if (onlyCurrent && s.cwd && normalizePathForCompare(s.cwd) !== wsNorm) return false;
                if (!q) return true;
                return (
                  (s.title || "").toLowerCase().includes(q) ||
                  (s.cwd || "").toLowerCase().includes(q) ||
                  (s.dateLabel || "").toLowerCase().includes(q)
                );
              })
              .sort((a, b) => Number(b.mtimeMs || 0) - Number(a.mtimeMs || 0));

            if (sessions.length > 0) {
              this.createPopElement(list, "div", "mais-pop-group", `${groupTitle} (${sessions.length})`);
              for (const s of sessions) {
                const isHere = Boolean(s.cwd && normalizePathForCompare(s.cwd) === wsNorm);
                const cwdName = s.cwd ? path.basename(s.cwd) || s.cwd : "";
                this.createPopItem(list, {
                  title: s.title,
                  sub: `${s.dateLabel}${cwdName ? ` · ${cwdName}` : ""}`,
                  badge: isHere ? tr("Current folder", "当前目录") : "",
                  active: current && current.sessionId === s.id,
                  onClick: async () => {
                    this.closePopover();
                    await this.openThread(`${prefix}${s.id}`);
                  }
                });
              }
            }
          }
        }

        if (list.childElementCount === 0) {
          this.createPopElement(list, "div", "mais-pop-empty", tr("No matching chats", "没有匹配的对话"));
        }
      };

      searchInput.addEventListener("input", renderList);
      sortTimeBtn.addEventListener("click", async () => {
        this.plugin.settings.threadSortMode = "time";
        syncSortUi();
        await this.plugin.saveSettings();
        renderList();
      });
      sortProjectBtn.addEventListener("click", async () => {
        this.plugin.settings.threadSortMode = "project";
        syncSortUi();
        await this.plugin.saveSettings();
        renderList();
      });
      const reloadSessions = async (force) => {
        refreshBtn.disabled = true;
        try {
          if (force && initVendorId === "codex") this.reloadCodexProfile();
          await this.loadSessionList(initVendorId, force);
          if (this._closed || !searchInput.isConnected || initVendorId !== this.plugin.settings.activeVendor) return;
          this.updateControlsDisplay();
          renderList();
        } catch (_) {
          new Notice(tr("Could not refresh local sessions. The previous list is still available.", "本地会话刷新失败，已保留原有列表。"));
        } finally {
          refreshBtn.disabled = false;
        }
      };
      refreshBtn.addEventListener("click", () => void reloadSessions(true));
      if (filterBtn) {
        filterBtn.addEventListener("click", async () => {
          this.plugin.settings.codexOnlyCurrentWorkspace = !this.plugin.settings.codexOnlyCurrentWorkspace;
          filterBtn.classList.toggle("is-active", this.plugin.settings.codexOnlyCurrentWorkspace);
          await this.plugin.saveSettings();
          renderList();
        });
      }

      renderList();
      void reloadSessions(false);
      window.setTimeout(() => {
        const outerPop = pop._outerPopover || pop;
        if (searchInput.isConnected && outerPop.isConnected && !outerPop.classList.contains("is-closing")) {
          searchInput.focus({ preventScroll: true });
        }
      }, 20);
    });
  }

  getActiveModelProfile(vendorId) {
    const vid = vendorId || this.plugin.settings.activeVendor;
    return resolveActiveModelProfile(vid, this.plugin.settings, this.codexModels, this.codexDefaults);
  }

  async syncVendorModelsFromApi(vendorId) {
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    const apiKey = getVendorKey(this.app, cfg);
    const baseUrl = (cfg.baseUrl || "").replace(/\/+$/, "");
    if (!apiKey && !vendorMeta.noKeyRequired) {
      new Notice(tr("Set the {0} API key in settings first", "请先在设置中填写 {0} 的 API Key", vendorMeta.shortLabel || vendorId));
      return false;
    }
    try {
      const isAnthropic = vendorId === "claude";
      const headers = isAnthropic
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {};
      const res = await requestUrl({
        url: `${baseUrl}/models`,
        method: "GET",
        headers,
        throw: false
      });
      let ids = [];
      if (res.status >= 200 && res.status < 300) {
        const data = res.json || JSON.parse(res.text || "{}");
        ids = Array.isArray(data.data)
          ? data.data.map((m) => m && (m.id || m.slug || m.name)).filter(Boolean)
          : [];
      } else if (vendorId === "ollama") {
        const tagsUrl = `${baseUrl.replace(/\/v1$/, "")}/api/tags`;
        const tagRes = await requestUrl({ url: tagsUrl, method: "GET", throw: false });
        if (tagRes.status >= 200 && tagRes.status < 300) {
          const tagData = tagRes.json || JSON.parse(tagRes.text || "{}");
          ids = Array.isArray(tagData.models)
            ? tagData.models.map((m) => m && (m.name || m.model)).filter(Boolean)
            : [];
        } else {
          new Notice(tr("Could not fetch local Ollama models (HTTP {0})", "拉取本机 Ollama 模型失败 (HTTP {0})", tagRes.status));
          return false;
        }
      } else {
        new Notice(tr("Could not fetch models (HTTP {0})", "拉取模型失败 (HTTP {0})", res.status));
        return false;
      }
      if (ids.length === 0) {
        new Notice(vendorId === "ollama" ? tr("No downloaded Ollama models found", "未在本机 Ollama 发现已下载模型") : tr("The provider returned no available models", "接口未返回可用模型列表"));
        return false;
      }
      this.plugin.settings.syncedModelsByVendor[vendorId] = ids;
      await this.plugin.saveSettings();
      new Notice(tr("Synced {0} models from {1}", "已同步 {0} 个{1}模型", ids.length, vendorId === "ollama" ? tr("local Ollama", "本机 Ollama ") : tr("your account", "官方账号")));
      return true;
    } catch (err) {
      new Notice(tr("Could not fetch models: {0}", "拉取模型失败：{0}", err && err.message ? err.message : String(err)));
      return false;
    }
  }

  openModelControlPopover(anchorEl) {
    const vendorId = this.plugin.settings.activeVendor;
    const initProfile = this.getActiveModelProfile(vendorId);
    const useSliderStart = initProfile.reasoningMode === "slider" && initProfile.levels.length > 0;
    const composerAnchor = this.composerCardEl || anchorEl;

    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: composerAnchor,
        placement: "top",
        align: "left",
        gap: 6,
        matchAnchorWidth: true,
        maxMatchWidth: 320,
        maxHeight: 340,
        boundsEl: this.rootEl || this.contentEl,
        popoverClass: useSliderStart ? "is-slider-popover" : ""
      },
      (pop, reposition, outerPopArg) => {
        const outerPop = outerPopArg || pop._outerPopover || pop;
        let viewMode = useSliderStart ? "slider" : "models";
        let prevViewMode = null;

      const createStage = () => {
        clearPopContentKeepingOrbit(pop);
        const stageCls =
          prevViewMode && prevViewMode !== viewMode
            ? `mais-stage-pane ${viewMode === "models" ? "mais-stage-forward" : "mais-stage-back"}`
            : "mais-stage-pane";
        return this.createPopElement(pop, "div", stageCls);
      };

      const renderModelList = (showBackHeader) => {
        const stage = createStage();
        const profile = this.getActiveModelProfile(vendorId);
        const cfg = this.plugin.settings.vendors[vendorId];
        const vendorMeta = getVendorMeta(vendorId);
        const listSpeed =
          profile.reasoningMode === "slider"
            ? profile.effectiveEffort
            : profile.reasoningMode === "toggle"
              ? profile.thinkingEnabled
                ? "high"
                : "muted"
              : profile.reasoningMode === "fixed-on"
                ? "high"
                : "medium";
        const gemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);
        attachOrbitEdgeEffect(outerPop, profile.stateTone || "default", "card", {
          vendorId,
          speed: listSpeed,
          geminiCrimson: gemCrimson
        });

        if (showBackHeader) {
          const toolbar = this.createPopElement(stage, "div", "mais-pop-toolbar");
          const backBtn = this.createPopElement(toolbar, "button", "mais-pop-tool-btn");
          backBtn.type = "button";
          const backIcon = this.createPopElement(backBtn, "span");
          setIcon(backIcon, "chevron-left");
          this.createPopElement(backBtn, "span", "", tr("Back to slider", "返回滑块"));
          backBtn.addEventListener("click", () => {
            prevViewMode = viewMode;
            viewMode = "slider";
            renderContent();
          });
          this.createPopElement(toolbar, "span", "mais-pop-badge", vendorMeta.shortLabel || vendorId);
        } else if (profile.reasoningMode === "toggle" || profile.supportsFastMode) {
          if (profile.reasoningMode === "toggle") {
            const toggleRow = this.createPopElement(stage, "div", "mais-toggle-row");
            const left = this.createPopElement(toggleRow, "div", "mais-toggle-label-wrap");
            const tIcon = this.createPopElement(left, "span", "mais-pop-item-icon");
            setIcon(tIcon, "brain");
            const txtWrap = this.createPopElement(left, "div", "mais-pop-item-main");
            this.createPopElement(txtWrap, "span", "mais-pop-item-title", tr("Deep reasoning", "深度思考"));
            this.createPopElement(
              txtWrap,
              "span",
              "mais-pop-item-sub",
              profile.thinkingEnabled ? tr("Reasoning enabled", "已开启推理链路") : tr("Standard response", "标准快速响应")
            );

            const switchBtn = this.createPopElement(
              toggleRow,
              "button",
              `mais-switch-pill${profile.thinkingEnabled ? " is-on" : ""}`
            );
            switchBtn.type = "button";
            switchBtn.setAttribute("role", "switch");
            switchBtn.setAttribute("aria-checked", String(profile.thinkingEnabled));
            this.createPopElement(switchBtn, "span", "mais-switch-knob");
            switchBtn.addEventListener("click", async () => {
              cfg.thinkingEnabled = !profile.thinkingEnabled;
              await this.plugin.saveSettings();
              this.updateControlsDisplay();
              prevViewMode = viewMode;
              renderContent();
            });
          }

          if (profile.supportsFastMode) {
            const fastRow = this.createPopElement(stage, "div", "mais-toggle-row");
            const left = this.createPopElement(fastRow, "div", "mais-toggle-label-wrap");
            const fIcon = this.createPopElement(left, "span", "mais-pop-item-icon");
            setIcon(fIcon, "zap");
            const txtWrap = this.createPopElement(left, "div", "mais-pop-item-main");
            this.createPopElement(txtWrap, "span", "mais-pop-item-title", tr("Fast mode", "快速模式"));
            this.createPopElement(txtWrap, "span", "mais-pop-item-sub", profile.fastDesc || tr("Faster output", "极速输出"));

            const switchBtn = this.createPopElement(
              fastRow,
              "button",
              `mais-switch-pill${profile.fastMode ? " is-on" : ""}`
            );
            switchBtn.type = "button";
            switchBtn.setAttribute("role", "switch");
            switchBtn.setAttribute("aria-checked", String(profile.fastMode));
            this.createPopElement(switchBtn, "span", "mais-switch-knob");
            switchBtn.addEventListener("click", async () => {
              cfg.fastMode = !profile.fastMode;
              await this.plugin.saveSettings();
              this.updateControlsDisplay();
              prevViewMode = viewMode;
              renderContent();
            });
          }
          this.createPopElement(stage, "div", "mais-pop-divider");
        }

        const list = this.createPopElement(stage, "div", "mais-pop-list");
        for (const m of profile.catalog) {
          let badge = m.isCustom ? tr("Custom", "自定义") : m.isSynced ? tr("Synced", "同步") : "";
          if (!badge) {
            if (m.reasoningMode === "slider") badge = tr("Levels", "分级");
            else if (m.reasoningMode === "fixed-on") badge = tr("Reasoning", "推理");
            else if (m.reasoningMode === "toggle") badge = tr("Toggle", "开关");
          }
          this.createPopItem(list, {
            title: m.label,
            sub: m.desc || "",
            badge,
            active: profile.modelId === m.value,
            onClick: async () => {
              cfg.model = m.value;
              if (m.reasoningMode === "slider" && Array.isArray(m.levels) && m.levels.length > 0) {
                if (cfg.reasoningEffort && !m.levels.includes(cfg.reasoningEffort)) {
                  cfg.reasoningEffort = "";
                }
              }
              await this.plugin.saveSettings();
              this.updateControlsDisplay();
              const nextProfile = this.getActiveModelProfile(vendorId);
              if (showBackHeader && nextProfile.reasoningMode === "slider") {
                prevViewMode = viewMode;
                viewMode = "slider";
                renderContent();
              } else {
                this.closePopover();
              }
            }
          });
        }

        this.createPopElement(list, "div", "mais-pop-divider");
        if (vendorId !== "codex") {
          this.createPopItem(list, {
            title: vendorId === "ollama" ? tr("Sync local Ollama models", "同步本机 Ollama 模型") : tr("Sync account models", "同步账号模型列表"),
            icon: "refresh-cw",
            onClick: async () => {
              const ok = await this.syncVendorModelsFromApi(vendorId);
              if (ok) {
                this.updateControlsDisplay();
                prevViewMode = viewMode;
                renderContent();
              }
            }
          });
        }
        this.createPopItem(list, {
          title: tr("Custom model ID…", "自定义模型 ID…"),
          icon: "plus",
          onClick: () => {
            this.closePopover();
            this.openCustomModelModal(vendorId);
          }
        });
      };

      const renderSliderCard = () => {
        const stage = createStage();
        const profile = this.getActiveModelProfile(vendorId);
        if (profile.reasoningMode !== "slider" || profile.levels.length === 0) {
          renderModelList(false);
          return;
        }
        const initTone = profile.effortMeta ? profile.effortMeta.tone : "default";
        const initIsPeak = profile.levels.length >= 2 && profile.effectiveEffort === profile.levels[profile.levels.length - 1];
        const initGemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);
        attachOrbitEdgeEffect(outerPop, initIsPeak ? "warp" : initTone, "card", {
          vendorId,
          speed: profile.effectiveEffort,
          geminiCrimson: initGemCrimson
        });

        const cfg = this.plugin.settings.vendors[vendorId];
        const levels = profile.levels;
        let currentIdx = Math.max(0, levels.indexOf(profile.effectiveEffort));

        const card = this.createPopElement(stage, "div", "mais-slider-card");
        card.setAttribute("data-vendor", vendorId);
        if (initGemCrimson) card.setAttribute("data-gemini-crimson", "true");
        const head = this.createPopElement(card, "div", "mais-slider-head");

        if (profile.supportsFastMode) {
          const fastBtn = this.createPopElement(
            head,
            "button",
            `mais-slider-icon-btn mais-fast-toggle${profile.fastMode ? " is-active" : ""}`
          );
          fastBtn.type = "button";
          fastBtn.title = profile.fastMode ? tr("Fast mode on ({0})", "快速模式已开启 ({0})", profile.fastDesc) : tr("Enable fast mode ({0})", "开启快速模式 ({0})", profile.fastDesc);
          setIcon(fastBtn, "zap");
          fastBtn.addEventListener("click", async () => {
            cfg.fastMode = !profile.fastMode;
            await this.plugin.saveSettings();
            this.updateControlsDisplay();
            prevViewMode = viewMode;
            renderContent();
          });
        } else {
          this.createPopElement(head, "div", "mais-slider-spacer");
        }

        const center = this.createPopElement(head, "div", "mais-slider-center");
        const effortTitle = this.createPopElement(center, "div", "mais-slider-effort", profile.effortMeta.label);
        effortTitle.setAttribute("data-tone", profile.effortMeta.tone);

        const modelLink = this.createPopElement(center, "button", "mais-slider-model-link");
        modelLink.type = "button";
        this.createPopElement(modelLink, "span", "", profile.modelLabel);
        const linkChev = this.createPopElement(modelLink, "span", "mais-chevron");
        setIcon(linkChev, "chevron-right");
        modelLink.addEventListener("click", () => {
          prevViewMode = viewMode;
          viewMode = "models";
          renderContent();
        });

        const resetBtn = this.createPopElement(head, "button", "mais-slider-icon-btn mais-slider-reset");
        resetBtn.type = "button";
        resetBtn.title = tr("Restore provider defaults", "恢复当前厂家默认配置");
        setIcon(resetBtn, "rotate-ccw");
        resetBtn.addEventListener("click", async () => {
          cfg.model = "";
          cfg.reasoningEffort = "";
          if ("fastMode" in cfg) cfg.fastMode = null;
          await this.plugin.saveSettings();
          this.updateControlsDisplay();
          prevViewMode = viewMode;
          renderContent();
        });

        const track = this.createPopElement(card, "div", "mais-slider-track");
        track.setAttribute("role", "slider");
        track.tabIndex = 0;
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", String(Math.max(0, levels.length - 1)));

        const fill = this.createPopElement(track, "div", "mais-slider-fill");
        const warp = this.createPopElement(fill, "div", "mais-warp-stream");
        warp.setAttribute("aria-hidden", "true");
        this.createPopElement(warp, "span", "mais-warp-glow");
        this.createPopElement(warp, "span", "mais-warp-rim");

        const lanes = this.createPopElement(warp, "div", "mais-warp-lanes");
        const streakSpecs = [
          { y: "12%", r: "18px", len: "46px", h: "1.2px", dur: "0.62s", delay: "-0.12s", alpha: "0.78", tier: "is-mid" },
          { y: "19%", r: "34px", len: "68px", h: "1.8px", dur: "0.46s", delay: "-0.34s", alpha: "0.96", tier: "is-bright" },
          { y: "26%", r: "14px", len: "32px", h: "1.1px", dur: "0.76s", delay: "-0.58s", alpha: "0.58", tier: "is-soft" },
          { y: "31%", r: "52px", len: "74px", h: "1.5px", dur: "0.52s", delay: "-0.22s", alpha: "0.90", tier: "is-bright" },
          { y: "37%", r: "22px", len: "38px", h: "1.0px", dur: "0.84s", delay: "-0.45s", alpha: "0.50", tier: "is-soft" },
          { y: "42%", r: "12px", len: "58px", h: "2.0px", dur: "0.41s", delay: "-0.08s", alpha: "0.98", tier: "is-bright" },
          { y: "47%", r: "64px", len: "48px", h: "1.3px", dur: "0.68s", delay: "-0.39s", alpha: "0.74", tier: "is-mid" },
          { y: "52%", r: "26px", len: "76px", h: "1.6px", dur: "0.44s", delay: "-0.19s", alpha: "0.95", tier: "is-bright" },
          { y: "57%", r: "42px", len: "30px", h: "1.1px", dur: "0.88s", delay: "-0.71s", alpha: "0.52", tier: "is-soft" },
          { y: "62%", r: "16px", len: "56px", h: "1.7px", dur: "0.49s", delay: "-0.29s", alpha: "0.92", tier: "is-bright" },
          { y: "67%", r: "58px", len: "42px", h: "1.2px", dur: "0.66s", delay: "-0.51s", alpha: "0.70", tier: "is-mid" },
          { y: "72%", r: "20px", len: "64px", h: "1.4px", dur: "0.55s", delay: "-0.04s", alpha: "0.84", tier: "is-mid" },
          { y: "77%", r: "36px", len: "26px", h: "1.0px", dur: "0.92s", delay: "-0.63s", alpha: "0.46", tier: "is-soft" },
          { y: "83%", r: "15px", len: "52px", h: "1.6px", dur: "0.48s", delay: "-0.16s", alpha: "0.88", tier: "is-bright" },
          { y: "88%", r: "48px", len: "34px", h: "1.1px", dur: "0.74s", delay: "-0.42s", alpha: "0.60", tier: "is-soft" },
          { y: "23%", r: "84px", len: "54px", h: "1.3px", dur: "0.59s", delay: "-0.31s", alpha: "0.72", tier: "is-mid" },
          { y: "49%", r: "92px", len: "62px", h: "1.5px", dur: "0.51s", delay: "-0.67s", alpha: "0.82", tier: "is-mid" },
          { y: "70%", r: "78px", len: "44px", h: "1.2px", dur: "0.79s", delay: "-0.25s", alpha: "0.64", tier: "is-soft" }
        ];
        for (const sp of streakSpecs) {
          const streak = this.createPopElement(lanes, "span", `mais-warp-streak ${sp.tier}`);
          streak.style.setProperty("--w-y", sp.y);
          streak.style.setProperty("--w-r", sp.r);
          streak.style.setProperty("--w-len", sp.len);
          streak.style.setProperty("--w-h", sp.h);
          streak.style.setProperty("--w-dur", sp.dur);
          streak.style.setProperty("--w-delay", sp.delay);
          streak.style.setProperty("--w-alpha", sp.alpha);
        }

        const stopDots = levels.map((lvl, idx) => {
          const r = levels.length <= 1 ? 1 : idx / (levels.length - 1);
          const dot = this.createPopElement(track, "span", "mais-slider-stop");
          dot.style.left = `calc(14px + (100% - 28px) * ${r})`;
          return dot;
        });

        const thumb = this.createPopElement(track, "div", "mais-slider-thumb");

        const ticksRow = this.createPopElement(card, "div", "mais-slider-ticks");
        const tickBtns = levels.map((lvl, idx) => {
          const meta = EFFORT_META[lvl] || { shortTick: lvl };
          const tb = this.createPopElement(ticksRow, "button", "mais-slider-tick");
          tb.type = "button";
          tb.textContent = meta.shortTick || lvl;
          tb.addEventListener("click", async () => {
            await commitIdx(idx);
          });
          return tb;
        });

        const applyVisualIdx = (idx) => {
          const safeIdx = Math.max(0, Math.min(levels.length - 1, idx));
          const lvl = levels[safeIdx];
          const meta = EFFORT_META[lvl] || { label: lvl, tone: "medium" };
          const ratio = levels.length <= 1 ? 1 : safeIdx / (levels.length - 1);
          const isPeak = levels.length >= 2 && safeIdx === levels.length - 1;
          const warpLevel = isPeak ? "peak" : levels.length >= 4 && safeIdx === levels.length - 2 ? "warm" : "none";
          const gemCrimson = isGeminiCrimsonActive(vendorId, lvl);

          card.setAttribute("data-vendor", vendorId);
          card.setAttribute("data-warp", warpLevel);
          track.setAttribute("data-warp", warpLevel);
          fill.style.width = `calc(28px + (100% - 28px) * ${ratio})`;
          fill.setAttribute("data-tone", meta.tone);
          fill.setAttribute("data-warp", warpLevel);
          thumb.style.left = `calc(14px + (100% - 28px) * ${ratio})`;
          thumb.setAttribute("data-tone", meta.tone);
          thumb.setAttribute("data-warp", warpLevel);
          stopDots.forEach((d, i) => {
            d.classList.toggle("is-passed", i < safeIdx);
            d.classList.toggle("is-current", i === safeIdx);
          });
          effortTitle.textContent = meta.label;
          effortTitle.setAttribute("data-tone", meta.tone);
          effortTitle.setAttribute("data-warp", warpLevel);
          if (gemCrimson) {
            card.setAttribute("data-gemini-crimson", "true");
          } else {
            card.removeAttribute("data-gemini-crimson");
          }
          attachOrbitEdgeEffect(outerPop, isPeak ? "warp" : meta.tone, "card", {
            vendorId,
            speed: lvl,
            geminiCrimson: gemCrimson
          });
          track.setAttribute("aria-valuenow", String(safeIdx));
          track.setAttribute("aria-valuetext", meta.label);
          tickBtns.forEach((b, i) => b.classList.toggle("is-active", i === safeIdx));
          currentIdx = safeIdx;
        };

        const commitIdx = async (idx) => {
          applyVisualIdx(idx);
          cfg.reasoningEffort = levels[currentIdx];
          await this.plugin.saveSettings();
          this.updateControlsDisplay();
        };

        const idxFromPointer = (clientX) => {
          const rect = track.getBoundingClientRect();
          const usable = Math.max(1, rect.width - 28);
          const ratio = Math.max(0, Math.min(1, (clientX - rect.left - 14) / usable));
          return Math.round(ratio * Math.max(0, levels.length - 1));
        };

        let dragging = false;
        track.addEventListener("pointerdown", (ev) => {
          dragging = true;
          if (track.setPointerCapture) {
            try {
              track.setPointerCapture(ev.pointerId);
            } catch (_) { /* A released pointer cannot be captured. */ }
          }
          applyVisualIdx(idxFromPointer(ev.clientX));
        });
        track.addEventListener("pointermove", (ev) => {
          if (!dragging) return;
          applyVisualIdx(idxFromPointer(ev.clientX));
        });
        const endDrag = async (ev) => {
          if (!dragging) return;
          dragging = false;
          await commitIdx(idxFromPointer(ev.clientX));
        };
        track.addEventListener("pointerup", endDrag);
        track.addEventListener("pointercancel", () => {
          dragging = false;
        });
        track.addEventListener("keydown", async (ev) => {
          if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
            ev.preventDefault();
            await commitIdx(currentIdx + 1);
          } else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
            ev.preventDefault();
            await commitIdx(currentIdx - 1);
          }
        });

        applyVisualIdx(currentIdx);
      };

      const renderContent = () => {
        const curProfile = this.getActiveModelProfile(vendorId);
        const showingSlider = viewMode === "slider" && curProfile.reasoningMode === "slider" && curProfile.levels.length > 0;
        outerPop.classList.toggle("is-slider-popover", showingSlider);
        if (showingSlider) renderSliderCard();
        else renderModelList(initProfile.reasoningMode === "slider");
        prevViewMode = viewMode;
        if (typeof reposition === "function") {
          reposition();
          window.requestAnimationFrame(() => reposition());
        }
      };

      renderContent();
    });
  }

  openWorkspaceMenu(anchorEl) {
    const vaultPath = this.getVaultBasePath();
    const activeWs = this.getActiveWorkspacePath();
    const activeNorm = normalizePathForCompare(activeWs);
    const conv = this.getCurrentConversation();

    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "left",
        minWidth: 220,
        maxWidth: 292,
        maxHeight: 340,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      const seen = new Set();

      const addWsItem = (dirPath, title, badge) => {
        const norm = normalizePathForCompare(dirPath);
        if (!dirPath || seen.has(norm)) return;
        seen.add(norm);
        this.createPopItem(list, {
          title,
          sub: dirPath,
          icon: "folder",
          badge,
          active: norm === activeNorm,
          onClick: async () => {
            this.closePopover();
            this.plugin.settings.activeWorkspace = dirPath;
            await this.plugin.saveSettings();
            await this.refreshStateAndRender();
          }
        });
      };

      addWsItem(vaultPath, path.basename(vaultPath) || tr("Obsidian vault", "Obsidian 仓库"), tr("Vault", "仓库"));

      if (
        this.plugin.settings.activeVendor === "codex" &&
        conv &&
        conv.sourceCwd &&
        fs.existsSync(conv.sourceCwd) &&
        normalizePathForCompare(conv.sourceCwd) !== activeNorm
      ) {
        addWsItem(conv.sourceCwd, path.basename(conv.sourceCwd) || conv.sourceCwd, tr("Current chat", "当前会话"));
      }

      for (const p of this.plugin.settings.savedWorkspaces || []) {
        if (fs.existsSync(p)) {
          addWsItem(p, path.basename(p) || p, "");
        }
      }

      const discovered = [];
      for (const s of this.codexSessions) {
        if (s.cwd && fs.existsSync(s.cwd)) {
          const norm = normalizePathForCompare(s.cwd);
          if (!seen.has(norm)) discovered.push(s.cwd);
        }
      }
      if (discovered.length > 0) {
        this.createPopElement(list, "div", "mais-pop-group", tr("Recent Codex folders", "Codex 最近目录"));
        for (const d of discovered.slice(0, 8)) {
          addWsItem(d, path.basename(d) || d, "");
        }
      }

      this.createPopElement(pop, "div", "mais-pop-divider");
      this.createPopItem(pop, {
        title: tr("Choose another folder…", "选择其他本地目录…"),
        icon: "folder-open",
        onClick: () => {
          this.closePopover();
          this.openPickWorkspaceModal();
        }
      });
    });
  }

  openPermissionMenu(anchorEl) {
    const current = this.plugin.settings.permissionMode || "read-only";
    this.openPopover(
      anchorEl,
      {
        verticalAnchorEl: this.composerCardEl || anchorEl,
        placement: "top",
        align: "right",
        minWidth: 216,
        maxWidth: 272,
        maxHeight: 320,
        boundsEl: this.rootEl || this.contentEl
      },
      (pop) => {
      const list = this.createPopElement(pop, "div", "mais-pop-list");
      const vendor = this.plugin.settings.activeVendor;
      for (const mode of PERMISSION_MODES) {
        const pm = permissionForUi(mode, vendor, this.plugin.settings.vendors[vendor] || {});
        this.createPopItem(list, {
          title: pm.label,
          sub: pm.desc,
          icon: pm.icon,
          danger: pm.value === "full-access",
          active: current === pm.value,
          onClick: async () => {
            this.closePopover();
            this.plugin.settings.permissionMode = pm.value;
            await this.plugin.saveSettings();
            this.updateControlsDisplay();
          }
        });
      }
    });
  }

  async openPickWorkspaceModal() {
    const currentWs = this.getActiveWorkspacePath();
    const res = await pickFolderViaElectron(currentWs);
    if (res && res.supported) {
      if (res.path && fs.existsSync(res.path)) {
        await this.addAndActivateWorkspace(res.path);
      }
      return;
    }
    new WorkspacePickerModal(this.app, {
      defaultPath: currentWs,
      vaultPath: this.getVaultBasePath(),
      onSelect: async (dirPath) => {
        if (!dirPath) return;
        await this.addAndActivateWorkspace(dirPath);
      }
    }).open();
  }

  openCustomModelModal(vendorId) {
    const current = (this.plugin.settings.vendors[vendorId] && this.plugin.settings.vendors[vendorId].model) || "";
    new TextInputModal(this.app, {
      title: tr("Custom {0} model", "自定义 {0} 模型", getVendorMeta(vendorId).label),
      hint: tr("Enter a model ID to add it to this provider's list.", "输入模型 ID，保存后将加入当前厂家模型列表。"),
      placeholder: tr("e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7", "例如 gpt-6.2-astra / deepseek-reasoner / glm-4.7"),
      defaultValue: current,
      confirmText: tr("Use model", "使用此模型"),
      onSubmit: async (modelId) => {
        if (!modelId) {
          this.updateControlsDisplay();
          return;
        }
        const customList = this.plugin.settings.customModelsByVendor[vendorId] || [];
        if (!customList.includes(modelId)) {
          customList.push(modelId);
          this.plugin.settings.customModelsByVendor[vendorId] = customList;
        }
        this.plugin.settings.vendors[vendorId].model = modelId;
        await this.plugin.saveSettings();
        this.updateControlsDisplay();
      }
    }).open();
  }

  async addAndActivateWorkspace(dirPath) {
    const clean = path.resolve(dirPath);
    const norm = normalizePathForCompare(clean);
    const saved = this.plugin.settings.savedWorkspaces || [];
    if (
      norm !== normalizePathForCompare(this.getVaultBasePath()) &&
      !saved.some((p) => normalizePathForCompare(p) === norm)
    ) {
      saved.unshift(clean);
      this.plugin.settings.savedWorkspaces = saved.slice(0, 15);
    }
    this.plugin.settings.activeWorkspace = clean;
    await this.plugin.saveSettings();
    await this.refreshStateAndRender();
    new Notice(tr("Switched workspace to {0}", "已切换工作空间：{0}", clean));
  }

  updateControlsDisplay() {
    const vendorId = this.plugin.settings.activeVendor;
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    const conv = this.getCurrentConversation();

    const profile = this.getActiveModelProfile(vendorId);
    if (this.rootEl) {
      this.rootEl.setAttribute("data-vendor", vendorId);
    }

    if (this.vendorLogoEl) {
      while (this.vendorLogoEl.firstChild) this.vendorLogoEl.removeChild(this.vendorLogoEl.firstChild);
      this.vendorLogoEl.appendChild(createVendorLogoEl(vendorId, 15));
    }
    if (this.vendorTextEl) {
      this.vendorTextEl.setText(vendorMeta.shortLabel || vendorMeta.label);
      this.vendorBtnEl.title = tr("Switch provider", "切换 AI 厂商") + " · " + vendorMeta.label;
    }
    if (this.vendorDotEl) {
      const isCliMode = vendorMeta.modeType === "cli" || (vendorMeta.modeType === "hybrid" && cfg.mode === "cli");
      this.vendorDotEl.classList.toggle("is-api", !isCliMode);
      this.vendorDotEl.title = isCliMode ? tr("Local CLI", "本机 CLI 模式") : tr("Cloud API", "云端 API 模式");
    }

    if (this.threadTextEl) {
      this.threadTextEl.setText(conversationTitle(conv));
      this.threadBtnEl.title = conversationTitle(conv);
    }

    if (this.fastBoltEl) {
      this.fastBoltEl.style.display = profile.supportsFastMode && profile.fastMode ? "inline-flex" : "none";
    }
    if (this.modelNameEl) {
      this.modelNameEl.setText(profile.modelLabel || tr("Default model", "默认模型"));
    }
    const isPeakEffort =
      profile.reasoningMode === "slider" &&
      Array.isArray(profile.levels) &&
      profile.levels.length >= 2 &&
      profile.effectiveEffort === profile.levels[profile.levels.length - 1];

    const pillSpeed =
      profile.reasoningMode === "slider"
        ? profile.effectiveEffort
        : profile.reasoningMode === "toggle"
          ? profile.thinkingEnabled
            ? "high"
            : "muted"
          : profile.reasoningMode === "fixed-on"
            ? "high"
            : "medium";
    const gemCrimson = isGeminiCrimsonActive(vendorId, profile.effectiveEffort);

    if (this.modelStateEl) {
      this.modelStateEl.setAttribute("data-vendor", vendorId);
      if (gemCrimson) {
        this.modelStateEl.setAttribute("data-gemini-crimson", "true");
      } else {
        this.modelStateEl.removeAttribute("data-gemini-crimson");
      }
      if (profile.stateText) {
        this.modelStateEl.removeClass("is-hidden");
        this.modelStateEl.setText(profile.stateText);
        this.modelStateEl.setAttribute("data-tone", profile.stateTone || "medium");
        this.modelStateEl.setAttribute("data-warp", isPeakEffort ? "peak" : "none");
      } else {
        this.modelStateEl.addClass("is-hidden");
        this.modelStateEl.removeAttribute("data-warp");
      }
    }
    if (this.modelPillBtnEl) {
      attachOrbitEdgeEffect(this.modelPillBtnEl, isPeakEffort ? "warp" : profile.stateTone || "default", "pill", {
        vendorId,
        speed: pillSpeed,
        geminiCrimson: gemCrimson
      });
    }

    const activeWs = this.getActiveWorkspacePath();
    if (this.wsTextEl) {
      this.wsTextEl.setText(path.basename(activeWs) || activeWs);
    }
    if (this.wsBtnEl) {
      this.wsBtnEl.setAttr("title", tr("Workspace: {0}", "工作空间：{0}", activeWs));
    }
    if (this.wsDotEl) {
      this.wsDotEl.classList.toggle("is-external", !this.isUsingVaultWorkspace());
    }

    const permVal = this.plugin.settings.permissionMode || "read-only";
    const permMeta = permissionForUi(PERMISSION_MODES.find((p) => p.value === permVal) || PERMISSION_MODES[1],
      vendorId, this.plugin.settings.vendors[vendorId] || {});
    if (this.permIconEl) {
      this.permIconEl.empty();
      setIcon(this.permIconEl, permMeta.icon || "shield-check");
    }
    if (this.permTextEl) {
      this.permTextEl.setText(permMeta.shortLabel || permMeta.label);
    }
    if (this.permBtnEl) {
      this.permBtnEl.classList.toggle("is-danger", permMeta.value === "full-access");
    }

    this.syncBusyUiForCurrentConv();
    this.renderContextRow();
    this.renderQueueTray();
    this.autoResizeTextarea();
    this.updateTelemetryDisplay();
    this.syncHeaderSyncIndicators();
  }

  syncHeaderSyncIndicators() {
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const curBusy = conv ? this.isConvBusy(conv.id) : false;
    const totalRunning = this.getRunningConvCount();
    const diskTarget = this.resolveConversationDiskTarget(vendorId, conv);
    const hasSyncTarget = Boolean(diskTarget && conv && conv.sessionId);
    const isExtWriting = Boolean(this.externalLiveState && this.externalLiveState.active && !curBusy);
    const activeQueueCount = conv ? this.getQueueForConv(conv.id).length : 0;

    if (this.syncPillEl) {
      this.syncPillEl.classList.toggle("is-hidden", !hasSyncTarget);
      this.syncPillEl.classList.toggle("is-writing", isExtWriting);
      if (hasSyncTarget) {
        this.syncPillEl.setAttr(
          "title",
          isExtWriting
            ? tr("The agent is updating local session {0}. Click to refresh.", "Agent 正在本机写入会话 ({0})，点击立即刷新", conv.sessionId.slice(0, 8))
            : tr("Syncing local session {0}. Click to refresh.", "已关联本机会话 {0}，自动实时同步中（点击立即刷新）", conv.sessionId.slice(0, 8))
        );
      }
    }

    if (this.teleSyncChipEl) {
      this.teleSyncChipEl.classList.toggle("is-hidden", !hasSyncTarget && !curBusy && totalRunning === 0);
      this.teleSyncChipEl.classList.toggle("is-writing", curBusy || isExtWriting || totalRunning > 0);
      if (this.teleSyncTextEl) {
        if (curBusy) {
          this.teleSyncTextEl.setText(activeQueueCount > 0 ? tr("Generating · Queued: {0}", "生成中 · 队列 {0}", activeQueueCount) : tr("Generating", "生成中"));
        } else if (totalRunning > 0) {
          this.teleSyncTextEl.setText(tr("Background: {0}", "后台并行 {0}", totalRunning));
        } else if (isExtWriting) {
          this.teleSyncTextEl.setText(tr("Syncing", "实时同步中"));
        } else if (hasSyncTarget) {
          this.teleSyncTextEl.setText(tr("Synced", "已同步"));
        } else {
          this.teleSyncTextEl.setText(tr("Idle", "待命"));
        }
      }
    }
  }

  updateTelemetryDisplay(liveOverride = null) {
    if (!this.teleBarEl) return;
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const profile = this.getActiveModelProfile(vendorId);

    let tele = liveOverride || (conv && conv.telemetry) || null;
    if (!tele) {
      let msgEst = 0;
      for (const m of (conv && conv.messages) || []) {
        msgEst += estimateTokensFromText(m && m.content ? m.content : "");
      }
      const draftEst = estimateTokensFromText(this.inputEl ? this.inputEl.value : "");
      tele = buildTurnTelemetry({
        vendorId,
        modelId: profile.modelId,
        codexCatalog: this.codexModels,
        inputTokens: msgEst + draftEst,
        cacheReadTokens: 0,
        cacheIncludedInInput: false,
        outputTokens: 0,
        estimated: true
      });
    }

    const ctxUsed = Number(tele.ctxUsed || 0);
    const ctxMax = Number(tele.ctxMax || resolveModelContextWindow(vendorId, profile.modelId, this.codexModels, 0));
    const ctxPct = Number.isFinite(Number(tele.ctxPct))
      ? Number(tele.ctxPct)
      : ctxMax > 0
      ? Math.min(100, Math.max(0, (ctxUsed / ctxMax) * 100))
      : 0;
    const level = ctxPct >= 85 ? "hot" : ctxPct >= 60 ? "warn" : "ok";

    if (this.teleCtxGroupEl) {
      this.teleCtxGroupEl.setAttribute("data-level", level);
      const estMark = tele.estimated ? tr(" (estimated)", "（估算）") : "";
      const tipLines = [
        tr("Context{0}: {1} / {2} ({3}%)", "上下文占用{0}: {1} / {2} ({3}%)", estMark, ctxUsed.toLocaleString(), ctxMax.toLocaleString(), ctxPct.toFixed(1)),
        tele.cacheReadTokens > 0 ? tr("Cache hits: {0} tokens", "缓存命中: {0} tokens", tele.cacheReadTokens.toLocaleString()) : "",
        tr("Input: {0} · Output: {1}", "输入吞吐: {0} · 输出速度: {1}", formatTokenSpeed(tele.inTokPerSec), formatTokenSpeed(tele.outTokPerSec)),
        tele.durationSec > 0 ? tr("Last run: {0}s", "最近耗时: {0}s", Number(tele.durationSec).toFixed(1)) : ""
      ].filter(Boolean);
      this.teleCtxGroupEl.setAttr("title", tipLines.join("\n"));
    }

    if (this.teleRingArcEl) {
      const circumference = 36.442;
      const clamped = Math.max(0, Math.min(100, ctxPct));
      const visualPct = ctxUsed > 0 && clamped < 2 ? 2 : clamped;
      const offset = circumference * (1 - visualPct / 100);
      this.teleRingArcEl.setAttribute("stroke-dashoffset", offset.toFixed(2));
    }

    if (this.teleCtxPctEl) {
      const pctText = ctxPct >= 10 || ctxPct === 0 ? `${Math.round(ctxPct)}%` : `${ctxPct.toFixed(1)}%`;
      this.teleCtxPctEl.setText(pctText);
    }
    if (this.teleCtxDetailEl) {
      const prefix = tele.estimated && ctxUsed > 0 ? "~" : "";
      this.teleCtxDetailEl.setText(`${prefix}${formatCompactCount(ctxUsed)}/${formatCompactCount(ctxMax)}`);
    }
    if (this.teleInSpeedEl) {
      this.teleInSpeedEl.setText(formatTokenSpeed(tele.inTokPerSec));
    }
    if (this.teleOutSpeedEl) {
      this.teleOutSpeedEl.setText(formatTokenSpeed(tele.outTokPerSec));
    }
  }

  resolveConversationDiskTarget(vendorId, conv) {
    if (!conv || !conv.sessionId) return "";
    if (vendorId === "claude") {
      // Never replace older, plugin-only messages with a shorter native log.
      return isClaudeTranscript(conv.sourceFile, conv.sessionId) ? conv.sourceFile : "";
    }
    if (conv.sourceFile && fs.existsSync(conv.sourceFile)) {
      return conv.sourceFile;
    }
    if (vendorId === "antigravity") {
      const found = findAgyTranscriptPathBySessionId(conv.sessionId);
      if (found) conv.sourceFile = found;
      return found;
    }
    if (vendorId === "codex") {
      const found = findCodexRolloutPathBySessionId(conv.sessionId);
      if (found) conv.sourceFile = found;
      return found;
    }
    if (vendorId === "kimi") {
      const meta = (this.kimiSessions || []).find((s) => s.id === conv.sessionId);
      const found = meta && meta.filePath && fs.existsSync(meta.filePath) ? meta.filePath : "";
      if (found) conv.sourceFile = found;
      return found;
    }
    return "";
  }

  reconcileMessagesFromSnapshot(conv, snapshotMessages) {
    const prevMsgs = Array.isArray(conv.messages) ? conv.messages : [];
    const answeredByQuestion = new Map();
    // Preserve per-turn evidence across native history refreshes. When duplicates
    // cannot be aligned safely, leave them unmarked instead of citing another turn.
    const key = m => m?.role + "\n" + String(m?.content || "").trim();
    const appendOnly = prevMsgs.length <= snapshotMessages.length &&
      prevMsgs.every((msg, i) => key(msg) === key(snapshotMessages[i]));
    const byText = new Map(), counts = new Map(), consumed = new Map();
    for (const msg of snapshotMessages) counts.set(key(msg), (counts.get(key(msg)) || 0) + 1);

    for (const pm of prevMsgs) {
      if (!pm) continue;
      if (pm.questionSpec && pm.questionAnswered) {
        answeredByQuestion.set(pm.questionSpec.question, {
          questionAnswered: true,
          questionAnswerSummary: pm.questionAnswerSummary || ""
        });
      }
      const k = key(pm);
      if (!byText.has(k)) byText.set(k, []);
      byText.get(k).push(pm);
    }

    conv.messages = snapshotMessages.map((sm, i) => {
      const copy = { ...sm };
      const k = key(sm), matches = byText.get(k);
      const index = consumed.get(k) || 0;
      const previous = appendOnly ? prevMsgs[i] : matches?.length === counts.get(k) ? matches[index] : null;
      consumed.set(k, index + 1);
      if (copy.role === "assistant" && previous?.sources?.length && !copy.sources) copy.sources = previous.sources;
      if (copy.role === "user" && previous?.attachments?.length && !copy.attachments) copy.attachments = previous.attachments;
      if (copy.questionSpec && answeredByQuestion.has(copy.questionSpec.question)) {
        const savedAns = answeredByQuestion.get(copy.questionSpec.question);
        copy.questionAnswered = savedAns.questionAnswered;
        copy.questionAnswerSummary = savedAns.questionAnswerSummary;
      }
      return copy;
    });
  }

  renderExternalLiveRow() {
    if (!this.messagesEl) return;
    if (this._externalLiveRowEl && !this._externalLiveRowEl.isConnected) {
      this._externalLiveRowEl = null;
    }

    const curConv = this.getCurrentConversation();
    const curBusy = curConv ? this.isConvBusy(curConv.id) : false;
    const active = Boolean(this.externalLiveState && this.externalLiveState.active && !curBusy);
    if (!active) {
      if (this._externalLiveRowEl) {
        this._externalLiveRowEl.remove();
        this._externalLiveRowEl = null;
      }
      return;
    }

    const wasNearBottom =
      this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 90;

    if (!this._externalLiveRowEl) {
      const wrap = this.messagesEl.createDiv({ cls: "mais-live-row is-external-live" });
      const head = wrap.createDiv({ cls: "mais-ext-live-head" });
      head.createSpan({ cls: "mais-live-dot is-emerald" });
      head.createSpan({ cls: "mais-live-text" });
      head.createSpan({ cls: "mais-ext-live-pill", text: tr("Desktop sync", "桌面端实时同步") });
      wrap.createDiv({ cls: "mais-ext-live-think" });
      wrap.createDiv({ cls: "mais-ext-live-tools" });
      this._externalLiveRowEl = wrap;
    }

    const statusEl = this._externalLiveRowEl.querySelector(".mais-live-text");
    if (statusEl) {
      statusEl.textContent = this.externalLiveState.statusText || tr("Agent is writing…", "Agent 正在实时写入…");
    }
    const thinkEl = this._externalLiveRowEl.querySelector(".mais-ext-live-think");
    if (thinkEl) {
      const th = (this.externalLiveState.thinking || "").trim();
      thinkEl.style.display = th ? "block" : "none";
      thinkEl.textContent = th ? tr("Thinking: {0}", "思考中：{0}", th) : "";
    }
    const toolsEl = this._externalLiveRowEl.querySelector(".mais-ext-live-tools");
    if (toolsEl) {
      while (toolsEl.firstChild) toolsEl.removeChild(toolsEl.firstChild);
      const tList = Array.isArray(this.externalLiveState.tools) ? this.externalLiveState.tools : [];
      toolsEl.style.display = tList.length > 0 ? "flex" : "none";
      for (const toolName of tList) {
        const chip = activeDocument.createElement("span");
        chip.className = "mais-ext-tool-chip";
        chip.textContent = formatAgyToolLabel(toolName);
        toolsEl.appendChild(chip);
      }
    }

    if (wasNearBottom) {
      this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    }
  }

  async syncActiveConversationFromDisk({ force = false, notify = false, animateNew = !force } = {}) {
    const curConv = this.getCurrentConversation();
    if ((curConv && this.isConvBusy(curConv.id)) || this._liveSyncInFlight) return false;
    const vendorId = this.plugin.settings.activeVendor;
    if (!NATIVE_HISTORY[vendorId]) {
      this.externalLiveState = null;
      this.renderExternalLiveRow();
      this.syncHeaderSyncIndicators();
      return false;
    }

    const conv = this.getCurrentConversation();
    const targetPath = this.resolveConversationDiskTarget(vendorId, conv);
    if (!targetPath || !fs.existsSync(targetPath)) {
      this.externalLiveState = null;
      this.renderExternalLiveRow();
      this.syncHeaderSyncIndicators();
      return false;
    }

    let st = null;
    try {
      st = fs.statSync(targetPath);
    } catch (_) {
      return false;
    }

    const sameConv = this._lastWatchedConvId === conv.id && this._lastWatchedPath === targetPath;
    if (
      !force &&
      sameConv &&
      st.mtimeMs === this._lastDiskMtimeMs &&
      st.size === this._lastDiskSize &&
      !(this.externalLiveState && this.externalLiveState.active)
    ) {
      return false;
    }

    this._liveSyncInFlight = true;
    try {
      const snapshot = nativeSnapshot(this, vendorId, targetPath, conv.sessionId);

      this._lastDiskMtimeMs = snapshot.mtimeMs || st.mtimeMs;
      this._lastDiskSize = snapshot.size || st.size;
      this._lastWatchedPath = targetPath;
      this._lastWatchedConvId = conv.id;

      let didChangeMessages = false;
      let shouldAnimateAssistant = false;
      if (Array.isArray(snapshot.messages) && snapshot.messages.length > 0) {
        const curMsgs = Array.isArray(conv.messages) ? conv.messages : [];
        const tailMsg = curMsgs.length > 0 ? curMsgs[curMsgs.length - 1] : null;
        const prevTailKey = tailMsg ? `${tailMsg.role}:${String(tailMsg.content || "")}` : "";
        const hasFreshLocalErr =
          tailMsg &&
          typeof tailMsg.content === "string" &&
          (AGY_ERROR.test(tailMsg.content) || RUN_FAILED.test(tailMsg.content)) &&
          !force &&
          Number(conv._lastLocalErrorAt || 0) > 0 &&
          snapshot.mtimeMs <= Number(conv._lastLocalErrorAt) + 1500;

        const hasPendingLocalQuestion = Boolean(
          tailMsg &&
            tailMsg.role === "assistant" &&
            tailMsg.questionSpec &&
            !tailMsg.questionAnswered
        );
        const snapUserCount = snapshot.messages.filter((m) => m && m.role === "user").length;
        const localUserCount = curMsgs.filter((m) => m && m.role === "user").length;
        const protectPendingQuestion = Boolean(
          hasPendingLocalQuestion && !force && snapUserCount <= localUserCount
        );

        if (!hasFreshLocalErr && !protectPendingQuestion) {
          const prevFp = computeConversationFingerprint(curMsgs);
          this.reconcileMessagesFromSnapshot(conv, snapshot.messages);
          const nextFp = computeConversationFingerprint(conv.messages);
          if (prevFp !== nextFp) {
            didChangeMessages = true;
            const nextTail = conv.messages.length > 0 ? conv.messages[conv.messages.length - 1] : null;
            const nextTailKey = nextTail ? `${nextTail.role}:${String(nextTail.content || "")}` : "";
            shouldAnimateAssistant = Boolean(
              animateNew &&
                nextTail &&
                nextTail.role === "assistant" &&
                nextTailKey !== prevTailKey
            );
            conv._lastLocalErrorAt = 0;
            conv.updatedAt = snapshot.mtimeMs || Date.now();
            if (!conv.title || NEW_CHAT.test(conv.title)) {
              const firstUser = conv.messages.find((m) => m.role === "user" && m.content);
              if (firstUser) {
                conv.title = cleanSessionTitle(firstUser.content) || conv.title;
                if (this.threadTextEl) this.threadTextEl.setText(conv.title);
              }
            }
          }
        }
      }

      if (snapshot.telemetry) {
        conv.telemetry = snapshot.telemetry;
      }
      this.externalLiveState = snapshot.liveActivity || null;

      if (didChangeMessages) {
        await this.renderMessages({
          preserveScroll: true,
          animateLastAssistant: shouldAnimateAssistant
        });
        const now = Date.now();
        if (force || !this.externalLiveState || now - this._lastSyncSaveAt > 3000) {
          this._lastSyncSaveAt = now;
          await this.plugin.saveSettings();
        }
      } else {
        this.renderExternalLiveRow();
      }

      this.updateTelemetryDisplay();
      this.syncHeaderSyncIndicators();

      if (notify) {
        new Notice(
          didChangeMessages
            ? tr("Synced the latest conversation ({0} messages)", "已同步最新对话 ({0} 条)", conv.messages.length)
            : this.externalLiveState && this.externalLiveState.active
            ? tr("The agent is running locally. Live sync is on.", "Agent 正在本机执行，已开启实时同步")
            : tr("Already up to date", "当前已是最新记录")
        );
      }
      return didChangeMessages;
    } finally {
      this._liveSyncInFlight = false;
    }
  }

  stopLiveSessionSync() {
    this.cancelProgressiveReveal();
    if (this._liveSyncTimer) {
      window.clearInterval(this._liveSyncTimer);
      this._liveSyncTimer = null;
    }
    if (this._liveWatchDebounce) {
      window.clearTimeout(this._liveWatchDebounce);
      this._liveWatchDebounce = null;
    }
    if (this._liveWatcher) {
      try {
        this._liveWatcher.close();
      } catch (_) { /* The file watcher may already be closed. */ }
      this._liveWatcher = null;
    }
    this._lastWatchedPath = "";
    this._lastWatchedConvId = "";
  }

  startLiveSessionSync() {
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const targetPath = this.resolveConversationDiskTarget(vendorId, conv);

    if (!targetPath) {
      this.stopLiveSessionSync();
      this.syncHeaderSyncIndicators();
      return;
    }

    if (this._liveWatcher && this._lastWatchedPath === targetPath && this._lastWatchedConvId === conv.id) {
      return;
    }

    this.stopLiveSessionSync();
    this._lastWatchedPath = targetPath;
    this._lastWatchedConvId = conv.id;

    const triggerDebounced = () => {
      if (this.isConvBusy(conv.id) || (typeof activeDocument !== "undefined" && activeDocument.hidden)) return;
      if (this._liveWatchDebounce) window.clearTimeout(this._liveWatchDebounce);
      this._liveWatchDebounce = window.setTimeout(() => {
        this._liveWatchDebounce = null;
        this.syncActiveConversationFromDisk({ force: false });
      }, 220);
    };

    try {
      const watchDir = path.dirname(targetPath);
      const targetName = path.basename(targetPath).toLowerCase();
      if (fs.existsSync(watchDir)) {
        this._liveWatcher = fs.watch(watchDir, { persistent: false }, (_eventType, filename) => {
          if (!filename || String(filename).toLowerCase() === targetName) {
            triggerDebounced();
          }
        });
      }
    } catch (_) {
      this._liveWatcher = null;
    }

    this._liveSyncTimer = window.setInterval(() => {
      if (this.isConvBusy(conv.id)) return;
      if (typeof activeDocument !== "undefined" && activeDocument.hidden) return;
      if (!this._isViewVisible) return;
      this.syncActiveConversationFromDisk({ force: false });
    }, 1200);

    this.syncHeaderSyncIndicators();
  }

  upgradeCachedCodexTitles() {
    const list = this.plugin.settings.conversationsByVendor.codex || [];
    let changed = false;
    for (const c of list) {
      if (!c || !c.sessionId) continue;
      if (!/^(?:Codex 会话|Codex)\s*\(/i.test(c.title || "") && !UNTITLED_SESSION.test(c.title || "")) continue;
      const meta = this.codexSessions.find((s) => s.id === c.sessionId);
      if (meta && meta.title && !UNTITLED_SESSION.test(meta.title)) {
        c.title = meta.title;
        changed = true;
      }
    }
    return changed;
  }

  reloadCodexProfile() {
    this.codexDefaults = readCodexConfigDefaults();
    this.codexModels = readCodexModelsCatalog();
    this._codexProfileAt = Date.now();
  }

  async loadSessionList(vendorId, force = false) {
    const source = {
      codex: ["codexSessions", scanCodexSessions],
      antigravity: ["agySessions", scanAgySessions],
      kimi: ["kimiSessions", scanKimiSessions],
      claude: ["claudeSessions", scanClaudeSessions]
    }[vendorId];
    if (!Array.isArray(source)) return;
    if (this._sessionLoads.has(vendorId)) return this._sessionLoads.get(vendorId);
    if (!force && Date.now() - (this._sessionCache.get(vendorId) || 0) < 30000) return;
    const [field, scan] = source;
    const load = scan(MAX_CODEX_SESSIONS).then(async (items) => {
      if (this._closed) return;
      this[field] = items;
      this._sessionCache.set(vendorId, Date.now());
      if (vendorId === "codex" && this.upgradeCachedCodexTitles()) await this.plugin.saveSettings();
    }).finally(() => this._sessionLoads.delete(vendorId));
    this._sessionLoads.set(vendorId, load);
    return load;
  }

  async refreshStateAndRender() {
    const vendorId = this.plugin.settings.activeVendor;
    const seq = this._refreshSeq = (this._refreshSeq || 0) + 1;
    if (vendorId === "codex" && (!this._codexProfileAt || Date.now() - this._codexProfileAt >= 30000)) {
      this.reloadCodexProfile();
    }
    this.ensureDefaultConversation(vendorId);
    this._lastDiskMtimeMs = 0;
    this._lastDiskSize = 0;
    this.externalLiveState = null;
    this.updateControlsDisplay();
    await this.renderMessages();
    if (this._closed || seq !== this._refreshSeq) return;
    const current = this.getCurrentConversation();
    if (vendorId === "codex" || (vendorId === "kimi" && current.sessionId && !current.sourceFile)) {
      const loading = this.loadSessionList(vendorId).catch(() => {});
      if (vendorId === "kimi") await loading;
      else void loading;
    }
    if (this._closed || seq !== this._refreshSeq) return;
    await this.syncActiveConversationFromDisk({ force: true, animateNew: false });
    if (!this._closed && seq === this._refreshSeq) this.startLiveSessionSync();
  }

  ensureDefaultConversation(vendorId) {
    const list = this.plugin.settings.conversationsByVendor[vendorId] || [];
    const activeId = this.plugin.settings.activeConversationByVendor[vendorId];
    if (list.length === 0) {
      const conv = {
        id: `${vendorId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        title: tr("New chat", "新对话"),
        sessionId: "",
        sourceFile: "",
        sourceCwd: "",
        messages: []
      };
      this.plugin.settings.conversationsByVendor[vendorId] = [conv];
      this.plugin.settings.activeConversationByVendor[vendorId] = conv.id;
    } else if (!activeId || !list.some((c) => c.id === activeId)) {
      this.plugin.settings.activeConversationByVendor[vendorId] = list[0].id;
    }
  }

  getCurrentConversation() {
    const vendorId = this.plugin.settings.activeVendor;
    this.ensureDefaultConversation(vendorId);
    const list = this.plugin.settings.conversationsByVendor[vendorId];
    const activeId = this.plugin.settings.activeConversationByVendor[vendorId];
    return list.find((c) => c.id === activeId) || list[0];
  }

  async openThread(rawVal) {
    // The provider menu and the library must prompt for the same Claude Code context switch.
    if (this.plugin.settings.activeVendor === "claude") {
      const item = sessionLibrary(this).find(row => row.vendor === "claude" &&
        (row.local ? "local:" + row.local.id : historyPrefix("claude") + row.sid) === rawVal);
      if (item?.sid) {
        try { await SessionLibraryModal.resumeSession(this, item); }
        catch (err) { new Notice(err.message); }
        return;
      }
    }
    return this.selectConversation(rawVal);
  }

  async selectConversation(rawVal, snapshot = null) {
    const vendorId = this.plugin.settings.activeVendor;
    this.stopLiveSessionSync();
    this.externalLiveState = null;
    this._lastDiskMtimeMs = 0;
    this._lastDiskSize = 0;
    if (rawVal.startsWith("local:")) {
      const id = rawVal.slice("local:".length);
      this.plugin.settings.activeConversationByVendor[vendorId] = id;
      await this.plugin.saveSettings();
      this.updateControlsDisplay();
      await this.renderMessages();
      await this.syncActiveConversationFromDisk({ force: true, animateNew: false });
      this.startLiveSessionSync();
      return;
    }

    const prefix = historyPrefix(vendorId);
    if (NATIVE_HISTORY[vendorId] && rawVal.startsWith(prefix)) {
      const sid = rawVal.slice(prefix.length);
      const list = this.plugin.settings.conversationsByVendor[vendorId];
      let existing = list.find((c) => c.sessionId === sid);
      if (!existing) {
        const meta = this[NATIVE_HISTORY[vendorId]].find(s => s.id === sid);
        if (!meta) throw new Error(tr("Source unavailable", "来源不可用"));
        const snap = snapshot || nativeSnapshot(this, vendorId, meta.filePath, sid);
        if (vendorId === "claude" && !snap.messages.length) throw new Error(tr("Source unavailable", "来源不可用"));
        existing = {
          id: (vendorId === "antigravity" ? "agy" : vendorId) + "-hist-" + sid,
          title: meta.title,
          sessionId: sid,
          sourceFile: meta.filePath,
          sourceCwd: meta.cwd,
          telemetry: snap.telemetry || null,
          messages: snap.messages || []
        };
        list.unshift(existing);
      }
      this.plugin.settings.activeConversationByVendor[vendorId] = existing.id;
      await this.plugin.saveSettings();
      this.updateControlsDisplay();
      await this.renderMessages();
      await this.syncActiveConversationFromDisk({ force: true, animateNew: false });
      this.startLiveSessionSync();
    }
  }

  async createNewConversation() {
    this.stopLiveSessionSync();
    this.externalLiveState = null;
    this._lastDiskMtimeMs = 0;
    this._lastDiskSize = 0;
    const vendorId = this.plugin.settings.activeVendor;
    const list = this.plugin.settings.conversationsByVendor[vendorId];
    const conv = {
      id: `${vendorId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      title: tr("New chat {0}", "新对话 {0}", list.length + 1),
      sessionId: "",
      sourceFile: "",
      sourceCwd: "",
      messages: []
    };
    list.unshift(conv);
    this.plugin.settings.activeConversationByVendor[vendorId] = conv.id;
    await this.plugin.saveSettings();
    this.updateControlsDisplay();
    await this.renderMessages();
    this.startLiveSessionSync();
  }

  async deleteConversationById(targetId) {
    if (targetId && this.isConvBusy(targetId)) {
      await this.abortConvRun(targetId, { fromClose: true, pauseQueue: false });
    }
    this.clearQueueDrainTimer(targetId);
    const vendorId = this.plugin.settings.activeVendor;
    const list = this.plugin.settings.conversationsByVendor[vendorId];
    const idx = list.findIndex((c) => c.id === targetId);
    if (idx >= 0) {
      const removed = list.splice(idx, 1)[0];
      this.plugin.settings.favoriteSessions = this.plugin.settings.favoriteSessions.filter(f =>
        f.vendor !== vendorId || (f.localId !== targetId && (!removed.sessionId || f.sid !== removed.sessionId)));
    }
    if (targetId && this.messageQueuesByConv) this.messageQueuesByConv.delete(targetId);
    if (targetId && this.queuePausedByConv) this.queuePausedByConv.delete(targetId);
    this.ensureDefaultConversation(vendorId);
    await this.plugin.saveSettings();
    this.updateControlsDisplay();
    await this.renderMessages();
  }

  async deleteCurrentConversation() {
    const activeId = this.plugin.settings.activeConversationByVendor[this.plugin.settings.activeVendor];
    await this.deleteConversationById(activeId);
  }

  createTraceBlock(container, iconName, summaryText, renderBodyFn) {
    const details = container.createEl("details", { cls: "mais-trace" });
    const summary = details.createEl("summary", { cls: "mais-trace-summary" });
    const caret = summary.createSpan({ cls: "mais-trace-caret" });
    setIcon(caret, "chevron-right");
    const icon = summary.createSpan({ cls: "mais-trace-icon" });
    setIcon(icon, iconName);
    summary.createSpan({ text: summaryText });
    const body = details.createDiv({ cls: "mais-trace-content" });
    renderBodyFn(body);
  }

  renderQuestionCardElement(parentEl, spec, onSubmit) {
    const rawList = Array.isArray(spec && spec.questions) && spec.questions.length > 0 ? spec.questions : [spec];
    const questionList = rawList.filter((q) => q && Array.isArray(q.options) && q.options.length > 0);
    const isMultiGroup = questionList.length > 1;
    const singleMulti = Boolean(!isMultiGroup && spec && spec.multi_select);
    const card = parentEl.createDiv({ cls: isMultiGroup ? "mais-question-card is-multi-group" : "mais-question-card" });

    const head = card.createDiv({ cls: "mais-q-head" });
    const headLeft = head.createDiv({ cls: "mais-q-head-left" });
    const qIconPill = headLeft.createSpan({ cls: "mais-q-icon-pill" });
    setIcon(qIconPill, isMultiGroup || singleMulti ? "list-checks" : "sparkles");
    headLeft.createSpan({
      cls: "mais-q-badge",
      text: isMultiGroup ? tr("Questions: {0}", "方案决策 · {0} 题", questionList.length) : singleMulti ? tr("Select multiple", "多选确认") : tr("Choose an option", "方案决策")
    });

    const hintPill = head.createSpan({
      cls: "mais-q-hint-pill",
      text: isMultiGroup ? tr("Answer each question, then confirm", "逐题选择 · 点确认提交") : singleMulti ? tr("Select one or more, then confirm", "可多选 · 点确认提交") : tr("Click to submit", "点选即可提交")
    });

    const selectionsByGroup = questionList.map(() => new Set());
    const finishCard = (summaryText, payload) => {
      card.empty();
      card.addClass("is-answered");
      const doneRow = card.createDiv({ cls: "mais-q-done" });
      const dIcon = doneRow.createSpan({ cls: "mais-q-done-icon" });
      setIcon(dIcon, payload && payload.skipped ? "skip-forward" : "check-circle-2");
      const doneBody = doneRow.createDiv({ cls: "mais-q-done-body" });
      doneBody.createSpan({
        cls: "mais-q-done-q",
        text: isMultiGroup
          ? tr("Confirmed: {0}", "已完成 {0} 项确认", questionList.length)
          : (spec && spec.question) || tr("Confirm choices", "交互确认")
      });
      doneBody.createSpan({ cls: "mais-q-done-pill", text: summaryText });
      if (onSubmit) onSubmit(payload);
    };

    let customInput = null;
    let submitBtn = null;
    const syncSubmitState = () => {
      const note = customInput ? (customInput.value || "").trim() : "";
      if (isMultiGroup) {
        const answeredCount = selectionsByGroup.filter((s) => s.size > 0).length;
        const ready = answeredCount > 0 || Boolean(note);
        if (submitBtn) {
          submitBtn.disabled = !ready;
          submitBtn.classList.toggle("is-ready", ready);
        }
        if (hintPill && hintPill.isConnected) {
          hintPill.setText(answeredCount > 0 ? tr("Answered {0} / {1}", "已答 {0} / {1} 题", answeredCount, questionList.length) : tr("Answer each question, then confirm", "逐题选择 · 点确认提交"));
          hintPill.classList.toggle("is-active", answeredCount > 0);
        }
      } else {
        const count = selectionsByGroup[0] ? selectionsByGroup[0].size : 0;
        const ready = count > 0 || Boolean(note);
        if (submitBtn) {
          submitBtn.disabled = !ready;
          submitBtn.classList.toggle("is-ready", ready);
        }
        if (singleMulti && hintPill && hintPill.isConnected) {
          hintPill.setText(count > 0 ? tr("Selected: {0}", "已选 {0} 项", count) : tr("Select one or more, then confirm", "可多选 · 点确认提交"));
          hintPill.classList.toggle("is-active", count > 0);
        }
      }
    };

    questionList.forEach((qItem, qIdx) => {
      const options = Array.isArray(qItem && qItem.options) ? qItem.options : [];
      const multi = Boolean(qItem && qItem.multi_select);
      const selectedSet = selectionsByGroup[qIdx];
      let hostWrap = card;

      if (isMultiGroup) {
        const groupEl = card.createDiv({ cls: "mais-q-group" });
        const gHead = groupEl.createDiv({ cls: "mais-q-group-head" });
        gHead.createSpan({ cls: "mais-q-group-idx", text: `Q${qIdx + 1}` });
        gHead.createDiv({ cls: "mais-q-group-title", text: qItem.question || tr("Question {0}", "问题 {0}", qIdx + 1) });
        if (multi) {
          gHead.createSpan({ cls: "mais-q-group-tag", text: tr("Multiple choices", "多选") });
        }
        hostWrap = groupEl;
      } else {
        card.createDiv({ cls: "mais-q-title", text: (qItem && qItem.question) || tr("Choose one to continue", "请选择一项以继续：") });
      }

      const optsWrap = hostWrap.createDiv({ cls: "mais-q-opts" });
      const groupButtons = [];

      options.forEach((opt, idx) => {
        const label = typeof opt === "string" ? opt : opt && opt.label ? String(opt.label) : tr("Option {0}", "选项 {0}", idx + 1);
        const desc = typeof opt === "object" && opt && opt.description ? String(opt.description) : "";
        const recommended = typeof opt === "object" && opt && Boolean(opt.recommended);

        const btn = optsWrap.createEl("button", {
          cls: `mais-q-opt${recommended ? " is-recommended" : ""}`,
          attr: { type: "button" }
        });
        btn.createSpan({ cls: "mais-q-num", text: String(idx + 1) });
        const textCol = btn.createDiv({ cls: "mais-q-opt-main" });
        const labelRow = textCol.createDiv({ cls: "mais-q-opt-label-row" });
        labelRow.createSpan({ cls: "mais-q-opt-label", text: label });
        if (recommended) {
          labelRow.createSpan({ cls: "mais-q-rec-badge", text: tr("Recommended", "推荐") });
        }
        if (desc) {
          textCol.createDiv({ cls: "mais-q-opt-desc", text: desc });
        }

        const trail = btn.createSpan({ cls: "mais-q-trail" });
        setIcon(trail, multi || isMultiGroup ? "check" : "chevron-right");
        groupButtons.push(btn);

        btn.addEventListener("click", () => {
          if (!isMultiGroup && !multi) {
            finishCard(label, { skipped: false, selected: [label], note: "" });
            return;
          }
          if (!multi) {
            selectedSet.clear();
            for (const sibling of groupButtons) sibling.removeClass("is-selected");
            selectedSet.add(label);
            btn.addClass("is-selected");
          } else if (selectedSet.has(label)) {
            selectedSet.delete(label);
            btn.removeClass("is-selected");
          } else {
            selectedSet.add(label);
            btn.addClass("is-selected");
          }
          syncSubmitState();
        });
      });
    });

    const footer = card.createDiv({ cls: "mais-q-footer" });
    const inputWrap = footer.createDiv({ cls: "mais-q-input-wrap" });
    const editIcon = inputWrap.createSpan({ cls: "mais-q-input-icon" });
    setIcon(editIcon, "edit-3");
    customInput = inputWrap.createEl("input", {
      cls: "mais-q-input",
      attr: { type: "text", placeholder: tr("Add your own answer (Enter to submit)…", "输入自定义补充或其它想法（Enter 提交）…") }
    });

    const actions = footer.createDiv({ cls: "mais-q-actions" });
    const skipBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-ghost",
      attr: { type: "button" },
      text: tr("Skip", "跳过")
    });
    skipBtn.addEventListener("click", () => {
      finishCard(tr("Skipped", "已跳过"), { skipped: true, selected: [], note: "" });
    });

    submitBtn = actions.createEl("button", {
      cls: "mais-q-btn mais-q-btn-primary",
      attr: { type: "button", disabled: "disabled" },
      text: tr("Confirm", "确认提交")
    });
    const doSubmit = () => {
      const note = (customInput.value || "").trim();
      let chosen = [];
      let summary = "";
      if (isMultiGroup) {
        chosen = questionList
          .map((_qItem, qIdx) => {
            const arr = Array.from(selectionsByGroup[qIdx]);
            return arr.length > 0 ? `Q${qIdx + 1}：${arr.join("、")}` : "";
          })
          .filter(Boolean);
        if (chosen.length === 0 && !note) return;
        summary = [...chosen, note].filter(Boolean).join("；");
      } else {
        chosen = Array.from(selectionsByGroup[0] || []);
        if (chosen.length === 0 && !note) return;
        summary = [chosen.length > 0 ? chosen.join("、") : "", note].filter(Boolean).join(" · ");
      }
      finishCard(summary, { skipped: false, selected: chosen, note });
    };
    submitBtn.addEventListener("click", doSubmit);
    customInput.addEventListener("input", syncSubmitState);
    customInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        doSubmit();
      }
    });

    syncSubmitState();
    return card;
  }

  promptUserQuestionCard(spec, setLiveStatus, runCtx = null) {
    return new Promise((resolve, reject) => {
      if (setLiveStatus) setLiveStatus(tr("Waiting for your choice above…", "等待你在上方选项卡片中确认…"));
      let settled = false;
      let cardEl = null;

      const rejectHandler = () => {
        if (settled) return;
        settled = true;
        if (runCtx) {
          if (runCtx.pendingQuestionReject === rejectHandler) runCtx.pendingQuestionReject = null;
          if (runCtx.questionCardEl === cardEl) runCtx.questionCardEl = null;
        } else {
          if (this.pendingQuestionReject === rejectHandler) this.pendingQuestionReject = null;
          if (this._activeQuestionCardEl === cardEl) this._activeQuestionCardEl = null;
        }
        if (cardEl && cardEl.isConnected) cardEl.remove();
        reject(new Error(tr("Run canceled", "已中止运行")));
      };

      if (runCtx) {
        runCtx.pendingQuestionReject = rejectHandler;
      } else {
        this.pendingQuestionReject = rejectHandler;
      }

      const viewing = runCtx
        ? this.isViewingConv(runCtx.convId, runCtx.vendorId)
        : true;
      const mountHost = viewing && this.messagesEl ? this.messagesEl : activeDocument.createElement("div");

      cardEl = this.renderQuestionCardElement(mountHost, spec, (result) => {
        if (settled) return;
        settled = true;
        if (runCtx) {
          if (runCtx.pendingQuestionReject === rejectHandler) runCtx.pendingQuestionReject = null;
          if (runCtx.questionCardEl === cardEl) runCtx.questionCardEl = null;
        } else {
          if (this.pendingQuestionReject === rejectHandler) this.pendingQuestionReject = null;
          if (this._activeQuestionCardEl === cardEl) this._activeQuestionCardEl = null;
        }
        if (setLiveStatus) setLiveStatus(tr("Continuing with your selection…", "正在根据你的选择继续处理…"));
        resolve(result);
      });
      cardEl.classList.add("is-live-question");
      if (runCtx) {
        runCtx.questionCardEl = cardEl;
      } else {
        this._activeQuestionCardEl = cardEl;
      }
      if (viewing && this.messagesEl && this.messagesEl.isConnected) {
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      }
    });
  }

  renderUserAttachments(parentEl, attachments) {
    if (!Array.isArray(attachments) || attachments.length === 0) return;
    const row = parentEl.createDiv({ cls: "mais-msg-atts" });
    for (const att of attachments) {
      if (att.kind === "image" && att.dataUrl) {
        const imgBox = row.createDiv({ cls: "mais-msg-thumb", attr: { title: att.name || tr("Image", "图片") } });
        renderAttachmentImage(this.app, imgBox, att);
      } else {
        const chip = row.createDiv({ cls: "mais-msg-att-pill" });
        const icon = chip.createSpan({ cls: "mais-note-chip-icon" });
        setIcon(icon, att.kind === "quote" ? "quote" : att.kind === "image" ? "image" : "file-code");
        const label =
          att.kind === "quote"
            ? tr("Quote: {0}", "引用：{0}", (att.text || "").replace(/\s+/g, " ").slice(0, 32))
            : att.name || tr("Attachment", "附件");
        chip.createSpan({ text: label });
      }
    }
  }

  async renderMessages(opts = {}) {
    const container = this.messagesEl;
    if (!container) return;
    const page = opts.earlier ? container.ownerDocument.createElement("div") : container;
    this.cancelProgressiveReveal();
    const preserveScroll = Boolean(opts && opts.preserveScroll);
    const animateLastAssistant = Boolean(opts && opts.animateLastAssistant);
    const prevScrollTop = container.scrollTop;
    const prevScrollHeight = container.scrollHeight;
    const wasNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 90;

    const renderSeq = (this._renderSeq = (this._renderSeq || 0) + 1);
    if (!opts.earlier) {
      this._externalLiveRowEl = null;
      container.empty();
    }

    const vendorId = this.plugin.settings.activeVendor;
    const vendorMeta = getVendorMeta(vendorId);
    const cfg = this.plugin.settings.vendors[vendorId] || {};
    const conv = this.getCurrentConversation();
    const runCtx = conv ? this.getRunForConv(conv.id) : null;
    const convBusy = Boolean(runCtx || (this.isBusy && conv && this._activeRunConvId === conv.id));
    const activeFile = this.app.workspace.getActiveFile();
    const sourcePath = activeFile ? activeFile.path : tr("Home.md", "主页.md");

    if ((!conv.messages || conv.messages.length === 0) && !convBusy) {
      const empty = container.createDiv({ cls: "mais-empty" });
      const mark = empty.createDiv({ cls: "mais-empty-mark" });
      setIcon(mark, vendorId === "codex" ? "terminal" : "sparkles");

      empty.createDiv({ cls: "mais-empty-title", text: tr("What would you like to work on?", "今天想处理什么？") });
      const wsName = path.basename(this.getActiveWorkspacePath()) || this.getActiveWorkspacePath();
      const subParts = [`${vendorMeta.shortLabel || vendorMeta.label}`, wsName];
      if (conv.sessionId) subParts.push(`Session ${conv.sessionId.slice(0, 8)}`);
      empty.createDiv({ cls: "mais-empty-sub", text: subParts.join(" · ") });

      const needsApiKey =
        !vendorMeta.noKeyRequired &&
        (vendorMeta.modeType === "api" || (vendorMeta.modeType === "hybrid" && cfg.mode !== "cli")) &&
        !getVendorKey(this.app, cfg);
      if (needsApiKey) {
        const hintEl = empty.createDiv({ cls: "mais-empty-hint" });
        hintEl.createSpan({ text: tr("This provider needs an API key.", "尚未配置当前厂家 API Key。") });
        const cfgBtn = hintEl.createEl("button", {
          cls: "mais-inline-link",
          attr: { type: "button" },
          text: tr("Open settings", "打开设置")
        });
        cfgBtn.addEventListener("click", () => {
          if (this.app.setting) {
            this.app.setting.open();
            this.app.setting.openTabById(this.plugin.manifest.id);
          }
        });
      }

      const starters = [tr("Summarize this note", "总结当前笔记要点"), tr("Review style and structure", "润色并检查结构"), tr("Explore the workspace", "浏览工作空间目录")];
      const starterList = empty.createDiv({ cls: "mais-starter-list" });
      for (const prompt of starters) {
        const chip = starterList.createEl("button", {
          cls: "mais-starter-chip",
          attr: { type: "button" },
          text: prompt
        });
        chip.addEventListener("click", () => {
          if (!this.inputEl || this.isConvBusy(this.getCurrentConversation().id)) return;
          this.inputEl.value = prompt;
          this.autoResizeTextarea();
          this.handleSend();
        });
      }
      return;
    }

    const total = conv.messages.length;
    if (this._historyConvId !== conv.id) {
      this._historyConvId = conv.id;
      this._visibleMessages = CHAT_PAGE_SIZE;
    }
    const end = opts.before ?? total;
    const start = Math.max(0, total - this._visibleMessages);
    let earlier;
    if (start > 0) {
      earlier = page.createEl("button", {
        cls: "mais-starter-chip mais-earlier",
        text: tr("Show earlier messages ({0} remaining)", "查看更早的消息（还有 {0} 条）", start),
        attr: { type: "button" }
      });
      earlier.disabled = true;
      earlier.addEventListener("click", () => {
        if (renderSeq !== this._renderSeq) return;
        earlier.disabled = true;
        this._visibleMessages += CHAT_PAGE_SIZE;
        void this.renderMessages({ earlier, before: start });
      });
    }
    const pending = [];
    let revealLast;
    for (let idx = start; idx < end; idx++) {
      const msg = conv.messages[idx];
      if (msg.role === "user") {
        const uWrap = page.createDiv({ cls: "mais-msg-user" });
        this.renderUserAttachments(uWrap, msg.attachments);
        if (msg.content) {
          pending.push(renderPlainChatText(uWrap.createDiv({ cls: "mais-msg-user-text" }), msg.content));
        }
        continue;
      }

      const isError = typeof msg.content === "string" && RUN_FAILED.test(msg.content);
      const wrap = page.createDiv({
        cls: isError ? "mais-msg-assistant mais-msg-error" : "mais-msg-assistant"
      });

      if (msg.reasoning) {
        this.createTraceBlock(wrap, "brain", tr("Reasoning", "已思考"), (body) => {
          body.createDiv({ cls: "mais-reasoning-body", text: msg.reasoning });
        });
      }

      if (Array.isArray(msg.toolTrace) && msg.toolTrace.length > 0) {
        this.createTraceBlock(wrap, "wrench", tr("Workspace · Steps: {0}", "工作空间操作 · {0} 步", msg.toolTrace.length), (body) => {
          for (const t of msg.toolTrace) {
            body.createDiv({ cls: "mais-trace-item", text: t });
          }
        });
      }

      const { cleanText, questionSpec: textQuestionSpec } = parseQuestionBlocksFromText(msg.content || "");
      const questionSpec = msg.questionSpec || textQuestionSpec;

      const bodyEl = wrap.createDiv({ cls: "mais-msg-body" });
      const markdown = normalizeChatMath(cleanText || msg.content || "");
      pending.push(MarkdownRenderer.render(this.app, markdown, bodyEl, sourcePath, this)
        .catch(() => bodyEl.setText(cleanText || msg.content || "")));

      let qCardEl = null;
      if (questionSpec && idx === total - 1 && !msg.questionAnswered && !convBusy) {
        qCardEl = this.renderQuestionCardElement(wrap, questionSpec, async (ans) => {
          msg.questionAnswered = true;
          const isMultiQ = Array.isArray(questionSpec.questions) && questionSpec.questions.length > 1;
          const answerText = isMultiQ
            ? [ans.selected.join("；"), ans.note].filter(Boolean).join("；")
            : [ans.selected.join("、"), ans.note].filter(Boolean).join(" · ");
          msg.questionAnswerSummary = ans.skipped ? tr("Skipped", "已跳过") : answerText;
          if (this.queuePausedByConv) this.queuePausedByConv.delete(conv.id);
          const replyContext = ans.skipped ? null : this.captureTurnContext(vendorId);
          await this.plugin.saveSettings();
          if (ans.skipped || !this.inputEl) {
            this.renderQueueTray();
            return;
          }
          const followUp = isMultiQ
            ? tr("My answers to the {0} questions are\n{1}", "针对以上 {0} 个问题，我的选择如下：\n{1}", questionSpec.questions.length, answerText)
            : tr("For “{0}”, my choice is {1}", "针对「{0}」，我的选择是：{1}", questionSpec.question, answerText);
          await this.executeTurnPayload({ convId: conv.id, vendorId, rawPrompt: followUp, context: replyContext });
        });
      } else if (questionSpec && msg.questionAnswered && msg.questionAnswerSummary) {
        const ansCard = wrap.createDiv({ cls: "mais-question-card is-answered" });
        const doneRow = ansCard.createDiv({ cls: "mais-q-done" });
        const dIcon = doneRow.createSpan({ cls: "mais-q-done-icon" });
        setIcon(dIcon, "check-circle-2");
        const doneBody = doneRow.createDiv({ cls: "mais-q-done-body" });
        doneBody.createSpan({ cls: "mais-q-done-q", text: questionSpec.question || tr("Confirmed", "已确认") });
        doneBody.createSpan({
          cls: "mais-q-done-pill",
          text: msg.questionAnswerSummary.replace(/^(?:已选择|已回答)：\s*/, "")
        });
        qCardEl = ansCard;
      }

      if (!isError) renderSources(this, wrap, msg.sources);
      const actBar = wrap.createDiv({ cls: "mais-msg-actions" });

      const copyBtn = actBar.createEl("button", {
        cls: "mais-action-btn",
        attr: { type: "button", title: tr("Copy response", "复制回复内容") }
      });
      const copyIcon = copyBtn.createSpan();
      setIcon(copyIcon, "copy");
      copyBtn.createSpan({ text: tr("Copy", "复制") });
      copyBtn.addEventListener("click", () => { void copyReply(msg.content || ""); });

      const insertBtn = actBar.createEl("button", {
        cls: "mais-action-btn",
        attr: { type: "button", title: tr("Insert at the cursor in the current note", "插入到当前笔记光标处") }
      });
      const insIcon = insertBtn.createSpan();
      setIcon(insIcon, "corner-down-left");
      insertBtn.createSpan({ text: tr("Insert into note", "插入笔记") });
      insertBtn.addEventListener("click", () => {
        this.plugin.previewInsertion(cleanText || msg.content || "");
      });

      if (!isError) {
        astralButton(actBar, tr("Save this reply", "保存此回复"), "file-plus",
          () => new ResearchNoteModal(this.plugin, conv, idx).open(), "mais-action-btn", true);
      }

      if (msg.telemetry) {
        const tm = msg.telemetry;
        const metricParts = [];
        if (tm.ctxUsed > 0) metricParts.push(`↑${formatCompactCount(tm.ctxUsed)}`);
        if (tm.outputTokens > 0) metricParts.push(`↓${formatCompactCount(tm.outputTokens)}`);
        if (tm.outTokPerSec > 0) metricParts.push(formatTokenSpeed(tm.outTokPerSec));
        if (tm.durationSec > 0) metricParts.push(`${Number(tm.durationSec).toFixed(1)}s`);
        if (metricParts.length > 0) {
          actBar.createSpan({
            cls: "mais-msg-metrics",
            text: metricParts.join(" · "),
            attr: {
              title: tr("Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}", "上下文: {0} / {1} ({2}%)\n输入速度: {3} · 输出速度: {4}", Number(tm.ctxUsed || 0).toLocaleString(), Number(tm.ctxMax || 0).toLocaleString(), Number(tm.ctxPct || 0).toFixed(1), formatTokenSpeed(tm.inTokPerSec), formatTokenSpeed(tm.outTokPerSec))
            }
          });
        }
      }

      if (animateLastAssistant && idx === total - 1 && !isError && !convBusy) {
        const deferred = [qCardEl, actBar].filter(Boolean);
        revealLast = () => this.startProgressiveReveal(
          wrap,
          bodyEl,
          cleanText || msg.content || "",
          deferred,
          container,
          !preserveScroll || wasNearBottom
        );
      }
    }

    await Promise.all(pending);
    if (renderSeq !== this._renderSeq) return;
    if (earlier) earlier.disabled = false;
    if (opts.earlier) {
      opts.earlier.replaceWith(...page.childNodes);
      container.scrollTop = prevScrollTop + container.scrollHeight - prevScrollHeight;
      return;
    }
    if (revealLast) revealLast();
    if (this.externalLiveState && this.externalLiveState.active && !convBusy) {
      this.renderExternalLiveRow();
    }

    if (runCtx) {
      if (runCtx.livePanelEl) {
        container.appendChild(runCtx.livePanelEl);
      }
      if (runCtx.liveStreamEl) {
        container.appendChild(runCtx.liveStreamEl);
      }
      if (runCtx.questionCardEl) {
        container.appendChild(runCtx.questionCardEl);
      }
    } else if (this.isBusy && this._activeRunConvId === conv.id) {
      if (this._activeLivePanelEl) {
        container.appendChild(this._activeLivePanelEl);
      }
      if (this._activeLiveStreamEl) {
        container.appendChild(this._activeLiveStreamEl);
      }
      if (this._activeQuestionCardEl) {
        container.appendChild(this._activeQuestionCardEl);
      }
    }

    if (!preserveScroll || wasNearBottom) {
      container.scrollTop = container.scrollHeight;
    } else {
      container.scrollTop = prevScrollTop;
    }
  }

  getRunForConv(convId) {
    if (!convId || !this.activeRunsByConv) return null;
    return this.activeRunsByConv.get(String(convId)) || null;
  }

  isConvBusy(convId) {
    return Boolean(this.getRunForConv(convId) || this.queueDrainTimersByConv?.has(convId));
  }

  getActiveConvRun() {
    const conv = this.getCurrentConversation();
    return conv ? this.getRunForConv(conv.id) : null;
  }

  getRunningConvCount() {
    return this.activeRunsByConv ? this.activeRunsByConv.size : 0;
  }

  isViewingConv(convId, vendorId = "") {
    if (!convId) return false;
    if (vendorId && this.plugin && this.plugin.settings && this.plugin.settings.activeVendor !== vendorId) {
      return false;
    }
    const cur = this.getCurrentConversation();
    return Boolean(cur && cur.id === convId);
  }

  clearQueueDrainTimer(convId) {
    if (!convId || !this.queueDrainTimersByConv) return;
    const key = String(convId);
    const timer = this.queueDrainTimersByConv.get(key);
    if (timer) {
      window.clearTimeout(timer);
      this.queueDrainTimersByConv.delete(key);
    }
  }

  syncBusyUiForCurrentConv() {
    const conv = this.getCurrentConversation();
    const busy = Boolean(conv && this.isConvBusy(conv.id));
    this.setBusy(busy);
  }

  getQueueForConv(convId) {
    const id = String(convId || "");
    if (!this.messageQueuesByConv) this.messageQueuesByConv = new Map();
    if (!this.messageQueuesByConv.has(id)) {
      this.messageQueuesByConv.set(id, []);
    }
    return this.messageQueuesByConv.get(id);
  }

  getActiveQueue() {
    const conv = this.getCurrentConversation();
    return conv ? this.getQueueForConv(conv.id) : [];
  }

  enqueueCurrentDraft() {
    const rawPrompt = (this.inputEl && this.inputEl.value ? this.inputEl.value : "").trim();
    const attachmentsToSend = this.pendingAttachments.slice();
    if (!rawPrompt && attachmentsToSend.length === 0) return false;

    const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();
    const queue = this.getQueueForConv(conv.id);
    queue.push({
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      convId: conv.id,
      vendorId,
      context: this.captureTurnContext(vendorId),
      rawPrompt,
      effectivePrompt,
      attachments: attachmentsToSend,
      createdAt: Date.now()
    });
    if (this.queuePausedByConv) this.queuePausedByConv.delete(conv.id);

    this.inputEl.value = "";
    this.resetInputHistoryNav();
    this.pendingAttachments = [];
    this.renderContextRow();
    this.autoResizeTextarea();
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
    return true;
  }

  removeQueuedItem(convId, itemId) {
    const queue = this.getQueueForConv(convId);
    const idx = queue.findIndex((item) => item.id === itemId);
    if (idx < 0) return;
    queue.splice(idx, 1);
    if (queue.length === 0 && this.queuePausedByConv) {
      this.queuePausedByConv.delete(convId);
    }
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
  }

  moveQueuedItemUp(convId, itemId) {
    const queue = this.getQueueForConv(convId);
    const idx = queue.findIndex((item) => item.id === itemId);
    if (idx <= 0) return;
    const [item] = queue.splice(idx, 1);
    queue.splice(idx - 1, 0, item);
    this.renderQueueTray();
  }

  editQueuedItem(convId, itemId) {
    const queue = this.getQueueForConv(convId);
    const idx = queue.findIndex((item) => item.id === itemId);
    if (idx < 0) return;
    const [item] = queue.splice(idx, 1);
    if (queue.length === 0 && this.queuePausedByConv) {
      this.queuePausedByConv.delete(convId);
    }
    if (this.inputEl) {
      const existing = (this.inputEl.value || "").trim();
      const restored = item.rawPrompt || item.effectivePrompt || "";
      this.inputEl.value = existing && restored ? `${existing}\n${restored}` : restored || existing;
    }
    if (Array.isArray(item.attachments) && item.attachments.length > 0) {
      this.pendingAttachments.push(...item.attachments);
    }
    this.renderContextRow();
    this.autoResizeTextarea();
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
    if (this.inputEl) this.inputEl.focus();
  }

  clearQueueForConv(convId) {
    const queue = this.getQueueForConv(convId);
    queue.length = 0;
    if (this.queuePausedByConv) this.queuePausedByConv.delete(convId);
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
  }

  async resumeQueueForConv(convId) {
    if (this.isConvBusy(convId)) return;
    const queue = this.getQueueForConv(convId);
    if (queue.length === 0) return;
    if (this.queuePausedByConv) this.queuePausedByConv.delete(convId);
    const nextItem = queue.shift();
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
    if (nextItem) {
      await this.executeTurnPayload(nextItem);
    }
  }

  async interruptAndRunPayload(payload) {
    if (!payload) return;
    if (!payload.context) payload.context = this.captureTurnContext(payload.vendorId || this.plugin.settings.activeVendor);
    const targetConvId = payload.convId || (this.getCurrentConversation() && this.getCurrentConversation().id) || "";
    this.clearQueueDrainTimer(targetConvId);

    const runCtx = this.getRunForConv(targetConvId);
    if (runCtx) {
      runCtx.runToken = -1;
      this.activeRunsByConv.delete(targetConvId);

      const snap = runCtx.liveController
        ? runCtx.liveController.getSnapshot()
        : { reasoning: "", toolTrace: [] };
      const rawPartial = runCtx.getStreamText ? runCtx.getStreamText() : "";
      const cleanPartial = parseQuestionBlocksFromText(rawPartial).cleanText.trim();

      if (runCtx.cleanupTimers) {
        try {
          runCtx.cleanupTimers();
        } catch (_) { /* Continue canceling the outstanding request. */ }
      }
      if (runCtx.liveController) {
        try {
          runCtx.liveController.finishAllRunning("error");
          runCtx.liveController.destroy();
        } catch (_) { /* The live output row may already be gone. */ }
      }
      if (runCtx.pendingQuestionReject) {
        try {
          runCtx.pendingQuestionReject();
        } catch (_) { /* The question may already have settled. */ }
        runCtx.pendingQuestionReject = null;
      }
      if (runCtx.abortController) {
        try {
          runCtx.abortController.abort();
        } catch (_) { /* Continue tearing down the remaining resources. */ }
        runCtx.abortController = null;
      }
      if (runCtx.child) {
        try {
          runCtx.child.kill();
        } catch (_) { /* The process may already have exited. */ }
        runCtx.child = null;
      }
      if (runCtx.questionCardEl && runCtx.questionCardEl.isConnected) {
        runCtx.questionCardEl.remove();
      }
      runCtx.questionCardEl = null;

      const prevConv = runCtx.conv || this.getCurrentConversation();
      if (prevConv) {
        prevConv.updatedAt = Date.now();
        prevConv.messages.push({
          role: "assistant",
          content: cleanPartial
            ? tr("{0}\n\n> *(Interrupted by a new instruction.)*", "{0}\n\n> *（本轮已由新插入的指令打断接管）*", cleanPartial)
            : tr("*(Interrupted by a new instruction.)*", "*（本轮执行已由新插入的指令打断接管）*"),
          reasoning: snap.reasoning || "",
          toolTrace: snap.toolTrace || []
        });
      }

      if (this._activeRunConvId === targetConvId) {
        this._activeRunConvId = "";
        this._activeLivePanelEl = null;
        this._activeLiveStreamEl = null;
        this._activeLiveController = null;
        this._activeLiveStreamTextGetter = null;
        this._activeQuestionCardEl = null;
      }
      this.syncBusyUiForCurrentConv();
      // The next turn saves both the interruption and its replacement together.
    }

    if (this.queuePausedByConv && targetConvId) {
      this.queuePausedByConv.delete(targetConvId);
    }
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
    await this.executeTurnPayload(payload);
  }

  async steerCurrentDraft() {
    const rawPrompt = (this.inputEl && this.inputEl.value ? this.inputEl.value : "").trim();
    const attachmentsToSend = this.pendingAttachments.slice();
    if (!rawPrompt && attachmentsToSend.length === 0) return false;

    const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
    const vendorId = this.plugin.settings.activeVendor;
    const conv = this.getCurrentConversation();

    this.inputEl.value = "";
    this.resetInputHistoryNav();
    this.pendingAttachments = [];
    this.renderContextRow();
    this.autoResizeTextarea();

    await this.interruptAndRunPayload({
      convId: conv.id,
      vendorId,
      rawPrompt,
      effectivePrompt,
      attachments: attachmentsToSend
    });
    return true;
  }

  async steerQueuedItem(convId, itemId) {
    const queue = this.getQueueForConv(convId);
    const idx = queue.findIndex((item) => item.id === itemId);
    if (idx < 0) return false;
    const [item] = queue.splice(idx, 1);
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
    await this.interruptAndRunPayload(item);
    return true;
  }

  renderQueueTray() {
    if (!this.queueTrayEl) return;
    const conv = this.getCurrentConversation();
    const convId = conv ? conv.id : "";
    const items = convId ? this.getQueueForConv(convId) : [];
    const convBusy = this.isConvBusy(convId);
    const isPaused = Boolean(convId && this.queuePausedByConv && this.queuePausedByConv.get(convId) && !convBusy);

    this.queueTrayEl.empty();
    if (!items || items.length === 0) {
      this.queueTrayEl.classList.add("is-hidden");
      return;
    }
    this.queueTrayEl.classList.remove("is-hidden");

    const head = this.queueTrayEl.createDiv({ cls: "mais-queue-head" });
    const headLeft = head.createDiv({ cls: "mais-queue-head-left" });
    const headIcon = headLeft.createSpan({ cls: "mais-queue-head-icon" });
    setIcon(headIcon, "layers");
    if (!headIcon.querySelector("svg")) setIcon(headIcon, "list-checks");
    headLeft.createSpan({
      cls: isPaused ? "mais-queue-title is-paused" : "mais-queue-title",
      text: isPaused ? tr("Queue paused · {0}", "队列已暂停 · {0}", items.length) : tr("Queued · {0}", "待执行队列 · {0}", items.length)
    });

    const headActions = head.createDiv({ cls: "mais-queue-head-actions" });
    if (isPaused) {
      const resumeBtn = headActions.createEl("button", {
        cls: "mais-queue-head-btn is-resume",
        attr: { type: "button", title: tr("Resume from the first queued message", "从队列第一条继续执行") }
      });
      const rIcon = resumeBtn.createSpan({ cls: "mais-queue-btn-icon" });
      setIcon(rIcon, "play");
      resumeBtn.createSpan({ text: tr("Resume", "继续") });
      resumeBtn.addEventListener("click", () => {
        this.resumeQueueForConv(convId);
      });
    }

    const clearBtn = headActions.createEl("button", {
      cls: "mais-queue-head-btn",
      attr: { type: "button", title: tr("Clear pending messages", "清空待执行队列") }
    });
    clearBtn.setText(tr("Clear", "清空"));
    clearBtn.addEventListener("click", () => {
      this.clearQueueForConv(convId);
    });

    const listEl = this.queueTrayEl.createDiv({ cls: "mais-queue-list" });
    items.forEach((item, idx) => {
      const row = listEl.createDiv({ cls: "mais-queue-item" });
      row.createSpan({ cls: "mais-queue-idx", text: String(idx + 1) });
      const labelText = (item.rawPrompt || item.effectivePrompt || "").replace(/\s+/g, " ").trim() || tr("Analyze attachments", "附件分析");
      row.createSpan({
        cls: "mais-queue-text",
        text: labelText,
        attr: { title: item.rawPrompt || item.effectivePrompt || "" }
      });
      if (Array.isArray(item.attachments) && item.attachments.length > 0) {
        row.createSpan({
          cls: "mais-queue-att-badge",
          text: tr("+{0} attached", "+{0} 附件", item.attachments.length)
        });
      }

      const acts = row.createDiv({ cls: "mais-queue-item-actions" });
      const steerBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn is-steer",
        attr: {
          type: "button",
          title: convBusy ? tr("Interrupt and run now", "打断当前并立即插入执行") : tr("Run this first", "立即优先执行此条"),
          "aria-label": tr("Run now", "立即插入执行")
        }
      });
      setIcon(steerBtn, "zap");
      steerBtn.addEventListener("click", () => {
        this.steerQueuedItem(convId, item.id);
      });

      if (idx > 0) {
        const upBtn = acts.createEl("button", {
          cls: "mais-queue-act-btn",
          attr: { type: "button", title: tr("Move up one position", "上移一位"), "aria-label": tr("Move up", "上移") }
        });
        setIcon(upBtn, "arrow-up");
        upBtn.addEventListener("click", () => {
          this.moveQueuedItemUp(convId, item.id);
        });
      }

      const editBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn",
        attr: { type: "button", title: tr("Move back to the input to edit", "撤回输入框修改"), "aria-label": tr("Edit", "编辑") }
      });
      setIcon(editBtn, "edit-3");
      editBtn.addEventListener("click", () => {
        this.editQueuedItem(convId, item.id);
      });

      const delBtn = acts.createEl("button", {
        cls: "mais-queue-act-btn is-danger",
        attr: { type: "button", title: tr("Remove from queue", "移出队列"), "aria-label": tr("Remove", "移除") }
      });
      setIcon(delBtn, "x");
      delBtn.addEventListener("click", () => {
        this.removeQueuedItem(convId, item.id);
      });
    });
  }

  createLiveExecutionController(messagesContainer, turnStartMs = Date.now(), { detached = false } = {}) {
    const hostEl = messagesContainer || this.messagesEl;
    const scratchHost = activeDocument.createElement("div");
    const panelEl = scratchHost.createDiv({ cls: "mais-live-exec is-open" });
    if (!detached && hostEl) {
      hostEl.appendChild(panelEl);
    }

    const headBtn = panelEl.createEl("button", {
      cls: "mais-live-exec-head",
      attr: { type: "button", "aria-expanded": "true" }
    });
    const dotEl = headBtn.createSpan({ cls: "mais-live-dot" });
    const statusEl = headBtn.createSpan({ cls: "mais-live-exec-status", text: tr("Thinking…", "正在思考并处理…") });
    const metaEl = headBtn.createSpan({ cls: "mais-live-exec-meta", text: tr("0 steps · 0.0s", "0 步 · 0.0s") });
    const caretEl = headBtn.createSpan({ cls: "mais-live-exec-caret" });
    setIcon(caretEl, "chevron-down");

    const bodyEl = panelEl.createDiv({ cls: "mais-live-exec-body" });

    const thinkWrap = bodyEl.createDiv({ cls: "mais-live-think is-hidden" });
    const thinkHead = thinkWrap.createDiv({ cls: "mais-live-think-head" });
    const thinkIcon = thinkHead.createSpan({ cls: "mais-live-think-icon" });
    setIcon(thinkIcon, "brain");
    thinkHead.createSpan({ text: tr("Reasoning", "思考过程") });
    const thinkTextEl = thinkWrap.createDiv({ cls: "mais-live-think-text" });

    const stepsWrap = bodyEl.createDiv({ cls: "mais-live-steps is-hidden" });

    headBtn.addEventListener("click", () => {
      const nextOpen = !panelEl.classList.contains("is-open");
      panelEl.classList.toggle("is-open", nextOpen);
      headBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
    });

    const stepMap = new Map();
    const stepOrder = [];
    let reasoningText = "";
    let thinkFlushTimer = null;
    let lastStatusText = tr("Thinking…", "正在思考并处理…");
    let stepSeq = 0;

    const scrollParentIfNearBottom = () => {
      if (!panelEl.isConnected) return;
      const container = this.messagesEl || hostEl;
      if (!container || !container.isConnected) return;
      if (container.scrollHeight - container.scrollTop - container.clientHeight < 120) {
        container.scrollTop = container.scrollHeight;
      }
    };

    const syncMeta = (nowMs = Date.now()) => {
      const totalSec = Math.max(0, (nowMs - turnStartMs) / 1000).toFixed(1);
      const count = stepOrder.length;
      metaEl.setText(count > 0 ? tr("Steps: {0} · {1}s", "{0} 步 · {1}s", count, totalSec) : `${totalSec}s`);
    };

    const renderStepStateIcon = (step) => {
      if (!step || !step.stateEl) return;
      step.stateEl.empty();
      if (step.status === "running") {
        step.stateEl.createSpan({ cls: "mais-live-step-spinner" });
      } else if (step.status === "error") {
        setIcon(step.stateEl, "x");
      } else {
        setIcon(step.stateEl, "check");
      }
    };

    const upsertStep = ({ id, kind = "tool", title = "", detail = "", outputPreview = "", status = "running" } = {}) => {
      const key = String(id || `step-${++stepSeq}`);
      let step = stepMap.get(key);
      const nowMs = Date.now();
      if (!step) {
        stepsWrap.classList.remove("is-hidden");
        const rowEl = stepsWrap.createDiv({
          cls: "mais-live-step",
          attr: { "data-status": status }
        });
        const stateEl = rowEl.createSpan({ cls: "mais-live-step-state" });
        const iconEl = rowEl.createSpan({ cls: "mais-live-step-icon" });
        setIcon(iconEl, getLiveStepKindIcon(kind));
        const mainEl = rowEl.createDiv({ cls: "mais-live-step-main" });
        const topEl = mainEl.createDiv({ cls: "mais-live-step-top" });
        const titleEl = topEl.createSpan({ cls: "mais-live-step-title", text: title || tr("Steps", "执行步骤") });
        const timeEl = topEl.createSpan({ cls: "mais-live-step-time", text: status === "running" ? "0.0s" : "" });
        const detailEl = mainEl.createDiv({ cls: "mais-live-step-detail is-hidden" });
        const previewEl = mainEl.createDiv({ cls: "mais-live-step-preview is-hidden" });

        step = {
          id: key,
          kind,
          status,
          startedAt: nowMs,
          endedAt: status === "running" ? 0 : nowMs,
          rowEl,
          stateEl,
          iconEl,
          titleEl,
          timeEl,
          detailEl,
          previewEl
        };
        stepMap.set(key, step);
        stepOrder.push(step);
        renderStepStateIcon(step);
      } else {
        if (title) step.titleEl.setText(title);
        if (kind && kind !== step.kind) {
          step.kind = kind;
          step.iconEl.empty();
          setIcon(step.iconEl, getLiveStepKindIcon(kind));
        }
        if (status && status !== step.status) {
          step.status = status;
          step.rowEl.setAttribute("data-status", status);
          if (status !== "running" && !step.endedAt) {
            step.endedAt = nowMs;
            const dur = Math.max(0.1, (step.endedAt - step.startedAt) / 1000).toFixed(1);
            step.timeEl.setText(`${dur}s`);
          }
          renderStepStateIcon(step);
        }
      }

      if (detail) {
        const cleanDetail = String(detail).replace(/\s+/g, " ").trim();
        step.detailEl.setText(cleanDetail);
        step.detailEl.setAttr("title", cleanDetail);
        step.detailEl.classList.remove("is-hidden");
      }
      if (outputPreview) {
        const cleanPreview = String(outputPreview).replace(/\s+/g, " ").trim();
        step.previewEl.setText(cleanPreview);
        step.previewEl.setAttr("title", cleanPreview);
        step.previewEl.classList.remove("is-hidden");
      }

      if (stepsWrap.isConnected) {
        stepsWrap.scrollTop = stepsWrap.scrollHeight;
      }
      syncMeta(nowMs);
      scrollParentIfNearBottom();
      return step;
    };

    const flushReasoning = () => {
      thinkFlushTimer = null;
      const trimmed = reasoningText.trim();
      if (!trimmed) return;
      const wasNearBottom =
        thinkTextEl.isConnected &&
        thinkTextEl.scrollHeight - thinkTextEl.scrollTop - thinkTextEl.clientHeight < 48;
      thinkWrap.classList.remove("is-hidden");
      const clipped = trimmed.length > 4000 ? `...${trimmed.slice(-4000)}` : trimmed;
      thinkTextEl.setText(clipped);
      if (wasNearBottom && thinkTextEl.isConnected) {
        thinkTextEl.scrollTop = thinkTextEl.scrollHeight;
      }
      scrollParentIfNearBottom();
    };

    const finishStep = (id, { status = "done", title = "", detail = "", outputPreview = "" } = {}) => {
      const key = String(id || "");
      const existing = stepMap.get(key);
      if (!existing && !title && !detail) return;
      upsertStep({
        id: key || `step-${++stepSeq}`,
        kind: existing ? existing.kind : "tool",
        title: title || (existing ? existing.titleEl.getText() : tr("Steps", "执行步骤")),
        detail,
        outputPreview,
        status
      });
    };

    const finishAllRunning = (status = "done") => {
      const nowMs = Date.now();
      for (const step of stepOrder) {
        if (step.status === "running") {
          step.status = status;
          step.endedAt = nowMs;
          step.rowEl.setAttribute("data-status", status);
          const dur = Math.max(0.1, (step.endedAt - step.startedAt) / 1000).toFixed(1);
          step.timeEl.setText(`${dur}s`);
          renderStepStateIcon(step);
        }
      }
      syncMeta(nowMs);
    };

    return {
      el: panelEl,
      setStatus(text) {
        const clean = String(text || "").trim();
        if (!clean || clean === lastStatusText) return;
        lastStatusText = clean;
        statusEl.setText(clean);
      },
      startStep(spec = {}) {
        return upsertStep({ ...spec, status: "running" });
      },
      updateStep(id, patch = {}) {
        const existing = stepMap.get(String(id || ""));
        if (!existing) return;
        upsertStep({ id: existing.id, status: existing.status, ...patch });
      },
      finishStep,
      finishAllRunning,
      addStep(spec = {}) {
        return upsertStep({ ...spec, status: spec.status || "done" });
      },
      appendReasoning(delta, { replace = false } = {}) {
        const next = String(delta || "");
        if (!next) return;
        reasoningText = replace ? next : reasoningText + next;
        if (!thinkFlushTimer) {
          thinkFlushTimer = window.setTimeout(flushReasoning, 65);
        }
      },
      tick(nowMs = Date.now()) {
        for (const step of stepOrder) {
          if (step.status === "running" && step.timeEl) {
            const sec = Math.max(0, (nowMs - step.startedAt) / 1000).toFixed(1);
            step.timeEl.setText(`${sec}s`);
          }
        }
        syncMeta(nowMs);
      },
      markAborted() {
        panelEl.classList.add("is-aborted");
        dotEl.classList.add("is-stopped");
        statusEl.setText(tr("Stopped by user", "已手动停止"));
        finishAllRunning("error");
      },
      getSnapshot() {
        const items = [];
        for (const s of stepOrder) {
          if (s.id === "live-question") continue;
          const t = s.titleEl ? s.titleEl.getText() : "";
          const d = s.detailEl && !s.detailEl.classList.contains("is-hidden") ? s.detailEl.getText() : "";
          if (t || d) items.push(d ? `${t}: ${d}` : t);
        }
        return {
          reasoning: reasoningText.trim(),
          toolTrace: items
        };
      },
      destroy() {
        if (thinkFlushTimer) {
          window.clearTimeout(thinkFlushTimer);
          thinkFlushTimer = null;
        }
        flushReasoning();
      }
    };
  }

  setBusy(busy) {
    this.isBusy = busy;
    if (this.stopBtnEl) {
      this.stopBtnEl.classList.toggle("is-hidden", !busy);
    }
    if (this.steerBtnEl) {
      this.steerBtnEl.classList.toggle("is-hidden", !busy);
    }
    if (this.sendBtnEl) {
      this.sendBtnEl.empty();
      this.sendBtnEl.classList.remove("is-stop");
      this.sendBtnEl.classList.toggle("is-queue", busy);
      if (busy) {
        this.sendBtnEl.setAttr("title", tr("Add to queue (Enter)", "加入待执行队列（Enter）"));
        this.sendBtnEl.setAttr("aria-label", tr("Add to queue", "加入待执行队列"));
        setIcon(this.sendBtnEl, "list-plus");
        if (!this.sendBtnEl.querySelector("svg")) {
          setIcon(this.sendBtnEl, "plus");
        }
      } else {
        this.sendBtnEl.setAttr("title", tr("Send", "发送"));
        this.sendBtnEl.setAttr("aria-label", tr("Send", "发送"));
        setIcon(this.sendBtnEl, "arrow-up");
      }
      this.autoResizeTextarea();
    }
    if (this.inputEl) {
      this.inputEl.setAttr(
        "placeholder",
        busy
          ? tr("Running · Enter to queue, Ctrl+Enter to interrupt…", "任务执行中：Enter 加入队列 · Ctrl+Enter 立即插入执行…")
          : tr("Ask a question, paste an image, or drop a file…", "输入指令，或直接粘贴图片 / 拖拽文件（Enter 发送）…")
      );
    }
    this.renderQueueTray();
    this.syncHeaderSyncIndicators();
  }

  async abortConvRun(convId, { fromClose = false, pauseQueue = true } = {}) {
    const targetId = String(convId || "");
    this.clearQueueDrainTimer(targetId);
    const runCtx = this.getRunForConv(targetId);
    if (!runCtx) {
      if (pauseQueue && this.getQueueForConv(targetId).length) this.queuePausedByConv.set(targetId, true);
      if (!fromClose) this.syncBusyUiForCurrentConv();
      return;
    }

    runCtx.userAborted = true;
    runCtx.runToken = -1;
    this.activeRunsByConv.delete(targetId);

    if (runCtx.cleanupTimers) {
      try {
        runCtx.cleanupTimers();
      } catch (_) { /* Continue canceling the outstanding request. */ }
    }
    if (runCtx.liveController) {
      try {
        runCtx.liveController.markAborted();
        runCtx.liveController.destroy();
      } catch (_) { /* The live output row may already be gone. */ }
    }
    if (runCtx.pendingQuestionReject) {
      try {
        runCtx.pendingQuestionReject();
      } catch (_) { /* The question may already have settled. */ }
      runCtx.pendingQuestionReject = null;
    }
    if (runCtx.abortController) {
      try {
        runCtx.abortController.abort();
      } catch (_) { /* Continue tearing down the remaining resources. */ }
      runCtx.abortController = null;
    }
    if (runCtx.child) {
      try {
        runCtx.child.kill();
      } catch (_) { /* The process may already have exited. */ }
      runCtx.child = null;
    }
    if (runCtx.questionCardEl && runCtx.questionCardEl.isConnected) {
      runCtx.questionCardEl.remove();
    }
    runCtx.questionCardEl = null;

    if (this._activeRunConvId === targetId) {
      this._activeRunConvId = "";
      this._activeLivePanelEl = null;
      this._activeLiveStreamEl = null;
      this._activeLiveController = null;
      this._activeQuestionCardEl = null;
      this._activeLiveStreamTextGetter = null;
    }

    if (!fromClose && pauseQueue && this.getQueueForConv(targetId).length > 0) {
      if (!this.queuePausedByConv) this.queuePausedByConv = new Map();
      this.queuePausedByConv.set(targetId, true);
    }

    if (!fromClose) {
      this.syncBusyUiForCurrentConv();
      if (this.isViewingConv(targetId, runCtx.vendorId)) {
        await this.renderMessages({ preserveScroll: true });
        this.startLiveSessionSync();
      } else {
        this.renderQueueTray();
        this.syncHeaderSyncIndicators();
      }
    }
  }

  abortCurrentRun({ fromClose = false } = {}) {
    if (fromClose) {
      if (this.queueDrainTimersByConv) {
        for (const timer of Array.from(this.queueDrainTimersByConv.values())) {
          window.clearTimeout(timer);
        }
        this.queueDrainTimersByConv.clear();
      }
      const runningIds = this.activeRunsByConv ? Array.from(this.activeRunsByConv.keys()) : [];
      for (const cid of runningIds) {
        this.abortConvRun(cid, { fromClose: true, pauseQueue: false });
      }
      if (this.pendingQuestionReject) {
        try {
          this.pendingQuestionReject();
        } catch (_) { /* The question may already have settled. */ }
        this.pendingQuestionReject = null;
      }
      if (this.activeAbort) {
        try {
          this.activeAbort.abort();
        } catch (_) { /* Continue tearing down the remaining resources. */ }
        this.activeAbort = null;
      }
      if (this.activeChild) {
        try {
          this.activeChild.kill();
        } catch (_) { /* The process may already have exited. */ }
        this.activeChild = null;
      }
      this.setBusy(false);
      return;
    }
    const cur = this.getCurrentConversation();
    if (cur && this.isConvBusy(cur.id)) {
      this.abortConvRun(cur.id, { fromClose: false, pauseQueue: true });
      return;
    }
    this.syncBusyUiForCurrentConv();
  }

  captureTurnContext(vendorId) {
    const settings = this.plugin.settings;
    const workspacePath = this.getActiveWorkspacePath();
    const permissionMode = restrictPermission(settings.permissionMode, settings.permissionMode);
    return Object.freeze({
      workspacePath,
      useObsidianVault: normalizePathForCompare(workspacePath) === normalizePathForCompare(this.getVaultBasePath()),
      permissionMode,
      cfg: Object.freeze({ ...settings.vendors[vendorId] }),
      profile: this.getActiveModelProfile(vendorId),
      // Start the read while the sender's note is still active. Never persist this snapshot.
      notePath: permissionMode !== "chat-only" && settings.includeActiveNote ? this.app.workspace.getActiveFile()?.path : "",
      note: permissionMode === "chat-only" ? "" : this.getActiveNoteContext()
    });
  }

  async prepareTurn(vendorId, context, runCtx, prompt) {
    const { workspacePath, cfg } = context;
    if (!context.useObsidianVault && !fs.existsSync(workspacePath)) {
      throw new Error(tr("The workspace selected when sending is unavailable. Select it again and resend.", "发送时指定的工作空间已不可用，请重新选择后发送。"));
    }
    let mode = restrictPermission(context.permissionMode, this.plugin.settings.permissionMode);
    if (usesCli(vendorId, cfg)) {
      if (mode === "chat-only") throw new Error(tr("A local CLI may read files. Use API chat-only mode or explicitly select another permission.", "本机 CLI 无法保证不读取文件。请切换为 API 纯聊天或明确选择其他权限。"));
      if (mode === "workspace-ask") {
        const allowed = await this.requestWriteConfirmation(workspacePath, vendorId,
          tr("Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n", "本机 CLI 无法逐文件审批。允许后本轮可修改文件并执行命令，实际范围取决于 CLI 自身。\n\n") + prompt, runCtx, true);
        if (!allowed) throw new Error(tr("CLI turn canceled.", "已取消本轮 CLI 运行。"));
        mode = restrictPermission("workspace-write", this.plugin.settings.permissionMode === "workspace-ask"
          ? "workspace-write" : this.plugin.settings.permissionMode);
        if (mode === "chat-only") throw new Error(tr("Permissions changed. Run canceled.", "权限已更改，已取消运行。"));
      }
    }
    runCtx.context = { ...context, permissionMode: mode };
  }

  async getActiveNoteContext() {
    if (!this.plugin.settings.includeActiveNote) return "";
    const file = this.app.workspace.getActiveFile();
    if (!file) return "";
    if (file.extension && file.extension !== "md") return "";
    const notePath = file.path;
    try {
      const content = await this.app.vault.cachedRead(file);
      const trimmed = content.length > 6000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", content.slice(0, 6000)) : content;
      return tr("\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```", "\n\n[随消息附带的笔记]\n路径: {0}\n内容:\n```markdown\n{1}\n```", notePath, trimmed);
    } catch (_) {
      return "";
    }
  }

  formatAttachmentsAsText(attachments) {
    const blocks = [];
    for (const att of attachments || []) {
      if (att.kind === "image" && att.source?.page) {
        blocks.push("[" + sourceLabel(att.source) + "]");
      }
      if (att.kind === "quote") {
        const src = att.sourcePath ? tr(" (source: {0}{1})", "（来源：{0}{1}）", att.sourcePath, att.lineInfo ? ` ${att.lineInfo}` : "") : "";
        blocks.push(tr("[Quote{0}]\n```\n{1}\n```", "[引用内容{0}]\n```\n{1}\n```", src, att.text));
      } else if (att.kind === "file") {
        blocks.push(tr("[Attached file: {0}]\n```\n{1}\n```", "[附加文件：{0}]\n```\n{1}\n```", att.name, att.textContent));
      }
    }
    return blocks.length > 0 ? `\n\n${blocks.join("\n\n")}` : "";
  }

  async handleSend() {
    const conv = this.getCurrentConversation();
    if (conv && this.isConvBusy(conv.id)) {
      this.enqueueCurrentDraft();
      return;
    }
    const rawPrompt = (this.inputEl && this.inputEl.value ? this.inputEl.value : "").trim();
    const attachmentsToSend = this.pendingAttachments.slice();
    if (!rawPrompt && attachmentsToSend.length === 0) return;

    const effectivePrompt = rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");
    const vendorId = this.plugin.settings.activeVendor;

    this.inputEl.value = "";
    this.resetInputHistoryNav();
    this.pendingAttachments = [];
    this.renderContextRow();
    this.autoResizeTextarea();

    await this.executeTurnPayload({
      convId: conv.id,
      vendorId,
      rawPrompt,
      effectivePrompt,
      attachments: attachmentsToSend
    });
  }

  async executeTurnPayload(payload) {
    if (!payload || this._closed) return;
    const vendorId = payload.vendorId || this.plugin.settings.activeVendor;
    this.ensureDefaultConversation(vendorId);
    const convList = this.plugin.settings.conversationsByVendor[vendorId] || [];
    const conv = convList.find((c) => c.id === payload.convId);
    if (!conv) return;
    const context = payload.context || this.captureTurnContext(vendorId);
    if (this.isConvBusy(conv.id)) {
      const queue = this.getQueueForConv(conv.id);
      queue.push({
        id: payload.id || `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        convId: conv.id,
        vendorId,
        context,
        rawPrompt: payload.rawPrompt || payload.effectivePrompt || "",
        effectivePrompt: payload.effectivePrompt || payload.rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。"),
        attachments: Array.isArray(payload.attachments) ? payload.attachments.slice() : [],
        createdAt: payload.createdAt || Date.now()
      });
      this.renderQueueTray();
      this.syncHeaderSyncIndicators();
      return;
    }

    const attachmentsToSend = Array.isArray(payload.attachments) ? payload.attachments.slice() : [];
    const effectivePrompt = payload.effectivePrompt || payload.rawPrompt || tr("Please analyze the attached material and answer the question.", "请结合附带的图片或内容进行分析与回答。");

    if (conv.messages.length === 0 && NEW_CHAT.test(conv.title)) {
      conv.title = effectivePrompt.replace(/\s+/g, " ").slice(0, 22);
    }

    const storedAttachments = attachmentsToSend.map((att) => {
      if (att.kind === "image") {
        const keepThumb = att.dataUrl && att.dataUrl.length <= 420000;
        return { kind: "image", name: att.name, source: att.source, dataUrl: keepThumb ? att.dataUrl : "" };
      }
      if (att.kind === "quote") {
        return { kind: "quote", source: att.source, sourcePath: att.sourcePath, lineInfo: att.lineInfo, text: att.text };
      }
      return { kind: "file", name: att.name };
    });

    if (!usesCli(vendorId, context.cfg) && !(vendorId === "claude" && conv.sessionId)) conv.sourceCwd = context.workspacePath;
    conv.updatedAt = Date.now();
    conv._lastLocalErrorAt = 0;
    conv.messages.push({
      role: "user",
      content: effectivePrompt,
      attachments: storedAttachments
    });
    if (this.isViewingConv(conv.id, vendorId)) {
      this.externalLiveState = null;
      this.stopLiveSessionSync();
    }
    // Reserve this conversation synchronously, before the first save or render yields.

    const runToken = ++this._runTokenSeq;
    const turnStartMs = Date.now();
    const viewingNow = this.isViewingConv(conv.id, vendorId);
    const liveController = this.createLiveExecutionController(this.messagesEl, turnStartMs, { detached: !viewingNow });
    const streamHost = activeDocument.createElement("div");
    const liveStreamEl = streamHost.createDiv({ cls: "mais-msg-assistant mais-live-stream is-hidden" });
    const liveStreamBodyEl = liveStreamEl.createDiv({ cls: "mais-msg-body mais-live-stream-body" });

    let firstTokenMs = 0;
    let latestStreamText = "";
    let streamRenderTimer = null;
    let pollTickCount = 0;
    const profile = context.profile;
    const prevTelemetry = conv.telemetry || null;
    let estInputTok = estimateTokensFromText(effectivePrompt);
    for (const m of conv.messages.slice(-12, -1)) {
      estInputTok += estimateTokensFromText(m && m.content ? m.content : "");
    }

    const tempImageFiles = [];
    const cleanupTempImages = () => {
      while (tempImageFiles.length > 0) {
        const f = tempImageFiles.pop();
        try {
          if (f && fs.existsSync(f)) fs.unlinkSync(f);
        } catch (_) { /* Temporary files may already have been removed. */ }
      }
    };

    let liveTranscriptWatcher = null;
    let watchedTargetPath = "";
    let watchDebounceTimer = null;
    const stopQuestionWatcher = () => {
      if (watchDebounceTimer) {
        window.clearTimeout(watchDebounceTimer);
        watchDebounceTimer = null;
      }
      if (liveTranscriptWatcher) {
        try {
          liveTranscriptWatcher.close();
        } catch (_) { /* The file watcher may already be closed. */ }
        liveTranscriptWatcher = null;
      }
    };

    let liveMeterTimer = null;
    const runCtx = {
      convId: conv.id,
      vendorId,
      context,
      conv,
      runToken,
      userAborted: false,
      child: null,
      abortController: null,
      pendingQuestionReject: null,
      liveController,
      livePanelEl: liveController.el,
      liveStreamEl,
      questionCardEl: null,
      getStreamText: () => latestStreamText,
      cleanupTimers: () => {
        if (liveMeterTimer) {
          window.clearInterval(liveMeterTimer);
          liveMeterTimer = null;
        }
        if (streamRenderTimer) {
          window.clearTimeout(streamRenderTimer);
          streamRenderTimer = null;
        }
        stopQuestionWatcher();
        if (runCtx.approvalModal) runCtx.approvalModal.close();
        cleanupTempImages();
      }
    };

    this.activeRunsByConv.set(conv.id, runCtx);
    const isRunCurrent = () =>
      Boolean(this.activeRunsByConv.get(conv.id) === runCtx && runCtx.runToken === runToken);


    const liveQuestionState = {
      spec: null,
      answered: false,
      answerSummary: "",
      cardEl: null
    };
    const previouslyAnsweredQuestions = new Set(
      (conv.messages || [])
        .filter((m) => m && m.questionSpec && m.questionAnswered && m.questionSpec.question)
        .map((m) => m.questionSpec.question)
    );

    const presentLiveQuestion = async (rawSpec, { fromDiskPoll = false, haltCliForUserChoice = false, assistantText = "" } = {}) => {
      if (!isRunCurrent() || liveQuestionState.answered) return;
      const spec = normalizeQuestionSpec(rawSpec);
      if (!spec) return;
      if (liveQuestionState.spec && liveQuestionState.spec.question === spec.question) return;
      if (fromDiskPoll && previouslyAnsweredQuestions.has(spec.question)) return;

      liveQuestionState.spec = spec;
      liveController.startStep({
        id: "live-question",
        kind: "question",
        title: tr("Waiting for your choice", "等待你的选择"),
        detail: spec.question
      });
      liveController.setStatus(tr("Waiting for your choice below…", "等待你在下方选项卡片中确认…"));

      if (haltCliForUserChoice) {
        runCtx.runToken = -1;
        this.activeRunsByConv.delete(conv.id);
        runCtx.cleanupTimers();
        const snap = liveController.getSnapshot();
        liveController.destroy();

        if (runCtx.pendingQuestionReject) {
          try {
            runCtx.pendingQuestionReject();
          } catch (_) { /* The question may already have settled. */ }
          runCtx.pendingQuestionReject = null;
        }
        if (runCtx.abortController) {
          try {
            runCtx.abortController.abort();
          } catch (_) { /* Continue tearing down the remaining resources. */ }
          runCtx.abortController = null;
        }
        if (runCtx.child) {
          try {
            runCtx.child.kill();
          } catch (_) { /* The process may already have exited. */ }
          runCtx.child = null;
        }

        const cleanPartial = parseQuestionBlocksFromText(latestStreamText).cleanText.trim();
        conv.updatedAt = Date.now();
        conv.messages.push({
          role: "assistant",
          content: String(assistantText || "").trim() || cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
          reasoning: snap.reasoning || "",
          toolTrace: snap.toolTrace || [],
          questionSpec: spec,
          questionAnswered: false
        });
        runCtx.questionCardEl = null;

        if (this.getQueueForConv(conv.id).length > 0) {
          if (!this.queuePausedByConv) this.queuePausedByConv = new Map();
          this.queuePausedByConv.set(conv.id, true);
        }

        this.syncBusyUiForCurrentConv();
        await this.plugin.saveSettings();
        this.updateControlsDisplay();
        if (this.isViewingConv(conv.id, vendorId)) {
          await this.renderMessages();
        }
        return;
      }

      if (liveQuestionState.cardEl && liveQuestionState.cardEl.isConnected) {
        liveQuestionState.cardEl.remove();
      }
      const viewingThisConv = this.isViewingConv(conv.id, vendorId);
      const mountHost = viewingThisConv && this.messagesEl ? this.messagesEl : activeDocument.createElement("div");
      const cardEl = this.renderQuestionCardElement(mountHost, spec, async (ans) => {
        liveQuestionState.answered = true;
        const isMultiQ = Array.isArray(spec.questions) && spec.questions.length > 1;
        const answerText = isMultiQ
          ? [ans.selected.join("；"), ans.note].filter(Boolean).join("；")
          : [ans.selected.join("、"), ans.note].filter(Boolean).join(" · ");
        liveQuestionState.answerSummary = ans.skipped ? tr("Skipped", "已跳过") : answerText;
        liveController.finishStep("live-question", {
          status: "done",
          outputPreview: liveQuestionState.answerSummary
        });
        if (runCtx.questionCardEl === cardEl) {
          runCtx.questionCardEl = null;
        }
        if (ans.skipped) {
          return;
        }

        // Mid-turn selection while CLI/run is still active: stop remaining turn & auto-resume same sessionId
        if (isRunCurrent()) {
          runCtx.runToken = -1;
          this.activeRunsByConv.delete(conv.id);
          runCtx.cleanupTimers();
          const snap = liveController.getSnapshot();
          liveController.destroy();

          if (runCtx.pendingQuestionReject) {
            try {
              runCtx.pendingQuestionReject();
            } catch (_) { /* The question may already have settled. */ }
            runCtx.pendingQuestionReject = null;
          }
          if (runCtx.abortController) {
            try {
              runCtx.abortController.abort();
            } catch (_) { /* Continue tearing down the remaining resources. */ }
            runCtx.abortController = null;
          }
          if (runCtx.child) {
            try {
              runCtx.child.kill();
            } catch (_) { /* The process may already have exited. */ }
            runCtx.child = null;
          }

          const cleanPartial = parseQuestionBlocksFromText(latestStreamText).cleanText.trim();
          conv.updatedAt = Date.now();
          conv.messages.push({
            role: "assistant",
            content: cleanPartial || tr("Choose an option below.", "请在下方选项卡片中确认："),
            reasoning: snap.reasoning || "",
            toolTrace: snap.toolTrace || [],
            questionSpec: spec,
            questionAnswered: true,
            questionAnswerSummary: answerText
          });
          runCtx.questionCardEl = null;

          this.syncBusyUiForCurrentConv();
          await this.plugin.saveSettings();

          const followUpText = isMultiQ
            ? tr("My answers to the {0} questions are\n{1}", "针对以上 {0} 个问题，我的选择如下：\n{1}", spec.questions.length, answerText)
            : tr("For “{0}”, my choice is {1}", "针对「{0}」，我的选择是：{1}", spec.question, answerText);
          await this.executeTurnPayload({
            convId: conv.id,
            context,
            vendorId,
            rawPrompt: followUpText,
            effectivePrompt: followUpText,
            attachments: []
          });
        }
      });
      cardEl.classList.add("is-live-question");
      liveQuestionState.cardEl = cardEl;
      runCtx.questionCardEl = cardEl;

      if (viewingThisConv && this.messagesEl && this.messagesEl.isConnected) {
        this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
      }
    };

    const checkDiskPendingQuestion = () => {
      if (!isRunCurrent() || !runCtx.child || liveQuestionState.spec || !conv.sessionId) return;
      try {
        if (vendorId === "codex") {
          const polledSpec = extractLatestCodexTurnQuestion(conv.sessionId);
          if (polledSpec) {
            presentLiveQuestion(polledSpec, { fromDiskPoll: true, haltCliForUserChoice: true });
          }
        } else if (
          vendorId === "antigravity" &&
          context.cfg.mode === "cli"
        ) {
          const pending = extractLatestAgyPendingQuestion(conv.sessionId, turnStartMs);
          if (pending && pending.spec) {
            presentLiveQuestion(pending.spec, {
              fromDiskPoll: true,
              haltCliForUserChoice: true,
              assistantText: pending.content || ""
            });
          }
        }
      } catch (_) { /* The transcript may still be flushing. Retry on the next change. */ }
    };

    const ensureDiskQuestionWatcher = () => {
      if (!isRunCurrent() || !runCtx.child || !conv.sessionId || liveTranscriptWatcher) return;
      let targetPath = "";
      if (vendorId === "codex") {
        targetPath = findCodexRolloutPathBySessionId(conv.sessionId);
      } else if (
        vendorId === "antigravity" &&
        context.cfg.mode === "cli"
      ) {
        targetPath = findAgyTranscriptPathBySessionId(conv.sessionId);
      }
      if (!targetPath || targetPath === watchedTargetPath || !fs.existsSync(targetPath)) return;
      stopQuestionWatcher();
      watchedTargetPath = targetPath;
      try {
        liveTranscriptWatcher = fs.watch(targetPath, () => {
          if (watchDebounceTimer) window.clearTimeout(watchDebounceTimer);
          watchDebounceTimer = window.setTimeout(() => {
            watchDebounceTimer = null;
            checkDiskPendingQuestion();
          }, 25);
        });
      } catch (_) {
        liveTranscriptWatcher = null;
      }
    };

    const flushStreamUi = () => {
      streamRenderTimer = null;
      if (!isRunCurrent()) return;
      if (!latestStreamText) return;
      const { cleanText, questionSpec: streamQuestionSpec } = parseQuestionBlocksFromText(latestStreamText);
      if (streamQuestionSpec) {
        presentLiveQuestion(streamQuestionSpec);
      }
      if (!cleanText) {
        liveStreamEl.classList.add("is-hidden");
        return;
      }
      liveStreamEl.classList.remove("is-hidden");
      void renderPlainChatText(liveStreamBodyEl, cleanText);
      if (liveStreamEl.isConnected && this.messagesEl && this.messagesEl.isConnected) {
        const nearBottom = this.messagesEl.scrollHeight - this.messagesEl.scrollTop - this.messagesEl.clientHeight < 100;
        if (nearBottom) {
          this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
        }
      }
    };

    const onStreamDelta = (fullText) => {
      if (!isRunCurrent()) return;
      const next = String(fullText || "");
      if (!next) return;
      if (!firstTokenMs) firstTokenMs = Date.now();
      latestStreamText = next;
      if (!streamRenderTimer) {
        streamRenderTimer = window.setTimeout(flushStreamUi, 75);
      }
    };

    liveMeterTimer = window.setInterval(() => {
      if (!isRunCurrent()) return;
      const now = Date.now();
      if (this.isViewingConv(conv.id, vendorId)) {
        const outEst = latestStreamText ? estimateTokensFromText(latestStreamText) : 0;
        const baseCtxIn = prevTelemetry && prevTelemetry.ctxUsed > 0 ? prevTelemetry.ctxUsed : estInputTok;
        this.updateTelemetryDisplay(
          buildTurnTelemetry({
            vendorId,
            modelId: profile.modelId,
            codexCatalog: this.codexModels,
            inputTokens: baseCtxIn,
            cacheReadTokens: 0,
            cacheIncludedInInput: false,
            outputTokens: outEst,
            startMs: turnStartMs,
            firstTokenMs,
            endMs: now,
            estimated: true
          })
        );
      }
      liveController.tick(now);

      pollTickCount++;
      ensureDiskQuestionWatcher();
      if (pollTickCount % (liveTranscriptWatcher ? 8 : 3) === 0) checkDiskPendingQuestion();
    }, 250);

    const setLiveStatus = (text) => {
      if (!isRunCurrent()) return;
      liveController.setStatus(text);
    };

    const liveHooks = {
      runCtx,
      setStatus: setLiveStatus,
      startStep: (spec) => {
        if (isRunCurrent()) liveController.startStep(spec);
      },
      updateStep: (id, patch) => {
        if (isRunCurrent()) liveController.updateStep(id, patch);
      },
      finishStep: (id, patch) => {
        if (isRunCurrent()) liveController.finishStep(id, patch);
      },
      finishAllRunning: (status) => {
        if (isRunCurrent()) liveController.finishAllRunning(status);
      },
      addStep: (spec) => {
        if (isRunCurrent()) liveController.addStep(spec);
      },
      appendReasoning: (delta, opts) => {
        if (isRunCurrent()) liveController.appendReasoning(delta, opts);
      },
      onQuestion: (spec, opts) => {
        if (isRunCurrent()) presentLiveQuestion(spec, opts);
      }
    };

    let shouldAnimateFinal = false;
    let finalQuestionSpec = null;
    try {
      this.updateControlsDisplay();
      await this.plugin.saveSettings();
      if (!isRunCurrent()) return;
      if (this.isViewingConv(conv.id, vendorId)) await this.renderMessages();
      if (!isRunCurrent()) return;
      const note = await context.note;
      if (!isRunCurrent()) return;
      if (vendorId === "claude" && conv.sessionId) {
        if (!usesCli(vendorId, context.cfg)) throw new Error(tr("Switch {0} to CLI mode", "将 {0} 切换为 CLI 模式", "Claude"));
        if (conv.sourceCwd && path.relative(context.workspacePath, conv.sourceCwd) !== "") {
          throw new Error(tr("Switch to this folder · {0}", "切到当前目录 · {0}", conv.sourceCwd));
        }
      }
      await this.prepareTurn(vendorId, context, runCtx, effectivePrompt);
      if (!isRunCurrent()) return;
      const activeCtx = this.plugin.settings.includeActiveNote && runCtx.context.permissionMode !== "chat-only" ? note : "";
      runCtx.sources = uniqueSources(storedAttachments.map(attachmentSource));
      if (activeCtx && context.notePath) recordSource(runCtx, { path: context.notePath });
      const extraAttachText = this.formatAttachmentsAsText(attachmentsToSend);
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
          reply = await this.runCodexTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
        } else if (vendorId === "antigravity") {
          reply = await this.runAgyTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
        } else {
          reply = await this.runKimiTurn(conv, effectivePrompt + extraAttachText + activeCtx, tempImageFiles, setLiveStatus, onStreamDelta, turnStartMs, liveHooks);
        }
      } else if (vendorId === "claude") {
        if (context.cfg.mode === "cli") {
          reply = await this.runClaudeTurn(conv, effectivePrompt + extraAttachText + activeCtx, setLiveStatus, onStreamDelta, liveHooks);
        } else {
          reply = await this.runAnthropicTurn(conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
        }
      } else {
        reply = await this.runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachmentsToSend, setLiveStatus, turnStartMs, liveHooks);
      }

      if (!isRunCurrent()) return;

      const turnEndMs = Date.now();
      if (!reply.telemetry) {
        const outTok = estimateTokensFromText(reply.content || "");
        reply.telemetry = buildTurnTelemetry({
          vendorId,
          modelId: profile.modelId,
          codexCatalog: this.codexModels,
          inputTokens: estInputTok,
          cacheReadTokens: 0,
          cacheIncludedInInput: false,
          outputTokens: outTok,
          startMs: turnStartMs,
          firstTokenMs,
          endMs: turnEndMs,
          estimated: true
        });
      }

      if (reply.isErrorReply || AGY_ERROR.test(reply.content || "")) {
        conv._lastLocalErrorAt = Date.now();
      } else if (!latestStreamText) {
        shouldAnimateFinal = true;
      }
      finalQuestionSpec =
        reply.questionSpec || liveQuestionState.spec || parseQuestionBlocksFromText(reply.content || "").questionSpec || null;
      conv.telemetry = reply.telemetry;
      conv.updatedAt = turnEndMs;
      conv.messages.push({
        role: "assistant",
        content: reply.content || (finalQuestionSpec ? tr("Choose an option below.", "请在下方选项卡片中确认：") : tr("(No text output)", "(无文本输出)")),
        reasoning: reply.reasoning || "",
        sources: uniqueSources(runCtx.sources || []),
        toolTrace: reply.toolTrace || [],
        telemetry: reply.telemetry,
        ...(finalQuestionSpec ? { questionSpec: finalQuestionSpec } : {}),
        ...(finalQuestionSpec && liveQuestionState.answered
          ? {
              questionAnswered: true,
              questionAnswerSummary: liveQuestionState.answerSummary
            }
          : {})
      });
      await this.plugin.saveSettings();
    } catch (err) {
      if (!isRunCurrent()) return;
      const msg = err && err.message ? err.message : String(err);
      conv._lastLocalErrorAt = Date.now();
      conv.messages.push({
        role: "assistant",
        content: tr("**Run failed**: {0}", "**执行失败**：{0}", msg)
      });
      await this.plugin.saveSettings();
    } finally {
      runCtx.cleanupTimers();
      liveController.destroy();
      if (isRunCurrent()) {
        runCtx.child = null;
        runCtx.abortController = null;
        runCtx.pendingQuestionReject = null;
        runCtx.questionCardEl = null;
        this.activeRunsByConv.delete(conv.id);

        const pendingQueue = this.getQueueForConv(conv.id);
        const awaitingQuestion = Boolean(finalQuestionSpec && !liveQuestionState.answered);
        if (awaitingQuestion) {
          if (pendingQueue.length > 0) {
            if (!this.queuePausedByConv) this.queuePausedByConv = new Map();
            this.queuePausedByConv.set(conv.id, true);
            this.renderQueueTray();
            this.syncHeaderSyncIndicators();
          }
          if (this.isViewingConv(conv.id, vendorId)) this.startLiveSessionSync();
        } else if (!runCtx.userAborted && pendingQueue.length > 0) {
          // Leave the item in the queue until dispatch. A stop or a new send cannot lose it.
          const dTimer = window.setTimeout(() => {
            this.queueDrainTimersByConv.delete(conv.id);
            if (!this._closed && !this.queuePausedByConv.get(conv.id)) void this.resumeQueueForConv(conv.id);
          }, 45);
          this.queueDrainTimersByConv.set(conv.id, dTimer);
        } else {
          if (this.isViewingConv(conv.id, vendorId)) this.startLiveSessionSync();
        }
        this.updateControlsDisplay();
        if (this.isViewingConv(conv.id, vendorId)) {
          await this.renderMessages({ animateLastAssistant: shouldAnimateFinal });
        }
      }
    }
  }

  spawnCliCommand(bin, args, cwd, stdinText, onStdoutLine, onStderrLine, runCtx = null) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env };
      if (process.platform === "win32") {
        const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        const extraDirs = [
          path.join(localAppData, "agy", "bin"),
          path.join(os.homedir(), ".kimi-code", "bin"),
          path.join(os.homedir(), ".local", "bin")
        ];
        const sep = ";";
        const curParts = (env.PATH || env.Path || "").split(sep).filter(Boolean);
        for (const d of extraDirs) {
          if (fs.existsSync(d) && !curParts.some((p) => p.toLowerCase() === d.toLowerCase())) {
            curParts.unshift(d);
          }
        }
        env.PATH = curParts.join(sep);
      }
      const launch = cliLaunch(bin, args, env);
      const child = spawn(launch.bin, launch.args, {
        cwd,
        env,
        shell: false,
        windowsVerbatimArguments: !!launch.windowsVerbatimArguments,
        windowsHide: true
      });
      if (runCtx) {
        runCtx.child = child;
      } else {
        this.activeChild = child;
      }
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");

      let stdout = "";
      let stderr = "";
      let lineBuf = "";
      let errBuf = "";

      child.stdout.on("data", (chunk) => {
        const text = chunk;
        stdout += text;
        if (onStdoutLine) {
          lineBuf += text;
          const lines = lineBuf.split(/\r?\n/);
          lineBuf = lines.pop() || "";
          for (const l of lines) {
            if (l.trim()) onStdoutLine(l);
          }
        }
      });
      child.stderr.on("data", (chunk) => {
        const text = chunk;
        stderr += text;
        if (onStderrLine) {
          errBuf += text;
          const lines = errBuf.split(/\r?\n/);
          errBuf = lines.pop() || "";
          for (const l of lines) {
            if (l.trim()) onStderrLine(l);
          }
        }
      });
      child.on("error", (err) => reject(err));
      child.on("close", (code) => {
        if (onStdoutLine && lineBuf.trim()) {
          onStdoutLine(lineBuf);
        }
        if (onStderrLine && errBuf.trim()) {
          onStderrLine(errBuf);
        }
        if (runCtx) {
          if (runCtx.child === child) runCtx.child = null;
        } else if (this.activeChild === child) {
          this.activeChild = null;
        }
        resolve({ code, stdout, stderr });
      });

      if (stdinText !== undefined && child.stdin) {
        child.stdin.write(stdinText, "utf8");
        child.stdin.end();
      }
    });
  }

  async runCodexTurn(conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
    const { cfg, workspacePath, profile, permissionMode } = liveHooks.runCtx.context;
    const bin = resolveCodexBinary(cfg.cliPath);
    const tmpOut = path.join(os.tmpdir(), `obsidian-codex-${Date.now()}-${liveHooks.runCtx.runToken}-${Math.random().toString(36).slice(2)}.txt`);

    const args = buildCodexArgs({
      workspacePath,
      sessionId: conv.sessionId,
      model: cfg.model ? profile.modelId : "",
      reasoningEffort: profile.effectiveEffort || "",
      fastMode: profile.supportsFastMode ? profile.fastMode : null,
      fastTierId: profile.fastTierId,
      permissionMode,
      imagePaths,
      tmpOut
    });

    let finalText = "";
    let lastError = "";
    let turnFailure = "";
    let capturedQuestion = null;
    let firstTokenMs = 0;
    let turnUsage = null;
    const trace = [];
    const reasoningParts = [];
    const seenReasoningById = new Map();
    let anonymousStepSeq = 0;

    const resolveCodexStepId = (item) => {
      if (item && item.id) return `codex:${item.id}`;
      return `codex:anon-${++anonymousStepSeq}`;
    };

    const handleLine = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (_) {
        return;
      }
      // With --json, stderr also contains warnings on successful turns.
      // An error may be retried, whereas turn.failed is terminal.
      if (ev.type === "error") {
        lastError = String(ev.message || ev.error?.message || "").trim() || lastError;
      } else if (ev.type === "turn.failed") {
        turnFailure = String(ev.error?.message || ev.message || "").trim() || lastError || tr("Codex turn failed", "Codex 本轮执行失败");
      } else if (ev.type === "thread.started" && ev.thread_id) {
        conv.sessionId = ev.thread_id;
        conv.sourceCwd = workspacePath;
        if (liveHooks) {
          liveHooks.addStep({
            id: "codex-thread",
            kind: "plan",
            title: tr("Codex session connected", "Codex 会话已连接"),
            detail: String(ev.thread_id).slice(0, 8),
            status: "done"
          });
        }
      } else if (ev.type === "turn.started") {
        setLiveStatus(tr("Codex is planning…", "Codex 正在思考与规划…"));
        if (liveHooks) {
          liveHooks.startStep({ id: "codex-plan", kind: "plan", title: tr("Analyze task and plan steps", "分析任务与规划步骤") });
        }
      } else if (ev.type === "turn.completed" && ev.usage) {
        turnUsage = ev.usage;
        if (liveHooks) liveHooks.finishAllRunning("done");
      } else if (ev.type === "item.started" && ev.item) {
        if (liveHooks) liveHooks.finishStep("codex-plan", { status: "done" });
        const stepId = resolveCodexStepId(ev.item);
        if (ev.item.type === "command_execution" && ev.item.command) {
          setLiveStatus(tr("Run command: {0}", "执行命令：{0}", String(ev.item.command).slice(0, 42)));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: "command",
              title: tr("Run command", "执行命令"),
              detail: String(ev.item.command)
            });
          }
        } else if (ev.item.type === "file_change") {
          const summary = extractCodexFileChangeSummary(ev.item);
          setLiveStatus(tr("Edit file: {0}", "修改文件：{0}", summary.slice(0, 40)));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: "file",
              title: tr("Edit file", "修改文件"),
              detail: summary
            });
          }
        } else if (ev.item.type === "reasoning") {
          setLiveStatus(tr("Reasoning…", "正在深度推理…"));
        } else {
          const tcQuestion = extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
          const inlineSpec =
            tcQuestion ||
            (Array.isArray(ev.item.questions) && ev.item.questions.length > 0
              ? normalizeQuestionSpec({ questions: ev.item.questions })
              : null);
          if (inlineSpec) {
            capturedQuestion = inlineSpec;
            if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(inlineSpec, { haltCliForUserChoice: true });
          } else if (ev.item.type && ev.item.type !== "agent_message" && ev.item.type !== "user_message") {
            const label = ev.item.tool || ev.item.name || formatAgyToolLabel(ev.item.type);
            const detail = formatToolArgsPreview(ev.item.arguments || ev.item.query || ev.item.input || ev.item.command || "");
            setLiveStatus(tr("Run: {0}", "执行：{0}", String(label).slice(0, 36)));
            if (liveHooks) {
              liveHooks.startStep({
                id: stepId,
                kind: inferLiveStepKind(ev.item.type),
                title: label,
                detail
              });
            }
          }
        }
      } else if (ev.type === "item.updated" && ev.item) {
        const updSpec =
          (Array.isArray(ev.item.questions) && ev.item.questions.length > 0
            ? normalizeQuestionSpec({ questions: ev.item.questions })
            : null) ||
          extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
        if (updSpec) {
          capturedQuestion = updSpec;
          if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(updSpec, { haltCliForUserChoice: true });
        }
        if (ev.item.type === "reasoning") {
          const rKey = ev.item.id || "default";
          const nextText = typeof ev.item.text === "string" ? ev.item.text : "";
          const deltaText = typeof ev.delta === "string" ? ev.delta : "";
          if (nextText) {
            const prevLen = seenReasoningById.get(rKey) || 0;
            const added = nextText.length > prevLen ? nextText.slice(prevLen) : "";
            seenReasoningById.set(rKey, nextText.length);
            if (added && liveHooks) liveHooks.appendReasoning(added);
          } else if (deltaText && liveHooks) {
            liveHooks.appendReasoning(deltaText);
          }
        } else if (ev.item.type === "agent_message" && ev.item.text) {
          if (!firstTokenMs) firstTokenMs = Date.now();
          finalText = ev.item.text;
          if (onStreamDelta) onStreamDelta(finalText);
        }
      } else if (ev.type === "item.completed" && ev.item) {
        if (liveHooks) liveHooks.finishStep("codex-plan", { status: "done" });
        const stepId = resolveCodexStepId(ev.item);
        const doneTcQuestion = extractQuestionFromToolCall(ev.item.tool || ev.item.name, ev.item.arguments || ev.item.input);
        if (ev.item.type === "agent_message" && ev.item.text) {
          if (!firstTokenMs) firstTokenMs = Date.now();
          finalText = ev.item.text;
          if (onStreamDelta) onStreamDelta(finalText);
          setLiveStatus(tr("Codex is responding…", "Codex 正在输出回复…"));
          if (liveHooks) liveHooks.finishAllRunning("done");
        } else if (doneTcQuestion || (Array.isArray(ev.item.questions) && ev.item.questions.length > 0)) {
          const spec = doneTcQuestion || normalizeQuestionSpec({ questions: ev.item.questions });
          if (spec) {
            capturedQuestion = spec;
            if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(spec, { haltCliForUserChoice: true });
          }
        } else if (ev.item.type === "reasoning" && ev.item.text) {
          reasoningParts.push(ev.item.text);
          const rKey = ev.item.id || "default";
          const prevLen = seenReasoningById.get(rKey) || 0;
          const tail = ev.item.text.length > prevLen ? ev.item.text.slice(prevLen) : "";
          seenReasoningById.set(rKey, ev.item.text.length);
          if (liveHooks && (tail || prevLen === 0)) {
            liveHooks.appendReasoning(`${tail || ev.item.text}\n\n`);
          }
        } else if (ev.item.type === "command_execution" && ev.item.command) {
          trace.push(tr("Command: {0}", "执行命令: {0}", ev.item.command));
          const exitCode = typeof ev.item.exit_code === "number" ? ev.item.exit_code : 0;
          const outRaw = ev.item.aggregated_output || ev.item.output || "";
          const outPreview = outRaw
            ? formatToolResultPreview(String(outRaw))
            : exitCode !== 0
            ? tr("Exit code {0}", "退出码 {0}", exitCode)
            : "";
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: exitCode !== 0 ? "error" : "done",
              title: tr("Run command", "执行命令"),
              detail: String(ev.item.command),
              outputPreview: outPreview
            });
          }
        } else if (ev.item.type === "file_change") {
          const summary = extractCodexFileChangeSummary(ev.item);
          trace.push(tr("File changes: {0}", "文件修改: {0}", summary));
          setLiveStatus(tr("File changes complete", "已完成文件修改…"));
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: "done",
              title: tr("Edit file", "修改文件"),
              detail: summary
            });
          }
        } else if (ev.item.type && ev.item.type !== "user_message") {
          const label = ev.item.tool || ev.item.name || formatAgyToolLabel(ev.item.type);
          const detail = formatToolArgsPreview(ev.item.arguments || ev.item.query || ev.item.input || "");
          trace.push(`${label}${detail ? `: ${detail}` : ""}`);
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: ev.item.error ? "error" : "done",
              title: label,
              detail,
              outputPreview: ev.item.error ? formatToolResultPreview(ev.item.error) : ""
            });
          }
        }
      }
    };

    const res = await this.spawnCliCommand(
      bin,
      args,
      workspacePath,
      maybeAppendCliQuestionProtocol(promptText),
      handleLine,
      undefined,
      liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null
    );
    const endMs = Date.now();

    if (fs.existsSync(tmpOut)) {
      try {
        const fromFile = fs.readFileSync(tmpOut, "utf8").trim();
        if (fromFile) finalText = fromFile;
        fs.unlinkSync(tmpOut);
      } catch (_) { /* Temporary files may already have been removed. */ }
    }

    if (!capturedQuestion && !parseQuestionBlocksFromText(finalText).questionSpec && conv.sessionId) {
      capturedQuestion = extractLatestCodexTurnQuestion(conv.sessionId);
    }

    let telemetry = null;
    if (conv.sessionId) {
      const rolloutPath = findCodexRolloutPathBySessionId(conv.sessionId);
      if (rolloutPath) {
        conv.sourceFile = rolloutPath;
        const snap = readCodexSessionSnapshot(rolloutPath, 8, this.codexModels, this._codexLog);
        if (snap && snap.telemetry) {
          telemetry = snap.telemetry;
        }
      }
    }
    if (turnUsage) {
      const reportedCtxMax = telemetry ? telemetry.ctxMax : 0;
      telemetry = buildTurnTelemetry({
        vendorId: "codex",
        modelId: profile.modelId,
        codexCatalog: this.codexModels,
        inputTokens: Number(turnUsage.input_tokens || 0),
        cacheReadTokens: Number(turnUsage.cached_input_tokens || 0),
        cacheIncludedInInput: true,
        outputTokens: Number(turnUsage.output_tokens || 0),
        reasoningTokens: Number(turnUsage.reasoning_output_tokens || 0),
        contextWindow: reportedCtxMax,
        startMs: turnStartMs,
        firstTokenMs,
        endMs,
        estimated: false
      });
    } else if (telemetry) {
      telemetry.durationSec = Math.max(0.05, (endMs - turnStartMs) / 1000);
      if (telemetry.outputTokens > 0) {
        telemetry.outTokPerSec = Math.min(9999, telemetry.outputTokens / telemetry.durationSec);
      }
    }

    if (turnFailure || (res.code !== 0 && !capturedQuestion)) {
      throw new Error(turnFailure || lastError || res.stderr.trim() || tr("Codex exited with code {0}", "Codex 退出码 {0}", res.code));
    }
    if (!finalText && !capturedQuestion) finalText = tr("(Codex returned no text)", "(Codex 未返回文本)");

    return {
      content: finalText,
      reasoning: reasoningParts.join("\n\n").trim(),
      toolTrace: trace,
      telemetry,
      questionSpec: capturedQuestion || null
    };
  }

  async runAgyTurn(conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
    const { cfg, workspacePath, profile, permissionMode } = liveHooks.runCtx.context;
    const bin = resolveAgyBinary(cfg.cliPath);

    let finalPrompt = maybeAppendCliQuestionProtocol(promptText);
    if (Array.isArray(imagePaths) && imagePaths.length > 0) {
      const imgList = imagePaths.map((p, idx) => tr("- Image {0}: {1}", "- 图片 {0}: {1}", idx + 1, p)).join("\n");
      finalPrompt += tr("\n\n[Local paths of attached images. Inspect as needed.]\n{0}", "\n\n[附件本地图片路径，请按需查看分析]\n{0}", imgList);
    }

    const args = buildAgyArgs({
      prompt: finalPrompt,
      model: cfg.model ? profile.modelId : "",
      reasoningEffort: profile.effectiveEffort || "",
      permissionMode,
      sessionId: conv.sessionId || "",
      outputFormat: "stream-json"
    });

    let finalText = "";
    let deltaText = "";
    let errorDetail = "";
    let capturedQuestion = null;
    let firstTokenMs = 0;
    let resultUsage = null;
    const hadSessionId = Boolean(conv.sessionId);
    const reasoningParts = [];
    const trace = [];
    const recordedTraceKeys = new Set();

    const handleLine = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (_) {
        return;
      }
      if (ev.conversation_id) {
        conv.sessionId = ev.conversation_id;
        conv.sourceCwd = workspacePath;
      }
      if (ev.error) {
        const msg = typeof ev.error === "string" ? ev.error : ev.error.message || JSON.stringify(ev.error);
        if (msg) errorDetail = msg;
      }
      if (ev.event === "init") {
        setLiveStatus(tr("Gemini CLI connected. Planning…", "Gemini CLI 已连接，正在规划…"));
        if (liveHooks) {
          liveHooks.addStep({
            id: "agy-init",
            kind: "plan",
            title: tr("Antigravity CLI connected", "Antigravity CLI 已连接"),
            detail: ev.conversation_id ? String(ev.conversation_id).slice(0, 8) : "",
            status: "done"
          });
        }
      } else if (ev.event === "step_update" && ev.step_update) {
        const su = ev.step_update;
        if (su.error) {
          const em = typeof su.error === "string" ? su.error : su.error.message || JSON.stringify(su.error);
          if (em) errorDetail = em;
        }
        const suSpec =
          (Array.isArray(su.questions) && su.questions.length > 0
            ? normalizeQuestionSpec({ questions: su.questions })
            : null) ||
          extractQuestionFromToolCall(su.tool_name || su.step_type, su.args || su.input || su);
        if (suSpec) {
          capturedQuestion = suSpec;
          if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(suSpec, { haltCliForUserChoice: true });
        }
        if (su.step_type === "agent_response") {
          if (su.text_delta) {
            if (!firstTokenMs) firstTokenMs = Date.now();
            deltaText += su.text_delta;
            if (onStreamDelta) onStreamDelta(deltaText);
          }
          setLiveStatus(tr("Gemini is responding…", "Gemini 正在生成回复…"));
          if (liveHooks) liveHooks.finishAllRunning("done");
        } else if (su.step_type && /think|reason/i.test(su.step_type)) {
          if (su.text_delta) {
            reasoningParts.push(su.text_delta);
            if (liveHooks) liveHooks.appendReasoning(su.text_delta);
          }
          setLiveStatus(tr("Gemini is reasoning…", "Gemini 正在深度思考…"));
        } else if (su.step_type) {
          const rawName = su.tool_name || su.step_type;
          const label = formatAgyToolLabel(rawName);
          const rawTitle = su.title && su.title !== su.step_type ? String(su.title) : "";
          const rawDetail = rawTitle || su.detail || su.summary || "";
          const stepId = `agy:${su.step_id || su.id || `${su.step_type}:${rawTitle}`}`;
          const stUpper = String(su.state || "").toUpperCase();
          if (stUpper === "DONE" || stUpper === "COMPLETED") {
            const traceEntry = rawDetail ? `${label}: ${rawDetail}` : label;
            if (!recordedTraceKeys.has(stepId)) {
              recordedTraceKeys.add(stepId);
              trace.push(traceEntry);
            }
            if (liveHooks) {
              liveHooks.finishStep(stepId, {
                status: "done",
                title: label,
                detail: rawDetail
              });
            }
          } else if (stUpper === "ERROR" || stUpper === "FAILED") {
            const errStr = su.error ? String(su.error) : rawDetail;
            if (!recordedTraceKeys.has(stepId)) {
              recordedTraceKeys.add(stepId);
              trace.push(tr("{0} (failed{1})", "{0} (失败{1})", label, errStr ? `: ${errStr}` : ""));
            }
            if (liveHooks) {
              liveHooks.finishStep(stepId, {
                status: "error",
                title: label,
                detail: errStr
              });
            }
          } else {
            setLiveStatus(tr("Run: {0}", "执行：{0}", String(rawDetail || label).slice(0, 40)));
            if (liveHooks) {
              liveHooks.startStep({
                id: stepId,
                kind: inferLiveStepKind(rawName),
                title: label,
                detail: rawDetail
              });
            }
          }
        }
      } else if (ev.event === "result" && ev.result) {
        if (ev.result.conversation_id) {
          conv.sessionId = ev.result.conversation_id;
        }
        if (ev.result.usage || ev.usage) {
          resultUsage = ev.result.usage || ev.usage;
        }
        if (ev.result.response) {
          finalText = String(ev.result.response);
        }
        const rErr = ev.result.error || ev.result.message;
        if (rErr) {
          const em = typeof rErr === "string" ? rErr : rErr.message || JSON.stringify(rErr);
          if (em) errorDetail = em;
        }
        if (liveHooks) {
          const failed = ev.result.status && ev.result.status !== "SUCCESS";
          liveHooks.finishAllRunning(failed ? "error" : "done");
        }
        if (ev.result.status && ev.result.status !== "SUCCESS" && !finalText) {
          const extra = errorDetail ? tr(" ({0})", "（{0}）", errorDetail) : "";
          const hint = hadSessionId
            ? tr("\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.", "\n提示：若当前绑定会话正在桌面端运行，侧栏会自动实时同步桌面端写入内容；如需在侧栏独立发问，请点右上角「+」新建会话。")
            : "";
          finalText = tr("Antigravity status: {0}{1}{2}", "Antigravity 执行状态: {0}{1}{2}", ev.result.status, extra, hint);
        }
      }
    };

    const res = await this.spawnCliCommand(
      bin,
      args,
      workspacePath,
      undefined,
      handleLine,
      undefined,
      liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null
    );
    const endMs = Date.now();
    const content = (finalText || deltaText).trim();

    let telemetry = null;
    if (conv.sessionId) {
      const tPath = findAgyTranscriptPathBySessionId(conv.sessionId);
      if (tPath) {
        conv.sourceFile = tPath;
        const snap = readAgySessionSnapshot(tPath, 10, this.codexModels);
        if (snap && snap.telemetry) {
          telemetry = snap.telemetry;
        }
      }
    }
    if (!telemetry && resultUsage) {
      telemetry = buildTurnTelemetry({
        vendorId: "antigravity",
        modelId: profile.modelId,
        codexCatalog: this.codexModels,
        inputTokens: Number(resultUsage.input_tokens || resultUsage.prompt_tokens || 0),
        cacheReadTokens: Number(resultUsage.cache_read_tokens || 0),
        cacheIncludedInInput: false,
        outputTokens: Number(resultUsage.output_tokens || resultUsage.completion_tokens || 0),
        startMs: turnStartMs,
        firstTokenMs,
        endMs,
        estimated: false
      });
    }

    if (!content || AGY_ERROR.test(content)) {
      if (res.stderr && res.stderr.trim() && AGY_ERROR.test(content)) {
        return {
          content: `${content}\n\n\`\`\`text\n${res.stderr.trim().slice(0, 800)}\n\`\`\``,
          reasoning: reasoningParts.join("").trim(),
          toolTrace: trace,
          telemetry,
          isErrorReply: true,
          questionSpec: capturedQuestion || null
        };
      }
      if (!content && res.code !== 0) {
        throw new Error(res.stderr.trim() || errorDetail || tr("Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.", "Antigravity CLI 退出码 {0}（若未登录请先在终端运行 agy 完成登录）", res.code));
      }
      if (!content) {
        return {
          content: res.stdout.trim() || res.stderr.trim() || tr("(Antigravity returned no text)", "(Antigravity 未返回文本)"),
          reasoning: "",
          toolTrace: trace,
          telemetry,
          isErrorReply: true,
          questionSpec: capturedQuestion || null
        };
      }
      return {
        content,
        reasoning: reasoningParts.join("").trim(),
        toolTrace: trace,
        telemetry,
        isErrorReply: true,
        questionSpec: capturedQuestion || null
      };
    }

    return {
      content,
      reasoning: reasoningParts.join("").trim(),
      toolTrace: trace,
      telemetry,
      questionSpec: capturedQuestion || null
    };
  }

  async runKimiTurn(conv, promptText, imagePaths, setLiveStatus, onStreamDelta, turnStartMs = Date.now(), liveHooks = null) {
    const { cfg, workspacePath, profile, permissionMode: permMode } = liveHooks.runCtx.context;
    const bin = resolveKimiBinary(cfg.cliPath);
    let finalPrompt = maybeAppendCliQuestionProtocol(promptText);
    if (permMode === "chat-only" || permMode === "read-only") {
      finalPrompt = tr("[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}", "[约束：当前为只读/纯聊天模式，请仅读取分析，不要创建、修改或写入工作区文件]\n\n{0}", finalPrompt);
    }
    if (Array.isArray(imagePaths) && imagePaths.length > 0) {
      const imgList = imagePaths.map((p, idx) => tr("- Image {0}: {1}", "- 图片 {0}: {1}", idx + 1, p)).join("\n");
      finalPrompt += tr("\n\n[Local paths of attached images. Read as needed.]\n{0}", "\n\n[附件本地图片路径，请按需读取分析]\n{0}", imgList);
    }

    const args = buildKimiArgs({
      permissionMode: permMode,
      prompt: finalPrompt,
      model: profile.effectiveModelId || profile.modelId || "",
      sessionId: conv.sessionId || "",
      outputFormat: "stream-json"
    });

    const textChunks = [];
    const reasoningParts = [];
    const trace = [];
    let firstTokenMs = 0;
    let kimiStepSeq = 0;
    let capturedQuestion = null;
    const openToolIds = [];

    const handleLine = (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch (_) {
        return;
      }
      if (ev.role === "meta") {
        if (ev.session_id) {
          conv.sessionId = ev.session_id;
          conv.sourceCwd = workspacePath;
        }
        setLiveStatus(tr("Kimi Code CLI is analyzing the task…", "Kimi Code CLI 正在分析任务…"));
        if (liveHooks) {
          liveHooks.addStep({
            id: "kimi-meta",
            kind: "plan",
            title: tr("Kimi Code CLI connected", "Kimi Code CLI 已连接"),
            detail: ev.session_id ? String(ev.session_id).slice(0, 8) : "",
            status: "done"
          });
        }
        return;
      }
      if (ev.role === "tool") {
        const targetId = ev.tool_call_id ? `kimi:${ev.tool_call_id}` : openToolIds.shift() || `kimi:tool-${++kimiStepSeq}`;
        const outTxt = extractKimiWireText(ev.content);
        if (liveHooks) {
          liveHooks.finishStep(targetId, {
            status: ev.is_error ? "error" : "done",
            outputPreview: outTxt ? formatToolResultPreview(outTxt) : ""
          });
        }
        return;
      }
      if (ev.role === "assistant") {
        if (typeof ev.thinking === "string" && ev.thinking.trim()) {
          reasoningParts.push(ev.thinking.trim());
          setLiveStatus(tr("Kimi is reasoning…", "Kimi 正在深度思考…"));
          if (liveHooks) liveHooks.appendReasoning(`${ev.thinking.trim()}\n`);
        }
        if (Array.isArray(ev.tool_calls)) {
          for (const tc of ev.tool_calls) {
            const fn = tc && tc.function ? tc.function.name : tc && tc.name;
            if (fn) {
              let parsedArgs = tc && tc.function ? tc.function.arguments : tc && tc.arguments;
              if (typeof parsedArgs === "string") {
                try {
                  parsedArgs = JSON.parse(parsedArgs);
                } catch (_) { /* The CLI can also supply plain text arguments. */ }
              }
              const preview = formatToolArgsPreview(parsedArgs);
              const qSpec = extractQuestionFromToolCall(fn, parsedArgs);
              if (qSpec) {
                capturedQuestion = qSpec;
                if (liveHooks && liveHooks.onQuestion) liveHooks.onQuestion(qSpec, { haltCliForUserChoice: true });
              }
              const stepId = tc && tc.id ? `kimi:${tc.id}` : `kimi:tool-${++kimiStepSeq}`;
              openToolIds.push(stepId);
              setLiveStatus(tr("Kimi is using {0}", "Kimi 调用工具：{0}", formatWorkspaceToolLabel(fn)));
              trace.push(`${fn}${preview ? `(${preview})` : ""}`);
              if (liveHooks) {
                liveHooks.startStep({
                  id: stepId,
                  kind: inferLiveStepKind(fn),
                  title: formatWorkspaceToolLabel(fn),
                  detail: preview
                });
              }
            }
          }
        }
        const txt = extractKimiWireText(ev.content);
        if (txt) {
          if (txt.startsWith("UserPromptSubmit hook\n\nA UserPromptSubmit hook failed to execute")) {
            return;
          }
          if (!firstTokenMs) firstTokenMs = Date.now();
          textChunks.push(txt);
          if (onStreamDelta) onStreamDelta(textChunks.join(""));
          setLiveStatus(tr("Kimi is responding…", "Kimi 正在输出回复…"));
          if (liveHooks) liveHooks.finishAllRunning("done");
        }
      }
    };

    const res = await this.spawnCliCommand(
      bin,
      args,
      workspacePath,
      undefined,
      handleLine,
      undefined,
      liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null
    );
    const endMs = Date.now();
    const content = textChunks.join("").trim();
    if (!content) {
      const errText = (res.stderr || res.stdout || "").trim();
      if (/login|unauthorized|auth|credential/i.test(errText)) {
        throw new Error(tr("Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.", "Kimi Code CLI 需要登录认证，请先在终端运行 \"{0} login\"，或在设置中将 Kimi 切换为 API 模式。", bin));
      }
      if (res.code !== 0) {
        throw new Error(errText || tr("Kimi CLI exited with code {0}", "Kimi CLI 退出码 {0}", res.code));
      }
      return {
        content: res.stdout.trim() || tr("(Kimi returned no text)", "(Kimi 未返回文本)"),
        reasoning: reasoningParts.join("\n\n").trim(),
        toolTrace: trace,
        questionSpec: capturedQuestion || null
      };
    }
    const telemetry = buildTurnTelemetry({
      vendorId: "kimi",
      modelId: profile.modelId,
      codexCatalog: this.codexModels,
      inputTokens: estimateTokensFromText(finalPrompt),
      outputTokens: estimateTokensFromText(content),
      startMs: turnStartMs,
      firstTokenMs,
      endMs,
      estimated: true
    });
    return {
      content,
      reasoning: reasoningParts.join("\n\n").trim(),
      toolTrace: trace,
      telemetry,
      questionSpec: capturedQuestion || null
    };
  }

  async runClaudeTurn(conv, promptText, setLiveStatus, onStreamDelta, liveHooks) {
    const { cfg, workspacePath, permissionMode } = liveHooks.runCtx.context;
    const bin = (cfg.cliPath || "claude").trim();
    const args = ["--print", "--output-format", "stream-json", "--verbose"];
    if (permissionMode === "read-only") args.push("--permission-mode", "plan");
    const sid = conv.sessionId;
    if (sid) {
      if (!CLAUDE_SESSION_ID.test(sid) || (conv.sourceFile && !isClaudeTranscript(conv.sourceFile, sid))) {
        throw new Error(tr("Source unavailable", "来源不可用"));
      }
      args.push("--resume", sid);
    }

    if (setLiveStatus) setLiveStatus(tr("Running {0} CLI…", "正在运行 {0} CLI…", bin));
    liveHooks.startStep({
      id: "claude-cli", kind: "command",
      title: tr("Run {0} CLI", "运行 {0} CLI", bin), detail: workspacePath
    });
    let result, partial = "";
    const onLine = line => {
      let event;
      try { event = JSON.parse(line); } catch (_) { return; }
      if (!event || event.parent_tool_use_id || (sid && event.session_id && event.session_id !== sid)) return;
      if (event.type === "result") result = event;
      if (event.type !== "assistant") return;
      const text = claudeText(event);
      if (!text) return;
      partial += (partial ? "\n\n" : "") + text;
      if (onStreamDelta) onStreamDelta(partial);
      if (setLiveStatus) setLiveStatus(tr("{0} CLI is responding…", "{0} CLI 正在输出…", bin));
    };
    try {
      const res = await this.spawnCliCommand(bin, args, workspacePath, maybeAppendCliQuestionProtocol(promptText),
        onLine, line => liveHooks.updateStep("claude-cli", { outputPreview: formatToolResultPreview(line) }), liveHooks.runCtx);
      if (res.code !== 0 || result?.is_error) {
        if (res.stderr.includes("not recognized") || res.stderr.includes("无法将")) {
          throw new Error(tr("Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.", "未检测到本机 CLI \"{0}\"。请安装官方 CLI，或在「设置 → Astronote」将 {1} 切换为 API 模式。", bin, "Claude"));
        }
        const reason = result?.result || result?.errors?.join?.("\n") || res.stderr.trim();
        throw new Error(reason || tr("Process exited with code {0}", "进程退出码 {0}", res.code));
      }
      if (!result || !CLAUDE_SESSION_ID.test(result.session_id) || (sid && result.session_id !== sid)) {
        throw new Error(tr("Source unavailable", "来源不可用"));
      }
      const content = String(result.result || partial).trim();
      if (!content) throw new Error(tr("The provider returned an empty response", "接口返回内容为空"));
      if (!liveHooks.runCtx.userAborted && liveHooks.runCtx.runToken !== -1) {
        conv.sessionId = result.session_id;
        conv.sourceCwd = workspacePath;
      }
      liveHooks.finishStep("claude-cli", { status: "done" });
      return { content, reasoning: "", toolTrace: [] };
    } catch (err) {
      liveHooks.finishStep("claude-cli", { status: "error", outputPreview: err.message });
      if (err.code === "ENOENT") throw new Error(
        tr("Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.", "未找到本机命令 \"{0}\" ({1})。请先安装官方 CLI，或在设置中切换为 API 模式。", bin, err.message)
      );
      throw err;
    }
  }

  requestWriteConfirmation(workspacePath, relPath, content, runCtx, cli = false, before = "") {
    return new Promise((resolve) => {
      const preview = content;
      const modal = new WriteApprovalModal(this.app, {
        before,
        cli,
        workspacePath,
        relPath,
        contentPreview: preview,
        onResolve: (approved) => {
          if (runCtx) runCtx.approvalModal = null;
          resolve(Boolean(approved));
        }
      });
      if (runCtx) runCtx.approvalModal = modal;
      modal.open();
    });
  }

  async executeWorkspaceTool(name, args, runCtx) {
    const { workspacePath, useObsidianVault, permissionMode } = runCtx.context;
    const configDir = this.app.vault.configDir;
    const permission = () => restrictPermission(permissionMode, this.plugin.settings.permissionMode);
    const permMode = permission();
    const stopped = () => runCtx.userAborted || runCtx.runToken === -1 || runCtx.abortController?.signal.aborted;
    if (stopped()) return { error: tr("Task stopped", "任务已停止") };

    if (permMode === "chat-only") {
      return { error: tr("Chat-only mode disables workspace file tools", "当前为纯聊天模式，工作空间文件工具已关闭") };
    }
    if (name === "write_file" && permMode === "read-only") {
      return { error: tr("Read-only mode blocks file writes", "当前为只读模式，禁止写入文件") };
    }

    if (name === "list_files") {
      const folderArg = (args && args.folder ? String(args.folder) : "").trim();
      if (folderArg) {
        const check = resolvePathInsideRoot(workspacePath, folderArg, configDir);
        if (!check.ok) return { error: check.error };
        if (useObsidianVault) {
          const folder = this.app.vault.getAbstractFileByPath(check.relPath);
          if (!folder || !Array.isArray(folder.children)) {
            return { error: tr("Folder not found: {0}", "目录不存在：{0}", check.relPath) };
          }
          return {
            entries: folder.children
              .filter(c => !protectedFolder(c.name, configDir))
              .map((c) => ({
                name: c.name,
                path: c.path,
                type: Array.isArray(c.children) ? "folder" : "file"
              }))
              .slice(0, 120)
          };
        }
        if (!fs.existsSync(check.absPath) || !fs.statSync(check.absPath).isDirectory()) {
          return { error: tr("Folder not found: {0}", "目录不存在：{0}", check.relPath) };
        }
        await verifyDiskTarget(workspacePath, check);
        const entries = (await fs.promises.readdir(check.absPath, { withFileTypes: true }))
          .filter(e => !e.isSymbolicLink() && !protectedFolder(e.name, configDir))
          .map((e) => ({
            name: e.name,
            path: `${check.relPath}/${e.name}`,
            type: e.isDirectory() ? "folder" : "file"
          }))
          .slice(0, 120);
        return { entries };
      }

      if (useObsidianVault) {
        const root = this.app.vault.getRoot();
        return {
          entries: root.children
            .filter(c => !protectedFolder(c.name, configDir))
            .map((c) => ({
              name: c.name,
              path: c.path,
              type: Array.isArray(c.children) ? "folder" : "file"
            }))
            .slice(0, 120)
        };
      }
      const entries = (await fs.promises.readdir(workspacePath, { withFileTypes: true }))
        .filter(e => !e.isSymbolicLink() && !protectedFolder(e.name, configDir))
        .map((e) => ({
          name: e.name,
          path: e.name,
          type: e.isDirectory() ? "folder" : "file"
        }))
        .slice(0, 120);
      return { entries };
    }

    if (name === "read_file") {
      const check = resolvePathInsideRoot(workspacePath, args && args.path, configDir);
      if (!check.ok) return { error: check.error };
      if (useObsidianVault) {
        const file = this.app.vault.getAbstractFileByPath(check.relPath);
        if (!file || Array.isArray(file.children)) {
          return { error: tr("File not found: {0}", "文件不存在：{0}", check.relPath) };
        }
        const text = await this.app.vault.cachedRead(file);
        recordSource(runCtx, { path: file.path });
        return {
          path: file.path,
          content: text.length > 12000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", text.slice(0, 12000)) : text
        };
      }
      if (!fs.existsSync(check.absPath) || !fs.statSync(check.absPath).isFile()) {
        return { error: tr("File not found: {0}", "文件不存在：{0}", check.relPath) };
      }
      await verifyDiskTarget(workspacePath, check);
      const text = await fs.promises.readFile(check.absPath, "utf8");
      recordSource(runCtx, { path: check.relPath, external: workspacePath });
      return {
        path: check.relPath,
        content: text.length > 12000 ? tr("{0}\n…(truncated)", "{0}\n...(已截断)", text.slice(0, 12000)) : text
      };
    }

    if (name === "search_files") {
      const q = (args && args.query ? String(args.query) : "").trim().toLowerCase();
      if (!q) return { error: tr("Enter a search term", "搜索关键词不能为空") };
      const folder = args.folder == null ? "" : String(args.folder).trim();
      const scope = folder && folder !== "." ? resolvePathInsideRoot(workspacePath, folder, configDir) : null;
      if (scope && !scope.ok) return { error: scope.error };
      const interrupted = () => stopped() || permission() === "chat-only";
      const searchStopped = () => ({ error: tr("Search stopped", "搜索已停止") });
      if (useObsidianVault) {
        const vault = this.app.vault;
        const root = scope ? vault.getAbstractFileByPath(scope.relPath) : vault.getRoot();
        if (!Array.isArray(root?.children)) return { error: tr("Folder not found: {0}", "目录不存在：{0}", folder) };
        const hits = [];
        for (const f of markdownInFolder(root, configDir, interrupted)) {
          if (f.path.split("/").some(part => protectedFolder(part, configDir))) continue;
          const titleHit = f.path.toLowerCase().includes(q);
          const body = await vault.cachedRead(f);
          if (interrupted()) return searchStopped();
          const idx = body.toLowerCase().indexOf(q);
          if (titleHit || idx >= 0) {
            const snippet =
              idx >= 0
                ? body.slice(Math.max(0, idx - 40), Math.min(body.length, idx + 140)).replace(/\s+/g, " ")
                : "";
            hits.push({ path: f.path, snippet });
            recordSource(runCtx, { path: f.path, search: true, ...(idx >= 0 ? {
              line: body.slice(0, idx).split("\n").length, excerpt: body.slice(idx, idx + 120)
            } : {}) });
            if (hits.length >= 20) break;
          }
        }
        return interrupted() ? searchStopped() : { matches: hits };
      }

      if (scope) {
        await verifyDiskTarget(workspacePath, scope);
        if (!(await fs.promises.stat(scope.absPath).catch(() => null))?.isDirectory()) {
          return { error: tr("Folder not found: {0}", "目录不存在：{0}", folder) };
        }
      }
      const hits = [];
      const walkSearch = async (dir, relBase, depth) => {
        if (depth > 5 || hits.length >= 20 || interrupted()) return;
        let entries = [];
        try {
          await verifyDiskTarget(workspacePath, { absPath: dir });
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch (_) {
          return;
        }
        for (const ent of entries) {
          if (hits.length >= 20 || stopped() || permission() === "chat-only") break;
          if (ent.isSymbolicLink()) continue;
          if (protectedFolder(ent.name, configDir) || ent.name === "node_modules") continue;
          const full = path.join(dir, ent.name);
          const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
          if (ent.isDirectory()) {
            await walkSearch(full, rel, depth + 1);
          } else if (/\.(md|txt|py|js|ts|json|yaml|yml|toml)$/i.test(ent.name)) {
            try {
              const st = await fs.promises.lstat(full);
              if (!st.isFile() || st.size > 512 * 1024 || interrupted()) continue;
              const body = await fs.promises.readFile(full, "utf8");
              if (interrupted()) return;
              const idx = body.toLowerCase().indexOf(q);
              if (rel.toLowerCase().includes(q) || idx >= 0) {
                const snippet =
                  idx >= 0
                    ? body.slice(Math.max(0, idx - 40), Math.min(body.length, idx + 140)).replace(/\s+/g, " ")
                    : "";
                hits.push({ path: rel, snippet });
                recordSource(runCtx, { path: rel, external: workspacePath, search: true, ...(idx >= 0 ? {
                  line: body.slice(0, idx).split("\n").length, excerpt: body.slice(idx, idx + 120)
                } : {}) });
              }
            } catch (_) { /* The file may have been removed during the search. */ }
          }
        }
      };
      await walkSearch(scope?.absPath || workspacePath, scope?.relPath || "", 0);
      if (stopped() || permission() === "chat-only") return { error: tr("Search stopped", "搜索已停止") };
      return { matches: hits };
    }

    if (name === "write_file") {
      const check = resolvePathInsideRoot(workspacePath, args && args.path, configDir);
      if (!check.ok) return { error: check.error };
      if (typeof args.content !== "string") return { error: tr("Missing file contents. Write canceled.", "缺少文件内容，已取消写入") };
      const content = args.content;
      const stillAllowed = () => !stopped() && permission() === permMode;
      try {
        return await writeWorkspaceChange(this, check, content, runCtx, permMode, stillAllowed);
      } catch (error) {
        return { error: error.message || String(error) };
      }
    }

    return { error: tr("Unknown tool: {0}", "未知工具：{0}", name) };
  }

  async runAnthropicTurn(conv, activeCtx, attachments, setLiveStatus, turnStartMs = Date.now(), liveHooks = null) {
    const { cfg, workspacePath, profile, permissionMode: permMode } = liveHooks.runCtx.context;
    const apiKey = getVendorKey(this.app, cfg);
    if (!apiKey) {
      throw new Error(tr("Set the Claude API key in Astronote settings.", "尚未配置 Claude 的 API Key，请点右上角齿轮设置填写。"));
    }

    const baseUrl = (cfg.baseUrl || "https://api.anthropic.com/v1").replace(/\/+$/, "");
    const model = profile.modelId;

    const sysPrompt = [
      tr("You are a research and engineering assistant working in the user's local workspace.", "你是工作在用户本地工作空间中的研究与工程助手。"),
      permMode === "chat-only" ? "" : tr("Selected workspace: {0}", "当前选定的工作空间目录：{0}", workspacePath),
      tr("File access mode: {0}", "当前文件权限模式：{0}", permMode),
      tr("Use ask_user_question to present interactive choices when a decision or confirmation is needed.", "当存在方案分支或需要向用户确认选项时，可调用 ask_user_question 工具生成交互式选项卡片。"),
      tr("Keep answers clear, accurate and concise. Preserve existing valid content when editing files.", "回答保持清晰、准确、简洁；修改文件时保留既有有效内容。"),
      activeCtx ? activeCtx : ""
    ]
      .filter(Boolean)
      .join("\n");

    const historySlice = conv.messages.slice(-14);
    const apiMessages = historySlice.map((m, idx) => {
      const isLastUser = idx === historySlice.length - 1 && m.role === "user";
      if (!isLastUser) {
        return { role: m.role, content: m.content || "" };
      }
      const extraText = this.formatAttachmentsAsText(attachments);
      const imageAtts = (attachments || []).filter((a) => a.kind === "image" && a.base64);
      if (imageAtts.length === 0) {
        return { role: "user", content: (m.content || "") + extraText };
      }
      const blocks = imageAtts.map((img) => ({
        type: "image",
        source: {
          type: "base64",
          media_type: img.mediaType || "image/png",
          data: img.base64
        }
      }));
      blocks.push({ type: "text", text: (m.content || "") + extraText });
      return { role: "user", content: blocks };
    });

    const trace = [];
    const reasoningParts = [];
    const rawTools = getAgentToolsForPermissionMode(permMode);
    const anthropicTools = rawTools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters
    }));

    const runCtx = liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null;
    const controller = new AbortController();
    if (runCtx) {
      runCtx.abortController = controller;
    } else {
      this.activeAbort = controller;
    }

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
      const roundStepId = `claude-round-${round}`;
      setLiveStatus(tr("Contacting {0}…", "正在请求 {0}…", profile.modelLabel || model));
      if (liveHooks) {
        liveHooks.startStep({
          id: roundStepId,
          kind: "plan",
          title: tr("Request from {0}", "请求 {0}", profile.modelLabel || model),
          detail: round > 0 ? tr("Tool round {0}", "第 {0} 轮工具推理", round + 1) : tr("Analyze instructions", "分析指令")
        });
      }
      const body = {
        model,
        max_tokens: 16384,
        system: sysPrompt,
        messages: apiMessages,
        thinking: { type: "adaptive" }
      };
      if (profile.effectiveEffort) {
        body.output_config = { effort: profile.effectiveEffort };
      }
      if (anthropicTools.length > 0) {
        body.tools = anthropicTools;
      }

      const res = await requestUrl({
        url: `${baseUrl}/messages`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify(body),
        throw: false
      });

      if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));

      if (res.status < 200 || res.status >= 300) {
        if (liveHooks) liveHooks.finishStep(roundStepId, { status: "error", outputPreview: `HTTP ${res.status}` });
        let errDetail = res.text || `HTTP ${res.status}`;
        try {
          const parsed = res.json || JSON.parse(res.text || "{}");
          if (parsed.error && parsed.error.message) errDetail = parsed.error.message;
        } catch (_) { /* Fall back to the HTTP response text. */ }
        throw new Error(tr("Claude API error ({0}): {1}", "Claude API 错误 ({0}): {1}", res.status, errDetail));
      }

      if (liveHooks) liveHooks.finishStep(roundStepId, { status: "done" });

      const data = res.json || JSON.parse(res.text || "{}");
      const contentBlocks = Array.isArray(data.content) ? data.content : [];
      const textParts = [];
      const toolUses = [];

      for (const blk of contentBlocks) {
        if (!blk) continue;
        if (blk.type === "thinking" && blk.thinking) {
          const tStr = String(blk.thinking);
          reasoningParts.push(tStr);
          if (liveHooks) liveHooks.appendReasoning(`${tStr}\n\n`);
        } else if (blk.type === "text" && blk.text) {
          textParts.push(String(blk.text));
        } else if (blk.type === "tool_use") {
          toolUses.push(blk);
        }
      }

      if (toolUses.length === 0) {
        const usage = data.usage || {};
        const endMs = Date.now();
        const telemetry =
          Number(usage.input_tokens || 0) > 0 || Number(usage.output_tokens || 0) > 0
            ? buildTurnTelemetry({
                vendorId: "claude",
                modelId: model,
                codexCatalog: this.codexModels,
                inputTokens: Number(usage.input_tokens || 0),
                cacheReadTokens: Number(usage.cache_read_input_tokens || 0),
                cacheIncludedInInput: false,
                outputTokens: Number(usage.output_tokens || 0),
                startMs: turnStartMs,
                endMs,
                estimated: false
              })
            : null;
        return {
          content: textParts.join("\n").trim(),
          reasoning: reasoningParts.join("\n\n").trim(),
          toolTrace: trace,
          telemetry
        };
      }

      apiMessages.push({ role: "assistant", content: contentBlocks });
      const toolResults = [];

      for (const tu of toolUses) {
        if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
        const stepId = `claude-tool-${round}-${tu.id || trace.length}`;
        if (tu.name === "ask_user_question") {
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: "question",
              title: tr("Ask user", "向用户确认"),
              detail: (tu.input && tu.input.question) || tr("Choose an option", "选项确认")
            });
          }
          const answer = await this.promptUserQuestionCard(tu.input || {}, setLiveStatus, runCtx);
          if (liveHooks) liveHooks.finishStep(stepId, { status: "done" });
          trace.push(tr("Ask user: {0}", "向用户询问：{0}", (tu.input && tu.input.question) || tr("Choose an option", "选项确认")));
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify(answer)
          });
        } else {
          const toolLabel = formatWorkspaceToolLabel(tu.name);
          const argsPreview = formatToolArgsPreview(tu.input || {});
          setLiveStatus(tr("Using tool: {0}…", "调用工具：{0}…", toolLabel));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: inferLiveStepKind(tu.name),
              title: toolLabel,
              detail: argsPreview
            });
          }
          const result = await this.executeWorkspaceTool(tu.name, tu.input || {}, runCtx);
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: result && result.error ? "error" : "done",
              outputPreview: formatToolResultPreview(result)
            });
          }
          trace.push(`${tu.name}(${JSON.stringify(tu.input || {})})`);
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            content: JSON.stringify(result)
          });
        }
      }

      apiMessages.push({ role: "user", content: toolResults });
    }

    throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
  }

  async runOpenAICompatibleTurn(vendorId, conv, activeCtx, attachments, setLiveStatus, turnStartMs = Date.now(), liveHooks = null) {
    const vendorMeta = getVendorMeta(vendorId);
    const { cfg, workspacePath, profile, permissionMode: permMode } = liveHooks.runCtx.context;
    const apiKey = getVendorKey(this.app, cfg);
    if (!apiKey && !vendorMeta.noKeyRequired) {
      throw new Error(tr("Set the {0} API key in Astronote settings.", "尚未配置 {0} 的 API Key，请点右上角齿轮设置填写。", vendorMeta.label));
    }

    const baseUrl = (cfg.baseUrl || "").replace(/\/+$/, "");
    const model =
      profile.supportsFastMode && profile.fastMode && profile.modelSpec && profile.modelSpec.fastModelId
        ? profile.modelSpec.fastModelId
        : profile.modelId;

    const sysPrompt = [
      tr("You are a research and engineering assistant working in the user's local workspace.", "你是工作在用户本地工作空间中的研究与工程助手。"),
      permMode === "chat-only" ? "" : tr("Selected workspace: {0}", "当前选定的工作空间目录：{0}", workspacePath),
      tr("File access mode: {0}", "当前文件权限模式：{0}", permMode),
      tr("Use ask_user_question to present interactive choices when the user needs to decide.", "当存在方案分支或需要用户明确选择时，可调用 ask_user_question 工具生成交互式选项卡片。"),
      tr("Keep answers clear, accurate and concise. Preserve existing valid content when editing files.", "回答保持清晰、准确、简洁；修改文件时保留既有有效内容。"),
      activeCtx ? activeCtx : ""
    ]
      .filter(Boolean)
      .join("\n");

    const historySlice = conv.messages.slice(-14);
    const apiMessages = [{ role: "system", content: sysPrompt }];
    historySlice.forEach((m, idx) => {
      const isLastUser = idx === historySlice.length - 1 && m.role === "user";
      if (!isLastUser) {
        apiMessages.push({ role: m.role, content: m.content });
        return;
      }
      const extraText = this.formatAttachmentsAsText(attachments);
      const imageAtts = (attachments || []).filter((a) => a.kind === "image" && a.dataUrl);
      if (imageAtts.length === 0) {
        apiMessages.push({ role: "user", content: (m.content || "") + extraText });
        return;
      }
      const parts = [{ type: "text", text: (m.content || "") + extraText }];
      for (const img of imageAtts) {
        parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
      }
      apiMessages.push({ role: "user", content: parts });
    });

    const trace = [];
    const reasoningParts = [];
    const tools = getAgentToolsForPermissionMode(permMode);

    const runCtx = liveHooks && liveHooks.runCtx ? liveHooks.runCtx : null;
    const controller = new AbortController();
    if (runCtx) {
      runCtx.abortController = controller;
    } else {
      this.activeAbort = controller;
    }

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
      const roundStepId = `oai-round-${round}`;
      setLiveStatus(tr("Contacting {0}…", "正在请求 {0}…", profile.modelLabel || model || vendorId));
      if (liveHooks) {
        liveHooks.startStep({
          id: roundStepId,
          kind: "plan",
          title: tr("Request from {0}", "请求 {0}", profile.modelLabel || model || vendorId),
          detail: round > 0 ? tr("Tool round {0}", "第 {0} 轮工具推理", round + 1) : tr("Analyze instructions", "分析指令")
        });
      }
      const body = {
        model,
        messages: apiMessages
      };
      if (tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      if (vendorId === "antigravity" && profile.reasoningMode === "slider" && profile.effectiveEffort) {
        body.reasoning_effort = profile.effectiveEffort;
      } else if (vendorId === "deepseek") {
        if (profile.reasoningMode === "slider") {
          if (profile.effectiveEffort === "none") {
            body.thinking = { type: "disabled" };
          } else {
            body.thinking = { type: "enabled" };
            body.reasoning_effort = profile.effectiveEffort;
          }
        } else if (profile.reasoningMode === "toggle") {
          body.thinking = { type: profile.thinkingEnabled ? "enabled" : "disabled" };
        }
      } else if (vendorId === "glm") {
        if (profile.reasoningMode === "slider") {
          body.thinking = { type: "enabled" };
          body.reasoning_effort = profile.effectiveEffort;
        } else if (profile.reasoningMode === "toggle") {
          body.thinking = { type: profile.thinkingEnabled ? "enabled" : "disabled" };
        }
      } else if (vendorId === "kimi") {
        if (profile.reasoningMode === "toggle") {
          body.thinking = { type: profile.thinkingEnabled ? "enabled" : "disabled" };
        }
      } else if (vendorId === "minimax") {
        if (profile.reasoningMode === "slider") {
          if (profile.levels && profile.levels.includes("adaptive")) {
            body.thinking = { type: profile.effectiveEffort === "none" ? "disabled" : profile.effectiveEffort };
          } else if (profile.effectiveEffort === "none") {
            body.thinking = { type: "disabled" };
          } else {
            body.thinking = { type: "enabled" };
            body.reasoning_effort = profile.effectiveEffort;
          }
        } else if (profile.reasoningMode === "toggle") {
          body.thinking = { type: profile.thinkingEnabled ? "enabled" : "disabled" };
        }
      } else if (vendorId === "qwen") {
        if (profile.reasoningMode === "toggle") {
          body.enable_thinking = Boolean(profile.thinkingEnabled);
        }
      } else if (vendorId === "doubao") {
        if (profile.reasoningMode === "toggle") {
          body.thinking = { type: profile.thinkingEnabled ? "enabled" : "disabled" };
        }
      } else if (vendorId === "grok") {
        if (profile.reasoningMode === "slider" && profile.effectiveEffort) {
          body.reasoning_effort = profile.effectiveEffort;
        }
      } else if (vendorId === "openrouter") {
        if (profile.reasoningMode === "slider" && profile.effectiveEffort) {
          body.reasoning =
            profile.effectiveEffort === "none" ? { excluded: true } : { effort: profile.effectiveEffort };
        }
      } else if (vendorId === "ollama") {
        if (profile.reasoningMode === "toggle" && !profile.thinkingEnabled) {
          body.reasoning_effort = "none";
        }
      }

      const reqHeaders = {
        "Content-Type": "application/json"
      };
      if (apiKey) {
        reqHeaders.Authorization = `Bearer ${apiKey}`;
      }
      if (vendorId === "openrouter") {
        reqHeaders["HTTP-Referer"] = "https://obsidian.md";
        reqHeaders["X-Title"] = "Astronote";
      }

      const res = await requestUrl({
        url: `${baseUrl}/chat/completions`,
        method: "POST",
        headers: reqHeaders,
        body: JSON.stringify(body),
        throw: false
      });

      if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));

      if (res.status < 200 || res.status >= 300) {
        if (liveHooks) liveHooks.finishStep(roundStepId, { status: "error", outputPreview: `HTTP ${res.status}` });
        let errDetail = res.text || `HTTP ${res.status}`;
        try {
          const parsed = res.json || JSON.parse(res.text || "{}");
          if (parsed.error && parsed.error.message) errDetail = parsed.error.message;
        } catch (_) { /* Fall back to the HTTP response text. */ }
        throw new Error(tr("API error ({0}): {1}", "API 错误 ({0}): {1}", res.status, errDetail));
      }

      if (liveHooks) liveHooks.finishStep(roundStepId, { status: "done" });

      const data = res.json || JSON.parse(res.text || "{}");
      const choice = data.choices && data.choices[0];
      if (!choice || !choice.message) {
        throw new Error(tr("The provider returned an empty response", "接口返回内容为空"));
      }

      const assistantMsg = choice.message;
      const rText = assistantMsg.reasoning_content || assistantMsg.reasoning || "";
      if (rText) {
        const rStr = String(rText);
        reasoningParts.push(rStr);
        if (liveHooks) liveHooks.appendReasoning(`${rStr}\n\n`);
      }

      const toolCalls = assistantMsg.tool_calls;
      if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
        const usage = data.usage || {};
        const inTok = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
        const cacheTok = Number(
          (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) ?? usage.cached_tokens ?? 0
        );
        const outTok = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
        const endMs = Date.now();
        const telemetry =
          inTok > 0 || outTok > 0
            ? buildTurnTelemetry({
                vendorId,
                modelId: model,
                codexCatalog: this.codexModels,
                inputTokens: inTok,
                cacheReadTokens: cacheTok,
                cacheIncludedInInput: true,
                outputTokens: outTok,
                startMs: turnStartMs,
                endMs,
                estimated: false
              })
            : null;
        return {
          content: assistantMsg.content || "",
          reasoning: reasoningParts.join("\n\n").trim(),
          toolTrace: trace,
          telemetry
        };
      }

      apiMessages.push({
        role: "assistant",
        content: assistantMsg.content || "",
        tool_calls: toolCalls
      });

      for (const tc of toolCalls) {
        if (controller.signal.aborted) throw new Error(tr("Run canceled", "已中止运行"));
        const fnName = tc.function && tc.function.name ? tc.function.name : "";
        let fnArgs = {};
        try {
          fnArgs = tc.function && tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch (_) { /* Leave arguments empty so the tool can reject missing fields. */ }
        const stepId = `oai-tool-${round}-${tc.id || trace.length}`;
        if (fnName === "ask_user_question") {
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: "question",
              title: tr("Ask user", "向用户确认"),
              detail: fnArgs.question || tr("Choose an option", "选项确认")
            });
          }
          const answer = await this.promptUserQuestionCard(fnArgs, setLiveStatus, runCtx);
          if (liveHooks) liveHooks.finishStep(stepId, { status: "done" });
          trace.push(tr("Ask user: {0}", "向用户询问：{0}", fnArgs.question || tr("Choose an option", "选项确认")));
          apiMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify(answer)
          });
        } else {
          const toolLabel = formatWorkspaceToolLabel(fnName);
          const argsPreview = formatToolArgsPreview(fnArgs);
          setLiveStatus(tr("Using tool: {0}…", "调用工具：{0}…", toolLabel));
          if (liveHooks) {
            liveHooks.startStep({
              id: stepId,
              kind: inferLiveStepKind(fnName),
              title: toolLabel,
              detail: argsPreview
            });
          }
          const result = await this.executeWorkspaceTool(fnName, fnArgs, runCtx);
          if (liveHooks) {
            liveHooks.finishStep(stepId, {
              status: result && result.error ? "error" : "done",
              outputPreview: formatToolResultPreview(result)
            });
          }
          trace.push(`${fnName}(${JSON.stringify(fnArgs)})`);
          apiMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: JSON.stringify(result)
          });
        }
      }
    }

    throw new Error(tr("Tool round limit reached", "工具调用超过最大轮次上限"));
  }
}

// Only the publisher can configure a sponsorship link, via the release manifest.
function sponsorshipPage(value) {
  if (typeof value !== "string") return null;
  try {
    const page = new URL(value);
    return page.protocol === "https:" && !page.username && !page.password ? page : null;
  } catch {
    return null;
  }
}

class MultiAISettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    if (typeof super.getSettingDefinitions === "function") return super.display();
    // Older hosts use imperative settings. Both paths share controls and storage.
    this.containerEl.empty();
    for (const group of this.getSettingDefinitions()) {
      new Setting(this.containerEl).setName(group.heading).setHeading();
      for (const item of group.items) {
        item.render(new Setting(this.containerEl).setName(item.name));
      }
    }
  }

  getSettingDefinitions() {
    const groups = [];
    const group = heading => groups.push({ type: "group", heading, items: [] });
    const add = (name, render) => {
      const current = groups.at(-1);
      current.items.push({ name, aliases: [current.heading], render });
    };
    group(tr("Astronote settings", "Astronote 设置"));

    add(tr("Interface language", "界面语言"), setting => {
      setting
        .setDesc(tr(
          "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.",
          "修改后请等待当前任务结束，再重新启用 Astronote 或重启 Obsidian。"
        ))
        .addDropdown((d) => {
          d.addOption("auto", tr("Follow Obsidian", "跟随 Obsidian"));
          for (const [code, label] of Object.entries(UI_LANGUAGES)) d.addOption(code, label);
          d.setValue(this.plugin.settings.language).onChange(async (value) => {
            this.plugin.settings.language = value;
            await this.plugin.saveSettings();
            if (resolveLanguage(value) !== uiLanguage) {
              new Notice(tr("Reload Astronote to apply the new language.", "重新启用 Astronote 后界面语言生效。"));
            }
          });
        });
    });

    // 1. Codex (OpenAI)
    group("1. Codex (OpenAI)");
    add(tr("Codex executable path", "Codex 命令路径"), setting => {
      setting
        .setDesc(tr("On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.", "Windows 上留空时优先使用 npm 安装的 codex.exe，其次使用 VS Code 扩展内置版本，再尝试 codex.cmd 或系统路径。"))
        .addText((t) =>
          t
            .setPlaceholder(tr("Detect Codex CLI automatically", "自动检测本机 Codex CLI"))
            .setValue(this.plugin.settings.vendors.codex.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.codex.cliPath = v.trim();
              await this.plugin.saveSettings();
            })
        );
    });

    // 2. Claude (Anthropic)
    group("2. Claude (Anthropic)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", "Anthropic Messages API")
            .addOption("cli", tr("Local claude CLI", "本机 claude CLI"))
            .setValue(this.plugin.settings.vendors.claude.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.claude.mode = v;
              await this.plugin.saveSettings();
            })
        );
    });
    this.addApiSettings(
      add,
      "claude",
      tr("{0} API key", "{0} API 密钥", "Anthropic"),
      tr("Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)", "Model（如 claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2）")
    );
    add(tr("claude executable path (CLI mode)", "claude CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.claude.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.claude.cliPath = v.trim() || "claude";
              await this.plugin.saveSettings();
            })
        );
    });

    // 3. Gemini (Google)
    group("3. Gemini (Google)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", tr("Gemini API (OpenAI compatible)", "Gemini API (OpenAI 兼容接口)"))
            .addOption("cli", tr("Local agy CLI", "本机 agy CLI"))
            .setValue(this.plugin.settings.vendors.antigravity.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.antigravity.mode = v;
              await this.plugin.saveSettings();
            })
        );
    });
    this.addApiSettings(add, "antigravity", tr("{0} API key", "{0} API 密钥", "Gemini"), tr("Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)", "Model（如 gemini-4-neon / gemini-4-carbon / gemini-3.8-flash）"));
    add(tr("agy executable path (CLI mode)", "agy CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.antigravity.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.antigravity.cliPath = v.trim() || "agy";
              await this.plugin.saveSettings();
            })
        );
    });

    // 4. Kimi
    group("4. Kimi (Moonshot)");
    add(tr("Connection", "接入模式"), setting => {
      setting
        .addDropdown((d) =>
          d
            .addOption("api", "Moonshot Kimi API")
            .addOption("cli", tr("Local kimi CLI", "本机 kimi CLI"))
            .setValue(this.plugin.settings.vendors.kimi.mode)
            .onChange(async (v) => {
              this.plugin.settings.vendors.kimi.mode = v;
              await this.plugin.saveSettings();
            })
        );
    });
    this.addApiSettings(add, "kimi", tr("{0} API key", "{0} API 密钥", "Moonshot"), tr("Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)", "Model（如 kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3）"));
    add(tr("kimi executable path (CLI mode)", "kimi CLI 路径（CLI 模式用）"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(this.plugin.settings.vendors.kimi.cliPath)
            .onChange(async (v) => {
              this.plugin.settings.vendors.kimi.cliPath = v.trim() || "kimi";
              await this.plugin.saveSettings();
            })
        );
    });

    // 5. DeepSeek (深度求索)
    group(tr("5. DeepSeek", "5. DeepSeek (深度求索)"));
    this.addApiSettings(add, "deepseek", tr("{0} API key", "{0} API 密钥", "DeepSeek"), tr("Model (e.g. deepseek-v4-pro / deepseek-flash)", "Model（如 deepseek-v4-pro / deepseek-flash）"));

    // 6. GLM (智谱 AI)
    group(tr("6. GLM (Z.ai)", "6. GLM (智谱 AI)"));
    this.addApiSettings(add, "glm", tr("Z.ai API key", "智谱 API Key"), tr("Model (e.g. glm-5.4 / glm-5.3 / glm-5)", "Model（如 glm-5.4 / glm-5.3 / glm-5）"));

    // 7. MiniMax (稀宇科技)
    group(tr("7. MiniMax", "7. MiniMax (稀宇科技)"));
    this.addApiSettings(add, "minimax", tr("{0} API key", "{0} API 密钥", "MiniMax"), tr("Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)", "Model（如 MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3）"));

    // 8. Qwen (阿里云)
    group(tr("8. Qwen (Alibaba Cloud)", "8. Qwen (阿里云)"));
    this.addApiSettings(add, "qwen", tr("{0} API key", "{0} API 密钥", "DashScope"), tr("Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)", "Model（如 qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash）"));

    // 9. 豆包 (字节跳动)
    group(tr("9. Doubao (ByteDance)", "9. 豆包 (字节跳动)"));
    this.addApiSettings(add, "doubao", tr("Volcengine Ark API key", "火山方舟 Ark API Key"), tr("Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)", "Model（如 doubao-seed-evolving / doubao-seed-2-1-pro-260915）"));

    // 10. Grok (xAI)
    group("10. Grok (xAI)");
    this.addApiSettings(add, "grok", tr("{0} API key", "{0} API 密钥", "xAI"), tr("Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)", "Model（如 grok-4.7 / grok-4.6 / grok-4-fast）"));

    // 11. OpenRouter (聚合网关)
    group(tr("11. OpenRouter", "11. OpenRouter (聚合网关)"));
    this.addApiSettings(add, "openrouter", tr("{0} API key", "{0} API 密钥", "OpenRouter"), tr("Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)", "Model（如 openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra）"));

    // 12. Ollama (本机离线)
    group(tr("12. Ollama (local)", "12. Ollama (本机离线)"));
    this.addApiSettings(add, "ollama", tr("API key (optional for local use)", "API Key（本机运行可留空）"), tr("Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)", "Model（如 qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b）"), tr("No local key required (default http://127.0.0.1:11434/v1)", "本机无需填写 Key（默认 http://127.0.0.1:11434/v1）"));
    const page = sponsorshipPage(this.plugin.manifest?.fundingUrl);
    if (page) {
      group(tr("Project", "项目"));
      add(tr("Support Astronote", "赞助 Astronote"), setting => {
        setting.setDesc(tr("Astronote is free and open source. Sponsorship is optional.", "Astronote 免费开源，赞助完全自愿。"));
        setting.controlEl.createEl("a", {
          text: page.hostname,
          cls: "external-link",
          attr: { href: page.href, target: "_blank", rel: "noopener noreferrer" }
        });
      });
    }
    return groups;
  }

  addApiSettings(add, vendorId, keyLabel, modelDesc, keyPlaceholder) {
    const vcfg = this.plugin.settings.vendors[vendorId];
    add(keyLabel, keySetting => this.renderKeySetting(keySetting, vcfg, keyPlaceholder));

    add(tr("Base URL", "服务地址"), setting => {
      setting
        .addText((t) =>
          t
            .setValue(vcfg.baseUrl || "")
            .onChange(async (v) => {
              vcfg.baseUrl = v.trim();
              await this.plugin.saveSettings();
            })
        );
    });

    add(tr("Model name", "模型名称"), setting => {
      setting
        .setDesc(modelDesc)
        .addText((t) =>
          t
            .setValue(vcfg.model || "")
            .onChange(async (v) => {
              vcfg.model = v.trim();
              await this.plugin.saveSettings();
            })
        );
    });
  }

  renderKeySetting(keySetting, vcfg, keyPlaceholder) {
    if (this.app.secretStorage && typeof SecretComponent === "function" && typeof keySetting.addComponent === "function") {
      keySetting.setDesc(vcfg.apiKey && !vcfg.apiKeySecret
        ? tr("Using a legacy key. Selecting a saved secret removes the old key from plugin settings.", "正在使用旧配置。选择已保存的密钥后，将从插件配置移除旧值。")
        : tr("Choose a secret saved in Obsidian. Astronote stores only its name.", "选择 Obsidian 保存的密钥。插件只保存名称。"));
      keySetting.addComponent((el) => new SecretComponent(this.app, el)
        .setValue(vcfg.apiKeySecret || "")
        .onChange(async (name) => {
          if (!name && !vcfg.apiKeySecret) return;
          if (name && !getVendorKey(this.app, { apiKeySecret: name })) {
            new Notice(tr("Could not read that secret. Previous settings retained.", "无法读取所选密钥，已保留原设置。"));
            return;
          }
          vcfg.apiKeySecret = name || "";
          vcfg.apiKey = "";
          await this.plugin.saveSettings();
          keySetting.setDesc(tr("Choose a secret saved in Obsidian. Astronote stores only its name.", "选择 Obsidian 保存的密钥。插件只保存名称。"));
        }));
    } else if (vcfg.apiKeySecret) {
      keySetting.setDesc(tr("Use a version of Obsidian with secret storage to read this key.", "请用支持密钥管理的 Obsidian 版本读取此密钥。"));
    } else {
      keySetting.setDesc(tr("This version lacks secret storage. Your key will be saved in the plugin's data.json.", "当前版本不支持密钥管理，密钥将保存在插件 data.json 中。"))
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder(keyPlaceholder || tr("Enter your API key", "填入官方 API Key"))
            .setValue(vcfg.apiKey || "")
            .onChange(async (v) => {
              vcfg.apiKey = v.trim();
              await this.plugin.saveSettings();
            });
        });
    }
  }
}

class MultiAISidebarPlugin extends ObsidianPlugin {
  async onload() {
    await this.loadSettings();
    this.selBarEl = null;
    this.selAskBoxEl = null;
    this.boxOverlayEl = null;
    this.selPayload = null;
    this.selTimer = null;

    addIcon(ASTRAL_ICON, ASTRAL_SVG);
    this.register(() => removeIcon(ASTRAL_ICON));
    this.registerView(VIEW_TYPE_MULTI_AI, (leaf) => new MultiAISidebarView(leaf, this));
    this.updateUndo = () => {
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)) {
        if (leaf.view.undoBtnEl) leaf.view.undoBtnEl.classList.toggle("is-hidden", !this.recentEdits?.length);
      }
    };
    this.addCommand({
      id: "undo-astral-change", name: tr("Undo last Astronote change", "撤销上次 Astronote 修改"),
      callback: () => undoAstralEdit(this).catch(error => new Notice(error.message))
    });
    this.addCommand({
      id: "session-library", name: tr("Session library", "会话库"),
      callback: async () => {
        const view = await this.activateView();
        if (view) new SessionLibraryModal(view).open();
      }
    });
    this.addCommand({
      id: "save-research-note", name: tr("Save research note", "整理为研究笔记"),
      callback: async () => {
        const view = await this.activateView();
        if (view) new ResearchNoteModal(this, view.getCurrentConversation()).open();
      }
    });


    this.registerConversationCommands();
    this.addRibbonIcon(ASTRAL_ICON, tr("Open Astronote", "打开 Astronote"), () => {
      this.activateView();
    });

    this.addCommand({
      id: "open-multi-ai-sidebar",
      name: tr("Open Astronote sidebar", "打开 Astronote 指挥台"),
      callback: () => this.activateView()
    });

    this.addCommand({
      id: "quote-selection-to-ai",
      name: tr("Quote selection in Astronote", "引用选中内容到 Astronote"),
      callback: async () => {
        const ctx = this.captureCurrentSelectionContext();
        if (!ctx || !ctx.text) {
          new Notice(tr("Select text in a note or an Astronote conversation first", "请先在主栏或 Astronote 对话中选中一段文本"));
          return;
        }
        this.showInlineAskBox(ctx);
      }
    });

    this.addCommand({
      id: "box-select-region-to-ai",
      name: tr("Capture a region and ask AI", "框选区域截图并询问 AI"),
      callback: () => this.startRegionBoxSelect()
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const selected = editor && editor.getSelection ? editor.getSelection().trim() : "";
        if (!selected) return;
        const activeFile = this.app.workspace.getActiveFile();
        const sourcePath = activeFile ? activeFile.path : "";
        const source = sourceFromView({ file: activeFile, editor }, selected);
        menu.addItem((item) =>
          item
            .setTitle(tr("Ask AI about selection", "向 AI 询问选中内容"))
            .setIcon("sparkles")
            .onClick(async () => {
              const ctx = this.captureCurrentSelectionContext() || {
                text: selected,
                source,
                sourcePath,
                rect: { left: 260, top: 180, right: 420, bottom: 210 }
              };
              this.showInlineAskBox(ctx);
            })
        );
        menu.addItem((item) =>
          item
            .setTitle(tr("Quote in sidebar", "引用到 AI 侧栏"))
            .setIcon("quote")
            .onClick(async () => {
              const view = await this.activateView();
              if (view) view.addQuoteAttachment({ text: selected, sourcePath, source });
            })
        );
      })
    );

    this.setupSelectionToolbar();
    this.setupTranslatorOverlapGuard();

    this.addSettingTab(new MultiAISettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      if (this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI).length === 0) {
        const rightLeaf = this.app.workspace.getRightLeaf(false);
        if (rightLeaf) {
          rightLeaf.setViewState({ type: VIEW_TYPE_MULTI_AI, active: false });
        }
      }
    });
  }

  onunload() {
    this.hideSelectionUi({ immediate: true });
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    if (this.translatorBodyObserver) {
      try {
        this.translatorBodyObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.translatorBodyObserver = null;
    }
    if (this.translatorPopupObserver) {
      try {
        this.translatorPopupObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.translatorPopupObserver = null;
    }
    if (this.editingToolbarObserver) {
      try {
        this.editingToolbarObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.editingToolbarObserver = null;
    }
    if (this.toolbarHostObserver) {
      try {
        this.toolbarHostObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
      this.toolbarHostObserver = null;
    }
    if (this.boxOverlayCleanup) {
      try {
        this.boxOverlayCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.boxOverlayCleanup = null;
    } else if (this.boxOverlayEl) {
      this.boxOverlayEl.remove();
      this.boxOverlayEl = null;
    }
    this.recentEdits = [];
  }

  async loadSettings() {
    this.settings = mergeSettings(await this.loadData());
    uiLanguage = resolveLanguage(this.settings.language);
  }

  saveSettings() {
    // Serialize writes and coalesce bursts without dropping changes made mid-save.
    if (!this._pendingSave) {
      const previous = this._saveTail || Promise.resolve();
      this._pendingSave = previous.then(async () => {
        this._pendingSave = null;
        await this.saveData(this.settings);
      });
      this._saveTail = this._pendingSave.catch(() => {});
    }
    return this._pendingSave;
  }

  previewInsertion(content) {
    const workspace = this.app.workspace;
    const target = workspace.getActiveViewOfType(MarkdownView) ||
      workspace.getMostRecentLeaf?.(workspace.rootSplit)?.view;
    if (!target?.editor || target.file?.extension !== "md") {
      new Notice(tr("Open a Markdown note first", "请先打开一篇 Markdown 笔记"));
      return;
    }
    new InsertReviewModal(this, target, content).open();
  }

  registerConversationCommands() {
    const openComposer = async (create) => {
      const view = await this.activateView();
      if (!view) return;
      view.closePopover();
      if (create) await view.createNewConversation();
      view.inputEl?.focus();
    };
    this.addCommand({
      id: "new-chat", name: tr("New chat", "新建对话"),
      callback: () => openComposer(true)
    });
    this.addCommand({
      id: "focus-composer", name: tr("Focus chat input", "聚焦对话输入框"),
      callback: () => openComposer(false)
    });
    this.addCommand({
      id: "preview-latest-reply", name: tr("Preview inserting the latest reply", "预览插入最新回复"),
      callback: () => {
        // Keep the Markdown target and selection intact. Do not activate a leaf.
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0]?.view;
        const vendor = this.settings.activeVendor;
        const active = this.settings.activeConversationByVendor[vendor];
        const saved = this.settings.conversationsByVendor[vendor] || [];
        const conv = view instanceof MultiAISidebarView
          ? view.getCurrentConversation() : saved.find(c => c.id === active) || saved[0];
        const msg = conv?.messages?.at(-1);
        const text = msg?.role === "assistant" ? String(msg.content || "") : "";
        const clean = parseQuestionBlocksFromText(text).cleanText;
        if (!clean.trim() || RUN_FAILED.test(text.trim()) || AGY_ERROR.test(text.trim()) ||
            (view instanceof MultiAISidebarView && view.isConvBusy(conv.id))) {
          new Notice(tr("No completed reply to preview", "暂无已完成的回复可预览"));
          return;
        }
        this.previewInsertion(clean);
      }
    });
    this.addCommand({
      id: "stop-current-generation", name: tr("Stop current generation", "停止当前生成"),
      callback: () => {
        const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0]?.view;
        if (!(view instanceof MultiAISidebarView) || !view.isConvBusy(view.getCurrentConversation().id)) {
          new Notice(tr("No generation in this chat", "当前对话没有正在生成的回复"));
          return;
        }
        view.abortCurrentRun();
      }
    });
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_MULTI_AI)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      await leaf.setViewState({ type: VIEW_TYPE_MULTI_AI, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf && leaf.view instanceof MultiAISidebarView ? leaf.view : null;
  }

  isAstralSelectableNode(el) {
    if (!el || typeof el.closest !== "function") return false;
    if (!el.closest(".mais-root")) return false;
    if (
      el.closest(
        "button, input, textarea, select, summary, .mais-header, .mais-composer, .mais-composer-card, .mais-msg-actions, .mais-popover, .mais-question-card"
      )
    ) {
      return false;
    }
    return Boolean(el.closest(".mais-msg-body, .mais-reasoning-body, .mais-trace-content"));
  }

  captureCurrentSelectionContext() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const text = sel.toString().trim();
    if (!text || text.length < 2) return null;

    const anchorNode = sel.anchorNode;
    const anchorEl =
      anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE
        ? anchorNode
        : anchorNode && anchorNode.parentElement;
    if (!anchorEl) return null;

    const focusNode = sel.focusNode;
    const focusEl =
      focusNode && focusNode.nodeType === Node.ELEMENT_NODE
        ? focusNode
        : focusNode && focusNode.parentElement;

    if (
      anchorEl.closest(".mais-popover") ||
      anchorEl.closest(".mais-sel-bar") ||
      anchorEl.closest(".mais-sel-ask-box") ||
      anchorEl.closest(".pdf-ollama-translator-popup") ||
      anchorEl.closest(".pdf-ollama-translator-note-modal") ||
      anchorEl.closest(".pdf-ollama-translator-highlight-note-editor") ||
      anchorEl.closest(".modal")
    ) {
      return null;
    }

    const astralRoot = anchorEl.closest(".mais-root");
    if (astralRoot) {
      if (
        anchorEl.closest(
          "button, input, textarea, select, summary, .mais-header, .mais-composer, .mais-composer-card, .mais-msg-actions, .mais-question-card"
        )
      ) {
        return null;
      }
      if (!this.isAstralSelectableNode(anchorEl) && !this.isAstralSelectableNode(focusEl)) {
        return null;
      }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      return {
        text,
        sourcePath: tr("Astronote chat", "Astronote 对话"),
        inAstral: true,
        containerEl: astralRoot,
        rect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom
        }
      };
    }

    if (!anchorEl.closest(".workspace-split.mod-root")) return null;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;

    const source = regionSource(this.app, anchorEl, rect, text);
    return {
      text,
      source,
      sourcePath: source?.path || "",
      inAstral: false,
      rect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      }
    };
  }

  getMainPaneBounds() {
    const vw = window.innerWidth;
    const root = activeDocument.querySelector(".workspace-split.mod-root");
    if (root) {
      const rect = root.getBoundingClientRect();
      if (rect && rect.width > 120) {
        return {
          left: Math.max(12, Math.round(rect.left) + 12),
          right: Math.min(vw - 12, Math.round(rect.right) - 12)
        };
      }
    }
    return { left: 12, right: vw - 12 };
  }

  rectsOverlap(a, b, pad = 6) {
    return (
      a.left < b.right + pad &&
      a.right + pad > b.left &&
      a.top < b.bottom + pad &&
      a.bottom + pad > b.top
    );
  }

  getActiveSelectionRect() {
    if (typeof window !== "undefined" && typeof window.getSelection === "function") {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0 && !sel.toString().trim() === false) {
        const anchorNode = sel.anchorNode;
        const anchorEl =
          anchorNode && anchorNode.nodeType === Node.ELEMENT_NODE
            ? anchorNode
            : anchorNode && anchorNode.parentElement;
        const focusNode = sel.focusNode;
        const focusEl =
          focusNode && focusNode.nodeType === Node.ELEMENT_NODE
            ? focusNode
            : focusNode && focusNode.parentElement;
        if (
          anchorEl &&
          anchorEl.closest &&
          (anchorEl.closest(".workspace-split.mod-root") ||
            this.isAstralSelectableNode(anchorEl) ||
            (anchorEl.closest(".mais-root") && this.isAstralSelectableNode(focusEl)))
        ) {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect && (rect.width > 0 || rect.height > 0)) {
            return {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom
            };
          }
        }
      }
    }
    return this.selPayload && this.selPayload.rect ? this.selPayload.rect : null;
  }

  getContentColumnBounds(paneBounds, selRect) {
    const scope =
      activeDocument.querySelector(".workspace-leaf.mod-active") ||
      activeDocument.querySelector(".workspace-split.mod-root");
    if (!scope) return null;

    let colRect = null;
    const pdfPages = scope.querySelectorAll ? scope.querySelectorAll(".pdf-viewer .page") : [];
    if (pdfPages && pdfPages.length > 0) {
      const targetY = selRect ? (selRect.top + selRect.bottom) / 2 : window.innerHeight / 2;
      let bestDist = Infinity;
      for (const page of pdfPages) {
        if (!page || !page.isConnected) continue;
        const pcs = window.getComputedStyle(page);
        if (pcs.display === "none" || pcs.visibility === "hidden") continue;
        const pr = page.getBoundingClientRect();
        if (!pr || pr.width <= 120 || pr.height <= 0) continue;
        const dist =
          targetY >= pr.top && targetY <= pr.bottom
            ? 0
            : Math.min(Math.abs(targetY - pr.top), Math.abs(targetY - pr.bottom));
        if (dist < bestDist) {
          bestDist = dist;
          colRect = pr;
        }
      }
    }

    if (!colRect) {
      const selectors = [
        ".markdown-source-view.mod-cm6 .cm-sizer",
        ".markdown-source-view.mod-cm6 .cm-content",
        ".markdown-reading-view .markdown-preview-sizer"
      ];
      for (const s of selectors) {
        const node = scope.querySelector ? scope.querySelector(s) : null;
        if (!node || !node.isConnected) continue;
        const parentView = node.closest
          ? node.closest(".markdown-source-view, .markdown-reading-view")
          : null;
        if (parentView) {
          const pvStyle = window.getComputedStyle(parentView);
          if (pvStyle.display === "none" || pvStyle.visibility === "hidden") continue;
        }
        const cs = window.getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = node.getBoundingClientRect();
        if (r && r.width > 120) {
          colRect = r;
          break;
        }
      }
    }

    if (!colRect || colRect.width <= 120) return null;

    let left = colRect.left;
    let right = colRect.right;
    if (selRect) {
      left = Math.min(left, selRect.left);
      right = Math.max(right, selRect.right);
    }
    left = Math.max(paneBounds.left, Math.round(left));
    right = Math.min(paneBounds.right, Math.round(right));
    if (left <= paneBounds.left && right >= paneBounds.right) {
      return null;
    }
    return { left, right };
  }

  reconcileEditingToolbar() {
    if (this._reconcilingEditingToolbar) return;
    const selRect = this.getActiveSelectionRect();
    if (!selRect) return;

    const nodes = activeDocument.querySelectorAll(
      '.editingToolbarModalBar[data-toolbar-style="following"], #editingToolbarModalBar[data-toolbar-style="following"]'
    );
    if (!nodes || nodes.length === 0) return;

    this._reconcilingEditingToolbar = true;
    try {
      for (const tb of nodes) {
        if (!tb || !tb.isConnected) continue;
        const cs = window.getComputedStyle(tb);
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) <= 0.05) {
          continue;
        }
        const tbRect = tb.getBoundingClientRect();
        if (!tbRect || tbRect.width <= 0 || tbRect.height <= 0) continue;

        const overlapsVert = tbRect.bottom > selRect.top - 8 && tbRect.top < selRect.bottom + 8;
        const overlapsHoriz = tbRect.left < selRect.right + 6 && tbRect.right > selRect.left - 6;
        if (!overlapsVert || !overlapsHoriz) continue;

        const styleTop = parseFloat(tb.style.top) || 0;
        const delta = tbRect.bottom - (selRect.top - 10);
        if (tbRect.top - delta >= 12) {
          tb.style.top = `${Math.round(styleTop - delta)}px`;
        } else {
          const shiftDown = selRect.bottom + 10 - tbRect.top;
          tb.style.top = `${Math.round(styleTop + shiftDown)}px`;
        }
      }
    } finally {
      if (this.editingToolbarObserver) this.editingToolbarObserver.takeRecords();
      this._reconcilingEditingToolbar = false;
    }
  }

  getVisibleEditingToolbars(excludeEl) {
    const rects = [];
    const nodes = activeDocument.querySelectorAll(
      "#editingToolbarModalBar, .editingToolbarModalBar, #editingToolbarPopoverBar, .editingToolbarPopoverBar"
    );
    for (const node of nodes) {
      if (!node || !node.isConnected || node === excludeEl) continue;
      const cs = window.getComputedStyle(node);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) <= 0.05) {
        continue;
      }
      const r = node.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        rects.push(r);
      }
    }
    return rects;
  }

  positionFloatingNode(el, rect) {
    const isAstral = Boolean(this.selPayload && this.selPayload.inAstral);
    if (isAstral) {
      const container =
        this.selPayload && this.selPayload.containerEl && this.selPayload.containerEl.isConnected
          ? this.selPayload.containerEl
          : activeDocument.querySelector(".mais-root");
      const rootRect =
        container && typeof container.getBoundingClientRect === "function"
          ? container.getBoundingClientRect()
          : null;
      const bounds =
        rootRect && rootRect.width > 120
          ? {
              left: Math.max(8, Math.round(rootRect.left) + 8),
              right: Math.min(window.innerWidth - 8, Math.round(rootRect.right) - 8)
            }
          : { left: 12, right: window.innerWidth - 12 };

      if (el.classList.contains("mais-sel-ask-box")) {
        el.style.maxWidth = `${Math.max(220, Math.min(340, bounds.right - bounds.left))}px`;
      }

      const elRect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const elW = elRect.width || 180;
      const elH = elRect.height || 36;
      const selCenterX = (rect.left + rect.right) / 2;

      let placement = "top";
      const left = Math.max(
        bounds.left,
        Math.min(selCenterX - elW / 2, Math.max(bounds.left, bounds.right - elW))
      );
      let top = rect.top - elH - 10;
      const minTop = rootRect ? Math.max(12, Math.round(rootRect.top) + 52) : 12;
      if (top < minTop) {
        placement = "bottom";
        top = Math.min(Math.max(12, vh - elH - 12), rect.bottom + 10);
      }

      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      const originX = Math.round(Math.max(12, Math.min(elW - 12, selCenterX - left)));
      el.style.transformOrigin = `${originX}px ${placement === "top" ? `${Math.round(elH)}px` : "0px"}`;
      el.style.setProperty("--mais-genie-y", placement === "top" ? "8px" : "-8px");
      return;
    }

    this.reconcileEditingToolbar();

    const elRect = el.getBoundingClientRect();
    const bounds = this.getMainPaneBounds();
    const vh = window.innerHeight;
    const elW = elRect.width || 180;
    const elH = elRect.height || 36;
    const col = this.getContentColumnBounds(bounds, rect);
    const rightSpace = col ? bounds.right - col.right - 14 : 0;
    const leftSpace = col ? col.left - bounds.left - 14 : 0;
    const selCenterX = (rect.left + rect.right) / 2;

    let placement = "top";
    let left = selCenterX - elW / 2;
    let top = rect.top - elH - 10;

    if (col && rightSpace >= Math.min(elW, 200) && rightSpace >= elW) {
      placement = "side-right";
      left = col.right + 14;
      top = Math.max(12, Math.min(rect.top, vh - elH - 12));
    } else if (col && leftSpace >= Math.min(elW, 200) && leftSpace >= elW) {
      placement = "side-left";
      left = col.left - elW - 14;
      top = Math.max(12, Math.min(rect.top, vh - elH - 12));
    } else {
      left = Math.max(bounds.left, Math.min(left, Math.max(bounds.left, bounds.right - elW)));
    }

    const toolbars = this.getVisibleEditingToolbars(el);
    for (const tb of toolbars) {
      const cand = { left, top, right: left + elW, bottom: top + elH };
      if (!this.rectsOverlap(cand, tb, 8)) continue;
      if (placement === "side-right" || placement === "side-left") {
        const belowTb = tb.bottom + 8;
        const aboveTb = tb.top - elH - 8;
        if (belowTb + elH <= vh - 12) {
          top = belowTb;
        } else if (aboveTb >= 12) {
          top = aboveTb;
        }
      } else if (tb.top - elH - 8 >= 12) {
        top = tb.top - elH - 8;
      } else if (tb.right + 8 + elW <= bounds.right) {
        left = tb.right + 8;
        top = Math.max(12, tb.top);
      } else if (tb.left - 8 - elW >= bounds.left) {
        left = tb.left - 8 - elW;
        top = Math.max(12, tb.top);
      } else {
        placement = "bottom";
        top = rect.bottom + 10;
      }
    }

    if (placement === "top" && top < 12) {
      placement = "bottom";
      top = Math.min(Math.max(12, vh - elH - 12), rect.bottom + 10);
    }

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    const originX =
      placement === "side-right"
        ? 0
        : placement === "side-left"
          ? Math.round(elW)
          : Math.round(Math.max(12, Math.min(elW - 12, selCenterX - left)));
    el.style.transformOrigin = `${originX}px ${
      placement === "top" ? `${Math.round(elH)}px` : placement === "bottom" ? "0px" : "18px"
    }`;
    el.style.setProperty("--mais-genie-y", placement === "top" ? "8px" : placement === "bottom" ? "-8px" : "0px");
    this.reconcileTranslatorPopup();
  }

  repositionActiveSelectionUi() {
    if (!this.selPayload || !this.selPayload.rect) return;
    const activeEl =
      this.selAskBoxEl && this.selAskBoxEl.isConnected && !this.selAskBoxEl.classList.contains("is-closing")
        ? this.selAskBoxEl
        : this.selBarEl && this.selBarEl.isConnected && !this.selBarEl.classList.contains("is-closing")
          ? this.selBarEl
          : null;
    if (!activeEl) return;
    this.positionFloatingNode(activeEl, this.selPayload.rect);
  }

  scheduleSelectionReposition() {
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    if (typeof requestAnimationFrame === "function") {
      window.requestAnimationFrame(() => this.repositionActiveSelectionUi());
    }
    this.selRepositionTimer = window.setTimeout(() => {
      this.selRepositionTimer = null;
      this.repositionActiveSelectionUi();
    }, 180);
  }

  reconcileTranslatorPopup(popupEl) {
    if (this._reconcilingTranslatorPopup) return;
    const popup = popupEl || activeDocument.querySelector(".pdf-ollama-translator-popup");
    if (!popup || !popup.isConnected) return;
    const pStyle = window.getComputedStyle(popup);
    if (pStyle.display === "none") return;

    let pRect = popup.getBoundingClientRect();
    if (!pRect || pRect.width <= 0 || pRect.height <= 0) return;

    const bounds = this.getMainPaneBounds();
    const vh = window.innerHeight;
    const paneWidth = Math.max(210, bounds.right - bounds.left);
    const selRect = this.getActiveSelectionRect();
    const col = this.getContentColumnBounds(bounds, selRect);
    const rightMargin = col ? bounds.right - col.right - 14 : 0;
    const leftMargin = col ? col.left - bounds.left - 14 : 0;

    this._reconcilingTranslatorPopup = true;
    try {
      let targetMaxWidth = Math.min(360, paneWidth);
      let nextLeft = pRect.left;
      let nextTop = pRect.top;

      if (col && rightMargin >= 210) {
        targetMaxWidth = Math.min(360, Math.floor(rightMargin));
        nextLeft = col.right + 14;
        nextTop = selRect ? selRect.top : pRect.top;
      } else if (col && leftMargin >= 210) {
        targetMaxWidth = Math.min(360, Math.floor(leftMargin));
        nextLeft = col.left - Math.min(pRect.width, targetMaxWidth) - 14;
        nextTop = selRect ? selRect.top : pRect.top;
      } else if (selRect && bounds.right - selRect.right - 16 >= 220) {
        targetMaxWidth = Math.min(360, Math.floor(bounds.right - selRect.right - 16));
        nextLeft = selRect.right + 16;
        nextTop = selRect.top;
      } else if (selRect && selRect.left - bounds.left - 16 >= 220) {
        targetMaxWidth = Math.min(360, Math.floor(selRect.left - bounds.left - 16));
        nextLeft = selRect.left - Math.min(pRect.width, targetMaxWidth) - 16;
        nextTop = selRect.top;
      } else {
        targetMaxWidth = Math.min(360, paneWidth);
        nextLeft = Math.max(
          bounds.left,
          Math.min(selRect ? selRect.left : pRect.left, Math.max(bounds.left, bounds.right - Math.min(pRect.width, targetMaxWidth)))
        );
        nextTop = selRect ? selRect.bottom + 14 : pRect.top;
        if (selRect && nextTop + pRect.height > vh - 12 && selRect.top - pRect.height - 14 >= 12) {
          nextTop = selRect.top - pRect.height - 14;
        }
      }

      const nextMaxWidthStr = `${targetMaxWidth}px`;
      if (popup.style.maxWidth !== nextMaxWidthStr) {
        popup.style.maxWidth = nextMaxWidthStr;
        pRect = popup.getBoundingClientRect();
      }
      if (col && rightMargin < 210 && leftMargin >= 210) {
        nextLeft = col.left - pRect.width - 14;
      } else if (selRect && !(col && rightMargin >= 210) && bounds.right - selRect.right - 16 < 220 && selRect.left - bounds.left - 16 >= 220) {
        nextLeft = selRect.left - pRect.width - 16;
      }
      nextLeft = Math.max(bounds.left, Math.min(nextLeft, Math.max(bounds.left, bounds.right - pRect.width)));

      const rawObstacles = [this.selBarEl, this.selAskBoxEl, ...activeDocument.querySelectorAll(".mais-popover")];
      const obstacleRects = [];
      for (const obs of rawObstacles) {
        if (!obs || !obs.isConnected || obs.classList.contains("is-closing")) continue;
        const ocs = window.getComputedStyle(obs);
        if (ocs.display === "none" || ocs.visibility === "hidden") continue;
        const or = obs.getBoundingClientRect();
        if (or && or.width > 0 && or.height > 0) {
          obstacleRects.push(or);
        }
      }
      for (const tbRect of this.getVisibleEditingToolbars(popup)) {
        obstacleRects.push(tbRect);
      }

      for (const oRect of obstacleRects) {
        const cand = {
          left: nextLeft,
          top: nextTop,
          right: nextLeft + pRect.width,
          bottom: nextTop + pRect.height
        };
        if (!this.rectsOverlap(cand, oRect, 6)) continue;
        const belowTop = oRect.bottom + 8;
        const aboveTop = oRect.top - pRect.height - 8;
        if (belowTop + pRect.height <= vh - 12) {
          nextTop = belowTop;
        } else if (aboveTop >= 12) {
          nextTop = aboveTop;
        } else if (oRect.right + 8 + pRect.width <= bounds.right) {
          nextLeft = oRect.right + 8;
        } else if (oRect.left - 8 - pRect.width >= bounds.left) {
          nextLeft = oRect.left - 8 - pRect.width;
        } else {
          nextTop = Math.max(12, Math.min(belowTop, Math.max(12, vh - pRect.height - 12)));
        }
      }

      nextTop = Math.max(12, Math.min(nextTop, Math.max(12, vh - pRect.height - 12)));
      if (Math.abs(nextLeft - pRect.left) > 1) {
        popup.style.left = `${Math.round(nextLeft)}px`;
      }
      if (Math.abs(nextTop - pRect.top) > 1) {
        popup.style.top = `${Math.round(nextTop)}px`;
      }
    } finally {
      if (this.translatorPopupObserver) this.translatorPopupObserver.takeRecords();
      this._reconcilingTranslatorPopup = false;
    }
  }

  setupTranslatorOverlapGuard() {
    const TOOLBAR_SELECTOR =
      "#editingToolbarModalBar, .editingToolbarModalBar, #editingToolbarPopoverBar, .editingToolbarPopoverBar";
    const observedToolbars = new WeakSet();

    if (this.editingToolbarObserver) {
      try {
        this.editingToolbarObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
    }
    this.editingToolbarObserver = new MutationObserver(() => {
      this.reconcileEditingToolbar();
      this.repositionActiveSelectionUi();
    });

    const observeToolbars = (root) => {
      if (!root) return;
      if (root.nodeType === Node.ELEMENT_NODE && root.matches && root.matches(TOOLBAR_SELECTOR)) {
        if (!observedToolbars.has(root)) {
          observedToolbars.add(root);
          this.editingToolbarObserver.observe(root, {
            attributes: true,
            attributeFilter: ["style", "class"]
          });
        }
      }
      if (root.querySelectorAll) {
        const list = root.querySelectorAll(TOOLBAR_SELECTOR);
        for (const el of list) {
          if (!el || observedToolbars.has(el)) continue;
          observedToolbars.add(el);
          this.editingToolbarObserver.observe(el, {
            attributes: true,
            attributeFilter: ["style", "class"]
          });
        }
      }
    };

    const attachToolbarHostObserver = () => {
      const host =
        activeDocument.querySelector(".mod-vertical.mod-root") ||
        activeDocument.querySelector(".workspace-split.mod-root");
      if (!host) return;
      if (this.toolbarHostObserver) {
        try {
          this.toolbarHostObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
      this.toolbarHostObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (node && node.nodeType === Node.ELEMENT_NODE) {
              observeToolbars(node);
            }
          }
        }
      });
      this.toolbarHostObserver.observe(host, { childList: true });
    };

    const attachPopupObserver = (popup) => {
      if (!popup) return;
      if (this.translatorPopupObserver) {
        try {
          this.translatorPopupObserver.disconnect();
        } catch (_) { /* The observed view may already be detached. */ }
      }
      this.translatorPopupObserver = new MutationObserver(() => this.reconcileTranslatorPopup(popup));
      this.translatorPopupObserver.observe(popup, {
        attributes: true,
        attributeFilter: ["style", "class"]
      });
      this.reconcileTranslatorPopup(popup);
    };

    const existing = activeDocument.querySelector(".pdf-ollama-translator-popup");
    if (existing) {
      attachPopupObserver(existing);
    }
    observeToolbars(activeDocument);
    attachToolbarHostObserver();

    if (this.translatorBodyObserver) {
      try {
        this.translatorBodyObserver.disconnect();
      } catch (_) { /* The observed view may already be detached. */ }
    }
    this.translatorBodyObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node && node.nodeType === Node.ELEMENT_NODE) {
            observeToolbars(node);
            if (node.classList && node.classList.contains("pdf-ollama-translator-popup")) {
              attachPopupObserver(node);
            } else {
              const nested = node.querySelector && node.querySelector(".pdf-ollama-translator-popup");
              if (nested) {
                attachPopupObserver(nested);
              }
            }
          }
        }
      }
    });
    this.translatorBodyObserver.observe(activeDocument.body, { childList: true });

    this.app.workspace.onLayoutReady(() => {
      observeToolbars(activeDocument);
      attachToolbarHostObserver();
      this.repositionActiveSelectionUi();
      this.reconcileTranslatorPopup();
    });

    this.registerEvent(
      this.app.workspace.on("resize", () => {
        this.repositionActiveSelectionUi();
        this.reconcileTranslatorPopup();
      })
    );
  }

  hideSelectionUi(opts = {}) {
    if (this.selTimer) {
      window.clearTimeout(this.selTimer);
      this.selTimer = null;
    }
    if (this.selRepositionTimer) {
      window.clearTimeout(this.selRepositionTimer);
      this.selRepositionTimer = null;
    }
    const immediate =
      Boolean(opts && opts.immediate) ||
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    const dismiss = (el) => {
      if (!el) return;
      if (immediate || !el.isConnected) {
        el.remove();
        return;
      }
      el.classList.remove("is-open");
      el.classList.add("is-closing");
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener("animationend", finish);
        if (el.isConnected) el.remove();
      };
      el.addEventListener("animationend", finish);
      window.setTimeout(finish, 180);
    };

    if (this.selBarEl) {
      const bar = this.selBarEl;
      this.selBarEl = null;
      dismiss(bar);
    }
    if (this.selAskBoxEl) {
      const box = this.selAskBoxEl;
      this.selAskBoxEl = null;
      dismiss(box);
    }
  }

  showSelectionToolbar(ctx) {
    this.hideSelectionUi({ immediate: true });
    this.selPayload = ctx;

    const bar = activeDocument.createElement("div");
    bar.className = "mais-sel-bar";

    const askBtn = activeDocument.createElement("button");
    askBtn.type = "button";
    askBtn.className = "mais-sel-bar-btn";
    const askIcon = activeDocument.createElement("span");
    askIcon.className = "mais-sel-bar-icon";
    setIcon(askIcon, "sparkles");
    const askText = activeDocument.createElement("span");
    askText.textContent = tr("Ask AI", "询问 AI");

    askBtn.append(askIcon, askText);
    askBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    askBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.showInlineAskBox(ctx);
    });

    const sep = activeDocument.createElement("span");
    sep.className = "mais-sel-bar-sep";

    const quoteBtn = activeDocument.createElement("button");
    quoteBtn.type = "button";
    quoteBtn.className = "mais-sel-bar-btn";
    const quoteIcon = activeDocument.createElement("span");
    quoteIcon.className = "mais-sel-bar-icon";
    setIcon(quoteIcon, "quote");
    const quoteText = activeDocument.createElement("span");
    quoteText.textContent = tr("Quote", "引用");

    quoteBtn.append(quoteIcon, quoteText);
    quoteBtn.addEventListener("mousedown", (ev) => ev.preventDefault());
    quoteBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view) view.addQuoteAttachment(ctx);
    });

    bar.append(askBtn, sep, quoteBtn);
    activeDocument.body.appendChild(bar);
    this.selBarEl = bar;
    this.positionFloatingNode(bar, ctx.rect);
    void bar.offsetWidth;
    bar.classList.add("is-open");
    this.scheduleSelectionReposition();
  }

  showInlineAskBox(ctx) {
    this.hideSelectionUi({ immediate: true });
    this.selPayload = ctx;

    const box = activeDocument.createElement("div");
    box.className = "mais-sel-ask-box";

    const snippet = activeDocument.createElement("div");
    snippet.className = "mais-sel-ask-snippet";
    const qIcon = activeDocument.createElement("span");
    qIcon.className = "mais-note-chip-icon";
    setIcon(qIcon, "quote");
    const qText = activeDocument.createElement("span");
    qText.textContent = ctx.text.replace(/\s+/g, " ").slice(0, 64);
    snippet.append(qIcon, qText);

    const input = activeDocument.createElement("input");
    input.type = "text";
    input.className = "mais-sel-ask-input";
    input.placeholder = tr("Ask about the selected text…", "针对这段选定内容提问…");

    const footer = activeDocument.createElement("div");
    footer.className = "mais-sel-ask-footer";

    const cancelBtn = activeDocument.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "mais-sel-ask-cancel";
    cancelBtn.textContent = tr("Cancel", "取消");
    cancelBtn.addEventListener("click", () => this.hideSelectionUi());

    const sendBtn = activeDocument.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "mais-sel-ask-send";
    sendBtn.textContent = tr("Send question", "发送询问");

    const submit = async () => {
      const prompt = (input.value || "").trim() || tr("Please explain the quoted passage.", "请解释或分析上述引用内容。");
      this.hideSelectionUi();
      const view = await this.activateView();
      if (view) {
        await view.askWithQuote({
          text: ctx.text,
          source: ctx.source,
          sourcePath: ctx.sourcePath,
          lineInfo: ctx.lineInfo,
          prompt
        });
      }
    };

    sendBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        submit();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.hideSelectionUi();
      }
    });

    footer.append(cancelBtn, sendBtn);
    box.append(snippet, input, footer);
    activeDocument.body.appendChild(box);
    this.selAskBoxEl = box;
    this.positionFloatingNode(box, ctx.rect);
    void box.offsetWidth;
    box.classList.add("is-open");
    this.scheduleSelectionReposition();
    window.setTimeout(() => {
      if (box.isConnected && !box.classList.contains("is-closing")) {
        input.focus({ preventScroll: true });
      }
    }, 10);
  }

  setupSelectionToolbar() {
    const scheduleCheck = () => {
      if (this.selTimer) window.clearTimeout(this.selTimer);
      this.selTimer = window.setTimeout(() => {
        if (this.selAskBoxEl) return;
        const ctx = this.captureCurrentSelectionContext();
        if (ctx) {
          this.showSelectionToolbar(ctx);
        } else {
          this.hideSelectionUi();
        }
      }, 90);
    };

    this.registerDomEvent(activeDocument, "mouseup", (ev) => {
      if (
        (this.selBarEl && this.selBarEl.contains(ev.target)) ||
        (this.selAskBoxEl && this.selAskBoxEl.contains(ev.target))
      ) {
        return;
      }
      scheduleCheck();
    });

    this.registerDomEvent(activeDocument, "keyup", (ev) => {
      if (ev.key === "Escape") {
        this.hideSelectionUi();
        return;
      }
      if (ev.shiftKey) scheduleCheck();
    });

    this.registerDomEvent(activeDocument, "mousedown", (ev) => {
      if (
        (this.selBarEl && this.selBarEl.contains(ev.target)) ||
        (this.selAskBoxEl && this.selAskBoxEl.contains(ev.target))
      ) {
        return;
      }
      this.hideSelectionUi();
    });

    this.registerDomEvent(activeDocument, "scroll", () => {
      if (this.selBarEl) this.hideSelectionUi();
    }, true);
  }

  async captureScreenRegionDataUrl(rect) {
    try {
      let webContents = null;
      try {
        const electron = require("electron");
        const remote = electron && electron.remote;
        if (remote && typeof remote.getCurrentWebContents === "function") {
          webContents = remote.getCurrentWebContents();
        }
      } catch (_) { /* Try the alternate capture bridge below. */ }
      if (!webContents && typeof window !== "undefined" && window.electron && window.electron.remote) {
        if (typeof window.electron.remote.getCurrentWebContents === "function") {
          webContents = window.electron.remote.getCurrentWebContents();
        }
      }
      if (!webContents || typeof webContents.capturePage !== "function") return "";
      const img = await webContents.capturePage({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height))
      });
      return img && typeof img.toDataURL === "function" ? img.toDataURL() : "";
    } catch (_) {
      return "";
    }
  }

  extractTextInsideRect(rect) {
    const root = activeDocument.querySelector(".workspace-split.mod-root");
    if (!root) return "";
    const walker = activeDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    const hits = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      try {
        const r = activeDocument.createRange();
        r.selectNodeContents(node);
        const nr = r.getBoundingClientRect();
        const intersects =
          nr.width > 0 &&
          nr.height > 0 &&
          nr.right >= rect.left &&
          nr.left <= rect.right &&
          nr.bottom >= rect.top &&
          nr.top <= rect.bottom;
        if (intersects) hits.push(node.nodeValue.trim());
      } catch (_) { /* The text node can detach while measuring its range. */ }
    }
    return hits.join(" ").replace(/\s+/g, " ").trim();
  }

  startRegionBoxSelect() {
    this.hideSelectionUi({ immediate: true });
    if (this.boxOverlayCleanup) {
      try {
        this.boxOverlayCleanup();
      } catch (_) { /* The view may have been disposed during cleanup. */ }
      this.boxOverlayCleanup = null;
    } else if (this.boxOverlayEl) {
      this.boxOverlayEl.remove();
      this.boxOverlayEl = null;
    }

    const hostDoc = activeDocument;
    const overlay = hostDoc.createElement("div");
    overlay.className = "mais-box-overlay";

    const tip = hostDoc.createElement("div");
    tip.className = "mais-box-tip";
    tip.textContent = tr("Drag to select an image, equation, PDF, or note · Esc to cancel", "拖动框选任意区域（图片 / 公式 / PDF / 笔记）· Esc 取消");

    const box = hostDoc.createElement("div");
    box.className = "mais-box-rect";
    box.addClass("is-hidden");

    const sizeBadge = hostDoc.createElement("div");
    sizeBadge.className = "mais-box-size";
    box.appendChild(sizeBadge);

    overlay.append(tip, box);
    hostDoc.body.appendChild(overlay);
    this.boxOverlayEl = overlay;

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const cleanup = () => {
      hostDoc.removeEventListener("keydown", onKeyDown);
      if (this.boxOverlayCleanup === cleanup) {
        this.boxOverlayCleanup = null;
      }
      if (this.boxOverlayEl) {
        this.boxOverlayEl.remove();
        this.boxOverlayEl = null;
      }
    };
    this.boxOverlayCleanup = cleanup;

    const onKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        cleanup();
      }
    };
    hostDoc.addEventListener("keydown", onKeyDown);

    overlay.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      box.removeClass("is-hidden");
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.removeProperty("width");
      box.style.removeProperty("height");
      if (overlay.setPointerCapture) {
        try {
          overlay.setPointerCapture(ev.pointerId);
        } catch (_) { /* A released pointer cannot be captured. */ }
      }
    });

    overlay.addEventListener("pointermove", (ev) => {
      if (!dragging) return;
      const left = Math.min(startX, ev.clientX);
      const top = Math.min(startY, ev.clientY);
      const width = Math.abs(ev.clientX - startX);
      const height = Math.abs(ev.clientY - startY);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      sizeBadge.textContent = `${Math.round(width)} × ${Math.round(height)}`;
    });

    overlay.addEventListener("pointerup", async (ev) => {
      if (!dragging) return;
      dragging = false;
      const rect = {
        left: Math.min(startX, ev.clientX),
        top: Math.min(startY, ev.clientY),
        right: Math.max(startX, ev.clientX),
        bottom: Math.max(startY, ev.clientY),
        width: Math.abs(ev.clientX - startX),
        height: Math.abs(ev.clientY - startY)
      };
      cleanup();

      if (rect.width < 16 || rect.height < 16) return;

      await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
      const node = hostDoc.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
      const source = regionSource(this.app, node, rect);
      const dataUrl = (source?.page && cropPdfPage(node, rect)) || await this.captureScreenRegionDataUrl(rect);
      const extracted = dataUrl ? "" : this.extractTextInsideRect(rect);
      const view = await this.activateView();
      if (!view) return;
      if (dataUrl) {
        const name = tr("Capture-{0}x{1}.png", "框选区域-{0}x{1}.png", Math.round(rect.width), Math.round(rect.height));
        view.addImageDataUrlAttachment(dataUrl, source?.page ? sourceLabel(source) + " · " + name : name, true, source);
        new Notice(tr("Screenshot added to the chat input", "已截取框选区域到对话输入框"));
        return;
      }

      if (extracted) {
        view.addQuoteAttachment({ text: extracted, source, sourcePath: source?.path || "" });
        new Notice(tr("Selected text added to the chat input", "已提取框选区域文本到对话输入框"));
      } else {
        new Notice(tr("No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.", "未从框选区域检测到文本或截图接口不可用，可尝试划词或 Ctrl+V 粘贴截图"));
      }
    });
  }
}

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
  readKimiSessionSnapshot,
  findAgyTranscriptPathBySessionId,
  resolveModelContextWindow,
  estimateTokensFromText,
  formatCompactCount,
  formatTokenSpeed,
  buildTurnTelemetry,
  computeConversationFingerprint,
  splitTextIntoRevealLines,
  collectMarkdownRevealUnits,
  MultiAISidebarView, MultiAISettingTab, WriteApprovalModal, SessionLibraryModal,
  tr, TRANSLATIONS, conversationTitle, maybeAppendCliQuestionProtocol, stripCliInjectedFooter,
  cleanSessionTitle, permissionForUi, RUN_FAILED, AGY_ERROR, UNTITLED_SESSION,
  lineChanges, editorPlan, applyEditorPlan, replaceReviewedText, undoAstralEdit, rememberEdit,
  uniqueSources, attachmentSource, sourceLabel, locateExcerpt, regionSource, markdownSource, revealSource,
  researchMarkdown, researchTurns, safeNoteTitle, sessionLibrary, searchSessions, toggleFavorite
};

// Inline dictionaries keep the standard three-file Obsidian installation.
// Keys are the English source strings, except for zh-Hant which uses Simplified Chinese.
// Keep the numbered placeholders intact. A translation may reorder them.
function createTranslations() {
  return {
    "ja": {
      "Unsafe batch arguments. Choose the CLI executable.": "安全でない引数です。CLI の実行ファイルを選択してください。",
      "Copy failed. Select the reply and copy it manually.": "回答を選択して手動でコピーしてください。",
      "Optional relative folder to narrow the search.": "検索を絞る相対フォルダー（任意）。",
      "Support Astronote": "Astronote を支援する",
      "Astronote is free and open source. Sponsorship is optional.": "Astronote は無料のオープンソースです。寄付は任意です。",
      "DeepSeek": "DeepSeek",
      "GLM (Z.ai)": "GLM (Z.ai)",
      "MiniMax": "MiniMax",
      "Qwen (Alibaba Cloud)": "Qwen (Alibaba Cloud)",
      "Doubao (ByteDance)": "Doubao (ByteDance)",
      "Doubao": "Doubao",
      "OpenRouter": "OpenRouter",
      "Ollama (local)": "Ollama（ローカル）",
      "Local": "ローカル",
      "Coding and long-running agents · 1M": "コーディングと長時間のエージェント処理 · 1M",
      "Balanced speed and reasoning · 1M": "速度と推論のバランス · 1M",
      "Research and mathematics · 1M": "研究と数学 · 1M",
      "Low latency · 1M": "低遅延 · 1M",
      "Flagship · 1M · Low–XHigh": "最上位モデル · 1M · Low–XHigh",
      "Efficient reasoning · Low–XHigh": "効率的な推論 · Low–XHigh",
      "Fast and lightweight · Low–XHigh": "高速・軽量 · Low–XHigh",
      "Long-context Flash · Minimal–High": "長文対応 Flash · Minimal–High",
      "Multimodal · Minimal–High": "マルチモーダル · Minimal–High",
      "Fast, low cost · Minimal–High": "高速・低コスト · Minimal–High",
      "Pro reasoning preview · Low–High": "Pro 推論プレビュー · Low–High",
      "2–3× speed (highspeed)": "2～3 倍速 (highspeed)",
      "3T flagship · 1M context · Reasoning toggle": "3T 最上位 · 1M コンテキスト · 推論切替",
      "K3.1 Pro · 2–3× speed": "K3.1 Pro · 2～3 倍速",
      "2.8T flagship · 1M context": "2.8T 最上位 · 1M コンテキスト",
      "V4 flagship · 1M · Off/Low/High/Max": "V4 最上位 1M · 1M · Off/Low/High/Max",
      "V4.1 Flash · 1M · Fast multimodal": "V4.1 Flash · 1M · 高速マルチモーダル",
      "Flagship reasoning · Low/High/Max": "最上位の推論モデル · Low/High/Max",
      "Deep reasoning · High/Max": "深い推論 · High/Max",
      "Fast reasoning · Low/High/Max": "高速推論 · Low/High/Max",
      "General purpose · Reasoning toggle": "汎用 · 推論切替",
      "Coding · Reasoning toggle": "コーディング · 推論切替",
      "2.74T flagship · Off–Max": "2.74T 最上位 · Off–Max",
      "High speed · Off–Max": "高速 · Off–Max",
      "1M multimodal · Off/Adaptive/On": "1M マルチモーダル · Off/Adaptive/On",
      "Engineering and agents · Reasoning toggle": "開発とエージェント · 推論切替",
      "Legacy compatibility · Reasoning toggle": "旧版互換 · 推論切替",
      "Alibaba flagship · Reasoning toggle": "Alibaba 最上位 · 推論切替",
      "Reasoning and coding · Reasoning toggle": "推論とコーディング · 推論切替",
      "Long documents · Reasoning toggle": "長文処理 · 推論切替",
      "Everyday tasks · Reasoning toggle": "日常の作業 · 推論切替",
      "Fast responses · Reasoning toggle": "高速応答 · 推論切替",
      "1024K multimodal and coding · Reasoning toggle": "1024K マルチモーダルとコーディング · 推論切替",
      "ByteDance multimodal · Reasoning toggle": "ByteDance マルチモーダル · 推論切替",
      "High throughput · Reasoning toggle": "高スループット · 推論切替",
      "Fast, low cost · Reasoning toggle": "高速・低コスト · 推論切替",
      "xAI multimodal · Low–Extra High": "xAI マルチモーダル · Low–Extra High",
      "Engineering and search · Low–Extra High": "開発と検索 · Low–Extra High",
      "2M context · Off–High": "2M コンテキスト · Off–High",
      "Automatic routing · Off–High": "自動ルーティング · Off–High",
      "Anthropic via OpenRouter": "OpenRouter 経由のAnthropic",
      "OpenAI via OpenRouter": "OpenRouter 経由のOpenAI",
      "Google via OpenRouter": "OpenRouter 経由のGoogle",
      "xAI via OpenRouter": "OpenRouter 経由のxAI",
      "Qwen3 32B (local)": "Qwen3 32B（ローカル）",
      "Local inference · Reasoning toggle": "ローカル推論 · 推論切替",
      "DeepSeek R1 14B (local)": "DeepSeek R1 14B（ローカル）",
      "Local inference · Reasoning always on": "ローカル推論 · 常に推論",
      "Llama 4 Scout (local)": "Llama 4 Scout（ローカル）",
      "Local inference · Long context": "ローカル推論 · 長文対応",
      "Gemma 3 27B (local)": "Gemma 3 27B（ローカル）",
      "Lightweight local model": "軽量ローカルモデル",
      "Default (config.toml)": "デフォルト (config.toml)",
      "Default": "デフォルト",
      "Chat only": "チャットのみ",
      "Disable workspace file tools": "ワークスペースのファイル操作を無効にする",
      "Read only": "読み取り専用",
      "Allow reading and searching. Block changes.": "読み取りと検索を許可し、変更は禁止します",
      "Confirm before writing": "書き込み前に確認",
      "Ask to write": "書き込み確認",
      "Review each file write before it runs": "ファイルへの書き込みを毎回確認します",
      "Workspace write": "ワークスペース編集",
      "Allow automatic reads and writes in the workspace": "選択したワークスペースの自動読み書きを許可します",
      "Full access": "フルアクセス",
      "Allow file writes and, with a CLI, potentially unrestricted commands": "ファイル書き込みを許可します。CLI のコマンド実行は無制限になる場合があります",
      "No workspace selected": "ワークスペースが未選択です",
      "Enter a path": "パスを入力してください",
      "Use a relative path inside the selected workspace": "ワークスペース内の相対パスを指定してください",
      "Path segments \".\" and \"..\" are not allowed": "パスに「.」や「..」は使えません",
      "The target is outside the selected workspace": "選択したワークスペースの外です",
      "Custom": "カスタム",
      "Synced": "同期済み",
      "{0} Codex model": "{0} Codex モデル",
      "{0} Claude model": "{0} Claude モデル",
      "{0} Gemini model": "{0} Gemini モデル",
      "{0} reasoning model": "{0} 推論モデル",
      "{0} DeepSeek model": "{0} DeepSeek モデル",
      "{0} GLM reasoning model": "{0} GLM 推論モデル",
      "{0} GLM model · Reasoning toggle": "{0} GLM モデル · 推論切替",
      "{0} MiniMax model": "{0} MiniMax モデル",
      "{0} Qwen model · Reasoning toggle": "{0} Qwen モデル · 推論切替",
      "{0} Doubao model · Reasoning toggle": "{0} Doubao モデル · 推論切替",
      "{0} xAI model": "{0} xAI モデル",
      "{0} OpenRouter model": "{0} OpenRouter モデル",
      "{0} local reasoning model": "{0} ローカル推論モデル",
      "{0} local model · Reasoning toggle": "{0} ローカルモデル · 推論切替",
      "{0} local Ollama model": "{0} ローカル Ollama モデル",
      "{0} model · Reasoning toggle": "{0} モデル · 推論切替",
      "Default model": "既定のモデル",
      "Deep reasoning": "深い推論",
      "Standard": "標準",
      "Reasoning": "推論",
      "List files and subdirectories in a workspace folder. Defaults to the workspace root.": "ワークスペース内のフォルダーのファイルとサブフォルダーを列挙します。既定はルートです。",
      "Relative directory path. Use an empty string for the workspace root.": "相対フォルダーパス。ルートは空文字列。",
      "Read the contents of a Markdown or text file in the workspace.": "ワークスペース内の Markdown またはテキストファイルを読みます。",
      "Relative file path, e.g. Home.md": "相対パス（例 Home.md）",
      "Search paths and contents of Markdown and text files in this workspace.": "Markdown とテキストファイルのパスと内容を検索します。",
      "Search term": "検索キーワード",
      "Relative path, e.g. Projects/New note.md": "相対パス（例 Projects/New note.md）",
      "Complete file contents": "ファイルの全内容",
      "Ask the user to choose between options when a decision, preference, or more information is needed.": "判断や追加情報が必要な場合にユーザーに選択肢を提示します。",
      "Question for the user": "ユーザーへの質問",
      "Allow multiple selections. Defaults to false.": "複数選択を許可。既定値は false。",
      "Two to six selectable options": "2～6 個の選択肢",
      "Short option label": "選択肢の短い名前",
      "Optional details": "補足（任意）",
      "{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]": "{0}\n\n{1}この CLI は非対話式です。ask_question と request_user_input はすぐに空の応答を返します。選択や確認が必要なら既定値を仮定してファイルを編集せず、選択肢を簡潔に説明し、次の形式のブロックを出力してターンを終了し、ユーザーの選択を待ってください。 ```mais-question JSON ({\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} / {\"questions\":[...]})]",
      "Untitled session ({0})": "無題のセッション ({0})",
      "Read file": "ファイルを読む",
      "Edit file": "ファイルを編集",
      "Write file": "ファイルに書き込む",
      "Run command": "コマンドを実行",
      "Search the web": "ウェブ検索",
      "Ask a question": "質問する",
      "Update plan": "計画を更新",
      "Update status": "状態を更新",
      "Call subagent": "サブエージェントを呼び出す",
      "Call MCP tool": "MCP ツールを呼び出す",
      "Tool": "ツール",
      "List folder": "フォルダーを一覧表示",
      "Search workspace": "ワークスペースを検索",
      "Ask user": "ユーザーに確認",
      "Error: {0}": "エラー: {0}",
      "Items: {0}": "{0} 件",
      "Characters read: {0}": "{0} 文字を読み取り",
      "Update workspace files": "ワークスペースのファイルを更新",
      "{0} and others ({1} files)": "{0} ほか計 {1} ファイル",
      "Choose an option below.": "下から選んでください。",
      "Using tool: {0}": "ツール使用中: {0}",
      "Select an option below.": "下から選んでください。",
      "Waiting for your choice…": "選択を待っています…",
      "Gemini · {0}…": "Gemini · {0}…",
      "Gemini is thinking…": "Gemini が考えています…",
      "The session file changed while it was being read": "読み取り中にセッションファイルが変更されました",
      "Codex is working…": "Codex が処理中…",
      "Kimi is working…": "Kimi が処理中…",
      "Global / no folder": "全体 / フォルダーなし",
      "Choose a workspace folder": "ワークスペースのフォルダーを選択",
      "$dlg.Description = 'Choose a workspace folder';": "$dlg.Description = 'ワークスペースのフォルダーを選択';",
      "Current vault": "現在の保管庫",
      "Desktop": "デスクトップ",
      "Documents": "ドキュメント",
      "Home": "ホーム",
      "Open the Windows folder picker": "Windows のフォルダー選択画面を開く",
      "System picker": "システムで選択",
      "Go to parent folder": "親フォルダーへ",
      "Up": "上へ",
      "Path…": "パス…",
      "Go": "移動",
      "Filter subfolders…": "サブフォルダーを絞り込む…",
      "Cancel": "キャンセル",
      "Select folder": "フォルダーを選択",
      "Folder not found: {0}": "フォルダーが見つかりません: {0}",
      "Selected: {0}": "選択中: {0}",
      "Cannot read folder: {0}": "フォルダーを読み取れません: {0}",
      "Permission denied": "権限がありません",
      "No matching subfolders": "一致するサブフォルダーがありません",
      "No subfolders. Click “Select folder” to use this folder.": "サブフォルダーはありません。「フォルダーを選択」で決定します。",
      "OK": "OK",
      "Ask per turn": "ターンごとに確認",
      "Confirm before running": "実行前に確認",
      "Approve the whole CLI turn. Individual writes cannot be reviewed.": "CLI の 1 ターン全体を許可します。個別の書き込みは確認できません。",
      "API only. A CLI may still read files.": "API 専用。CLI はファイルを読む場合があります。",
      "Plan mode": "プランモード",
      "Ask the CLI to use its native plan mode. The CLI enforces the limits.": "CLI のプランモードを要求します。制限の適用は CLI が行います。",
      "Use the CLI's editing mode. The CLI controls the scope.": "CLI の編集モードを使います。操作範囲は CLI が制御します。",
      "Allow this CLI turn?": "このターンの CLI 実行を許可しますか？",
      "Confirm file write": "ファイル書き込みの確認",
      "Workspace: {0}": "ワークスペース: {0}",
      "Local CLI: {0}": "ローカル CLI: {0}",
      "Target file: {0}": "対象ファイル: {0}",
      "Cancel run": "実行を中止",
      "Deny write": "書き込みを拒否",
      "Allow this turn": "今回のみ許可",
      "Allow write": "書き込みを許可",
      "Switch provider": "プロバイダーを切り替える",
      "Find or switch conversations": "会話を検索・切り替え",
      "Sync with local agent sessions now": "ローカルのエージェントセッションと今すぐ同期",
      "New chat": "新しいチャット",
      "Open settings": "設定を開く",
      "Input processing speed": "入力処理速度",
      "Output speed": "出力速度",
      "Local session sync. Click to refresh.": "ローカルセッションの同期。クリックで更新",
      "Idle": "待機中",
      "Drop images, notes, or code files here": "画像、ノート、コードファイルをここにドロップ",
      "Ask a question, paste an image, or drop a file…": "質問を入力、画像を貼り付け、またはファイルをドロップ…",
      "Choose a model, reasoning level, or fast mode": "モデル・推論レベル・高速モードを選択",
      "Select a region to ask about": "質問する範囲を選択",
      "Capture region": "範囲をキャプチャ",
      "Attach an image, file, or the current note": "画像、ファイル、現在のノートを添付",
      "Add attachment": "添付を追加",
      "Stop current task": "現在のタスクを停止",
      "Interrupt and run now (Ctrl+Enter)": "中断して今すぐ実行 (Ctrl+Enter)",
      "Run now": "今すぐ実行",
      "Send": "送信",
      "Switch workspace": "ワークスペースを切り替える",
      "Change file access and approvals": "ファイル権限と承認方法を変更",
      "Could not read file": "ファイルを読み取れません",
      "Could not read text": "テキストを読み取れません",
      "Pasted-image-{0}.png": "貼り付け画像-{0}.png",
      "Image {0} exceeds the 10 MiB limit": "画像 {0} が 10 MiB を超えています",
      "Could not read image: {0}": "画像を読み取れません: {0}",
      "File {0} exceeds the 512 KiB text limit": "ファイル {0} がテキストの上限 512 KiB を超えています",
      "{0}\n…(truncated)": "{0}\n…（省略）",
      "Could not read {0} as text": "{0} をテキストとして読み取れません",
      "Screenshot.png": "スクリーンショット.png",
      "Invalid image data": "無効な画像データ",
      "Please explain the quoted passage.": "引用した箇所を説明してください。",
      "No note open": "開いているノートはありません",
      "Attach current note": "現在のノートを添付",
      "{0} · Send the path and first 6,000 characters": "{0} · パスと先頭 6,000 文字を送信",
      "Upload an image or file…": "画像またはファイルをアップロード…",
      "Paste with Ctrl+V or drag and drop": "Ctrl+V で貼り付けるかドラッグ＆ドロップ",
      "Ask about a region": "選択範囲について質問",
      "Select a chart, equation, or part of a PDF": "図表、数式、PDF の一部を選択",
      "Note attached: {0}": "添付ノート: {0}",
      "Exclude this note for this turn": "今回はこのノートを除外",
      "Remove current note": "現在のノートを添付から外す",
      "Remove image": "画像を外す",
      "Remove attachment": "添付を外す",
      "Delete chat": "チャットを削除",
      "Search {0} chats…": "{0} のチャットを検索…",
      "Refresh local history": "ローカル履歴を更新",
      "Refresh": "更新",
      "Time": "時間",
      "Project": "プロジェクト",
      "Current workspace only": "現在のワークスペースのみ",
      "Switch to this folder · {0}": "このフォルダーに切り替え · {0}",
      "Messages: {0}": "メッセージ {0} 件",
      "Current · {0}": "現在 · {0}",
      "Running · Queued: {0}": "実行中 · 待機 {0}",
      "Running": "実行中",
      "Queued: {0}": "待機 {0}",
      "In this sidebar": "このサイドバー",
      "{0} · Messages: {1}": "{0} · メッセージ {1} 件",
      "Local Codex history": "ローカルの Codex 履歴",
      "Local Gemini history": "ローカルの Gemini 履歴",
      "Local Claude Code history": "ローカルの Claude Code 履歴",
      "Local Kimi history": "ローカルの Kimi 履歴",
      "Current folder": "現在のフォルダー",
      "No matching chats": "一致するチャットはありません",
      "Could not refresh local sessions. The previous list is still available.": "ローカルセッションを更新できません。以前の一覧を表示します。",
      "Set the {0} API key in settings first": "先に設定で {0} の API キーを入力してください",
      "Could not fetch local Ollama models (HTTP {0})": "ローカル Ollama モデルを取得できません (HTTP {0})",
      "Could not fetch models (HTTP {0})": "モデルを取得できません (HTTP {0})",
      "No downloaded Ollama models found": "ダウンロード済みの Ollama モデルがありません",
      "The provider returned no available models": "利用可能なモデルが返されませんでした",
      "Synced {0} models from {1}": "{1} から {0} モデルを同期しました",
      "local Ollama": "ローカルの Ollama",
      "your account": "アカウント",
      "Could not fetch models: {0}": "モデルの取得に失敗: {0}",
      "Back to slider": "スライダーに戻る",
      "Reasoning enabled": "推論オン",
      "Standard response": "標準応答",
      "Fast mode": "高速モード",
      "Faster output": "高速出力",
      "Levels": "レベル",
      "Toggle": "切り替え",
      "Sync local Ollama models": "ローカルの Ollama モデルを同期",
      "Sync account models": "アカウントのモデルを同期",
      "Custom model ID…": "カスタムモデル ID…",
      "Fast mode on ({0})": "高速モード有効 ({0})",
      "Enable fast mode ({0})": "高速モードを有効にする ({0})",
      "Restore provider defaults": "プロバイダーの既定値に戻す",
      "Obsidian vault": "Obsidian 保管庫",
      "Vault": "保管庫",
      "Current chat": "現在のチャット",
      "Recent Codex folders": "最近の Codex フォルダー",
      "Choose another folder…": "別のフォルダーを選択…",
      "Custom {0} model": "カスタム {0} モデル",
      "Enter a model ID to add it to this provider's list.": "モデル ID を入力してこのプロバイダーの一覧に追加します。",
      "e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7": "例: gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "Use model": "このモデルを使う",
      "Switched workspace to {0}": "ワークスペースを {0} に変更しました",
      "Local CLI": "ローカル CLI",
      "Cloud API": "クラウド API",
      "The agent is updating local session {0}. Click to refresh.": "エージェントがセッション {0} を更新中。クリックで再読み込み",
      "Syncing local session {0}. Click to refresh.": "ローカルセッション {0} を同期中。クリックで更新",
      "Generating · Queued: {0}": "生成中 · 待機 {0}",
      "Generating": "生成中",
      "Background: {0}": "バックグラウンド: {0}",
      "Syncing": "同期中",
      " (estimated)": "（推定）",
      "Context{0}: {1} / {2} ({3}%)": "コンテキスト{0}: {1} / {2} ({3}%)",
      "Cache hits: {0} tokens": "キャッシュヒット: {0} トークン",
      "Input: {0} · Output: {1}": "入力: {0} · 出力: {1}",
      "Last run: {0}s": "前回: {0} 秒",
      "Desktop sync": "デスクトップ同期",
      "Agent is writing…": "エージェントが書き込み中…",
      "Thinking: {0}": "思考中: {0}",
      "Synced the latest conversation ({0} messages)": "最新の会話を同期しました（{0} 件）",
      "The agent is running locally. Live sync is on.": "エージェントがローカルで実行中です。リアルタイム同期は有効です。",
      "Already up to date": "すでに最新です",
      "New chat {0}": "新しいチャット {0}",
      "Questions: {0}": "質問: {0} 件",
      "Select multiple": "複数選択",
      "Choose an option": "選択してください",
      "Answer each question, then confirm": "各質問に答えてから確定してください",
      "Select one or more, then confirm": "1 つ以上選んで確定してください",
      "Click to submit": "クリックで送信",
      "Confirmed: {0}": "確定済み: {0}",
      "Confirm choices": "選択を確認",
      "Answered {0} / {1}": "回答済み {0} / {1}",
      "Question {0}": "質問 {0}",
      "Multiple choices": "複数選択可",
      "Choose one to continue": "1 つ選んで続行",
      "Option {0}": "選択肢 {0}",
      "Recommended": "おすすめ",
      "Add your own answer (Enter to submit)…": "自由に回答（Enter で送信）…",
      "Skip": "スキップ",
      "Skipped": "スキップ済み",
      "Confirm": "確定",
      "Waiting for your choice above…": "上の選択肢から選んでください…",
      "Run canceled": "実行を中止しました",
      "Continuing with your selection…": "選択に沿って続行中…",
      "Image": "画像",
      "Quote: {0}": "引用: {0}",
      "Attachment": "添付ファイル",
      "Home.md": "Home.md",
      "What would you like to work on?": "何をしましょうか？",
      "This provider needs an API key.": "このプロバイダーには API キーが必要です。",
      "Summarize this note": "このノートを要約",
      "Review style and structure": "文体と構成を確認",
      "Explore the workspace": "ワークスペースを調べる",
      "Workspace · Steps: {0}": "ワークスペース · {0} ステップ",
      "My answers to the {0} questions are\n{1}": "{0} 件の質問への回答です。\n{1}",
      "For “{0}”, my choice is {1}": "「{0}」への回答は「{1}」です。",
      "Confirmed": "確定済み",
      "Copy response": "回答をコピー",
      "Copy": "コピー",
      "Copied to clipboard": "クリップボードにコピーしました",
      "Insert at the cursor in the current note": "現在のノートのカーソル位置に挿入",
      "Insert into note": "ノートに挿入",
      "Inserted at the cursor": "カーソル位置に挿入しました",
      "Open a Markdown note first": "先に Markdown ノートを開いてください",
      "Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}": "コンテキスト: {0} / {1} ({2}%)\n入力: {3} · 出力: {4}",
      "Please analyze the attached material and answer the question.": "添付資料を分析して質問に答えてください。",
      "{0}\n\n> *(Interrupted by a new instruction.)*": "{0}\n\n> *（新しい指示で中断しました）*",
      "*(Interrupted by a new instruction.)*": "*（新しい指示で中断しました）*",
      "Queue paused · {0}": "待ち行列を一時停止 · {0}",
      "Queued · {0}": "待機中 · {0}",
      "Resume from the first queued message": "待ち行列の先頭から再開",
      "Resume": "再開",
      "Clear pending messages": "待機中のメッセージを消去",
      "Clear": "消去",
      "Analyze attachments": "添付ファイルを分析",
      "+{0} attached": "添付 +{0}",
      "Interrupt and run now": "中断して今すぐ実行",
      "Run this first": "最優先で実行",
      "Move up one position": "1 つ上に移動",
      "Move up": "上へ移動",
      "Move back to the input to edit": "入力欄に戻して編集",
      "Edit": "編集",
      "Remove from queue": "待ち行列から削除",
      "Remove": "削除",
      "Thinking…": "思考中…",
      "0 steps · 0.0s": "0 ステップ · 0.0 秒",
      "Steps: {0} · {1}s": "{0} ステップ · {1} 秒",
      "Steps": "ステップ",
      "Stopped by user": "ユーザーが停止しました",
      "Add to queue (Enter)": "待ち行列に追加 (Enter)",
      "Add to queue": "待ち行列に追加",
      "Running · Enter to queue, Ctrl+Enter to interrupt…": "実行中 · Enter で待機、Ctrl+Enter で割り込み…",
      "The workspace selected when sending is unavailable. Select it again and resend.": "送信時のワークスペースが利用できません。選び直して再送してください。",
      "A local CLI may read files. Use API chat-only mode or explicitly select another permission.": "ローカル CLI はファイルを読む可能性があります。API のチャット専用モードか別の権限を選択してください。",
      "Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n": "この許可は CLI の今回のターン全体に適用され、ファイル編集やコマンド実行を含みます。範囲は CLI が制御し、個別の書き込みは確認できません。\n\n",
      "CLI turn canceled.": "今回の CLI 実行を中止しました。",
      "Permissions changed. Run canceled.": "権限が変わったため実行を中止しました。",
      "\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```": "\n\n[添付ノート]\nパス: {0}\n内容:\n```markdown\n{1}\n```",
      " (source: {0}{1})": " (出典: {0}{1})",
      "[Quote{0}]\n```\n{1}\n```": "[引用{0}]\n```\n{1}\n```",
      "[Attached file: {0}]\n```\n{1}\n```": "[添付ファイル: {0}]\n```\n{1}\n```",
      "Waiting for your choice": "選択を待っています",
      "Waiting for your choice below…": "下から選択してください…",
      "(No text output)": "（テキスト出力なし）",
      "**Run failed**: {0}": "**実行失敗**: {0}",
      "Codex turn failed": "Codex の実行に失敗しました",
      "Codex session connected": "Codex セッションに接続しました",
      "Codex is planning…": "Codex が計画中…",
      "Analyze task and plan steps": "タスクを分析して手順を計画",
      "Run command: {0}": "コマンドを実行: {0}",
      "Edit file: {0}": "ファイルを編集: {0}",
      "Reasoning…": "推論中…",
      "Run: {0}": "実行: {0}",
      "Codex is responding…": "Codex が応答中…",
      "Command: {0}": "コマンド: {0}",
      "Exit code {0}": "終了コード {0}",
      "File changes: {0}": "ファイルの変更: {0}",
      "File changes complete": "ファイルの変更が完了しました",
      "Codex exited with code {0}": "Codex がコード {0} で終了しました",
      "(Codex returned no text)": "（Codex からのテキストなし）",
      "- Image {0}: {1}": "- 画像 {0}: {1}",
      "\n\n[Local paths of attached images. Inspect as needed.]\n{0}": "\n\n[添付画像のローカルパス。必要に応じて確認してください。]\n{0}",
      "Gemini CLI connected. Planning…": "Gemini CLI に接続。計画中…",
      "Antigravity CLI connected": "Antigravity CLI に接続しました",
      "Gemini is responding…": "Gemini が応答中…",
      "Gemini is reasoning…": "Gemini が推論中…",
      "{0} (failed{1})": "{0}（失敗{1}）",
      "\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.": "\nデスクトップで実行中のセッションは自動で同期されます。別の質問は右上から新しいチャットを開始してください。",
      "Antigravity status: {0}{1}{2}": "Antigravity の状態: {0}{1}{2}",
      "Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.": "Antigravity CLI がコード {0} で終了しました。必要なら端末で agy を実行してログインしてください。",
      "(Antigravity returned no text)": "（Antigravity からのテキストなし）",
      "[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}": "[読み取り専用またはチャット専用です。分析のみ行い、ワークスペースにファイルを作成・変更・書き込みしないでください。]\n\n{0}",
      "\n\n[Local paths of attached images. Read as needed.]\n{0}": "\n\n[添付画像のローカルパス。必要に応じて確認してください。]\n{0}",
      "Kimi Code CLI is analyzing the task…": "Kimi Code CLI がタスクを分析中…",
      "Kimi Code CLI connected": "Kimi Code CLI に接続しました",
      "Kimi is reasoning…": "Kimi が推論中…",
      "Kimi is using {0}": "Kimi が {0} を使用中",
      "Kimi is responding…": "Kimi が応答中…",
      "Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.": "Kimi Code CLI の認証が必要です。端末で「{0} login」を実行するか、設定で Kimi を API モードにしてください。",
      "Kimi CLI exited with code {0}": "Kimi CLI がコード {0} で終了しました",
      "(Kimi returned no text)": "（Kimi からのテキストなし）",
      "Running {0} CLI…": "{0} CLI を実行中…",
      "Run {0} CLI": "{0} CLI を実行",
      "{0} CLI is responding…": "{0} CLI が応答中…",
      "Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.": "ローカルコマンド「{0}」が見つかりません ({1})。公式 CLI をインストールするか、設定で API モードに変更してください。",
      "Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.": "「{0}」が見つかりません。CLI をインストールするか、設定 → Astronote で {1} を API モードにしてください。",
      "Process exited with code {0}": "プロセスがコード {0} で終了しました",
      "Task stopped": "タスクを停止しました",
      "Chat-only mode disables workspace file tools": "チャット専用モードではファイル操作は無効です",
      "Read-only mode blocks file writes": "読み取り専用では書き込めません",
      "File not found: {0}": "ファイルが見つかりません: {0}",
      "Enter a search term": "キーワードを入力してください",
      "Search stopped": "検索を停止しました",
      "Missing file contents. Write canceled.": "内容がないため書き込みを中止しました",
      "User denied write to {0}": "ユーザーが {0} への書き込みを拒否しました",
      "Permissions changed or task stopped. Write canceled.": "権限変更またはタスク停止のため書き込みを中止しました",
      "Unknown tool: {0}": "不明なツール: {0}",
      "Set the Claude API key in Astronote settings.": "Astronote の設定で Claude の API キーを指定してください。",
      "You are a research and engineering assistant working in the user's local workspace.": "あなたはユーザーのローカルワークスペースで働く研究・開発アシスタントです。",
      "Selected workspace: {0}": "選択中のワークスペース: {0}",
      "File access mode: {0}": "ファイル権限: {0}",
      "Use ask_user_question to present interactive choices when a decision or confirmation is needed.": "判断や確認が必要なときは ask_user_question で選択肢を提示してください。",
      "Keep answers clear, accurate and concise. Preserve existing valid content when editing files.": "明確、正確かつ簡潔に答え、ファイル編集時には有効な既存の内容を保持してください。",
      "Contacting {0}…": "{0} に接続中…",
      "Request from {0}": "{0} にリクエスト",
      "Tool round {0}": "ツール呼び出し {0} 回目",
      "Analyze instructions": "指示を分析",
      "Claude API error ({0}): {1}": "Claude API エラー ({0}): {1}",
      "Ask user: {0}": "ユーザーに確認: {0}",
      "Using tool: {0}…": "ツール使用中: {0}…",
      "Tool round limit reached": "ツール呼び出し回数の上限に達しました",
      "Set the {0} API key in Astronote settings.": "Astronote の設定で {0} の API キーを指定してください。",
      "Use ask_user_question to present interactive choices when the user needs to decide.": "判断や確認が必要なときは ask_user_question で選択肢を提示してください。",
      "API error ({0}): {1}": "API エラー ({0}): {1}",
      "The provider returned an empty response": "プロバイダーからの応答が空です",
      "Astronote settings": "Astronote 設定",
      "Codex executable path": "Codex 実行ファイルのパス",
      "On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.": "Windows で空欄の場合、npm 版の codex.exe、VS Code 拡張機能、codex.cmd、システムの PATH の順に探します。",
      "Detect Codex CLI automatically": "Codex CLI を自動検出",
      "Connection": "接続方法",
      "Local claude CLI": "ローカルの claude CLI",
      "Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)": "モデル（例: claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2）",
      "claude executable path (CLI mode)": "claude 実行ファイルのパス（CLI モード）",
      "Gemini API (OpenAI compatible)": "Gemini API（OpenAI 互換）",
      "Local agy CLI": "ローカルの agy CLI",
      "Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)": "モデル（例: gemini-4-neon / gemini-4-carbon / gemini-3.8-flash）",
      "agy executable path (CLI mode)": "agy 実行ファイルのパス（CLI モード）",
      "Local kimi CLI": "ローカルの kimi CLI",
      "Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)": "モデル（例: kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3）",
      "kimi executable path (CLI mode)": "kimi 実行ファイルのパス（CLI モード）",
      "5. DeepSeek": "5. DeepSeek",
      "Model (e.g. deepseek-v4-pro / deepseek-flash)": "モデル（例: deepseek-v4-pro / deepseek-flash）",
      "6. GLM (Z.ai)": "6. GLM (Z.ai)",
      "Z.ai API key": "Z.ai API キー",
      "Model (e.g. glm-5.4 / glm-5.3 / glm-5)": "モデル（例: glm-5.4 / glm-5.3 / glm-5）",
      "7. MiniMax": "7. MiniMax",
      "Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)": "モデル（例: MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3）",
      "8. Qwen (Alibaba Cloud)": "8. Qwen (Alibaba Cloud)",
      "Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)": "モデル（例: qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash）",
      "9. Doubao (ByteDance)": "9. Doubao (ByteDance)",
      "Volcengine Ark API key": "Volcengine Ark API キー",
      "Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)": "モデル（例: doubao-seed-evolving / doubao-seed-2-1-pro-260915）",
      "Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)": "モデル（例: grok-4.7 / grok-4.6 / grok-4-fast）",
      "11. OpenRouter": "11. OpenRouter",
      "Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)": "モデル（例: openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra）",
      "12. Ollama (local)": "12. Ollama（ローカル）",
      "API key (optional for local use)": "API キー（ローカルでは任意）",
      "Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)": "モデル（例: qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b）",
      "No local key required (default http://127.0.0.1:11434/v1)": "ローカルではキー不要（既定 http://127.0.0.1:11434/v1）",
      "Using a legacy key. Selecting a saved secret removes the old key from plugin settings.": "旧設定のキーを使用中です。保存済みのシークレットを選ぶと、古いキーは設定から削除されます。",
      "Choose a secret saved in Obsidian. Astronote stores only its name.": "Obsidian に保存したシークレットを選択してください。Astronote は名前だけを保存します。",
      "Could not read that secret. Previous settings retained.": "シークレットを読み取れないため以前の設定を維持しました。",
      "Use a version of Obsidian with secret storage to read this key.": "このキーにはシークレット管理対応の Obsidian が必要です。",
      "This version lacks secret storage. Your key will be saved in the plugin's data.json.": "このバージョンにはシークレット管理機能がありません。キーはプラグインの data.json に保存されます。",
      "Enter your API key": "API キーを入力",
      "Model name": "モデル名",
      "Open Astronote": "Astronote を開く",
      "Open Astronote sidebar": "Astronote サイドバーを開く",
      "Quote selection in Astronote": "選択範囲を Astronote に引用",
      "Select text in a note or an Astronote conversation first": "先にノートか Astronote の会話でテキストを選択してください",
      "Capture a region and ask AI": "範囲をキャプチャして AI に質問",
      "Ask AI about selection": "選択範囲について AI に質問",
      "Quote in sidebar": "サイドバーで引用",
      "Astronote chat": "Astronote のチャット",
      "Ask AI": "AI に質問",
      "Quote": "引用",
      "Ask about the selected text…": "選択したテキストについて質問…",
      "Send question": "質問を送信",
      "Drag to select an image, equation, PDF, or note · Esc to cancel": "ドラッグで画像、数式、PDF、ノートを選択 · Esc でキャンセル",
      "Capture-{0}x{1}.png": "キャプチャ-{0}x{1}.png",
      "Screenshot added to the chat input": "チャットの入力欄に画像を追加しました",
      "Selected text added to the chat input": "チャットの入力欄に選択テキストを追加しました",
      "No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.": "テキストや画像を取得できません。直接テキストを選ぶか、Ctrl+V で画像を貼り付けてください。",
      "en-US": "ja-JP",
      "Show earlier messages ({0} remaining)": "以前のメッセージを表示（残り {0} 件）",
      " ({0})": " ({0})",
      "Interface language": "表示言語",
      "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.": "変更後は実行中のタスクを終えてから、Astronote を再度有効にするか Obsidian を再起動してください。",
      "Follow Obsidian": "Obsidian に合わせる",
      "Reload Astronote to apply the new language.": "言語を適用するには Astronote を再度有効にしてください。",
      "Base URL": "ベース URL",
      "{0} API key": "{0} API キー",
      "Access to configuration and Git folders is blocked": "設定フォルダーと Git フォルダーにはアクセスできません",
      "Create or update a workspace file outside configuration and Git folders.": "設定と Git のフォルダー以外でファイルを作成または更新します。",
      "The target changed. Review it again.": "対象が変更されました。もう一度確認してください。",
      "Previous page": "前のページ",
      "Next page": "次のページ",
      "Review changes": "変更を確認",
      "Keep selection and insert below": "選択範囲を残して下に挿入",
      "Replace selection": "選択範囲を置換",
      "Apply changes": "変更を適用",
      "Only UTF-8 text can be edited.": "UTF-8 テキストのみ編集できます。",
      "Nothing to undo": "元に戻せる変更がありません",
      "Source unavailable": "出典を開けません",
      "Change undone": "変更を元に戻しました",
      "Source text changed or is ambiguous. Opened the file.": "原文が変わったか、複数の一致があります。ファイルを開きました。",
      "Sources for this turn · {0}": "このやり取りの資料 · {0}",
      "Related sources": "関連資料",
      "Questions": "質問一覧",
      "Save research note": "研究ノートにまとめる",
      "No replies to save": "保存する回答がありません",
      "Note title": "ノートのタイトル",
      "Markdown preview": "Markdown プレビュー",
      "Create note": "ノートを作成",
      "Include replies · {0}/{1}": "回答を含める · {0}/{1}",
      "Edited draft · selection locked": "下書き編集中 · 選択を固定しました",
      "Focus chat input": "チャット入力欄にフォーカス",
      "Preview inserting the latest reply": "最新の回答の挿入をプレビュー",
      "No completed reply to preview": "プレビューできる回答がありません",
      "Stop current generation": "現在の生成を停止",
      "No generation in this chat": "このチャットで生成中の回答はありません",
      "Session library": "セッション一覧",
      "Search projects, titles and saved messages": "プロジェクト、タイトル、保存済みメッセージを検索",
      "Favorites": "お気に入り",
      "Remove favorite": "お気に入りから削除",
      "Add favorite": "お気に入りに追加",
      "Chats · {0}": "チャット · {0}",
      "Resume session": "セッションを再開",
      "Switch {0} to CLI mode": "{0} を CLI モードに切り替える",
      "Undo file creation?": "ファイルの作成を取り消しますか？",
      "Undo last Astronote change": "Astronote の直前の変更を元に戻す",
      "Move the unchanged file to trash.": "変更のないファイルをゴミ箱に移動します。",
      "Undo": "元に戻す",
      "Image exceeds 10 MiB": "画像が 10 MiB を超えています",
      "Save this reply": "この回答を保存"
    },
    "ko": {
      "Unsafe batch arguments. Choose the CLI executable.": "안전하지 않은 인수입니다. CLI 실행 파일을 선택하세요.",
      "Copy failed. Select the reply and copy it manually.": "복사하지 못했습니다. 답변을 선택하고 직접 복사하세요.",
      "Optional relative folder to narrow the search.": "검색 범위를 제한하는 상대 폴더(선택 사항).",
      "Support Astronote": "Astronote 후원하기",
      "Astronote is free and open source. Sponsorship is optional.": "Astronote는 무료 오픈 소스입니다. 후원은 선택 사항입니다.",
      "DeepSeek": "DeepSeek",
      "GLM (Z.ai)": "GLM (Z.ai)",
      "MiniMax": "MiniMax",
      "Qwen (Alibaba Cloud)": "Qwen (Alibaba Cloud)",
      "Doubao (ByteDance)": "Doubao (ByteDance)",
      "Doubao": "Doubao",
      "OpenRouter": "OpenRouter",
      "Ollama (local)": "Ollama(로컬)",
      "Local": "로컬",
      "Coding and long-running agents · 1M": "코딩 및 장기 에이전트 작업 · 1M",
      "Balanced speed and reasoning · 1M": "속도와 추론의 균형 · 1M",
      "Research and mathematics · 1M": "연구 및 수학 · 1M",
      "Low latency · 1M": "짧은 지연 시간 · 1M",
      "Flagship · 1M · Low–XHigh": "최상위 모델 · 1M · Low–XHigh",
      "Efficient reasoning · Low–XHigh": "효율적인 추론 · Low–XHigh",
      "Fast and lightweight · Low–XHigh": "가볍고 빠름 · Low–XHigh",
      "Long-context Flash · Minimal–High": "긴 문맥용 Flash · Minimal–High",
      "Multimodal · Minimal–High": "멀티모달 · Minimal–High",
      "Fast, low cost · Minimal–High": "빠르고 저렴함 · Minimal–High",
      "Pro reasoning preview · Low–High": "Pro 추론 미리보기 · Low–High",
      "2–3× speed (highspeed)": "2~3배 속도 (highspeed)",
      "3T flagship · 1M context · Reasoning toggle": "3T 최상위 · 1M 문맥 · 추론 전환",
      "K3.1 Pro · 2–3× speed": "K3.1 Pro · 2~3배 속도",
      "2.8T flagship · 1M context": "2.8T 최상위 · 1M 문맥",
      "V4 flagship · 1M · Off/Low/High/Max": "V4 최상위 1M · 1M · Off/Low/High/Max",
      "V4.1 Flash · 1M · Fast multimodal": "V4.1 Flash · 1M · 고속 멀티모달",
      "Flagship reasoning · Low/High/Max": "최상위 추론 · Low/High/Max",
      "Deep reasoning · High/Max": "심층 추론 · High/Max",
      "Fast reasoning · Low/High/Max": "빠른 추론 · Low/High/Max",
      "General purpose · Reasoning toggle": "범용 · 추론 전환",
      "Coding · Reasoning toggle": "코딩 · 추론 전환",
      "2.74T flagship · Off–Max": "2.74T 최상위 · Off–Max",
      "High speed · Off–Max": "고속 · Off–Max",
      "1M multimodal · Off/Adaptive/On": "1M 멀티모달 · Off/Adaptive/On",
      "Engineering and agents · Reasoning toggle": "개발 및 에이전트 · 추론 전환",
      "Legacy compatibility · Reasoning toggle": "이전 버전 호환 · 추론 전환",
      "Alibaba flagship · Reasoning toggle": "Alibaba 최상위 · 추론 전환",
      "Reasoning and coding · Reasoning toggle": "추론 및 코딩 · 추론 전환",
      "Long documents · Reasoning toggle": "긴 문서 · 추론 전환",
      "Everyday tasks · Reasoning toggle": "일상 작업 · 추론 전환",
      "Fast responses · Reasoning toggle": "빠른 응답 · 추론 전환",
      "1024K multimodal and coding · Reasoning toggle": "1024K 멀티모달 및 코딩 · 추론 전환",
      "ByteDance multimodal · Reasoning toggle": "ByteDance 멀티모달 · 추론 전환",
      "High throughput · Reasoning toggle": "높은 처리량 · 추론 전환",
      "Fast, low cost · Reasoning toggle": "빠르고 저렴함 · 추론 전환",
      "xAI multimodal · Low–Extra High": "xAI 멀티모달 · Low–Extra High",
      "Engineering and search · Low–Extra High": "개발 및 검색 · Low–Extra High",
      "2M context · Off–High": "2M 문맥 · Off–High",
      "Automatic routing · Off–High": "자동 라우팅 · Off–High",
      "Anthropic via OpenRouter": "OpenRouter를 통한 Anthropic",
      "OpenAI via OpenRouter": "OpenRouter를 통한 OpenAI",
      "Google via OpenRouter": "OpenRouter를 통한 Google",
      "xAI via OpenRouter": "OpenRouter를 통한 xAI",
      "Qwen3 32B (local)": "Qwen3 32B(로컬)",
      "Local inference · Reasoning toggle": "로컬 추론 · 추론 전환",
      "DeepSeek R1 14B (local)": "DeepSeek R1 14B(로컬)",
      "Local inference · Reasoning always on": "로컬 추론 · 추론 항상 켬",
      "Llama 4 Scout (local)": "Llama 4 Scout(로컬)",
      "Local inference · Long context": "로컬 추론 · 긴 문맥",
      "Gemma 3 27B (local)": "Gemma 3 27B(로컬)",
      "Lightweight local model": "경량 로컬 모델",
      "Default (config.toml)": "기본값 (config.toml)",
      "Default": "기본값",
      "Chat only": "채팅 전용",
      "Disable workspace file tools": "작업 공간 파일 도구 사용 안 함",
      "Read only": "읽기 전용",
      "Allow reading and searching. Block changes.": "읽기와 검색만 허용하고 변경은 차단합니다",
      "Confirm before writing": "쓰기 전 확인",
      "Ask to write": "쓰기 확인",
      "Review each file write before it runs": "파일에 쓸 때마다 먼저 확인합니다",
      "Workspace write": "작업 공간 쓰기",
      "Allow automatic reads and writes in the workspace": "작업 공간에서 자동 읽기와 쓰기를 허용합니다",
      "Full access": "전체 접근",
      "Allow file writes and, with a CLI, potentially unrestricted commands": "파일 쓰기를 허용하며 CLI 명령 실행에 제한이 없을 수 있습니다",
      "No workspace selected": "선택한 작업 공간이 없습니다",
      "Enter a path": "경로를 입력하세요",
      "Use a relative path inside the selected workspace": "작업 공간 안의 상대 경로를 사용하세요",
      "Path segments \".\" and \"..\" are not allowed": "경로에 \".\" 또는 \"..\"을 쓸 수 없습니다",
      "The target is outside the selected workspace": "대상이 선택한 작업 공간 밖에 있습니다",
      "Custom": "사용자 지정",
      "Synced": "동기화됨",
      "{0} Codex model": "{0} Codex 모델",
      "{0} Claude model": "{0} Claude 모델",
      "{0} Gemini model": "{0} Gemini 모델",
      "{0} reasoning model": "{0} 추론 모델",
      "{0} DeepSeek model": "{0} DeepSeek 모델",
      "{0} GLM reasoning model": "{0} GLM 추론 모델",
      "{0} GLM model · Reasoning toggle": "{0} GLM 모델 · 추론 전환",
      "{0} MiniMax model": "{0} MiniMax 모델",
      "{0} Qwen model · Reasoning toggle": "{0} Qwen 모델 · 추론 전환",
      "{0} Doubao model · Reasoning toggle": "{0} Doubao 모델 · 추론 전환",
      "{0} xAI model": "{0} xAI 모델",
      "{0} OpenRouter model": "{0} OpenRouter 모델",
      "{0} local reasoning model": "{0} 로컬 추론 모델",
      "{0} local model · Reasoning toggle": "{0} 로컬 모델 · 추론 전환",
      "{0} local Ollama model": "{0} 로컬 Ollama 모델",
      "{0} model · Reasoning toggle": "{0} 모델 · 추론 전환",
      "Default model": "기본 모델",
      "Deep reasoning": "심층 추론",
      "Standard": "표준",
      "Reasoning": "추론",
      "List files and subdirectories in a workspace folder. Defaults to the workspace root.": "작업 공간의 파일과 하위 폴더를 나열합니다. 기본 위치는 루트입니다.",
      "Relative directory path. Use an empty string for the workspace root.": "상대 폴더 경로. 빈 문자열은 루트를 뜻합니다.",
      "Read the contents of a Markdown or text file in the workspace.": "작업 공간의 Markdown 또는 텍스트 파일을 읽습니다.",
      "Relative file path, e.g. Home.md": "상대 파일 경로(예: Home.md)",
      "Search paths and contents of Markdown and text files in this workspace.": "Markdown 및 텍스트 파일의 경로와 내용을 검색합니다.",
      "Search term": "검색어",
      "Relative path, e.g. Projects/New note.md": "상대 경로(예: Projects/New note.md)",
      "Complete file contents": "파일 전체 내용",
      "Ask the user to choose between options when a decision, preference, or more information is needed.": "결정이나 추가 정보가 필요할 때 사용자에게 선택지를 제시합니다.",
      "Question for the user": "사용자에게 할 질문",
      "Allow multiple selections. Defaults to false.": "복수 선택 허용. 기본값은 false입니다.",
      "Two to six selectable options": "선택지 2~6개",
      "Short option label": "짧은 선택지 이름",
      "Optional details": "추가 설명(선택 사항)",
      "{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]": "{0}\n\n{1}이 CLI는 비대화형입니다. ask_question 및 request_user_input은 즉시 빈 응답을 반환합니다. 결정이나 확인이 필요하면 기본값을 가정해 파일을 수정하지 마세요. 선택지를 간단히 설명한 다음 다음 형식의 블록을 출력하고 턴을 끝내 사용자 선택을 기다리세요. ```mais-question JSON ({\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} / {\"questions\":[...]})]",
      "Untitled session ({0})": "제목 없는 세션 ({0})",
      "Read file": "파일 읽기",
      "Edit file": "파일 편집",
      "Write file": "파일 쓰기",
      "Run command": "명령 실행",
      "Search the web": "웹 검색",
      "Ask a question": "질문하기",
      "Update plan": "계획 업데이트",
      "Update status": "상태 업데이트",
      "Call subagent": "하위 에이전트 호출",
      "Call MCP tool": "MCP 도구 호출",
      "Tool": "도구",
      "List folder": "폴더 목록 보기",
      "Search workspace": "작업 공간 검색",
      "Ask user": "사용자에게 질문",
      "Error: {0}": "오류: {0}",
      "Items: {0}": "항목 {0}개",
      "Characters read: {0}": "{0}자 읽음",
      "Update workspace files": "작업 공간 파일 업데이트",
      "{0} and others ({1} files)": "{0} 등 파일 {1}개",
      "Choose an option below.": "아래에서 선택하세요.",
      "Using tool: {0}": "도구 사용 중: {0}",
      "Select an option below.": "아래에서 선택하세요.",
      "Waiting for your choice…": "선택 대기 중…",
      "Gemini · {0}…": "Gemini · {0}…",
      "Gemini is thinking…": "Gemini가 생각 중…",
      "The session file changed while it was being read": "읽는 중에 세션 파일이 변경되었습니다",
      "Codex is working…": "Codex 작업 중…",
      "Kimi is working…": "Kimi 작업 중…",
      "Global / no folder": "전체 / 폴더 없음",
      "Choose a workspace folder": "작업 공간 폴더 선택",
      "$dlg.Description = 'Choose a workspace folder';": "$dlg.Description = '작업 공간 폴더 선택';",
      "Current vault": "현재 보관함",
      "Desktop": "바탕 화면",
      "Documents": "문서",
      "Home": "홈",
      "Open the Windows folder picker": "Windows 폴더 선택 창 열기",
      "System picker": "시스템에서 선택",
      "Go to parent folder": "상위 폴더로",
      "Up": "위로",
      "Path…": "경로…",
      "Go": "이동",
      "Filter subfolders…": "하위 폴더 필터링…",
      "Cancel": "취소",
      "Select folder": "폴더 선택",
      "Folder not found: {0}": "폴더를 찾을 수 없음: {0}",
      "Selected: {0}": "선택: {0}",
      "Cannot read folder: {0}": "폴더를 읽을 수 없음: {0}",
      "Permission denied": "권한이 없습니다",
      "No matching subfolders": "일치하는 하위 폴더 없음",
      "No subfolders. Click “Select folder” to use this folder.": "하위 폴더가 없습니다. 이 폴더를 쓰려면 ‘폴더 선택’을 누르세요.",
      "OK": "확인",
      "Ask per turn": "매 턴 확인",
      "Confirm before running": "실행 전 확인",
      "Approve the whole CLI turn. Individual writes cannot be reviewed.": "CLI 한 턴 전체를 승인합니다. 쓰기마다 확인할 수 없습니다.",
      "API only. A CLI may still read files.": "API 전용입니다. CLI는 파일을 읽을 수 있습니다.",
      "Plan mode": "계획 모드",
      "Ask the CLI to use its native plan mode. The CLI enforces the limits.": "CLI의 계획 모드를 요청합니다. 제한은 CLI가 적용합니다.",
      "Use the CLI's editing mode. The CLI controls the scope.": "CLI 편집 모드를 사용합니다. 범위는 CLI가 제어합니다.",
      "Allow this CLI turn?": "이번 CLI 턴을 허용할까요?",
      "Confirm file write": "파일 쓰기 확인",
      "Workspace: {0}": "작업 공간: {0}",
      "Local CLI: {0}": "로컬 CLI: {0}",
      "Target file: {0}": "대상 파일: {0}",
      "Cancel run": "실행 취소",
      "Deny write": "쓰기 거부",
      "Allow this turn": "이번 턴만 허용",
      "Allow write": "쓰기 허용",
      "Switch provider": "제공자 전환",
      "Find or switch conversations": "대화 검색 또는 전환",
      "Sync with local agent sessions now": "로컬 에이전트 세션과 지금 동기화",
      "New chat": "새 채팅",
      "Open settings": "설정 열기",
      "Input processing speed": "입력 처리 속도",
      "Output speed": "출력 속도",
      "Local session sync. Click to refresh.": "로컬 세션 동기화. 클릭하여 새로 고침",
      "Idle": "대기 중",
      "Drop images, notes, or code files here": "이미지, 노트, 코드 파일을 여기에 놓으세요",
      "Ask a question, paste an image, or drop a file…": "질문을 입력하거나 이미지 또는 파일을 추가하세요…",
      "Choose a model, reasoning level, or fast mode": "모델, 추론 수준 또는 빠른 모드 선택",
      "Select a region to ask about": "질문할 영역 선택",
      "Capture region": "영역 캡처",
      "Attach an image, file, or the current note": "이미지, 파일 또는 현재 노트 첨부",
      "Add attachment": "첨부 추가",
      "Stop current task": "현재 작업 중지",
      "Interrupt and run now (Ctrl+Enter)": "중단하고 지금 실행 (Ctrl+Enter)",
      "Run now": "지금 실행",
      "Send": "보내기",
      "Switch workspace": "작업 공간 전환",
      "Change file access and approvals": "파일 접근 및 승인 설정 변경",
      "Could not read file": "파일을 읽을 수 없습니다",
      "Could not read text": "텍스트를 읽을 수 없습니다",
      "Pasted-image-{0}.png": "붙여넣은-이미지-{0}.png",
      "Image {0} exceeds the 10 MiB limit": "이미지 {0}의 크기가 10 MiB를 초과합니다",
      "Could not read image: {0}": "이미지를 읽을 수 없음: {0}",
      "File {0} exceeds the 512 KiB text limit": "파일 {0}이 텍스트 제한인 512 KiB를 초과합니다",
      "{0}\n…(truncated)": "{0}\n…(잘림)",
      "Could not read {0} as text": "{0}을(를) 텍스트로 읽을 수 없습니다",
      "Screenshot.png": "스크린샷.png",
      "Invalid image data": "잘못된 이미지 데이터",
      "Please explain the quoted passage.": "인용한 부분을 설명해 주세요.",
      "No note open": "열린 노트 없음",
      "Attach current note": "현재 노트 첨부",
      "{0} · Send the path and first 6,000 characters": "{0} · 경로와 처음 6,000자 전송",
      "Upload an image or file…": "이미지 또는 파일 업로드…",
      "Paste with Ctrl+V or drag and drop": "Ctrl+V로 붙여넣거나 끌어다 놓기",
      "Ask about a region": "선택 영역에 대해 질문",
      "Select a chart, equation, or part of a PDF": "차트, 수식 또는 PDF 일부 선택",
      "Note attached: {0}": "첨부된 노트: {0}",
      "Exclude this note for this turn": "이번 턴에 이 노트 제외",
      "Remove current note": "현재 노트 첨부 해제",
      "Remove image": "이미지 제거",
      "Remove attachment": "첨부 제거",
      "Delete chat": "채팅 삭제",
      "Search {0} chats…": "{0} 채팅 검색…",
      "Refresh local history": "로컬 기록 새로 고침",
      "Refresh": "새로 고침",
      "Time": "시간",
      "Project": "프로젝트",
      "Current workspace only": "현재 작업 공간만",
      "Switch to this folder · {0}": "이 폴더로 전환 · {0}",
      "Messages: {0}": "메시지 {0}개",
      "Current · {0}": "현재 · {0}",
      "Running · Queued: {0}": "실행 중 · 대기 {0}",
      "Running": "실행 중",
      "Queued: {0}": "대기 {0}",
      "In this sidebar": "이 사이드바",
      "{0} · Messages: {1}": "{0} · 메시지 {1}개",
      "Local Codex history": "로컬 Codex 기록",
      "Local Gemini history": "로컬 Gemini 기록",
      "Local Claude Code history": "로컬 Claude Code 기록",
      "Local Kimi history": "로컬 Kimi 기록",
      "Current folder": "현재 폴더",
      "No matching chats": "일치하는 채팅 없음",
      "Could not refresh local sessions. The previous list is still available.": "로컬 세션을 새로 고칠 수 없어 이전 목록을 유지합니다.",
      "Set the {0} API key in settings first": "설정에서 {0} API 키를 먼저 입력하세요",
      "Could not fetch local Ollama models (HTTP {0})": "로컬 Ollama 모델을 가져올 수 없음 (HTTP {0})",
      "Could not fetch models (HTTP {0})": "모델을 가져올 수 없음 (HTTP {0})",
      "No downloaded Ollama models found": "다운로드한 Ollama 모델 없음",
      "The provider returned no available models": "제공자가 사용 가능한 모델을 반환하지 않았습니다",
      "Synced {0} models from {1}": "{1}에서 모델 {0}개 동기화됨",
      "local Ollama": "로컬 Ollama",
      "your account": "계정",
      "Could not fetch models: {0}": "모델 가져오기 실패: {0}",
      "Back to slider": "슬라이더로 돌아가기",
      "Reasoning enabled": "추론 켜짐",
      "Standard response": "표준 응답",
      "Fast mode": "빠른 모드",
      "Faster output": "빠른 출력",
      "Levels": "단계",
      "Toggle": "전환",
      "Sync local Ollama models": "로컬 Ollama 모델 동기화",
      "Sync account models": "계정 모델 동기화",
      "Custom model ID…": "사용자 지정 모델 ID…",
      "Fast mode on ({0})": "빠른 모드 켜짐 ({0})",
      "Enable fast mode ({0})": "빠른 모드 켜기 ({0})",
      "Restore provider defaults": "제공자 기본값 복원",
      "Obsidian vault": "Obsidian 보관함",
      "Vault": "보관함",
      "Current chat": "현재 채팅",
      "Recent Codex folders": "최근 Codex 폴더",
      "Choose another folder…": "다른 폴더 선택…",
      "Custom {0} model": "사용자 지정 {0} 모델",
      "Enter a model ID to add it to this provider's list.": "이 제공자 목록에 추가할 모델 ID를 입력하세요.",
      "e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7": "예: gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "Use model": "이 모델 사용",
      "Switched workspace to {0}": "작업 공간을 {0}(으)로 전환했습니다",
      "Local CLI": "로컬 CLI",
      "Cloud API": "클라우드 API",
      "The agent is updating local session {0}. Click to refresh.": "에이전트가 로컬 세션 {0}을 업데이트 중입니다. 클릭하여 새로 고침",
      "Syncing local session {0}. Click to refresh.": "로컬 세션 {0} 동기화 중. 클릭하여 새로 고침",
      "Generating · Queued: {0}": "생성 중 · 대기 {0}",
      "Generating": "생성 중",
      "Background: {0}": "백그라운드: {0}",
      "Syncing": "동기화 중",
      " (estimated)": " (추정)",
      "Context{0}: {1} / {2} ({3}%)": "문맥{0}: {1} / {2} ({3}%)",
      "Cache hits: {0} tokens": "캐시 적중: 토큰 {0}개",
      "Input: {0} · Output: {1}": "입력: {0} · 출력: {1}",
      "Last run: {0}s": "마지막 실행: {0}초",
      "Desktop sync": "데스크톱 동기화",
      "Agent is writing…": "에이전트가 작성 중…",
      "Thinking: {0}": "생각 중: {0}",
      "Synced the latest conversation ({0} messages)": "최신 대화 동기화 완료(메시지 {0}개)",
      "The agent is running locally. Live sync is on.": "에이전트가 로컬에서 실행 중이며 실시간 동기화가 켜져 있습니다.",
      "Already up to date": "이미 최신 상태입니다",
      "New chat {0}": "새 채팅 {0}",
      "Questions: {0}": "질문 {0}개",
      "Select multiple": "여러 개 선택",
      "Choose an option": "옵션 선택",
      "Answer each question, then confirm": "각 질문에 답한 후 확인하세요",
      "Select one or more, then confirm": "하나 이상 선택하고 확인하세요",
      "Click to submit": "클릭하여 제출",
      "Confirmed: {0}": "확인됨: {0}",
      "Confirm choices": "선택 확인",
      "Answered {0} / {1}": "응답 {0} / {1}",
      "Question {0}": "질문 {0}",
      "Multiple choices": "복수 선택",
      "Choose one to continue": "계속하려면 하나를 선택하세요",
      "Option {0}": "선택지 {0}",
      "Recommended": "추천",
      "Add your own answer (Enter to submit)…": "직접 답변 입력(Enter로 제출)…",
      "Skip": "건너뛰기",
      "Skipped": "건너뜀",
      "Confirm": "확인",
      "Waiting for your choice above…": "위에서 선택해 주세요…",
      "Run canceled": "실행이 취소되었습니다",
      "Continuing with your selection…": "선택에 따라 계속 진행 중…",
      "Image": "이미지",
      "Quote: {0}": "인용: {0}",
      "Attachment": "첨부 파일",
      "Home.md": "Home.md",
      "What would you like to work on?": "무엇을 도와드릴까요?",
      "This provider needs an API key.": "이 제공자에는 API 키가 필요합니다.",
      "Summarize this note": "이 노트 요약",
      "Review style and structure": "문체와 구조 검토",
      "Explore the workspace": "작업 공간 살펴보기",
      "Workspace · Steps: {0}": "작업 공간 · {0}단계",
      "My answers to the {0} questions are\n{1}": "질문 {0}개에 대한 답변입니다.\n{1}",
      "For “{0}”, my choice is {1}": "‘{0}’에 대한 제 선택은 ‘{1}’입니다.",
      "Confirmed": "확인됨",
      "Copy response": "응답 복사",
      "Copy": "복사",
      "Copied to clipboard": "클립보드에 복사했습니다",
      "Insert at the cursor in the current note": "현재 노트의 커서 위치에 삽입",
      "Insert into note": "노트에 삽입",
      "Inserted at the cursor": "커서 위치에 삽입했습니다",
      "Open a Markdown note first": "먼저 Markdown 노트를 여세요",
      "Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}": "문맥: {0} / {1} ({2}%)\n입력: {3} · 출력: {4}",
      "Please analyze the attached material and answer the question.": "첨부 자료를 분석하고 질문에 답해 주세요.",
      "{0}\n\n> *(Interrupted by a new instruction.)*": "{0}\n\n> *(새 지시로 중단됨)*",
      "*(Interrupted by a new instruction.)*": "*(새 지시로 중단됨)*",
      "Queue paused · {0}": "대기열 일시 중지 · {0}",
      "Queued · {0}": "대기 중 · {0}",
      "Resume from the first queued message": "대기열 첫 메시지부터 재개",
      "Resume": "재개",
      "Clear pending messages": "대기 중인 메시지 지우기",
      "Clear": "지우기",
      "Analyze attachments": "첨부 파일 분석",
      "+{0} attached": "첨부 +{0}",
      "Interrupt and run now": "중단하고 지금 실행",
      "Run this first": "먼저 실행",
      "Move up one position": "한 칸 위로",
      "Move up": "위로 이동",
      "Move back to the input to edit": "입력란으로 되돌려 편집",
      "Edit": "편집",
      "Remove from queue": "대기열에서 제거",
      "Remove": "제거",
      "Thinking…": "생각 중…",
      "0 steps · 0.0s": "0단계 · 0.0초",
      "Steps: {0} · {1}s": "{0}단계 · {1}초",
      "Steps": "단계",
      "Stopped by user": "사용자가 중지함",
      "Add to queue (Enter)": "대기열에 추가 (Enter)",
      "Add to queue": "대기열에 추가",
      "Running · Enter to queue, Ctrl+Enter to interrupt…": "실행 중 · Enter로 대기, Ctrl+Enter로 중단 후 실행…",
      "The workspace selected when sending is unavailable. Select it again and resend.": "전송 시 선택한 작업 공간을 사용할 수 없습니다. 다시 선택하고 보내세요.",
      "A local CLI may read files. Use API chat-only mode or explicitly select another permission.": "로컬 CLI는 파일을 읽을 수 있습니다. API 채팅 전용 모드 또는 다른 권한을 선택하세요.",
      "Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n": "이번 CLI 턴 전체에 파일 편집과 명령 실행을 허용합니다. 범위는 CLI가 제어하며 개별 쓰기 작업을 확인할 수 없습니다.\n\n",
      "CLI turn canceled.": "이번 CLI 턴이 취소되었습니다.",
      "Permissions changed. Run canceled.": "권한이 변경되어 실행이 취소되었습니다.",
      "\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```": "\n\n[첨부 노트]\n경로: {0}\n내용:\n```markdown\n{1}\n```",
      " (source: {0}{1})": " (출처: {0}{1})",
      "[Quote{0}]\n```\n{1}\n```": "[인용{0}]\n```\n{1}\n```",
      "[Attached file: {0}]\n```\n{1}\n```": "[첨부 파일: {0}]\n```\n{1}\n```",
      "Waiting for your choice": "선택 대기 중",
      "Waiting for your choice below…": "아래에서 선택해 주세요…",
      "(No text output)": "(텍스트 출력 없음)",
      "**Run failed**: {0}": "**실행 실패**: {0}",
      "Codex turn failed": "Codex 턴 실패",
      "Codex session connected": "Codex 세션 연결됨",
      "Codex is planning…": "Codex 계획 수립 중…",
      "Analyze task and plan steps": "작업 분석 및 단계 계획",
      "Run command: {0}": "명령 실행: {0}",
      "Edit file: {0}": "파일 편집: {0}",
      "Reasoning…": "추론 중…",
      "Run: {0}": "실행: {0}",
      "Codex is responding…": "Codex 응답 중…",
      "Command: {0}": "명령: {0}",
      "Exit code {0}": "종료 코드 {0}",
      "File changes: {0}": "파일 변경: {0}",
      "File changes complete": "파일 변경 완료",
      "Codex exited with code {0}": "Codex 종료 코드 {0}",
      "(Codex returned no text)": "(Codex가 텍스트를 반환하지 않음)",
      "- Image {0}: {1}": "- 이미지 {0}: {1}",
      "\n\n[Local paths of attached images. Inspect as needed.]\n{0}": "\n\n[첨부 이미지의 로컬 경로입니다. 필요하면 확인하세요.]\n{0}",
      "Gemini CLI connected. Planning…": "Gemini CLI 연결됨. 계획 수립 중…",
      "Antigravity CLI connected": "Antigravity CLI 연결됨",
      "Gemini is responding…": "Gemini 응답 중…",
      "Gemini is reasoning…": "Gemini 추론 중…",
      "{0} (failed{1})": "{0} (실패{1})",
      "\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.": "\n데스크톱에서 실행 중인 세션은 자동 동기화됩니다. 별도 질문은 오른쪽 위에서 새 채팅을 시작하세요.",
      "Antigravity status: {0}{1}{2}": "Antigravity 상태: {0}{1}{2}",
      "Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.": "Antigravity CLI 종료 코드 {0}. 필요하면 터미널에서 agy를 실행해 로그인하세요.",
      "(Antigravity returned no text)": "(Antigravity가 텍스트를 반환하지 않음)",
      "[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}": "[읽기 전용 또는 채팅 전용 모드입니다. 분석만 하고 작업 공간에서 파일을 생성, 수정 또는 기록하지 마세요.]\n\n{0}",
      "\n\n[Local paths of attached images. Read as needed.]\n{0}": "\n\n[첨부 이미지의 로컬 경로입니다. 필요하면 확인하세요.]\n{0}",
      "Kimi Code CLI is analyzing the task…": "Kimi Code CLI 작업 분석 중…",
      "Kimi Code CLI connected": "Kimi Code CLI 연결됨",
      "Kimi is reasoning…": "Kimi 추론 중…",
      "Kimi is using {0}": "Kimi 도구 사용 중: {0}",
      "Kimi is responding…": "Kimi 응답 중…",
      "Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.": "Kimi Code CLI 인증이 필요합니다. 터미널에서 \"{0} login\"을 실행하거나 설정에서 Kimi를 API 모드로 바꾸세요.",
      "Kimi CLI exited with code {0}": "Kimi CLI 종료 코드 {0}",
      "(Kimi returned no text)": "(Kimi가 텍스트를 반환하지 않음)",
      "Running {0} CLI…": "{0} CLI 실행 중…",
      "Run {0} CLI": "{0} CLI 실행",
      "{0} CLI is responding…": "{0} CLI 응답 중…",
      "Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.": "로컬 명령 \"{0}\"을 찾을 수 없습니다({1}). 공식 CLI를 설치하거나 설정에서 API 모드로 바꾸세요.",
      "Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.": "\"{0}\"을 찾을 수 없습니다. CLI를 설치하거나 설정 → Astronote에서 {1}을 API 모드로 바꾸세요.",
      "Process exited with code {0}": "프로세스 종료 코드 {0}",
      "Task stopped": "작업 중지됨",
      "Chat-only mode disables workspace file tools": "채팅 전용 모드에서는 파일 도구가 비활성화됩니다",
      "Read-only mode blocks file writes": "읽기 전용 모드에서는 쓸 수 없습니다",
      "File not found: {0}": "파일을 찾을 수 없음: {0}",
      "Enter a search term": "검색어를 입력하세요",
      "Search stopped": "검색 중지됨",
      "Missing file contents. Write canceled.": "파일 내용이 없어 쓰기를 취소했습니다",
      "User denied write to {0}": "사용자가 {0} 쓰기를 거부했습니다",
      "Permissions changed or task stopped. Write canceled.": "권한 변경 또는 작업 중지로 쓰기가 취소되었습니다",
      "Unknown tool: {0}": "알 수 없는 도구: {0}",
      "Set the Claude API key in Astronote settings.": "Astronote 설정에서 Claude API 키를 입력하세요.",
      "You are a research and engineering assistant working in the user's local workspace.": "사용자의 로컬 작업 공간에서 연구 및 개발을 돕는 도우미입니다.",
      "Selected workspace: {0}": "선택한 작업 공간: {0}",
      "File access mode: {0}": "파일 접근 모드: {0}",
      "Use ask_user_question to present interactive choices when a decision or confirmation is needed.": "결정 또는 확인이 필요하면 ask_user_question으로 선택지를 제시하세요.",
      "Keep answers clear, accurate and concise. Preserve existing valid content when editing files.": "명확하고 정확하며 간결하게 답하고 파일을 편집할 때 유효한 기존 내용을 보존하세요.",
      "Contacting {0}…": "{0} 연결 중…",
      "Request from {0}": "{0} 요청",
      "Tool round {0}": "도구 호출 {0}회차",
      "Analyze instructions": "지시 분석",
      "Claude API error ({0}): {1}": "Claude API 오류 ({0}): {1}",
      "Ask user: {0}": "사용자에게 질문: {0}",
      "Using tool: {0}…": "도구 사용 중: {0}…",
      "Tool round limit reached": "도구 호출 횟수 제한에 도달했습니다",
      "Set the {0} API key in Astronote settings.": "Astronote 설정에서 {0} API 키를 입력하세요.",
      "Use ask_user_question to present interactive choices when the user needs to decide.": "결정 또는 확인이 필요하면 ask_user_question으로 선택지를 제시하세요.",
      "API error ({0}): {1}": "API 오류 ({0}): {1}",
      "The provider returned an empty response": "제공자가 빈 응답을 반환했습니다",
      "Astronote settings": "Astronote 설정",
      "Codex executable path": "Codex 실행 파일 경로",
      "On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.": "Windows에서 비워 두면 npm의 codex.exe, VS Code 확장, codex.cmd, 시스템 PATH 순으로 찾습니다.",
      "Detect Codex CLI automatically": "Codex CLI 자동 감지",
      "Connection": "연결 방식",
      "Local claude CLI": "로컬 claude CLI",
      "Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)": "모델(예: claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)",
      "claude executable path (CLI mode)": "claude 실행 파일 경로(CLI 모드)",
      "Gemini API (OpenAI compatible)": "Gemini API(OpenAI 호환)",
      "Local agy CLI": "로컬 agy CLI",
      "Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)": "모델(예: gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)",
      "agy executable path (CLI mode)": "agy 실행 파일 경로(CLI 모드)",
      "Local kimi CLI": "로컬 kimi CLI",
      "Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)": "모델(예: kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)",
      "kimi executable path (CLI mode)": "kimi 실행 파일 경로(CLI 모드)",
      "5. DeepSeek": "5. DeepSeek",
      "Model (e.g. deepseek-v4-pro / deepseek-flash)": "모델(예: deepseek-v4-pro / deepseek-flash)",
      "6. GLM (Z.ai)": "6. GLM (Z.ai)",
      "Z.ai API key": "Z.ai API 키",
      "Model (e.g. glm-5.4 / glm-5.3 / glm-5)": "모델(예: glm-5.4 / glm-5.3 / glm-5)",
      "7. MiniMax": "7. MiniMax",
      "Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)": "모델(예: MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)",
      "8. Qwen (Alibaba Cloud)": "8. Qwen (Alibaba Cloud)",
      "Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)": "모델(예: qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)",
      "9. Doubao (ByteDance)": "9. Doubao (ByteDance)",
      "Volcengine Ark API key": "Volcengine Ark API 키",
      "Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)": "모델(예: doubao-seed-evolving / doubao-seed-2-1-pro-260915)",
      "Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)": "모델(예: grok-4.7 / grok-4.6 / grok-4-fast)",
      "11. OpenRouter": "11. OpenRouter",
      "Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)": "모델(예: openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)",
      "12. Ollama (local)": "12. Ollama(로컬)",
      "API key (optional for local use)": "API 키(로컬 사용 시 선택 사항)",
      "Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)": "모델(예: qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)",
      "No local key required (default http://127.0.0.1:11434/v1)": "로컬은 키 불필요(기본 http://127.0.0.1:11434/v1)",
      "Using a legacy key. Selecting a saved secret removes the old key from plugin settings.": "기존 키를 사용 중입니다. 저장된 비밀 키를 선택하면 플러그인 설정에서 이전 키를 제거합니다.",
      "Choose a secret saved in Obsidian. Astronote stores only its name.": "Obsidian에 저장된 비밀 키를 선택하세요. Astronote은 이름만 저장합니다.",
      "Could not read that secret. Previous settings retained.": "비밀 키를 읽을 수 없어 이전 설정을 유지했습니다.",
      "Use a version of Obsidian with secret storage to read this key.": "이 키를 읽으려면 비밀 키 저장소를 지원하는 Obsidian이 필요합니다.",
      "This version lacks secret storage. Your key will be saved in the plugin's data.json.": "이 버전은 비밀 키 저장소를 지원하지 않아 키가 플러그인의 data.json에 저장됩니다.",
      "Enter your API key": "API 키 입력",
      "Model name": "모델 이름",
      "Open Astronote": "Astronote 열기",
      "Open Astronote sidebar": "Astronote 사이드바 열기",
      "Quote selection in Astronote": "선택 영역을 Astronote에 인용",
      "Select text in a note or an Astronote conversation first": "먼저 노트나 Astronote 대화에서 텍스트를 선택하세요",
      "Capture a region and ask AI": "영역을 캡처해 AI에 질문",
      "Ask AI about selection": "선택한 내용에 대해 AI에 질문",
      "Quote in sidebar": "사이드바에 인용",
      "Astronote chat": "Astronote 채팅",
      "Ask AI": "AI에 질문",
      "Quote": "인용",
      "Ask about the selected text…": "선택한 텍스트에 대해 질문…",
      "Send question": "질문 보내기",
      "Drag to select an image, equation, PDF, or note · Esc to cancel": "끌어서 이미지, 수식, PDF 또는 노트 선택 · Esc로 취소",
      "Capture-{0}x{1}.png": "캡처-{0}x{1}.png",
      "Screenshot added to the chat input": "채팅 입력란에 스크린샷을 추가했습니다",
      "Selected text added to the chat input": "채팅 입력란에 선택한 텍스트를 추가했습니다",
      "No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.": "텍스트나 화면을 캡처할 수 없습니다. 텍스트를 직접 선택하거나 Ctrl+V로 스크린샷을 붙여넣으세요.",
      "en-US": "ko-KR",
      "Show earlier messages ({0} remaining)": "이전 메시지 보기({0}개 남음)",
      " ({0})": " ({0})",
      "Interface language": "인터페이스 언어",
      "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.": "변경 후 진행 중인 작업을 마치고 Astronote을 다시 켜거나 Obsidian을 재시작하세요.",
      "Follow Obsidian": "Obsidian 언어 사용",
      "Reload Astronote to apply the new language.": "새 언어를 적용하려면 Astronote을 다시 켜세요.",
      "Base URL": "기본 URL",
      "{0} API key": "{0} API 키",
      "Access to configuration and Git folders is blocked": "설정 폴더 및 Git 폴더에 접근할 수 없습니다",
      "Create or update a workspace file outside configuration and Git folders.": "설정 및 Git 폴더를 제외한 작업 공간의 파일을 만들거나 업데이트합니다.",
      "The target changed. Review it again.": "대상이 변경되었습니다. 다시 검토하세요.",
      "Previous page": "이전 페이지",
      "Next page": "다음 페이지",
      "Review changes": "변경 사항 검토",
      "Keep selection and insert below": "선택한 내용을 유지하고 아래에 삽입",
      "Replace selection": "선택 영역 바꾸기",
      "Apply changes": "변경 사항 적용",
      "Only UTF-8 text can be edited.": "UTF-8 텍스트만 편집할 수 있습니다.",
      "Nothing to undo": "실행 취소할 변경 사항 없음",
      "Source unavailable": "출처를 열 수 없습니다",
      "Change undone": "변경 사항을 취소했습니다",
      "Source text changed or is ambiguous. Opened the file.": "원문이 바뀌었거나 여러 곳에서 일치해 파일을 열었습니다.",
      "Sources for this turn · {0}": "이번 대화의 출처 · {0}",
      "Related sources": "관련 출처",
      "Questions": "질문 목록",
      "Save research note": "연구 노트로 저장",
      "No replies to save": "저장할 답변이 없습니다",
      "Note title": "노트 제목",
      "Markdown preview": "마크다운 미리보기",
      "Create note": "노트 만들기",
      "Include replies · {0}/{1}": "포함할 답변 · {0}/{1}",
      "Edited draft · selection locked": "초안 편집됨 · 선택 잠김",
      "Focus chat input": "채팅 입력란에 포커스",
      "Preview inserting the latest reply": "최근 답변 삽입 미리 보기",
      "No completed reply to preview": "미리 볼 완료된 답변이 없습니다",
      "Stop current generation": "현재 생성 중지",
      "No generation in this chat": "이 채팅에서 생성 중인 답변이 없습니다",
      "Session library": "세션 보관함",
      "Search projects, titles and saved messages": "프로젝트, 제목 및 저장된 메시지 검색",
      "Favorites": "즐겨찾기",
      "Remove favorite": "즐겨찾기에서 제거",
      "Add favorite": "즐겨찾기에 추가",
      "Chats · {0}": "대화 · {0}",
      "Resume session": "세션 재개",
      "Switch {0} to CLI mode": "{0}을(를) CLI 모드로 전환",
      "Undo file creation?": "파일 생성을 취소할까요?",
      "Undo last Astronote change": "마지막 Astronote 변경 취소",
      "Move the unchanged file to trash.": "수정되지 않은 파일을 휴지통으로 이동합니다.",
      "Undo": "실행 취소",
      "Image exceeds 10 MiB": "이미지가 10 MiB를 초과합니다",
      "Save this reply": "이 답변 저장"
    },
    "es": {
      "Unsafe batch arguments. Choose the CLI executable.": "Argumentos de lote no seguros. Selecciona el ejecutable de la CLI.",
      "Copy failed. Select the reply and copy it manually.": "Error al copiar. Selecciona la respuesta y cópiala manualmente.",
      "Optional relative folder to narrow the search.": "Carpeta relativa opcional para limitar la búsqueda.",
      "Support Astronote": "Apoyar a Astronote",
      "Astronote is free and open source. Sponsorship is optional.": "Astronote es gratuito y de código abierto. Las aportaciones son voluntarias.",
      "DeepSeek": "DeepSeek",
      "GLM (Z.ai)": "GLM (Z.ai)",
      "MiniMax": "MiniMax",
      "Qwen (Alibaba Cloud)": "Qwen (Alibaba Cloud)",
      "Doubao (ByteDance)": "Doubao (ByteDance)",
      "Doubao": "Doubao",
      "OpenRouter": "OpenRouter",
      "Ollama (local)": "Ollama (local)",
      "Local": "Local",
      "Coding and long-running agents · 1M": "Programación y agentes de larga duración · 1M",
      "Balanced speed and reasoning · 1M": "Equilibrio entre velocidad y razonamiento · 1M",
      "Research and mathematics · 1M": "Investigación y matemáticas · 1M",
      "Low latency · 1M": "Baja latencia · 1M",
      "Flagship · 1M · Low–XHigh": "Modelo insignia · 1M · Low–XHigh",
      "Efficient reasoning · Low–XHigh": "Razonamiento eficiente · Low–XHigh",
      "Fast and lightweight · Low–XHigh": "Rápido y ligero · Low–XHigh",
      "Long-context Flash · Minimal–High": "Flash de contexto largo · Minimal–High",
      "Multimodal · Minimal–High": "Multimodal · Minimal–High",
      "Fast, low cost · Minimal–High": "Rápido y económico · Minimal–High",
      "Pro reasoning preview · Low–High": "Vista previa de razonamiento Pro · Low–High",
      "2–3× speed (highspeed)": "Velocidad 2–3× (highspeed)",
      "3T flagship · 1M context · Reasoning toggle": "Modelo insignia 3T · Contexto de 1M · Razonamiento opcional",
      "K3.1 Pro · 2–3× speed": "K3.1 Pro · Velocidad 2–3×",
      "2.8T flagship · 1M context": "Modelo insignia 2.8T · Contexto de 1M",
      "V4 flagship · 1M · Off/Low/High/Max": "Modelo insignia V4 1M · 1M · Off/Low/High/Max",
      "V4.1 Flash · 1M · Fast multimodal": "V4.1 Flash · 1M · Multimodal rápido",
      "Flagship reasoning · Low/High/Max": "Razonamiento avanzado · Low/High/Max",
      "Deep reasoning · High/Max": "Razonamiento profundo · High/Max",
      "Fast reasoning · Low/High/Max": "Razonamiento rápido · Low/High/Max",
      "General purpose · Reasoning toggle": "Uso general · Razonamiento opcional",
      "Coding · Reasoning toggle": "Programación · Razonamiento opcional",
      "2.74T flagship · Off–Max": "Modelo insignia 2.74T · Off–Max",
      "High speed · Off–Max": "Alta velocidad · Off–Max",
      "1M multimodal · Off/Adaptive/On": "Multimodal 1M · Off/Adaptive/On",
      "Engineering and agents · Reasoning toggle": "Ingeniería y agentes · Razonamiento opcional",
      "Legacy compatibility · Reasoning toggle": "Compatibilidad con versiones anteriores · Razonamiento opcional",
      "Alibaba flagship · Reasoning toggle": "Modelo insignia de Alibaba · Razonamiento opcional",
      "Reasoning and coding · Reasoning toggle": "Razonamiento y programación · Razonamiento opcional",
      "Long documents · Reasoning toggle": "Documentos largos · Razonamiento opcional",
      "Everyday tasks · Reasoning toggle": "Tareas cotidianas · Razonamiento opcional",
      "Fast responses · Reasoning toggle": "Respuestas rápidas · Razonamiento opcional",
      "1024K multimodal and coding · Reasoning toggle": "Multimodal y programación 1024K · Razonamiento opcional",
      "ByteDance multimodal · Reasoning toggle": "Multimodal de ByteDance · Razonamiento opcional",
      "High throughput · Reasoning toggle": "Alto rendimiento · Razonamiento opcional",
      "Fast, low cost · Reasoning toggle": "Rápido y económico · Razonamiento opcional",
      "xAI multimodal · Low–Extra High": "Multimodal de xAI · Low–Extra High",
      "Engineering and search · Low–Extra High": "Ingeniería y búsqueda · Low–Extra High",
      "2M context · Off–High": "Contexto de 2M · Off–High",
      "Automatic routing · Off–High": "Enrutamiento automático · Off–High",
      "Anthropic via OpenRouter": "Anthropic vía OpenRouter",
      "OpenAI via OpenRouter": "OpenAI vía OpenRouter",
      "Google via OpenRouter": "Google vía OpenRouter",
      "xAI via OpenRouter": "xAI vía OpenRouter",
      "Qwen3 32B (local)": "Qwen3 32B (local)",
      "Local inference · Reasoning toggle": "Inferencia local · Razonamiento opcional",
      "DeepSeek R1 14B (local)": "DeepSeek R1 14B (local)",
      "Local inference · Reasoning always on": "Inferencia local · Razonamiento siempre activo",
      "Llama 4 Scout (local)": "Llama 4 Scout (local)",
      "Local inference · Long context": "Inferencia local · Contexto largo",
      "Gemma 3 27B (local)": "Gemma 3 27B (local)",
      "Lightweight local model": "Modelo local ligero",
      "Default (config.toml)": "Por defecto (config.toml)",
      "Default": "Por defecto",
      "Chat only": "Solo chat",
      "Disable workspace file tools": "Desactivar las herramientas de archivos",
      "Read only": "Solo lectura",
      "Allow reading and searching. Block changes.": "Permitir lectura y búsqueda, sin cambios",
      "Confirm before writing": "Confirmar antes de escribir",
      "Ask to write": "Confirmar escritura",
      "Review each file write before it runs": "Revisar cada escritura antes de aplicarla",
      "Workspace write": "Editar espacio",
      "Allow automatic reads and writes in the workspace": "Permitir lectura y escritura automáticas en el espacio de trabajo",
      "Full access": "Acceso total",
      "Allow file writes and, with a CLI, potentially unrestricted commands": "Permitir escrituras y, en la CLI, posibles comandos sin restricciones",
      "No workspace selected": "No hay espacio de trabajo seleccionado",
      "Enter a path": "Introduce una ruta",
      "Use a relative path inside the selected workspace": "Usa una ruta relativa al espacio de trabajo",
      "Path segments \".\" and \"..\" are not allowed": "La ruta no puede contener segmentos \".\" ni \"..\"",
      "The target is outside the selected workspace": "El destino está fuera del espacio de trabajo",
      "Custom": "Personalizado",
      "Synced": "Sincronizado",
      "{0} Codex model": "Modelo Codex · {0}",
      "{0} Claude model": "Modelo Claude · {0}",
      "{0} Gemini model": "Modelo Gemini · {0}",
      "{0} reasoning model": "Modelo de razonamiento · {0}",
      "{0} DeepSeek model": "Modelo DeepSeek · {0}",
      "{0} GLM reasoning model": "Modelo de razonamiento GLM · {0}",
      "{0} GLM model · Reasoning toggle": "Modelo GLM · {0} · Razonamiento opcional",
      "{0} MiniMax model": "Modelo MiniMax · {0}",
      "{0} Qwen model · Reasoning toggle": "Modelo Qwen · {0} · Razonamiento opcional",
      "{0} Doubao model · Reasoning toggle": "Modelo Doubao · {0} · Razonamiento opcional",
      "{0} xAI model": "Modelo xAI · {0}",
      "{0} OpenRouter model": "Modelo OpenRouter · {0}",
      "{0} local reasoning model": "Modelo de razonamiento local · {0}",
      "{0} local model · Reasoning toggle": "Modelo local · {0} · Razonamiento opcional",
      "{0} local Ollama model": "Modelo local de Ollama · {0}",
      "{0} model · Reasoning toggle": "Modelo · {0} · Razonamiento opcional",
      "Default model": "Modelo predeterminado",
      "Deep reasoning": "Razonamiento profundo",
      "Standard": "Estándar",
      "Reasoning": "Razonamiento",
      "List files and subdirectories in a workspace folder. Defaults to the workspace root.": "Lista archivos y subcarpetas. Por defecto usa la raíz del espacio de trabajo.",
      "Relative directory path. Use an empty string for the workspace root.": "Ruta relativa de carpeta. Vacía para la raíz.",
      "Read the contents of a Markdown or text file in the workspace.": "Lee un archivo Markdown o de texto del espacio de trabajo.",
      "Relative file path, e.g. Home.md": "Ruta relativa, p. ej. Home.md",
      "Search paths and contents of Markdown and text files in this workspace.": "Busca en las rutas y el contenido de archivos Markdown y de texto.",
      "Search term": "Término de búsqueda",
      "Relative path, e.g. Projects/New note.md": "Ruta relativa, p. ej. Projects/New note.md",
      "Complete file contents": "Contenido completo del archivo",
      "Ask the user to choose between options when a decision, preference, or more information is needed.": "Ofrece opciones al usuario si hace falta decidir o aclarar algo.",
      "Question for the user": "Pregunta para el usuario",
      "Allow multiple selections. Defaults to false.": "Permitir varias opciones. Por defecto, false.",
      "Two to six selectable options": "De dos a seis opciones",
      "Short option label": "Etiqueta breve",
      "Optional details": "Detalles opcionales",
      "{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]": "{0}\n\n{1}Esta CLI no es interactiva. ask_question y request_user_input devuelven una respuesta vacía de inmediato. Si hace falta una decisión, no edites archivos suponiendo una opción. Explica la elección, emite el siguiente bloque, termina el turno y espera la respuesta del usuario. ```mais-question JSON ({\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} / {\"questions\":[...]})]",
      "Untitled session ({0})": "Sesión sin título ({0})",
      "Read file": "Leer archivo",
      "Edit file": "Editar archivo",
      "Write file": "Escribir archivo",
      "Run command": "Ejecutar comando",
      "Search the web": "Buscar en la web",
      "Ask a question": "Hacer una pregunta",
      "Update plan": "Actualizar plan",
      "Update status": "Actualizar estado",
      "Call subagent": "Llamar a un subagente",
      "Call MCP tool": "Usar herramienta MCP",
      "Tool": "Herramienta",
      "List folder": "Listar carpeta",
      "Search workspace": "Buscar en el espacio",
      "Ask user": "Preguntar al usuario",
      "Error: {0}": "Error: {0}",
      "Items: {0}": "Elementos: {0}",
      "Characters read: {0}": "Caracteres leídos: {0}",
      "Update workspace files": "Actualizar archivos del espacio",
      "{0} and others ({1} files)": "{0} y otros ({1} archivos)",
      "Choose an option below.": "Elige una opción abajo.",
      "Using tool: {0}": "Usando herramienta: {0}",
      "Select an option below.": "Elige una opción abajo.",
      "Waiting for your choice…": "Esperando tu elección…",
      "Gemini · {0}…": "Gemini · {0}…",
      "Gemini is thinking…": "Gemini está pensando…",
      "The session file changed while it was being read": "El archivo de sesión cambió durante la lectura",
      "Codex is working…": "Codex está trabajando…",
      "Kimi is working…": "Kimi está trabajando…",
      "Global / no folder": "Global / sin carpeta",
      "Choose a workspace folder": "Elegir carpeta de trabajo",
      "$dlg.Description = 'Choose a workspace folder';": "$dlg.Description = 'Elegir carpeta de trabajo';",
      "Current vault": "Bóveda actual",
      "Desktop": "Escritorio",
      "Documents": "Documentos",
      "Home": "Inicio",
      "Open the Windows folder picker": "Abrir el selector de carpetas de Windows",
      "System picker": "Selector del sistema",
      "Go to parent folder": "Ir a la carpeta superior",
      "Up": "Subir",
      "Path…": "Ruta…",
      "Go": "Ir",
      "Filter subfolders…": "Filtrar subcarpetas…",
      "Cancel": "Cancelar",
      "Select folder": "Elegir carpeta",
      "Folder not found: {0}": "Carpeta no encontrada: {0}",
      "Selected: {0}": "Selección: {0}",
      "Cannot read folder: {0}": "No se puede leer la carpeta: {0}",
      "Permission denied": "Permiso denegado",
      "No matching subfolders": "No hay subcarpetas coincidentes",
      "No subfolders. Click “Select folder” to use this folder.": "No hay subcarpetas. Pulsa «Elegir carpeta» para usar esta.",
      "OK": "Aceptar",
      "Ask per turn": "Por turno",
      "Confirm before running": "Confirmar antes de ejecutar",
      "Approve the whole CLI turn. Individual writes cannot be reviewed.": "Se aprueba todo el turno de la CLI. No se puede revisar cada escritura.",
      "API only. A CLI may still read files.": "Solo API. La CLI podría leer archivos.",
      "Plan mode": "Modo de plan",
      "Ask the CLI to use its native plan mode. The CLI enforces the limits.": "Solicita el modo de planificación de la CLI. La CLI aplica los límites.",
      "Use the CLI's editing mode. The CLI controls the scope.": "Usa el modo de edición de la CLI. La CLI controla el alcance.",
      "Allow this CLI turn?": "¿Permitir este turno de la CLI?",
      "Confirm file write": "Confirmar escritura de archivo",
      "Workspace: {0}": "Espacio de trabajo: {0}",
      "Local CLI: {0}": "CLI local: {0}",
      "Target file: {0}": "Archivo de destino: {0}",
      "Cancel run": "Cancelar ejecución",
      "Deny write": "Denegar escritura",
      "Allow this turn": "Permitir este turno",
      "Allow write": "Permitir escritura",
      "Switch provider": "Cambiar proveedor",
      "Find or switch conversations": "Buscar o cambiar de chat",
      "Sync with local agent sessions now": "Sincronizar sesiones locales del agente",
      "New chat": "Nuevo chat",
      "Open settings": "Abrir ajustes",
      "Input processing speed": "Velocidad de procesamiento de entrada",
      "Output speed": "Velocidad de salida",
      "Local session sync. Click to refresh.": "Sincronización local. Haz clic para actualizar.",
      "Idle": "En espera",
      "Drop images, notes, or code files here": "Suelta imágenes, notas o código aquí",
      "Ask a question, paste an image, or drop a file…": "Pregunta, pega una imagen o suelta un archivo…",
      "Choose a model, reasoning level, or fast mode": "Elegir modelo, razonamiento o modo rápido",
      "Select a region to ask about": "Seleccionar un área para preguntar",
      "Capture region": "Capturar área",
      "Attach an image, file, or the current note": "Adjuntar imagen, archivo o nota actual",
      "Add attachment": "Añadir adjunto",
      "Stop current task": "Detener tarea actual",
      "Interrupt and run now (Ctrl+Enter)": "Interrumpir y ejecutar ahora (Ctrl+Enter)",
      "Run now": "Ejecutar ahora",
      "Send": "Enviar",
      "Switch workspace": "Cambiar espacio de trabajo",
      "Change file access and approvals": "Cambiar permisos y aprobaciones",
      "Could not read file": "No se pudo leer el archivo",
      "Could not read text": "No se pudo leer el texto",
      "Pasted-image-{0}.png": "Imagen-pegada-{0}.png",
      "Image {0} exceeds the 10 MiB limit": "La imagen {0} supera los 10 MiB",
      "Could not read image: {0}": "No se pudo leer la imagen: {0}",
      "File {0} exceeds the 512 KiB text limit": "El archivo {0} supera el límite de texto de 512 KiB",
      "{0}\n…(truncated)": "{0}\n…(truncado)",
      "Could not read {0} as text": "No se pudo leer {0} como texto",
      "Screenshot.png": "Captura.png",
      "Invalid image data": "Datos de imagen no válidos",
      "Please explain the quoted passage.": "Explica el fragmento citado.",
      "No note open": "No hay notas abiertas",
      "Attach current note": "Adjuntar nota actual",
      "{0} · Send the path and first 6,000 characters": "{0} · Enviar ruta y primeros 6000 caracteres",
      "Upload an image or file…": "Subir imagen o archivo…",
      "Paste with Ctrl+V or drag and drop": "Pega con Ctrl+V o arrastra y suelta",
      "Ask about a region": "Preguntar sobre un área",
      "Select a chart, equation, or part of a PDF": "Selecciona un gráfico, fórmula o parte de un PDF",
      "Note attached: {0}": "Nota adjunta: {0}",
      "Exclude this note for this turn": "Omitir esta nota en este turno",
      "Remove current note": "Quitar nota actual",
      "Remove image": "Quitar imagen",
      "Remove attachment": "Quitar adjunto",
      "Delete chat": "Eliminar chat",
      "Search {0} chats…": "Buscar chats de {0}…",
      "Refresh local history": "Actualizar historial local",
      "Refresh": "Actualizar",
      "Time": "Fecha",
      "Project": "Proyecto",
      "Current workspace only": "Solo espacio actual",
      "Switch to this folder · {0}": "Cambiar a esta carpeta · {0}",
      "Messages: {0}": "Mensajes: {0}",
      "Current · {0}": "Actual · {0}",
      "Running · Queued: {0}": "En curso · En cola: {0}",
      "Running": "En curso",
      "Queued: {0}": "En cola: {0}",
      "In this sidebar": "En esta barra lateral",
      "{0} · Messages: {1}": "{0} · Mensajes: {1}",
      "Local Codex history": "Historial local de Codex",
      "Local Gemini history": "Historial local de Gemini",
      "Local Claude Code history": "Historial local de Claude Code",
      "Local Kimi history": "Historial local de Kimi",
      "Current folder": "Carpeta actual",
      "No matching chats": "No hay chats coincidentes",
      "Could not refresh local sessions. The previous list is still available.": "No se pudieron actualizar las sesiones. Se conserva la lista anterior.",
      "Set the {0} API key in settings first": "Configura primero la clave API de {0}",
      "Could not fetch local Ollama models (HTTP {0})": "No se pudieron obtener los modelos locales de Ollama (HTTP {0})",
      "Could not fetch models (HTTP {0})": "No se pudieron obtener los modelos (HTTP {0})",
      "No downloaded Ollama models found": "No hay modelos de Ollama descargados",
      "The provider returned no available models": "El proveedor no devolvió modelos disponibles",
      "Synced {0} models from {1}": "Se sincronizaron {0} modelos de {1}",
      "local Ollama": "Ollama local",
      "your account": "tu cuenta",
      "Could not fetch models: {0}": "Error al obtener modelos: {0}",
      "Back to slider": "Volver al control deslizante",
      "Reasoning enabled": "Razonamiento activado",
      "Standard response": "Respuesta normal",
      "Fast mode": "Modo rápido",
      "Faster output": "Salida más rápida",
      "Levels": "Niveles",
      "Toggle": "Interruptor",
      "Sync local Ollama models": "Sincronizar modelos locales de Ollama",
      "Sync account models": "Sincronizar modelos de la cuenta",
      "Custom model ID…": "ID de modelo personalizado…",
      "Fast mode on ({0})": "Modo rápido activo ({0})",
      "Enable fast mode ({0})": "Activar modo rápido ({0})",
      "Restore provider defaults": "Restaurar valores del proveedor",
      "Obsidian vault": "Bóveda de Obsidian",
      "Vault": "Bóveda",
      "Current chat": "Chat actual",
      "Recent Codex folders": "Carpetas recientes de Codex",
      "Choose another folder…": "Elegir otra carpeta…",
      "Custom {0} model": "Modelo personalizado de {0}",
      "Enter a model ID to add it to this provider's list.": "Introduce un ID para añadirlo a la lista de modelos del proveedor.",
      "e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7": "p. ej. gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "Use model": "Usar modelo",
      "Switched workspace to {0}": "Espacio cambiado a {0}",
      "Local CLI": "CLI local",
      "Cloud API": "API en la nube",
      "The agent is updating local session {0}. Click to refresh.": "El agente actualiza la sesión local {0}. Haz clic para actualizar.",
      "Syncing local session {0}. Click to refresh.": "Sincronizando la sesión local {0}. Haz clic para actualizar.",
      "Generating · Queued: {0}": "Generando · En cola: {0}",
      "Generating": "Generando",
      "Background: {0}": "En segundo plano: {0}",
      "Syncing": "Sincronizando",
      " (estimated)": " (estimado)",
      "Context{0}: {1} / {2} ({3}%)": "Contexto{0}: {1} / {2} ({3}%)",
      "Cache hits: {0} tokens": "Aciertos de caché: {0} tokens",
      "Input: {0} · Output: {1}": "Entrada: {0} · Salida: {1}",
      "Last run: {0}s": "Última ejecución: {0} s",
      "Desktop sync": "Sincronización con escritorio",
      "Agent is writing…": "El agente está escribiendo…",
      "Thinking: {0}": "Pensando: {0}",
      "Synced the latest conversation ({0} messages)": "Último chat sincronizado ({0} mensajes)",
      "The agent is running locally. Live sync is on.": "Agente local en ejecución. Sincronización en vivo activa.",
      "Already up to date": "Ya está al día",
      "New chat {0}": "Nuevo chat {0}",
      "Questions: {0}": "Preguntas: {0}",
      "Select multiple": "Elegir varias",
      "Choose an option": "Elige una opción",
      "Answer each question, then confirm": "Responde a cada pregunta y confirma",
      "Select one or more, then confirm": "Elige una o más y confirma",
      "Click to submit": "Haz clic para enviar",
      "Confirmed: {0}": "Confirmado: {0}",
      "Confirm choices": "Confirmar selección",
      "Answered {0} / {1}": "Respuestas: {0} / {1}",
      "Question {0}": "Pregunta {0}",
      "Multiple choices": "Varias opciones",
      "Choose one to continue": "Elige una para continuar",
      "Option {0}": "Opción {0}",
      "Recommended": "Recomendado",
      "Add your own answer (Enter to submit)…": "Escribe tu respuesta (Enter para enviar)…",
      "Skip": "Omitir",
      "Skipped": "Omitido",
      "Confirm": "Confirmar",
      "Waiting for your choice above…": "Esperando tu elección arriba…",
      "Run canceled": "Ejecución cancelada",
      "Continuing with your selection…": "Continuando con tu selección…",
      "Image": "Imagen",
      "Quote: {0}": "Cita: {0}",
      "Attachment": "Adjunto",
      "Home.md": "Home.md",
      "What would you like to work on?": "¿En qué quieres trabajar?",
      "This provider needs an API key.": "Este proveedor requiere una clave API.",
      "Summarize this note": "Resumir esta nota",
      "Review style and structure": "Revisar estilo y estructura",
      "Explore the workspace": "Explorar el espacio",
      "Workspace · Steps: {0}": "Espacio · Pasos: {0}",
      "My answers to the {0} questions are\n{1}": "Mis respuestas a las {0} preguntas son\n{1}",
      "For “{0}”, my choice is {1}": "Para «{0}», elijo {1}",
      "Confirmed": "Confirmado",
      "Copy response": "Copiar respuesta",
      "Copy": "Copiar",
      "Copied to clipboard": "Copiado al portapapeles",
      "Insert at the cursor in the current note": "Insertar en el cursor de la nota actual",
      "Insert into note": "Insertar en nota",
      "Inserted at the cursor": "Insertado en el cursor",
      "Open a Markdown note first": "Abre primero una nota Markdown",
      "Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}": "Contexto: {0} / {1} ({2}%)\nEntrada: {3} · Salida: {4}",
      "Please analyze the attached material and answer the question.": "Analiza los adjuntos y responde a la pregunta.",
      "{0}\n\n> *(Interrupted by a new instruction.)*": "{0}\n\n> *(Interrumpido por una nueva instrucción.)*",
      "*(Interrupted by a new instruction.)*": "*(Interrumpido por una nueva instrucción.)*",
      "Queue paused · {0}": "Cola en pausa · {0}",
      "Queued · {0}": "En cola · {0}",
      "Resume from the first queued message": "Reanudar desde el primer mensaje en cola",
      "Resume": "Reanudar",
      "Clear pending messages": "Vaciar mensajes pendientes",
      "Clear": "Vaciar",
      "Analyze attachments": "Analizar adjuntos",
      "+{0} attached": "+{0} adjuntos",
      "Interrupt and run now": "Interrumpir y ejecutar ahora",
      "Run this first": "Ejecutar primero",
      "Move up one position": "Subir una posición",
      "Move up": "Subir",
      "Move back to the input to edit": "Devolver al editor para modificar",
      "Edit": "Editar",
      "Remove from queue": "Quitar de la cola",
      "Remove": "Quitar",
      "Thinking…": "Pensando…",
      "0 steps · 0.0s": "0 pasos · 0,0 s",
      "Steps: {0} · {1}s": "Pasos: {0} · {1} s",
      "Steps": "Pasos",
      "Stopped by user": "Detenido por el usuario",
      "Add to queue (Enter)": "Añadir a la cola (Enter)",
      "Add to queue": "Añadir a la cola",
      "Running · Enter to queue, Ctrl+Enter to interrupt…": "En curso · Enter para encolar, Ctrl+Enter para interrumpir…",
      "The workspace selected when sending is unavailable. Select it again and resend.": "El espacio elegido al enviar no está disponible. Vuelve a elegirlo y envía de nuevo.",
      "A local CLI may read files. Use API chat-only mode or explicitly select another permission.": "La CLI local puede leer archivos. Usa el modo Solo chat de la API o elige otro permiso.",
      "Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n": "La autorización cubre todo el turno de la CLI, incluidas ediciones y comandos. La CLI controla el alcance. No podrás revisar cada escritura.\n\n",
      "CLI turn canceled.": "Turno de la CLI cancelado.",
      "Permissions changed. Run canceled.": "Permisos modificados. Ejecución cancelada.",
      "\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```": "\n\n[Nota adjunta]\nRuta: {0}\nContenido:\n```markdown\n{1}\n```",
      " (source: {0}{1})": " (origen: {0}{1})",
      "[Quote{0}]\n```\n{1}\n```": "[Cita{0}]\n```\n{1}\n```",
      "[Attached file: {0}]\n```\n{1}\n```": "[Archivo adjunto: {0}]\n```\n{1}\n```",
      "Waiting for your choice": "Esperando tu elección",
      "Waiting for your choice below…": "Esperando tu elección abajo…",
      "(No text output)": "(Sin texto de salida)",
      "**Run failed**: {0}": "**Error de ejecución**: {0}",
      "Codex turn failed": "Falló el turno de Codex",
      "Codex session connected": "Sesión de Codex conectada",
      "Codex is planning…": "Codex está planificando…",
      "Analyze task and plan steps": "Analizar tarea y planificar pasos",
      "Run command: {0}": "Ejecutar comando: {0}",
      "Edit file: {0}": "Editar archivo: {0}",
      "Reasoning…": "Razonando…",
      "Run: {0}": "Ejecutar: {0}",
      "Codex is responding…": "Codex está respondiendo…",
      "Command: {0}": "Comando: {0}",
      "Exit code {0}": "Código de salida {0}",
      "File changes: {0}": "Cambios en archivos: {0}",
      "File changes complete": "Cambios completados",
      "Codex exited with code {0}": "Codex terminó con código {0}",
      "(Codex returned no text)": "(Codex no devolvió texto)",
      "- Image {0}: {1}": "- Imagen {0}: {1}",
      "\n\n[Local paths of attached images. Inspect as needed.]\n{0}": "\n\n[Rutas locales de las imágenes adjuntas. Examínalas si hace falta.]\n{0}",
      "Gemini CLI connected. Planning…": "Gemini CLI conectada. Planificando…",
      "Antigravity CLI connected": "CLI de Antigravity conectada",
      "Gemini is responding…": "Gemini está respondiendo…",
      "Gemini is reasoning…": "Gemini está razonando…",
      "{0} (failed{1})": "{0} (fallo{1})",
      "\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.": "\nAstral sincroniza automáticamente las sesiones activas del escritorio. Para preguntar por separado, abre un chat arriba a la derecha.",
      "Antigravity status: {0}{1}{2}": "Estado de Antigravity: {0}{1}{2}",
      "Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.": "Antigravity CLI terminó con código {0}. Si es necesario, ejecuta agy en la terminal para iniciar sesión.",
      "(Antigravity returned no text)": "(Antigravity no devolvió texto)",
      "[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}": "[Modo de solo lectura o solo chat. Limítate al análisis. No crees, modifiques ni escribas archivos en el espacio de trabajo.]\n\n{0}",
      "\n\n[Local paths of attached images. Read as needed.]\n{0}": "\n\n[Rutas locales de las imágenes adjuntas. Examínalas si hace falta.]\n{0}",
      "Kimi Code CLI is analyzing the task…": "Kimi Code CLI analiza la tarea…",
      "Kimi Code CLI connected": "CLI de Kimi Code conectada",
      "Kimi is reasoning…": "Kimi está razonando…",
      "Kimi is using {0}": "Kimi está usando {0}",
      "Kimi is responding…": "Kimi está respondiendo…",
      "Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.": "Kimi Code CLI requiere autenticación. Ejecuta «{0} login» en la terminal o cambia Kimi al modo API en los ajustes.",
      "Kimi CLI exited with code {0}": "Kimi CLI terminó con código {0}",
      "(Kimi returned no text)": "(Kimi no devolvió texto)",
      "Running {0} CLI…": "Ejecutando CLI de {0}…",
      "Run {0} CLI": "Ejecutar CLI de {0}",
      "{0} CLI is responding…": "{0} CLI está respondiendo…",
      "Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.": "No se encontró el comando local «{0}» ({1}). Instala la CLI oficial o usa el modo API en los ajustes.",
      "Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.": "No se encontró «{0}». Instala la CLI o cambia {1} al modo API en Ajustes → Astronote.",
      "Process exited with code {0}": "El proceso terminó con código {0}",
      "Task stopped": "Tarea detenida",
      "Chat-only mode disables workspace file tools": "El modo Solo chat desactiva las herramientas de archivos",
      "Read-only mode blocks file writes": "El modo de solo lectura impide escribir",
      "File not found: {0}": "Archivo no encontrado: {0}",
      "Enter a search term": "Introduce un término de búsqueda",
      "Search stopped": "Búsqueda detenida",
      "Missing file contents. Write canceled.": "Falta el contenido del archivo. Escritura cancelada.",
      "User denied write to {0}": "El usuario rechazó escribir en {0}",
      "Permissions changed or task stopped. Write canceled.": "Permisos modificados o tarea detenida. Escritura cancelada.",
      "Unknown tool: {0}": "Herramienta desconocida: {0}",
      "Set the Claude API key in Astronote settings.": "Configura la clave API de Claude en los ajustes de Astronote.",
      "You are a research and engineering assistant working in the user's local workspace.": "Eres un asistente de investigación e ingeniería en el espacio local del usuario.",
      "Selected workspace: {0}": "Espacio seleccionado: {0}",
      "File access mode: {0}": "Modo de acceso a archivos: {0}",
      "Use ask_user_question to present interactive choices when a decision or confirmation is needed.": "Usa ask_user_question para ofrecer opciones cuando haga falta decidir o confirmar.",
      "Keep answers clear, accurate and concise. Preserve existing valid content when editing files.": "Responde con claridad, precisión y brevedad. Conserva el contenido válido al editar archivos.",
      "Contacting {0}…": "Contactando con {0}…",
      "Request from {0}": "Solicitud a {0}",
      "Tool round {0}": "Ronda de herramientas {0}",
      "Analyze instructions": "Analizar instrucciones",
      "Claude API error ({0}): {1}": "Claude Error de API ({0}): {1}",
      "Ask user: {0}": "Preguntar al usuario: {0}",
      "Using tool: {0}…": "Usando herramienta: {0}…",
      "Tool round limit reached": "Se alcanzó el límite de rondas de herramientas",
      "Set the {0} API key in Astronote settings.": "Configura la clave API de {0} en los ajustes de Astronote.",
      "Use ask_user_question to present interactive choices when the user needs to decide.": "Usa ask_user_question para ofrecer opciones cuando haga falta decidir o confirmar.",
      "API error ({0}): {1}": "Error de API ({0}): {1}",
      "The provider returned an empty response": "El proveedor devolvió una respuesta vacía",
      "Astronote settings": "Ajustes de Astronote",
      "Codex executable path": "Ruta del ejecutable de Codex",
      "On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.": "En Windows, deja el campo vacío para buscar en orden codex.exe de npm, la extensión de VS Code, codex.cmd y el PATH del sistema.",
      "Detect Codex CLI automatically": "Detectar Codex CLI automáticamente",
      "Connection": "Conexión",
      "Local claude CLI": "CLI local de claude",
      "Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)": "Modelo (p. ej. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)",
      "claude executable path (CLI mode)": "Ruta del ejecutable de claude (modo CLI)",
      "Gemini API (OpenAI compatible)": "API de Gemini (compatible con OpenAI)",
      "Local agy CLI": "CLI local de agy",
      "Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)": "Modelo (p. ej. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)",
      "agy executable path (CLI mode)": "Ruta del ejecutable de agy (modo CLI)",
      "Local kimi CLI": "CLI local de kimi",
      "Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)": "Modelo (p. ej. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)",
      "kimi executable path (CLI mode)": "Ruta del ejecutable de kimi (modo CLI)",
      "5. DeepSeek": "5. DeepSeek",
      "Model (e.g. deepseek-v4-pro / deepseek-flash)": "Modelo (p. ej. deepseek-v4-pro / deepseek-flash)",
      "6. GLM (Z.ai)": "6. GLM (Z.ai)",
      "Z.ai API key": "Clave API de Z.ai",
      "Model (e.g. glm-5.4 / glm-5.3 / glm-5)": "Modelo (p. ej. glm-5.4 / glm-5.3 / glm-5)",
      "7. MiniMax": "7. MiniMax",
      "Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)": "Modelo (p. ej. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)",
      "8. Qwen (Alibaba Cloud)": "8. Qwen (Alibaba Cloud)",
      "Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)": "Modelo (p. ej. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)",
      "9. Doubao (ByteDance)": "9. Doubao (ByteDance)",
      "Volcengine Ark API key": "Clave API de Volcengine Ark",
      "Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)": "Modelo (p. ej. doubao-seed-evolving / doubao-seed-2-1-pro-260915)",
      "Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)": "Modelo (p. ej. grok-4.7 / grok-4.6 / grok-4-fast)",
      "11. OpenRouter": "11. OpenRouter",
      "Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)": "Modelo (p. ej. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)",
      "12. Ollama (local)": "12. Ollama (local)",
      "API key (optional for local use)": "Clave API (opcional en local)",
      "Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)": "Modelo (p. ej. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)",
      "No local key required (default http://127.0.0.1:11434/v1)": "Sin clave en local (por defecto http://127.0.0.1:11434/v1)",
      "Using a legacy key. Selecting a saved secret removes the old key from plugin settings.": "Se usa una clave anterior. Al elegir un secreto guardado se elimina la clave antigua de los ajustes.",
      "Choose a secret saved in Obsidian. Astronote stores only its name.": "Elige un secreto guardado en Obsidian. Astronote solo guarda el nombre.",
      "Could not read that secret. Previous settings retained.": "No se pudo leer el secreto. Se mantienen los ajustes anteriores.",
      "Use a version of Obsidian with secret storage to read this key.": "Usa una versión de Obsidian compatible con el almacén de secretos para leer esta clave.",
      "This version lacks secret storage. Your key will be saved in the plugin's data.json.": "Esta versión no tiene almacén de secretos. La clave se guardará en data.json del complemento.",
      "Enter your API key": "Introduce tu clave API",
      "Model name": "Nombre del modelo",
      "Open Astronote": "Abrir Astronote",
      "Open Astronote sidebar": "Abrir barra lateral de Astronote",
      "Quote selection in Astronote": "Citar selección en Astronote",
      "Select text in a note or an Astronote conversation first": "Primero selecciona texto en una nota o en un chat de Astronote",
      "Capture a region and ask AI": "Capturar un área y preguntar a la IA",
      "Ask AI about selection": "Preguntar a la IA sobre la selección",
      "Quote in sidebar": "Citar en la barra lateral",
      "Astronote chat": "Chat de Astronote",
      "Ask AI": "Preguntar a la IA",
      "Quote": "Citar",
      "Ask about the selected text…": "Pregunta sobre el texto seleccionado…",
      "Send question": "Enviar pregunta",
      "Drag to select an image, equation, PDF, or note · Esc to cancel": "Arrastra para elegir una imagen, fórmula, PDF o nota · Esc para cancelar",
      "Capture-{0}x{1}.png": "Captura-{0}x{1}.png",
      "Screenshot added to the chat input": "Captura añadida al chat",
      "Selected text added to the chat input": "Texto seleccionado añadido al chat",
      "No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.": "No se obtuvo texto ni imagen. Selecciona el texto o pega una captura con Ctrl+V.",
      "en-US": "es-ES",
      "Show earlier messages ({0} remaining)": "Ver mensajes anteriores (quedan {0})",
      " ({0})": " ({0})",
      "Interface language": "Idioma de la interfaz",
      "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.": "Tras cambiar el idioma, termina las tareas activas y vuelve a activar Astronote o reinicia Obsidian.",
      "Follow Obsidian": "Usar idioma de Obsidian",
      "Reload Astronote to apply the new language.": "Vuelve a activar Astronote para aplicar el idioma.",
      "Base URL": "URL base",
      "{0} API key": "Clave API de {0}",
      "Access to configuration and Git folders is blocked": "Acceso bloqueado a carpetas de configuración y Git",
      "Create or update a workspace file outside configuration and Git folders.": "Crear o editar un archivo fuera de las carpetas de configuración y Git.",
      "The target changed. Review it again.": "El destino cambió. Vuelve a revisarlo.",
      "Previous page": "Página anterior",
      "Next page": "Página siguiente",
      "Review changes": "Revisar cambios",
      "Keep selection and insert below": "Conservar selección e insertar debajo",
      "Replace selection": "Reemplazar selección",
      "Apply changes": "Aplicar cambios",
      "Only UTF-8 text can be edited.": "Solo se puede editar texto UTF-8.",
      "Nothing to undo": "No hay cambios que deshacer",
      "Source unavailable": "Fuente no disponible",
      "Change undone": "Cambio deshecho",
      "Source text changed or is ambiguous. Opened the file.": "El texto cambió o hay varias coincidencias. Se abrió el archivo.",
      "Sources for this turn · {0}": "Fuentes de este turno · {0}",
      "Related sources": "Fuentes relacionadas",
      "Questions": "Preguntas",
      "Save research note": "Guardar nota de investigación",
      "No replies to save": "No hay respuestas que guardar",
      "Note title": "Título de la nota",
      "Markdown preview": "Vista previa de Markdown",
      "Create note": "Crear nota",
      "Include replies · {0}/{1}": "Incluir respuestas · {0}/{1}",
      "Edited draft · selection locked": "Borrador editado · selección bloqueada",
      "Focus chat input": "Enfocar el campo de mensaje",
      "Preview inserting the latest reply": "Previsualizar la inserción de la última respuesta",
      "No completed reply to preview": "No hay una respuesta completa para previsualizar",
      "Stop current generation": "Detener la generación actual",
      "No generation in this chat": "No se está generando ninguna respuesta en este chat",
      "Session library": "Biblioteca de sesiones",
      "Search projects, titles and saved messages": "Buscar proyectos, títulos y mensajes guardados",
      "Favorites": "Favoritos",
      "Remove favorite": "Quitar de favoritos",
      "Add favorite": "Añadir a favoritos",
      "Chats · {0}": "Chats · {0}",
      "Resume session": "Reanudar sesión",
      "Switch {0} to CLI mode": "Cambiar {0} al modo CLI",
      "Undo file creation?": "¿Deshacer la creación del archivo?",
      "Undo last Astronote change": "Deshacer el último cambio de Astronote",
      "Move the unchanged file to trash.": "Mover a la papelera el archivo sin cambios.",
      "Undo": "Deshacer",
      "Image exceeds 10 MiB": "La imagen supera los 10 MiB",
      "Save this reply": "Guardar esta respuesta"
    },
    "fr": {
      "Unsafe batch arguments. Choose the CLI executable.": "Arguments de script dangereux. Choisissez l’exécutable de la CLI.",
      "Copy failed. Select the reply and copy it manually.": "Échec de la copie. Sélectionnez la réponse et copiez-la manuellement.",
      "Optional relative folder to narrow the search.": "Dossier relatif facultatif pour limiter la recherche.",
      "Support Astronote": "Soutenir Astronote",
      "Astronote is free and open source. Sponsorship is optional.": "Astronote est un logiciel libre et gratuit. Les dons sont facultatifs.",
      "DeepSeek": "DeepSeek",
      "GLM (Z.ai)": "GLM (Z.ai)",
      "MiniMax": "MiniMax",
      "Qwen (Alibaba Cloud)": "Qwen (Alibaba Cloud)",
      "Doubao (ByteDance)": "Doubao (ByteDance)",
      "Doubao": "Doubao",
      "OpenRouter": "OpenRouter",
      "Ollama (local)": "Ollama (local)",
      "Local": "Local",
      "Coding and long-running agents · 1M": "Code et agents de longue durée · 1M",
      "Balanced speed and reasoning · 1M": "Équilibre entre vitesse et raisonnement · 1M",
      "Research and mathematics · 1M": "Recherche et mathématiques · 1M",
      "Low latency · 1M": "Faible latence · 1M",
      "Flagship · 1M · Low–XHigh": "Modèle phare · 1M · Low–XHigh",
      "Efficient reasoning · Low–XHigh": "Raisonnement efficace · Low–XHigh",
      "Fast and lightweight · Low–XHigh": "Rapide et léger · Low–XHigh",
      "Long-context Flash · Minimal–High": "Flash à contexte long · Minimal–High",
      "Multimodal · Minimal–High": "Multimodal · Minimal–High",
      "Fast, low cost · Minimal–High": "Rapide et économique · Minimal–High",
      "Pro reasoning preview · Low–High": "Aperçu du raisonnement Pro · Low–High",
      "2–3× speed (highspeed)": "Vitesse ×2 à ×3 (highspeed)",
      "3T flagship · 1M context · Reasoning toggle": "Modèle phare 3T · Contexte de 1M · Raisonnement facultatif",
      "K3.1 Pro · 2–3× speed": "K3.1 Pro · Vitesse ×2 à ×3",
      "2.8T flagship · 1M context": "Modèle phare 2.8T · Contexte de 1M",
      "V4 flagship · 1M · Off/Low/High/Max": "Modèle phare V4 1M · 1M · Off/Low/High/Max",
      "V4.1 Flash · 1M · Fast multimodal": "V4.1 Flash · 1M · Multimodal rapide",
      "Flagship reasoning · Low/High/Max": "Raisonnement avancé · Low/High/Max",
      "Deep reasoning · High/Max": "Raisonnement approfondi · High/Max",
      "Fast reasoning · Low/High/Max": "Raisonnement rapide · Low/High/Max",
      "General purpose · Reasoning toggle": "Usage général · Raisonnement facultatif",
      "Coding · Reasoning toggle": "Programmation · Raisonnement facultatif",
      "2.74T flagship · Off–Max": "Modèle phare 2.74T · Off–Max",
      "High speed · Off–Max": "Haute vitesse · Off–Max",
      "1M multimodal · Off/Adaptive/On": "Multimodal 1M · Off/Adaptive/On",
      "Engineering and agents · Reasoning toggle": "Ingénierie et agents · Raisonnement facultatif",
      "Legacy compatibility · Reasoning toggle": "Compatibilité avec les anciennes versions · Raisonnement facultatif",
      "Alibaba flagship · Reasoning toggle": "Modèle phare d’Alibaba · Raisonnement facultatif",
      "Reasoning and coding · Reasoning toggle": "Raisonnement et code · Raisonnement facultatif",
      "Long documents · Reasoning toggle": "Documents longs · Raisonnement facultatif",
      "Everyday tasks · Reasoning toggle": "Tâches courantes · Raisonnement facultatif",
      "Fast responses · Reasoning toggle": "Réponses rapides · Raisonnement facultatif",
      "1024K multimodal and coding · Reasoning toggle": "Multimodal et code 1024K · Raisonnement facultatif",
      "ByteDance multimodal · Reasoning toggle": "Multimodal de ByteDance · Raisonnement facultatif",
      "High throughput · Reasoning toggle": "Débit élevé · Raisonnement facultatif",
      "Fast, low cost · Reasoning toggle": "Rapide et économique · Raisonnement facultatif",
      "xAI multimodal · Low–Extra High": "Multimodal de xAI · Low–Extra High",
      "Engineering and search · Low–Extra High": "Ingénierie et recherche · Low–Extra High",
      "2M context · Off–High": "Contexte de 2M · Off–High",
      "Automatic routing · Off–High": "Routage automatique · Off–High",
      "Anthropic via OpenRouter": "Anthropic via OpenRouter",
      "OpenAI via OpenRouter": "OpenAI via OpenRouter",
      "Google via OpenRouter": "Google via OpenRouter",
      "xAI via OpenRouter": "xAI via OpenRouter",
      "Qwen3 32B (local)": "Qwen3 32B (local)",
      "Local inference · Reasoning toggle": "Inférence locale · Raisonnement facultatif",
      "DeepSeek R1 14B (local)": "DeepSeek R1 14B (local)",
      "Local inference · Reasoning always on": "Inférence locale · Raisonnement permanent",
      "Llama 4 Scout (local)": "Llama 4 Scout (local)",
      "Local inference · Long context": "Inférence locale · Contexte long",
      "Gemma 3 27B (local)": "Gemma 3 27B (local)",
      "Lightweight local model": "Modèle local léger",
      "Default (config.toml)": "Par défaut (config.toml)",
      "Default": "Par défaut",
      "Chat only": "Chat seul",
      "Disable workspace file tools": "Désactiver les outils de fichiers",
      "Read only": "Lecture seule",
      "Allow reading and searching. Block changes.": "Autoriser la lecture et la recherche, sans modification",
      "Confirm before writing": "Confirmer avant écriture",
      "Ask to write": "Confirmer l’écriture",
      "Review each file write before it runs": "Vérifier chaque écriture avant de l’appliquer",
      "Workspace write": "Modifier l’espace",
      "Allow automatic reads and writes in the workspace": "Autoriser la lecture et l’écriture automatiques dans l’espace de travail",
      "Full access": "Accès complet",
      "Allow file writes and, with a CLI, potentially unrestricted commands": "Autoriser l’écriture et, en CLI, des commandes potentiellement sans restriction",
      "No workspace selected": "Aucun espace de travail sélectionné",
      "Enter a path": "Saisissez un chemin",
      "Use a relative path inside the selected workspace": "Utilisez un chemin relatif à l’espace de travail",
      "Path segments \".\" and \"..\" are not allowed": "Les segments « . » et « .. » sont interdits",
      "The target is outside the selected workspace": "La cible est hors de l’espace de travail",
      "Custom": "Personnalisé",
      "Synced": "Synchronisé",
      "{0} Codex model": "Modèle Codex · {0}",
      "{0} Claude model": "Modèle Claude · {0}",
      "{0} Gemini model": "Modèle Gemini · {0}",
      "{0} reasoning model": "Modèle de raisonnement · {0}",
      "{0} DeepSeek model": "Modèle DeepSeek · {0}",
      "{0} GLM reasoning model": "Modèle de raisonnement GLM · {0}",
      "{0} GLM model · Reasoning toggle": "Modèle GLM · {0} · Raisonnement facultatif",
      "{0} MiniMax model": "Modèle MiniMax · {0}",
      "{0} Qwen model · Reasoning toggle": "Modèle Qwen · {0} · Raisonnement facultatif",
      "{0} Doubao model · Reasoning toggle": "Modèle Doubao · {0} · Raisonnement facultatif",
      "{0} xAI model": "Modèle xAI · {0}",
      "{0} OpenRouter model": "Modèle OpenRouter · {0}",
      "{0} local reasoning model": "Modèle de raisonnement local · {0}",
      "{0} local model · Reasoning toggle": "Modèle local · {0} · Raisonnement facultatif",
      "{0} local Ollama model": "Modèle Ollama local · {0}",
      "{0} model · Reasoning toggle": "Modèle · {0} · Raisonnement facultatif",
      "Default model": "Modèle par défaut",
      "Deep reasoning": "Raisonnement approfondi",
      "Standard": "Standard",
      "Reasoning": "Raisonnement",
      "List files and subdirectories in a workspace folder. Defaults to the workspace root.": "Liste les fichiers et sous-dossiers. La racine de l’espace est utilisée par défaut.",
      "Relative directory path. Use an empty string for the workspace root.": "Chemin relatif du dossier. Vide pour la racine.",
      "Read the contents of a Markdown or text file in the workspace.": "Lit un fichier Markdown ou texte de l’espace de travail.",
      "Relative file path, e.g. Home.md": "Chemin relatif, p. ex. Home.md",
      "Search paths and contents of Markdown and text files in this workspace.": "Recherche dans les chemins et le contenu des fichiers Markdown et texte.",
      "Search term": "Terme de recherche",
      "Relative path, e.g. Projects/New note.md": "Chemin relatif, p. ex. Projects/New note.md",
      "Complete file contents": "Contenu intégral du fichier",
      "Ask the user to choose between options when a decision, preference, or more information is needed.": "Propose des choix si une décision ou une précision est nécessaire.",
      "Question for the user": "Question à poser",
      "Allow multiple selections. Defaults to false.": "Autoriser plusieurs choix. Par défaut, false.",
      "Two to six selectable options": "De deux à six choix",
      "Short option label": "Libellé court",
      "Optional details": "Détails facultatifs",
      "{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]": "{0}\n\n{1}Cette CLI est non interactive. ask_question et request_user_input renvoient immédiatement une réponse vide. Si une décision est nécessaire, ne modifiez aucun fichier sur la base d’un choix supposé. Expliquez les options, produisez le bloc suivant, terminez le tour et attendez la réponse. ```mais-question JSON ({\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} / {\"questions\":[...]})]",
      "Untitled session ({0})": "Session sans titre ({0})",
      "Read file": "Lire le fichier",
      "Edit file": "Modifier le fichier",
      "Write file": "Écrire le fichier",
      "Run command": "Exécuter la commande",
      "Search the web": "Rechercher sur le Web",
      "Ask a question": "Poser une question",
      "Update plan": "Mettre à jour le plan",
      "Update status": "Actualiser l’état",
      "Call subagent": "Appeler un sous-agent",
      "Call MCP tool": "Utiliser un outil MCP",
      "Tool": "Outil",
      "List folder": "Lister le dossier",
      "Search workspace": "Rechercher dans l’espace",
      "Ask user": "Demander à l’utilisateur",
      "Error: {0}": "Erreur : {0}",
      "Items: {0}": "Éléments : {0}",
      "Characters read: {0}": "Caractères lus : {0}",
      "Update workspace files": "Mettre à jour les fichiers de l’espace",
      "{0} and others ({1} files)": "{0} et autres ({1} fichiers)",
      "Choose an option below.": "Choisissez une option ci-dessous.",
      "Using tool: {0}": "Outil en cours : {0}",
      "Select an option below.": "Choisissez une option ci-dessous.",
      "Waiting for your choice…": "En attente de votre choix…",
      "Gemini · {0}…": "Gemini · {0}…",
      "Gemini is thinking…": "Gemini réfléchit…",
      "The session file changed while it was being read": "Le fichier de session a changé pendant la lecture",
      "Codex is working…": "Codex travaille…",
      "Kimi is working…": "Kimi travaille…",
      "Global / no folder": "Global / sans dossier",
      "Choose a workspace folder": "Choisir un dossier de travail",
      "$dlg.Description = 'Choose a workspace folder';": "$dlg.Description = 'Choisir un dossier de travail';",
      "Current vault": "Coffre actuel",
      "Desktop": "Bureau",
      "Documents": "Documents",
      "Home": "Accueil",
      "Open the Windows folder picker": "Ouvrir le sélecteur de dossiers Windows",
      "System picker": "Sélecteur système",
      "Go to parent folder": "Dossier parent",
      "Up": "Remonter",
      "Path…": "Chemin…",
      "Go": "Aller",
      "Filter subfolders…": "Filtrer les sous-dossiers…",
      "Cancel": "Annuler",
      "Select folder": "Choisir ce dossier",
      "Folder not found: {0}": "Dossier introuvable : {0}",
      "Selected: {0}": "Sélection : {0}",
      "Cannot read folder: {0}": "Lecture du dossier impossible : {0}",
      "Permission denied": "Accès refusé",
      "No matching subfolders": "Aucun sous-dossier correspondant",
      "No subfolders. Click “Select folder” to use this folder.": "Aucun sous-dossier. Cliquez sur « Choisir ce dossier » pour l’utiliser.",
      "OK": "OK",
      "Ask per turn": "Par tour",
      "Confirm before running": "Confirmer avant exécution",
      "Approve the whole CLI turn. Individual writes cannot be reviewed.": "L’autorisation couvre tout le tour CLI. Aucune validation écriture par écriture.",
      "API only. A CLI may still read files.": "API uniquement. La CLI peut lire des fichiers.",
      "Plan mode": "Mode plan",
      "Ask the CLI to use its native plan mode. The CLI enforces the limits.": "Demande le mode plan de la CLI. Celle-ci applique les limites.",
      "Use the CLI's editing mode. The CLI controls the scope.": "Utilise le mode édition de la CLI. Elle en contrôle la portée.",
      "Allow this CLI turn?": "Autoriser ce tour CLI ?",
      "Confirm file write": "Confirmer l’écriture du fichier",
      "Workspace: {0}": "Espace de travail : {0}",
      "Local CLI: {0}": "CLI locale : {0}",
      "Target file: {0}": "Fichier cible : {0}",
      "Cancel run": "Annuler l’exécution",
      "Deny write": "Refuser l’écriture",
      "Allow this turn": "Autoriser ce tour",
      "Allow write": "Autoriser l’écriture",
      "Switch provider": "Changer de fournisseur",
      "Find or switch conversations": "Rechercher ou changer de discussion",
      "Sync with local agent sessions now": "Synchroniser les sessions locales de l’agent",
      "New chat": "Nouvelle discussion",
      "Open settings": "Ouvrir les paramètres",
      "Input processing speed": "Vitesse de traitement de l’entrée",
      "Output speed": "Vitesse de sortie",
      "Local session sync. Click to refresh.": "Synchronisation locale. Cliquez pour actualiser.",
      "Idle": "En attente",
      "Drop images, notes, or code files here": "Déposez ici des images, des notes ou du code",
      "Ask a question, paste an image, or drop a file…": "Posez une question, collez une image ou déposez un fichier…",
      "Choose a model, reasoning level, or fast mode": "Choisir le modèle, le raisonnement ou le mode rapide",
      "Select a region to ask about": "Sélectionner une zone à examiner",
      "Capture region": "Capturer une zone",
      "Attach an image, file, or the current note": "Joindre une image, un fichier ou la note active",
      "Add attachment": "Ajouter une pièce jointe",
      "Stop current task": "Arrêter la tâche en cours",
      "Interrupt and run now (Ctrl+Enter)": "Interrompre et lancer maintenant (Ctrl+Entrée)",
      "Run now": "Exécuter maintenant",
      "Send": "Envoyer",
      "Switch workspace": "Changer d’espace de travail",
      "Change file access and approvals": "Modifier les accès et les validations",
      "Could not read file": "Lecture du fichier impossible",
      "Could not read text": "Lecture du texte impossible",
      "Pasted-image-{0}.png": "Image-collée-{0}.png",
      "Image {0} exceeds the 10 MiB limit": "L’image {0} dépasse 10 Mio",
      "Could not read image: {0}": "Image illisible : {0}",
      "File {0} exceeds the 512 KiB text limit": "Le fichier {0} dépasse la limite de 512 Kio pour le texte",
      "{0}\n…(truncated)": "{0}\n…(tronqué)",
      "Could not read {0} as text": "Impossible de lire {0} comme texte",
      "Screenshot.png": "Capture.png",
      "Invalid image data": "Données d’image non valides",
      "Please explain the quoted passage.": "Expliquez le passage cité.",
      "No note open": "Aucune note ouverte",
      "Attach current note": "Joindre la note active",
      "{0} · Send the path and first 6,000 characters": "{0} · Envoyer le chemin et les 6 000 premiers caractères",
      "Upload an image or file…": "Importer une image ou un fichier…",
      "Paste with Ctrl+V or drag and drop": "Collez avec Ctrl+V ou glissez-déposez",
      "Ask about a region": "Poser une question sur une zone",
      "Select a chart, equation, or part of a PDF": "Sélectionnez un graphique, une formule ou un extrait PDF",
      "Note attached: {0}": "Note jointe : {0}",
      "Exclude this note for this turn": "Exclure cette note pour ce tour",
      "Remove current note": "Retirer la note active",
      "Remove image": "Retirer l’image",
      "Remove attachment": "Retirer la pièce jointe",
      "Delete chat": "Supprimer la discussion",
      "Search {0} chats…": "Rechercher dans les discussions {0}…",
      "Refresh local history": "Actualiser l’historique local",
      "Refresh": "Actualiser",
      "Time": "Date",
      "Project": "Projet",
      "Current workspace only": "Espace actif uniquement",
      "Switch to this folder · {0}": "Utiliser ce dossier · {0}",
      "Messages: {0}": "Messages : {0}",
      "Current · {0}": "Actuel · {0}",
      "Running · Queued: {0}": "En cours · En attente : {0}",
      "Running": "En cours",
      "Queued: {0}": "En attente : {0}",
      "In this sidebar": "Dans cette barre latérale",
      "{0} · Messages: {1}": "{0} · Messages : {1}",
      "Local Codex history": "Historique local de Codex",
      "Local Gemini history": "Historique local de Gemini",
      "Local Claude Code history": "Historique local de Claude Code",
      "Local Kimi history": "Historique local de Kimi",
      "Current folder": "Dossier actif",
      "No matching chats": "Aucune discussion correspondante",
      "Could not refresh local sessions. The previous list is still available.": "Actualisation impossible. La liste précédente reste disponible.",
      "Set the {0} API key in settings first": "Renseignez d’abord la clé API de {0} dans les paramètres",
      "Could not fetch local Ollama models (HTTP {0})": "Impossible de récupérer les modèles Ollama locaux (HTTP {0})",
      "Could not fetch models (HTTP {0})": "Impossible de récupérer les modèles (HTTP {0})",
      "No downloaded Ollama models found": "Aucun modèle Ollama téléchargé",
      "The provider returned no available models": "Le fournisseur n’a renvoyé aucun modèle disponible",
      "Synced {0} models from {1}": "Modèles synchronisés depuis {1} : {0}",
      "local Ollama": "Ollama local",
      "your account": "votre compte",
      "Could not fetch models: {0}": "Échec de récupération des modèles : {0}",
      "Back to slider": "Revenir au curseur",
      "Reasoning enabled": "Raisonnement activé",
      "Standard response": "Réponse standard",
      "Fast mode": "Mode rapide",
      "Faster output": "Sortie accélérée",
      "Levels": "Niveaux",
      "Toggle": "Interrupteur",
      "Sync local Ollama models": "Synchroniser les modèles Ollama locaux",
      "Sync account models": "Synchroniser les modèles du compte",
      "Custom model ID…": "ID de modèle personnalisé…",
      "Fast mode on ({0})": "Mode rapide actif ({0})",
      "Enable fast mode ({0})": "Activer le mode rapide ({0})",
      "Restore provider defaults": "Rétablir les réglages du fournisseur",
      "Obsidian vault": "Coffre Obsidian",
      "Vault": "Coffre",
      "Current chat": "Discussion active",
      "Recent Codex folders": "Dossiers Codex récents",
      "Choose another folder…": "Choisir un autre dossier…",
      "Custom {0} model": "Modèle {0} personnalisé",
      "Enter a model ID to add it to this provider's list.": "Saisissez un ID pour ajouter le modèle à la liste de ce fournisseur.",
      "e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7": "p. ex. gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "Use model": "Utiliser ce modèle",
      "Switched workspace to {0}": "Espace de travail actif : {0}",
      "Local CLI": "CLI locale",
      "Cloud API": "API cloud",
      "The agent is updating local session {0}. Click to refresh.": "L’agent modifie la session locale {0}. Cliquez pour actualiser.",
      "Syncing local session {0}. Click to refresh.": "Synchronisation de la session locale {0}. Cliquez pour actualiser.",
      "Generating · Queued: {0}": "Génération · En attente : {0}",
      "Generating": "Génération",
      "Background: {0}": "En arrière-plan : {0}",
      "Syncing": "Synchronisation",
      " (estimated)": " (estimation)",
      "Context{0}: {1} / {2} ({3}%)": "Contexte{0} : {1} / {2} ({3} %)",
      "Cache hits: {0} tokens": "En cache : {0} jetons",
      "Input: {0} · Output: {1}": "Entrée : {0} · Sortie : {1}",
      "Last run: {0}s": "Dernière exécution : {0} s",
      "Desktop sync": "Synchronisation du bureau",
      "Agent is writing…": "L’agent écrit…",
      "Thinking: {0}": "Réflexion : {0}",
      "Synced the latest conversation ({0} messages)": "Discussion synchronisée ({0} messages)",
      "The agent is running locally. Live sync is on.": "L’agent fonctionne en local. Synchronisation en direct activée.",
      "Already up to date": "Déjà à jour",
      "New chat {0}": "Nouvelle discussion {0}",
      "Questions: {0}": "Questions : {0}",
      "Select multiple": "Choix multiple",
      "Choose an option": "Choisissez une option",
      "Answer each question, then confirm": "Répondez à chaque question, puis confirmez",
      "Select one or more, then confirm": "Sélectionnez un ou plusieurs choix, puis confirmez",
      "Click to submit": "Cliquez pour envoyer",
      "Confirmed: {0}": "Confirmé : {0}",
      "Confirm choices": "Confirmer les choix",
      "Answered {0} / {1}": "Réponses : {0} / {1}",
      "Question {0}": "Question {0}",
      "Multiple choices": "Plusieurs choix",
      "Choose one to continue": "Faites un choix pour continuer",
      "Option {0}": "Option {0}",
      "Recommended": "Recommandé",
      "Add your own answer (Enter to submit)…": "Votre réponse (Entrée pour envoyer)…",
      "Skip": "Passer",
      "Skipped": "Passé",
      "Confirm": "Confirmer",
      "Waiting for your choice above…": "En attente de votre choix ci-dessus…",
      "Run canceled": "Exécution annulée",
      "Continuing with your selection…": "Reprise selon votre choix…",
      "Image": "Image",
      "Quote: {0}": "Citation : {0}",
      "Attachment": "Pièce jointe",
      "Home.md": "Home.md",
      "What would you like to work on?": "Sur quoi voulez-vous travailler ?",
      "This provider needs an API key.": "Ce fournisseur exige une clé API.",
      "Summarize this note": "Résumer cette note",
      "Review style and structure": "Vérifier le style et la structure",
      "Explore the workspace": "Explorer l’espace de travail",
      "Workspace · Steps: {0}": "Espace · Étapes : {0}",
      "My answers to the {0} questions are\n{1}": "Mes réponses aux {0} questions sont\n{1}",
      "For “{0}”, my choice is {1}": "Pour « {0} », je choisis {1}",
      "Confirmed": "Confirmé",
      "Copy response": "Copier la réponse",
      "Copy": "Copier",
      "Copied to clipboard": "Copié dans le presse-papiers",
      "Insert at the cursor in the current note": "Insérer au curseur dans la note active",
      "Insert into note": "Insérer dans la note",
      "Inserted at the cursor": "Inséré au curseur",
      "Open a Markdown note first": "Ouvrez d’abord une note Markdown",
      "Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}": "Contexte : {0} / {1} ({2} %)\nEntrée : {3} · Sortie : {4}",
      "Please analyze the attached material and answer the question.": "Analysez les pièces jointes et répondez à la question.",
      "{0}\n\n> *(Interrupted by a new instruction.)*": "{0}\n\n> *(Interrompu par une nouvelle instruction.)*",
      "*(Interrupted by a new instruction.)*": "*(Interrompu par une nouvelle instruction.)*",
      "Queue paused · {0}": "File en pause · {0}",
      "Queued · {0}": "En attente · {0}",
      "Resume from the first queued message": "Reprendre au premier message en attente",
      "Resume": "Reprendre",
      "Clear pending messages": "Vider les messages en attente",
      "Clear": "Vider",
      "Analyze attachments": "Analyser les pièces jointes",
      "+{0} attached": "+{0} pièces jointes",
      "Interrupt and run now": "Interrompre et lancer maintenant",
      "Run this first": "Exécuter en premier",
      "Move up one position": "Monter d’un rang",
      "Move up": "Monter",
      "Move back to the input to edit": "Remettre dans le champ pour modifier",
      "Edit": "Modifier",
      "Remove from queue": "Retirer de la file",
      "Remove": "Retirer",
      "Thinking…": "Réflexion…",
      "0 steps · 0.0s": "0 étape · 0,0 s",
      "Steps: {0} · {1}s": "Étapes : {0} · {1} s",
      "Steps": "Étapes",
      "Stopped by user": "Arrêté par l’utilisateur",
      "Add to queue (Enter)": "Mettre en attente (Entrée)",
      "Add to queue": "Mettre en attente",
      "Running · Enter to queue, Ctrl+Enter to interrupt…": "En cours · Entrée pour attendre, Ctrl+Entrée pour interrompre…",
      "The workspace selected when sending is unavailable. Select it again and resend.": "L’espace choisi à l’envoi est indisponible. Sélectionnez-le et renvoyez le message.",
      "A local CLI may read files. Use API chat-only mode or explicitly select another permission.": "La CLI locale peut lire des fichiers. Choisissez le mode Chat seul de l’API ou une autre autorisation.",
      "Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n": "L’autorisation couvre tout le tour CLI, modifications de fichiers et commandes comprises. La CLI en contrôle la portée. Vous ne pourrez pas valider chaque écriture.\n\n",
      "CLI turn canceled.": "Tour CLI annulé.",
      "Permissions changed. Run canceled.": "Autorisations modifiées. Exécution annulée.",
      "\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```": "\n\n[Note jointe]\nChemin : {0}\nContenu :\n```markdown\n{1}\n```",
      " (source: {0}{1})": " (source : {0}{1})",
      "[Quote{0}]\n```\n{1}\n```": "[Citation{0}]\n```\n{1}\n```",
      "[Attached file: {0}]\n```\n{1}\n```": "[Fichier joint : {0}]\n```\n{1}\n```",
      "Waiting for your choice": "En attente de votre choix",
      "Waiting for your choice below…": "En attente de votre choix ci-dessous…",
      "(No text output)": "(Aucune sortie texte)",
      "**Run failed**: {0}": "**Échec de l’exécution** : {0}",
      "Codex turn failed": "Échec du tour Codex",
      "Codex session connected": "Session Codex connectée",
      "Codex is planning…": "Codex prépare un plan…",
      "Analyze task and plan steps": "Analyser la tâche et planifier les étapes",
      "Run command: {0}": "Exécuter la commande : {0}",
      "Edit file: {0}": "Modifier le fichier : {0}",
      "Reasoning…": "Raisonnement…",
      "Run: {0}": "Exécuter : {0}",
      "Codex is responding…": "Codex répond…",
      "Command: {0}": "Commande : {0}",
      "Exit code {0}": "Code de sortie {0}",
      "File changes: {0}": "Fichiers modifiés : {0}",
      "File changes complete": "Modifications terminées",
      "Codex exited with code {0}": "Codex s’est arrêté avec le code {0}",
      "(Codex returned no text)": "(Codex n’a renvoyé aucun texte)",
      "- Image {0}: {1}": "- Image {0} : {1}",
      "\n\n[Local paths of attached images. Inspect as needed.]\n{0}": "\n\n[Chemins locaux des images jointes. Examinez-les si nécessaire.]\n{0}",
      "Gemini CLI connected. Planning…": "Gemini CLI connectée. Planification…",
      "Antigravity CLI connected": "CLI Antigravity connectée",
      "Gemini is responding…": "Gemini répond…",
      "Gemini is reasoning…": "Gemini réfléchit…",
      "{0} (failed{1})": "{0} (échec{1})",
      "\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.": "\nAstral synchronise les sessions actives du bureau. Pour une question distincte, ouvrez une discussion en haut à droite.",
      "Antigravity status: {0}{1}{2}": "État d’Antigravity : {0}{1}{2}",
      "Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.": "Antigravity CLI s’est arrêtée avec le code {0}. Si nécessaire, lancez agy dans un terminal pour vous connecter.",
      "(Antigravity returned no text)": "(Antigravity n’a renvoyé aucun texte)",
      "[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}": "[Mode lecture seule ou chat seul. Analysez uniquement. Ne créez, ne modifiez et n’écrivez aucun fichier dans l’espace de travail.]\n\n{0}",
      "\n\n[Local paths of attached images. Read as needed.]\n{0}": "\n\n[Chemins locaux des images jointes. Examinez-les si nécessaire.]\n{0}",
      "Kimi Code CLI is analyzing the task…": "Kimi Code CLI analyse la tâche…",
      "Kimi Code CLI connected": "CLI Kimi Code connectée",
      "Kimi is reasoning…": "Kimi réfléchit…",
      "Kimi is using {0}": "Kimi utilise {0}",
      "Kimi is responding…": "Kimi répond…",
      "Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.": "Kimi Code CLI nécessite une connexion. Exécutez « {0} login » dans un terminal ou passez Kimi en mode API dans les paramètres.",
      "Kimi CLI exited with code {0}": "Kimi CLI s’est arrêté avec le code {0}",
      "(Kimi returned no text)": "(Kimi n’a renvoyé aucun texte)",
      "Running {0} CLI…": "Exécution de la CLI {0}…",
      "Run {0} CLI": "Exécuter la CLI {0}",
      "{0} CLI is responding…": "{0} CLI répond…",
      "Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.": "Commande locale « {0} » introuvable ({1}). Installez la CLI officielle ou passez en mode API dans les paramètres.",
      "Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.": "« {0} » introuvable. Installez la CLI ou passez {1} en mode API dans Paramètres → Astronote.",
      "Process exited with code {0}": "Processus terminé avec le code {0}",
      "Task stopped": "Tâche arrêtée",
      "Chat-only mode disables workspace file tools": "Le mode Chat seul désactive les outils de fichiers",
      "Read-only mode blocks file writes": "Le mode lecture seule interdit l’écriture",
      "File not found: {0}": "Fichier introuvable : {0}",
      "Enter a search term": "Saisissez un terme de recherche",
      "Search stopped": "Recherche arrêtée",
      "Missing file contents. Write canceled.": "Contenu du fichier manquant. Écriture annulée.",
      "User denied write to {0}": "L’utilisateur a refusé l’écriture dans {0}",
      "Permissions changed or task stopped. Write canceled.": "Autorisations modifiées ou tâche arrêtée. Écriture annulée.",
      "Unknown tool: {0}": "Outil inconnu : {0}",
      "Set the Claude API key in Astronote settings.": "Renseignez la clé API de Claude dans les paramètres d’Astronote.",
      "You are a research and engineering assistant working in the user's local workspace.": "Vous aidez à la recherche et à l’ingénierie dans l’espace local de l’utilisateur.",
      "Selected workspace: {0}": "Espace sélectionné : {0}",
      "File access mode: {0}": "Accès aux fichiers : {0}",
      "Use ask_user_question to present interactive choices when a decision or confirmation is needed.": "Utilisez ask_user_question pour proposer des choix si une décision ou une confirmation est nécessaire.",
      "Keep answers clear, accurate and concise. Preserve existing valid content when editing files.": "Répondez de façon claire, précise et concise. Préservez le contenu valide lors des modifications.",
      "Contacting {0}…": "Connexion à {0}…",
      "Request from {0}": "Requête à {0}",
      "Tool round {0}": "Tour d’outils {0}",
      "Analyze instructions": "Analyser les consignes",
      "Claude API error ({0}): {1}": "Claude Erreur API ({0}) : {1}",
      "Ask user: {0}": "Demander à l’utilisateur : {0}",
      "Using tool: {0}…": "Outil en cours : {0}…",
      "Tool round limit reached": "Limite de tours d’outils atteinte",
      "Set the {0} API key in Astronote settings.": "Renseignez la clé API de {0} dans les paramètres d’Astronote.",
      "Use ask_user_question to present interactive choices when the user needs to decide.": "Utilisez ask_user_question pour proposer des choix si une décision ou une confirmation est nécessaire.",
      "API error ({0}): {1}": "Erreur API ({0}) : {1}",
      "The provider returned an empty response": "Le fournisseur a renvoyé une réponse vide",
      "Astronote settings": "Paramètres d’Astronote",
      "Codex executable path": "Chemin de l’exécutable Codex",
      "On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.": "Sous Windows, laissez vide pour essayer codex.exe installé via npm, l’extension VS Code, codex.cmd puis le PATH système.",
      "Detect Codex CLI automatically": "Détecter automatiquement Codex CLI",
      "Connection": "Connexion",
      "Local claude CLI": "CLI claude locale",
      "Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)": "Modèle (p. ex. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)",
      "claude executable path (CLI mode)": "Chemin de l’exécutable claude (mode CLI)",
      "Gemini API (OpenAI compatible)": "API Gemini (compatible OpenAI)",
      "Local agy CLI": "CLI agy locale",
      "Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)": "Modèle (p. ex. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)",
      "agy executable path (CLI mode)": "Chemin de l’exécutable agy (mode CLI)",
      "Local kimi CLI": "CLI kimi locale",
      "Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)": "Modèle (p. ex. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)",
      "kimi executable path (CLI mode)": "Chemin de l’exécutable kimi (mode CLI)",
      "5. DeepSeek": "5. DeepSeek",
      "Model (e.g. deepseek-v4-pro / deepseek-flash)": "Modèle (p. ex. deepseek-v4-pro / deepseek-flash)",
      "6. GLM (Z.ai)": "6. GLM (Z.ai)",
      "Z.ai API key": "Clé API Z.ai",
      "Model (e.g. glm-5.4 / glm-5.3 / glm-5)": "Modèle (p. ex. glm-5.4 / glm-5.3 / glm-5)",
      "7. MiniMax": "7. MiniMax",
      "Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)": "Modèle (p. ex. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)",
      "8. Qwen (Alibaba Cloud)": "8. Qwen (Alibaba Cloud)",
      "Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)": "Modèle (p. ex. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)",
      "9. Doubao (ByteDance)": "9. Doubao (ByteDance)",
      "Volcengine Ark API key": "Clé API Volcengine Ark",
      "Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)": "Modèle (p. ex. doubao-seed-evolving / doubao-seed-2-1-pro-260915)",
      "Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)": "Modèle (p. ex. grok-4.7 / grok-4.6 / grok-4-fast)",
      "11. OpenRouter": "11. OpenRouter",
      "Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)": "Modèle (p. ex. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)",
      "12. Ollama (local)": "12. Ollama (local)",
      "API key (optional for local use)": "Clé API (facultative en local)",
      "Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)": "Modèle (p. ex. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)",
      "No local key required (default http://127.0.0.1:11434/v1)": "Aucune clé en local (par défaut http://127.0.0.1:11434/v1)",
      "Using a legacy key. Selecting a saved secret removes the old key from plugin settings.": "Une ancienne clé est utilisée. Choisir un secret enregistré la retire des paramètres de l’extension.",
      "Choose a secret saved in Obsidian. Astronote stores only its name.": "Choisissez un secret enregistré dans Obsidian. Astronote ne conserve que son nom.",
      "Could not read that secret. Previous settings retained.": "Secret illisible. Les paramètres précédents sont conservés.",
      "Use a version of Obsidian with secret storage to read this key.": "Cette clé nécessite une version d’Obsidian compatible avec le stockage des secrets.",
      "This version lacks secret storage. Your key will be saved in the plugin's data.json.": "Cette version ne gère pas les secrets. La clé sera enregistrée dans le fichier data.json de l’extension.",
      "Enter your API key": "Saisissez votre clé API",
      "Model name": "Nom du modèle",
      "Open Astronote": "Ouvrir Astronote",
      "Open Astronote sidebar": "Ouvrir la barre latérale Astronote",
      "Quote selection in Astronote": "Citer la sélection dans Astronote",
      "Select text in a note or an Astronote conversation first": "Sélectionnez du texte dans une note ou une discussion Astronote",
      "Capture a region and ask AI": "Capturer une zone et interroger l’IA",
      "Ask AI about selection": "Interroger l’IA sur la sélection",
      "Quote in sidebar": "Citer dans la barre latérale",
      "Astronote chat": "Discussion Astronote",
      "Ask AI": "Interroger l’IA",
      "Quote": "Citer",
      "Ask about the selected text…": "Posez une question sur le texte sélectionné…",
      "Send question": "Envoyer la question",
      "Drag to select an image, equation, PDF, or note · Esc to cancel": "Faites glisser pour sélectionner une image, formule, note ou un PDF · Échap pour annuler",
      "Capture-{0}x{1}.png": "Capture-{0}x{1}.png",
      "Screenshot added to the chat input": "Capture ajoutée à la saisie du chat",
      "Selected text added to the chat input": "Texte sélectionné ajouté à la saisie du chat",
      "No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.": "Aucun texte ni capture disponible. Sélectionnez le texte ou collez une capture avec Ctrl+V.",
      "en-US": "fr-FR",
      "Show earlier messages ({0} remaining)": "Voir les messages précédents ({0} restants)",
      " ({0})": " ({0})",
      "Interface language": "Langue de l’interface",
      "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.": "Après modification, terminez les tâches en cours, puis réactivez Astronote ou redémarrez Obsidian.",
      "Follow Obsidian": "Langue d’Obsidian",
      "Reload Astronote to apply the new language.": "Réactivez Astronote pour appliquer la langue.",
      "Base URL": "URL de base",
      "{0} API key": "Clé API {0}",
      "Access to configuration and Git folders is blocked": "Accès interdit aux dossiers de configuration et Git",
      "Create or update a workspace file outside configuration and Git folders.": "Créer ou modifier un fichier hors des dossiers de configuration et Git.",
      "The target changed. Review it again.": "La cible a changé. Vérifiez-la à nouveau.",
      "Previous page": "Page précédente",
      "Next page": "Page suivante",
      "Review changes": "Vérifier les modifications",
      "Keep selection and insert below": "Garder la sélection et insérer en dessous",
      "Replace selection": "Remplacer la sélection",
      "Apply changes": "Appliquer les modifications",
      "Only UTF-8 text can be edited.": "Seul le texte UTF-8 peut être modifié.",
      "Nothing to undo": "Aucune modification à annuler",
      "Source unavailable": "Source indisponible",
      "Change undone": "Modification annulée",
      "Source text changed or is ambiguous. Opened the file.": "Texte modifié ou plusieurs correspondances. Fichier ouvert.",
      "Sources for this turn · {0}": "Sources de cet échange · {0}",
      "Related sources": "Sources associées",
      "Questions": "Questions",
      "Save research note": "Créer une note de recherche",
      "No replies to save": "Aucune réponse à enregistrer",
      "Note title": "Titre de la note",
      "Markdown preview": "Aperçu Markdown",
      "Create note": "Créer la note",
      "Include replies · {0}/{1}": "Réponses à inclure · {0}/{1}",
      "Edited draft · selection locked": "Brouillon modifié · sélection verrouillée",
      "Focus chat input": "Activer le champ de saisie",
      "Preview inserting the latest reply": "Prévisualiser l’insertion de la dernière réponse",
      "No completed reply to preview": "Aucune réponse complète à prévisualiser",
      "Stop current generation": "Arrêter la génération en cours",
      "No generation in this chat": "Aucune génération en cours dans cette discussion",
      "Session library": "Bibliothèque de sessions",
      "Search projects, titles and saved messages": "Rechercher un projet, titre ou message enregistré",
      "Favorites": "Favoris",
      "Remove favorite": "Retirer des favoris",
      "Add favorite": "Ajouter aux favoris",
      "Chats · {0}": "Conversations · {0}",
      "Resume session": "Reprendre la session",
      "Switch {0} to CLI mode": "Passer {0} en mode CLI",
      "Undo file creation?": "Annuler la création du fichier ?",
      "Undo last Astronote change": "Annuler la dernière modification d’Astronote",
      "Move the unchanged file to trash.": "Mettre le fichier inchangé à la corbeille.",
      "Undo": "Annuler",
      "Image exceeds 10 MiB": "L’image dépasse 10 Mio",
      "Save this reply": "Enregistrer cette réponse"
    },
    "de": {
      "Unsafe batch arguments. Choose the CLI executable.": "Unsichere Batchargumente. Wähle die ausführbare CLI-Datei.",
      "Copy failed. Select the reply and copy it manually.": "Kopieren fehlgeschlagen. Markiere die Antwort und kopiere sie manuell.",
      "Optional relative folder to narrow the search.": "Optionaler relativer Ordner zum Eingrenzen der Suche.",
      "Support Astronote": "Astronote unterstützen",
      "Astronote is free and open source. Sponsorship is optional.": "Astronote ist kostenlos und quelloffen. Spenden sind freiwillig.",
      "DeepSeek": "DeepSeek",
      "GLM (Z.ai)": "GLM (Z.ai)",
      "MiniMax": "MiniMax",
      "Qwen (Alibaba Cloud)": "Qwen (Alibaba Cloud)",
      "Doubao (ByteDance)": "Doubao (ByteDance)",
      "Doubao": "Doubao",
      "OpenRouter": "OpenRouter",
      "Ollama (local)": "Ollama (lokal)",
      "Local": "Lokal",
      "Coding and long-running agents · 1M": "Code und lang laufende Agenten · 1M",
      "Balanced speed and reasoning · 1M": "Tempo und Schlussfolgern im Gleichgewicht · 1M",
      "Research and mathematics · 1M": "Forschung und Mathematik · 1M",
      "Low latency · 1M": "Geringe Latenz · 1M",
      "Flagship · 1M · Low–XHigh": "Spitzenmodell · 1M · Low–XHigh",
      "Efficient reasoning · Low–XHigh": "Effizientes Schlussfolgern · Low–XHigh",
      "Fast and lightweight · Low–XHigh": "Schnell und kompakt · Low–XHigh",
      "Long-context Flash · Minimal–High": "Flash mit langem Kontext · Minimal–High",
      "Multimodal · Minimal–High": "Multimodal · Minimal–High",
      "Fast, low cost · Minimal–High": "Schnell und günstig · Minimal–High",
      "Pro reasoning preview · Low–High": "Pro-Vorschau für Schlussfolgern · Low–High",
      "2–3× speed (highspeed)": "2–3× schneller (highspeed)",
      "3T flagship · 1M context · Reasoning toggle": "3T-Spitzenmodell · 1M Kontext · Denken umschaltbar",
      "K3.1 Pro · 2–3× speed": "K3.1 Pro · 2–3× schneller",
      "2.8T flagship · 1M context": "2.8T-Spitzenmodell · 1M Kontext",
      "V4 flagship · 1M · Off/Low/High/Max": "V4-Spitzenmodell 1M · 1M · Off/Low/High/Max",
      "V4.1 Flash · 1M · Fast multimodal": "V4.1 Flash · 1M · Schnell und multimodal",
      "Flagship reasoning · Low/High/Max": "Erweitertes Schlussfolgern · Low/High/Max",
      "Deep reasoning · High/Max": "Gründliches Schlussfolgern · High/Max",
      "Fast reasoning · Low/High/Max": "Schnelles Schlussfolgern · Low/High/Max",
      "General purpose · Reasoning toggle": "Allzweckmodell · Denken umschaltbar",
      "Coding · Reasoning toggle": "Programmierung · Denken umschaltbar",
      "2.74T flagship · Off–Max": "2.74T-Spitzenmodell · Off–Max",
      "High speed · Off–Max": "Hohes Tempo · Off–Max",
      "1M multimodal · Off/Adaptive/On": "Multimodal 1M · Off/Adaptive/On",
      "Engineering and agents · Reasoning toggle": "Entwicklung und Agenten · Denken umschaltbar",
      "Legacy compatibility · Reasoning toggle": "Abwärtskompatibilität · Denken umschaltbar",
      "Alibaba flagship · Reasoning toggle": "Alibaba-Spitzenmodell · Denken umschaltbar",
      "Reasoning and coding · Reasoning toggle": "Schlussfolgern und Code · Denken umschaltbar",
      "Long documents · Reasoning toggle": "Lange Dokumente · Denken umschaltbar",
      "Everyday tasks · Reasoning toggle": "Alltagsaufgaben · Denken umschaltbar",
      "Fast responses · Reasoning toggle": "Schnelle Antworten · Denken umschaltbar",
      "1024K multimodal and coding · Reasoning toggle": "Multimodal und Code 1024K · Denken umschaltbar",
      "ByteDance multimodal · Reasoning toggle": "Multimodal von ByteDance · Denken umschaltbar",
      "High throughput · Reasoning toggle": "Hoher Durchsatz · Denken umschaltbar",
      "Fast, low cost · Reasoning toggle": "Schnell und günstig · Denken umschaltbar",
      "xAI multimodal · Low–Extra High": "Multimodal von xAI · Low–Extra High",
      "Engineering and search · Low–Extra High": "Entwicklung und Suche · Low–Extra High",
      "2M context · Off–High": "2M Kontext · Off–High",
      "Automatic routing · Off–High": "Automatisches Routing · Off–High",
      "Anthropic via OpenRouter": "Anthropic über OpenRouter",
      "OpenAI via OpenRouter": "OpenAI über OpenRouter",
      "Google via OpenRouter": "Google über OpenRouter",
      "xAI via OpenRouter": "xAI über OpenRouter",
      "Qwen3 32B (local)": "Qwen3 32B (lokal)",
      "Local inference · Reasoning toggle": "Lokale Inferenz · Denken umschaltbar",
      "DeepSeek R1 14B (local)": "DeepSeek R1 14B (lokal)",
      "Local inference · Reasoning always on": "Lokale Inferenz · Schlussfolgern immer aktiv",
      "Llama 4 Scout (local)": "Llama 4 Scout (lokal)",
      "Local inference · Long context": "Lokale Inferenz · Langer Kontext",
      "Gemma 3 27B (local)": "Gemma 3 27B (lokal)",
      "Lightweight local model": "Kompaktes lokales Modell",
      "Default (config.toml)": "Standard (config.toml)",
      "Default": "Standard",
      "Chat only": "Nur Chat",
      "Disable workspace file tools": "Dateiwerkzeuge deaktivieren",
      "Read only": "Nur lesen",
      "Allow reading and searching. Block changes.": "Lesen und Suchen erlauben, Änderungen sperren",
      "Confirm before writing": "Vor dem Schreiben fragen",
      "Ask to write": "Schreiben bestätigen",
      "Review each file write before it runs": "Jeden Schreibvorgang vorab prüfen",
      "Workspace write": "Im Ordner schreiben",
      "Allow automatic reads and writes in the workspace": "Automatisches Lesen und Schreiben im Arbeitsbereich erlauben",
      "Full access": "Vollzugriff",
      "Allow file writes and, with a CLI, potentially unrestricted commands": "Schreiben und bei CLI-Nutzung eventuell uneingeschränkte Befehle erlauben",
      "No workspace selected": "Kein Arbeitsbereich ausgewählt",
      "Enter a path": "Pfad eingeben",
      "Use a relative path inside the selected workspace": "Relativen Pfad im Arbeitsbereich verwenden",
      "Path segments \".\" and \"..\" are not allowed": "Die Pfadsegmente „.“ und „..“ sind unzulässig",
      "The target is outside the selected workspace": "Ziel liegt außerhalb des Arbeitsbereichs",
      "Custom": "Benutzerdefiniert",
      "Synced": "Synchronisiert",
      "{0} Codex model": "Codex-Modell · {0}",
      "{0} Claude model": "Claude-Modell · {0}",
      "{0} Gemini model": "Gemini-Modell · {0}",
      "{0} reasoning model": "Denkmodell · {0}",
      "{0} DeepSeek model": "DeepSeek-Modell · {0}",
      "{0} GLM reasoning model": "GLM-Denkmodell · {0}",
      "{0} GLM model · Reasoning toggle": "GLM-Modell · {0} · Denken umschaltbar",
      "{0} MiniMax model": "MiniMax-Modell · {0}",
      "{0} Qwen model · Reasoning toggle": "Qwen-Modell · {0} · Denken umschaltbar",
      "{0} Doubao model · Reasoning toggle": "Doubao-Modell · {0} · Denken umschaltbar",
      "{0} xAI model": "xAI-Modell · {0}",
      "{0} OpenRouter model": "OpenRouter-Modell · {0}",
      "{0} local reasoning model": "Lokales Denkmodell · {0}",
      "{0} local model · Reasoning toggle": "Lokales Modell · {0} · Denken umschaltbar",
      "{0} local Ollama model": "Lokales Ollama-Modell · {0}",
      "{0} model · Reasoning toggle": "Modell · {0} · Denken umschaltbar",
      "Default model": "Standardmodell",
      "Deep reasoning": "Gründliches Schlussfolgern",
      "Standard": "Standard",
      "Reasoning": "Schlussfolgern",
      "List files and subdirectories in a workspace folder. Defaults to the workspace root.": "Dateien und Unterordner auflisten. Standard ist das Stammverzeichnis des Arbeitsbereichs.",
      "Relative directory path. Use an empty string for the workspace root.": "Relativer Ordnerpfad. Leer für das Stammverzeichnis.",
      "Read the contents of a Markdown or text file in the workspace.": "Markdown- oder Textdatei im Arbeitsbereich lesen.",
      "Relative file path, e.g. Home.md": "Relativer Dateipfad, z. B. Home.md",
      "Search paths and contents of Markdown and text files in this workspace.": "Pfade und Inhalte von Markdown- und Textdateien durchsuchen.",
      "Search term": "Suchbegriff",
      "Relative path, e.g. Projects/New note.md": "Relativer Pfad, z. B. Projects/New note.md",
      "Complete file contents": "Vollständiger Dateiinhalt",
      "Ask the user to choose between options when a decision, preference, or more information is needed.": "Bei offenen Fragen oder Entscheidungen dem Nutzer Optionen anbieten.",
      "Question for the user": "Frage an den Nutzer",
      "Allow multiple selections. Defaults to false.": "Mehrfachauswahl erlauben. Standardwert false.",
      "Two to six selectable options": "Zwei bis sechs Optionen",
      "Short option label": "Kurze Bezeichnung",
      "Optional details": "Optionale Details",
      "{0}\n\n{1}This CLI is non-interactive. Native ask_question and request_user_input return an empty response immediately. When a decision or confirmation is needed, never assume a default and edit files. Briefly explain the choice, output a ```mais-question JSON block (one question {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} or multiple {\"questions\":[...]}), then end this turn and wait for the user's selection.]": "{0}\n\n{1}Diese CLI ist nicht interaktiv. ask_question und request_user_input liefern sofort eine leere Antwort. Wenn eine Entscheidung nötig ist, keine Dateien aufgrund einer vermuteten Auswahl bearbeiten. Optionen kurz erklären, folgenden Block ausgeben, die Runde beenden und die Auswahl abwarten. ```mais-question JSON ({\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} / {\"questions\":[...]})]",
      "Untitled session ({0})": "Unbenannte Sitzung ({0})",
      "Read file": "Datei lesen",
      "Edit file": "Datei bearbeiten",
      "Write file": "Datei schreiben",
      "Run command": "Befehl ausführen",
      "Search the web": "Im Web suchen",
      "Ask a question": "Frage stellen",
      "Update plan": "Plan aktualisieren",
      "Update status": "Status aktualisieren",
      "Call subagent": "Unteragent aufrufen",
      "Call MCP tool": "MCP-Werkzeug aufrufen",
      "Tool": "Werkzeug",
      "List folder": "Ordner auflisten",
      "Search workspace": "Arbeitsbereich durchsuchen",
      "Ask user": "Nutzer fragen",
      "Error: {0}": "Fehler: {0}",
      "Items: {0}": "Einträge: {0}",
      "Characters read: {0}": "Zeichen gelesen: {0}",
      "Update workspace files": "Dateien im Arbeitsbereich aktualisieren",
      "{0} and others ({1} files)": "{0} und weitere ({1} Dateien)",
      "Choose an option below.": "Unten eine Option auswählen.",
      "Using tool: {0}": "Werkzeug aktiv: {0}",
      "Select an option below.": "Unten eine Option auswählen.",
      "Waiting for your choice…": "Warte auf Auswahl…",
      "Gemini · {0}…": "Gemini · {0}…",
      "Gemini is thinking…": "Gemini denkt nach…",
      "The session file changed while it was being read": "Sitzungsdatei wurde beim Lesen geändert",
      "Codex is working…": "Codex arbeitet…",
      "Kimi is working…": "Kimi arbeitet…",
      "Global / no folder": "Global / kein Ordner",
      "Choose a workspace folder": "Arbeitsordner auswählen",
      "$dlg.Description = 'Choose a workspace folder';": "$dlg.Description = 'Arbeitsordner auswählen';",
      "Current vault": "Aktueller Vault",
      "Desktop": "Desktop",
      "Documents": "Dokumente",
      "Home": "Startordner",
      "Open the Windows folder picker": "Windows-Ordnerauswahl öffnen",
      "System picker": "Systemauswahl",
      "Go to parent folder": "Zum übergeordneten Ordner",
      "Up": "Nach oben",
      "Path…": "Pfad…",
      "Go": "Öffnen",
      "Filter subfolders…": "Unterordner filtern…",
      "Cancel": "Abbrechen",
      "Select folder": "Ordner auswählen",
      "Folder not found: {0}": "Ordner nicht gefunden: {0}",
      "Selected: {0}": "Auswahl: {0}",
      "Cannot read folder: {0}": "Ordner nicht lesbar: {0}",
      "Permission denied": "Zugriff verweigert",
      "No matching subfolders": "Keine passenden Unterordner",
      "No subfolders. Click “Select folder” to use this folder.": "Keine Unterordner. Mit „Ordner auswählen“ diesen Ordner verwenden.",
      "OK": "OK",
      "Ask per turn": "Pro Runde",
      "Confirm before running": "Vor dem Start fragen",
      "Approve the whole CLI turn. Individual writes cannot be reviewed.": "Die Freigabe gilt für die ganze CLI-Runde. Einzelne Schreibvorgänge lassen sich nicht prüfen.",
      "API only. A CLI may still read files.": "Nur API. Die CLI kann Dateien lesen.",
      "Plan mode": "Planmodus",
      "Ask the CLI to use its native plan mode. The CLI enforces the limits.": "Planmodus der CLI anfordern. Die CLI setzt die Grenzen durch.",
      "Use the CLI's editing mode. The CLI controls the scope.": "Bearbeitungsmodus der CLI verwenden. Die CLI bestimmt den Umfang.",
      "Allow this CLI turn?": "Diese CLI-Runde erlauben?",
      "Confirm file write": "Schreibvorgang bestätigen",
      "Workspace: {0}": "Arbeitsbereich: {0}",
      "Local CLI: {0}": "Lokale CLI: {0}",
      "Target file: {0}": "Zieldatei: {0}",
      "Cancel run": "Abbrechen",
      "Deny write": "Schreiben ablehnen",
      "Allow this turn": "Runde erlauben",
      "Allow write": "Schreiben erlauben",
      "Switch provider": "Anbieter wechseln",
      "Find or switch conversations": "Chats suchen oder wechseln",
      "Sync with local agent sessions now": "Lokale Agentensitzungen jetzt synchronisieren",
      "New chat": "Neuer Chat",
      "Open settings": "Einstellungen öffnen",
      "Input processing speed": "Eingabeverarbeitung",
      "Output speed": "Ausgabegeschwindigkeit",
      "Local session sync. Click to refresh.": "Lokale Synchronisierung. Zum Aktualisieren klicken.",
      "Idle": "Bereit",
      "Drop images, notes, or code files here": "Bilder, Notizen oder Code hier ablegen",
      "Ask a question, paste an image, or drop a file…": "Frage stellen, Bild einfügen oder Datei ablegen…",
      "Choose a model, reasoning level, or fast mode": "Modell, Denkstufe oder Schnellmodus wählen",
      "Select a region to ask about": "Bereich für die Frage auswählen",
      "Capture region": "Bereich aufnehmen",
      "Attach an image, file, or the current note": "Bild, Datei oder aktuelle Notiz anhängen",
      "Add attachment": "Anhang hinzufügen",
      "Stop current task": "Aktuelle Aufgabe stoppen",
      "Interrupt and run now (Ctrl+Enter)": "Unterbrechen und sofort ausführen (Strg+Enter)",
      "Run now": "Jetzt ausführen",
      "Send": "Senden",
      "Switch workspace": "Arbeitsbereich wechseln",
      "Change file access and approvals": "Dateizugriff und Freigaben ändern",
      "Could not read file": "Datei nicht lesbar",
      "Could not read text": "Text nicht lesbar",
      "Pasted-image-{0}.png": "Eingefügtes-Bild-{0}.png",
      "Image {0} exceeds the 10 MiB limit": "Bild {0} überschreitet 10 MiB",
      "Could not read image: {0}": "Bild nicht lesbar: {0}",
      "File {0} exceeds the 512 KiB text limit": "Datei {0} überschreitet das Textlimit von 512 KiB",
      "{0}\n…(truncated)": "{0}\n…(gekürzt)",
      "Could not read {0} as text": "{0} lässt sich nicht als Text lesen",
      "Screenshot.png": "Bildschirmfoto.png",
      "Invalid image data": "Ungültige Bilddaten",
      "Please explain the quoted passage.": "Erkläre die zitierte Passage.",
      "No note open": "Keine Notiz geöffnet",
      "Attach current note": "Aktuelle Notiz anhängen",
      "{0} · Send the path and first 6,000 characters": "{0} · Pfad und erste 6.000 Zeichen senden",
      "Upload an image or file…": "Bild oder Datei hochladen…",
      "Paste with Ctrl+V or drag and drop": "Mit Strg+V einfügen oder hier ablegen",
      "Ask about a region": "Frage zu einem Bereich stellen",
      "Select a chart, equation, or part of a PDF": "Diagramm, Formel oder PDF-Ausschnitt auswählen",
      "Note attached: {0}": "Angehängte Notiz: {0}",
      "Exclude this note for this turn": "Diese Notiz für diese Runde ausschließen",
      "Remove current note": "Aktuelle Notiz entfernen",
      "Remove image": "Bild entfernen",
      "Remove attachment": "Anhang entfernen",
      "Delete chat": "Chat löschen",
      "Search {0} chats…": "{0}-Chats durchsuchen…",
      "Refresh local history": "Lokalen Verlauf aktualisieren",
      "Refresh": "Aktualisieren",
      "Time": "Zeit",
      "Project": "Projekt",
      "Current workspace only": "Nur aktueller Arbeitsbereich",
      "Switch to this folder · {0}": "Zu diesem Ordner wechseln · {0}",
      "Messages: {0}": "Nachrichten: {0}",
      "Current · {0}": "Aktuell · {0}",
      "Running · Queued: {0}": "Läuft · Wartend: {0}",
      "Running": "Läuft",
      "Queued: {0}": "Wartend: {0}",
      "In this sidebar": "In dieser Seitenleiste",
      "{0} · Messages: {1}": "{0} · Nachrichten: {1}",
      "Local Codex history": "Lokaler Codex-Verlauf",
      "Local Gemini history": "Lokaler Gemini-Verlauf",
      "Local Claude Code history": "Lokaler Claude Code-Verlauf",
      "Local Kimi history": "Lokaler Kimi-Verlauf",
      "Current folder": "Aktueller Ordner",
      "No matching chats": "Keine passenden Chats",
      "Could not refresh local sessions. The previous list is still available.": "Lokale Sitzungen nicht aktualisiert. Die bisherige Liste bleibt erhalten.",
      "Set the {0} API key in settings first": "Zuerst den API-Schlüssel für {0} in den Einstellungen eintragen",
      "Could not fetch local Ollama models (HTTP {0})": "Lokale Ollama-Modelle nicht abrufbar (HTTP {0})",
      "Could not fetch models (HTTP {0})": "Modelle nicht abrufbar (HTTP {0})",
      "No downloaded Ollama models found": "Keine heruntergeladenen Ollama-Modelle gefunden",
      "The provider returned no available models": "Der Anbieter hat keine verfügbaren Modelle zurückgegeben",
      "Synced {0} models from {1}": "Modelle von {1} synchronisiert: {0}",
      "local Ollama": "lokalem Ollama",
      "your account": "deinem Konto",
      "Could not fetch models: {0}": "Modellabruf fehlgeschlagen: {0}",
      "Back to slider": "Zurück zum Regler",
      "Reasoning enabled": "Schlussfolgern aktiv",
      "Standard response": "Standardantwort",
      "Fast mode": "Schnellmodus",
      "Faster output": "Schnellere Ausgabe",
      "Levels": "Stufen",
      "Toggle": "Schalter",
      "Sync local Ollama models": "Lokale Ollama-Modelle synchronisieren",
      "Sync account models": "Kontomodelle synchronisieren",
      "Custom model ID…": "Eigene Modell-ID…",
      "Fast mode on ({0})": "Schnellmodus aktiv ({0})",
      "Enable fast mode ({0})": "Schnellmodus aktivieren ({0})",
      "Restore provider defaults": "Anbieterstandard wiederherstellen",
      "Obsidian vault": "Obsidian-Vault",
      "Vault": "Vault",
      "Current chat": "Aktueller Chat",
      "Recent Codex folders": "Letzte Codex-Ordner",
      "Choose another folder…": "Anderen Ordner wählen…",
      "Custom {0} model": "Eigenes {0}-Modell",
      "Enter a model ID to add it to this provider's list.": "Modell-ID eingeben, um sie der Anbieterliste hinzuzufügen.",
      "e.g. gpt-6.2-astra / deepseek-reasoner / glm-4.7": "z. B. gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "Use model": "Modell verwenden",
      "Switched workspace to {0}": "Arbeitsbereich gewechselt zu {0}",
      "Local CLI": "Lokale CLI",
      "Cloud API": "Cloud-API",
      "The agent is updating local session {0}. Click to refresh.": "Agent aktualisiert lokale Sitzung {0}. Zum Aktualisieren klicken.",
      "Syncing local session {0}. Click to refresh.": "Lokale Sitzung {0} wird synchronisiert. Zum Aktualisieren klicken.",
      "Generating · Queued: {0}": "Generierung · Wartend: {0}",
      "Generating": "Generierung",
      "Background: {0}": "Im Hintergrund: {0}",
      "Syncing": "Synchronisierung",
      " (estimated)": " (geschätzt)",
      "Context{0}: {1} / {2} ({3}%)": "Kontext{0}: {1} / {2} ({3} %)",
      "Cache hits: {0} tokens": "Cache-Treffer: {0} Token",
      "Input: {0} · Output: {1}": "Eingabe: {0} · Ausgabe: {1}",
      "Last run: {0}s": "Letzter Lauf: {0} s",
      "Desktop sync": "Desktop-Synchronisierung",
      "Agent is writing…": "Agent schreibt…",
      "Thinking: {0}": "Denkt nach: {0}",
      "Synced the latest conversation ({0} messages)": "Chat synchronisiert ({0} Nachrichten)",
      "The agent is running locally. Live sync is on.": "Agent läuft lokal. Live-Synchronisierung aktiv.",
      "Already up to date": "Bereits aktuell",
      "New chat {0}": "Neuer Chat {0}",
      "Questions: {0}": "Fragen: {0}",
      "Select multiple": "Mehrfachauswahl",
      "Choose an option": "Option auswählen",
      "Answer each question, then confirm": "Alle Fragen beantworten und bestätigen",
      "Select one or more, then confirm": "Mindestens eine Option wählen und bestätigen",
      "Click to submit": "Zum Senden klicken",
      "Confirmed: {0}": "Bestätigt: {0}",
      "Confirm choices": "Auswahl bestätigen",
      "Answered {0} / {1}": "Beantwortet: {0} / {1}",
      "Question {0}": "Frage {0}",
      "Multiple choices": "Mehrere Optionen",
      "Choose one to continue": "Zum Fortfahren eine Option wählen",
      "Option {0}": "Option {0}",
      "Recommended": "Empfohlen",
      "Add your own answer (Enter to submit)…": "Eigene Antwort (Enter zum Senden)…",
      "Skip": "Überspringen",
      "Skipped": "Übersprungen",
      "Confirm": "Bestätigen",
      "Waiting for your choice above…": "Warte auf Auswahl oben…",
      "Run canceled": "Ausführung abgebrochen",
      "Continuing with your selection…": "Fahre mit der Auswahl fort…",
      "Image": "Bild",
      "Quote: {0}": "Zitat: {0}",
      "Attachment": "Anhang",
      "Home.md": "Home.md",
      "What would you like to work on?": "Woran möchtest du arbeiten?",
      "This provider needs an API key.": "Dieser Anbieter benötigt einen API-Schlüssel.",
      "Summarize this note": "Notiz zusammenfassen",
      "Review style and structure": "Stil und Aufbau prüfen",
      "Explore the workspace": "Arbeitsbereich erkunden",
      "Workspace · Steps: {0}": "Arbeitsbereich · Schritte: {0}",
      "My answers to the {0} questions are\n{1}": "Meine Antworten auf die {0} Fragen sind\n{1}",
      "For “{0}”, my choice is {1}": "Für „{0}“ wähle ich {1}",
      "Confirmed": "Bestätigt",
      "Copy response": "Antwort kopieren",
      "Copy": "Kopieren",
      "Copied to clipboard": "In die Zwischenablage kopiert",
      "Insert at the cursor in the current note": "An der Cursorposition der aktuellen Notiz einfügen",
      "Insert into note": "In Notiz einfügen",
      "Inserted at the cursor": "An der Cursorposition eingefügt",
      "Open a Markdown note first": "Zuerst eine Markdown-Notiz öffnen",
      "Context: {0} / {1} ({2}%)\nInput: {3} · Output: {4}": "Kontext: {0} / {1} ({2} %)\nEingabe: {3} · Ausgabe: {4}",
      "Please analyze the attached material and answer the question.": "Analysiere die Anhänge und beantworte die Frage.",
      "{0}\n\n> *(Interrupted by a new instruction.)*": "{0}\n\n> *(Durch eine neue Anweisung unterbrochen.)*",
      "*(Interrupted by a new instruction.)*": "*(Durch eine neue Anweisung unterbrochen.)*",
      "Queue paused · {0}": "Warteschlange pausiert · {0}",
      "Queued · {0}": "Wartend · {0}",
      "Resume from the first queued message": "Mit der ersten Nachricht fortfahren",
      "Resume": "Fortsetzen",
      "Clear pending messages": "Wartende Nachrichten löschen",
      "Clear": "Leeren",
      "Analyze attachments": "Anhänge analysieren",
      "+{0} attached": "+{0} Anhänge",
      "Interrupt and run now": "Unterbrechen und sofort ausführen",
      "Run this first": "Zuerst ausführen",
      "Move up one position": "Eine Position nach oben",
      "Move up": "Nach oben",
      "Move back to the input to edit": "Zum Bearbeiten zurück ins Eingabefeld",
      "Edit": "Bearbeiten",
      "Remove from queue": "Aus Warteschlange entfernen",
      "Remove": "Entfernen",
      "Thinking…": "Denkt nach…",
      "0 steps · 0.0s": "0 Schritte · 0,0 s",
      "Steps: {0} · {1}s": "Schritte: {0} · {1} s",
      "Steps": "Schritte",
      "Stopped by user": "Vom Nutzer gestoppt",
      "Add to queue (Enter)": "Einreihen (Enter)",
      "Add to queue": "Einreihen",
      "Running · Enter to queue, Ctrl+Enter to interrupt…": "Aktiv · Enter zum Einreihen, Strg+Enter zum Unterbrechen…",
      "The workspace selected when sending is unavailable. Select it again and resend.": "Der gewählte Arbeitsbereich ist nicht verfügbar. Erneut auswählen und senden.",
      "A local CLI may read files. Use API chat-only mode or explicitly select another permission.": "Eine lokale CLI kann Dateien lesen. API-Modus „Nur Chat“ oder eine andere Berechtigung wählen.",
      "Approval covers this entire CLI turn, including file edits and commands. The CLI controls the scope. You cannot review individual writes.\n\n": "Die Freigabe gilt für die gesamte CLI-Runde einschließlich Dateiänderungen und Befehlen. Die CLI bestimmt den Umfang. Einzelne Schreibvorgänge lassen sich nicht prüfen.\n\n",
      "CLI turn canceled.": "CLI-Runde abgebrochen.",
      "Permissions changed. Run canceled.": "Berechtigungen geändert. Ausführung abgebrochen.",
      "\n\n[Attached note]\nPath: {0}\nContents:\n```markdown\n{1}\n```": "\n\n[Angehängte Notiz]\nPfad: {0}\nInhalt:\n```markdown\n{1}\n```",
      " (source: {0}{1})": " (Quelle: {0}{1})",
      "[Quote{0}]\n```\n{1}\n```": "[Zitat{0}]\n```\n{1}\n```",
      "[Attached file: {0}]\n```\n{1}\n```": "[Angehängte Datei: {0}]\n```\n{1}\n```",
      "Waiting for your choice": "Warte auf Auswahl",
      "Waiting for your choice below…": "Warte auf Auswahl unten…",
      "(No text output)": "(Keine Textausgabe)",
      "**Run failed**: {0}": "**Ausführung fehlgeschlagen**: {0}",
      "Codex turn failed": "Codex-Runde fehlgeschlagen",
      "Codex session connected": "Codex-Sitzung verbunden",
      "Codex is planning…": "Codex plant…",
      "Analyze task and plan steps": "Aufgabe analysieren und Schritte planen",
      "Run command: {0}": "Befehl ausführen: {0}",
      "Edit file: {0}": "Datei bearbeiten: {0}",
      "Reasoning…": "Denkt nach…",
      "Run: {0}": "Ausführen: {0}",
      "Codex is responding…": "Codex antwortet…",
      "Command: {0}": "Befehl: {0}",
      "Exit code {0}": "Exitcode {0}",
      "File changes: {0}": "Dateiänderungen: {0}",
      "File changes complete": "Dateiänderungen abgeschlossen",
      "Codex exited with code {0}": "Codex mit Code {0} beendet",
      "(Codex returned no text)": "(Codex hat keinen Text zurückgegeben)",
      "- Image {0}: {1}": "- Bild {0}: {1}",
      "\n\n[Local paths of attached images. Inspect as needed.]\n{0}": "\n\n[Lokale Pfade der angehängten Bilder. Bei Bedarf prüfen.]\n{0}",
      "Gemini CLI connected. Planning…": "Gemini CLI verbunden. Planung läuft…",
      "Antigravity CLI connected": "Antigravity-CLI verbunden",
      "Gemini is responding…": "Gemini antwortet…",
      "Gemini is reasoning…": "Gemini denkt nach…",
      "{0} (failed{1})": "{0} (Fehler{1})",
      "\nIf this session is running on the desktop, Astronote syncs its updates automatically. Start a new chat in the top right to ask independently.": "\nAktive Desktop-Sitzungen werden automatisch synchronisiert. Für separate Fragen oben rechts einen neuen Chat starten.",
      "Antigravity status: {0}{1}{2}": "Antigravity-Status: {0}{1}{2}",
      "Antigravity CLI exited with code {0}. Run agy in a terminal to sign in if necessary.": "Antigravity-CLI mit Code {0} beendet. Bei Bedarf agy im Terminal starten und anmelden.",
      "(Antigravity returned no text)": "(Antigravity hat keinen Text zurückgegeben)",
      "[Read-only or chat-only mode. Analyze only. Do not create, modify, or write workspace files.]\n\n{0}": "[Nur Lesen oder Chat. Ausschließlich analysieren. Keine Dateien im Arbeitsbereich erstellen, bearbeiten oder schreiben.]\n\n{0}",
      "\n\n[Local paths of attached images. Read as needed.]\n{0}": "\n\n[Lokale Pfade der angehängten Bilder. Bei Bedarf prüfen.]\n{0}",
      "Kimi Code CLI is analyzing the task…": "Kimi Code CLI analysiert die Aufgabe…",
      "Kimi Code CLI connected": "Kimi Code-CLI verbunden",
      "Kimi is reasoning…": "Kimi denkt nach…",
      "Kimi is using {0}": "Kimi verwendet {0}",
      "Kimi is responding…": "Kimi antwortet…",
      "Kimi Code CLI needs authentication. Run \"{0} login\" in a terminal or switch Kimi to API mode in settings.": "Kimi Code CLI benötigt eine Anmeldung. „{0} login“ im Terminal ausführen oder Kimi in den Einstellungen auf API umstellen.",
      "Kimi CLI exited with code {0}": "Kimi CLI mit Code {0} beendet",
      "(Kimi returned no text)": "(Kimi hat keinen Text zurückgegeben)",
      "Running {0} CLI…": "{0}-CLI läuft…",
      "Run {0} CLI": "{0}-CLI starten",
      "{0} CLI is responding…": "{0} CLI antwortet…",
      "Local command \"{0}\" was not found ({1}). Install the official CLI or switch to API mode in settings.": "Lokaler Befehl „{0}“ nicht gefunden ({1}). Offizielle CLI installieren oder in den Einstellungen zur API wechseln.",
      "Could not find \"{0}\". Install the CLI or switch {1} to API mode in Settings → Astronote.": "„{0}“ nicht gefunden. CLI installieren oder {1} unter Einstellungen → Astronote auf API umstellen.",
      "Process exited with code {0}": "Prozess mit Code {0} beendet",
      "Task stopped": "Aufgabe gestoppt",
      "Chat-only mode disables workspace file tools": "Im Modus „Nur Chat“ sind Dateiwerkzeuge deaktiviert",
      "Read-only mode blocks file writes": "Im Lesemodus ist Schreiben gesperrt",
      "File not found: {0}": "Datei nicht gefunden: {0}",
      "Enter a search term": "Suchbegriff eingeben",
      "Search stopped": "Suche gestoppt",
      "Missing file contents. Write canceled.": "Dateiinhalt fehlt. Schreiben abgebrochen.",
      "User denied write to {0}": "Schreiben in {0} vom Nutzer abgelehnt",
      "Permissions changed or task stopped. Write canceled.": "Berechtigungen geändert oder Aufgabe gestoppt. Schreiben abgebrochen.",
      "Unknown tool: {0}": "Unbekanntes Werkzeug: {0}",
      "Set the Claude API key in Astronote settings.": "API-Schlüssel für Claude in den Astronote-Einstellungen eintragen.",
      "You are a research and engineering assistant working in the user's local workspace.": "Du unterstützt Forschung und Entwicklung im lokalen Arbeitsbereich des Nutzers.",
      "Selected workspace: {0}": "Gewählter Arbeitsbereich: {0}",
      "File access mode: {0}": "Dateizugriff: {0}",
      "Use ask_user_question to present interactive choices when a decision or confirmation is needed.": "Bei Entscheidungen oder Rückfragen mit ask_user_question Auswahlmöglichkeiten anbieten.",
      "Keep answers clear, accurate and concise. Preserve existing valid content when editing files.": "Antworte klar, präzise und knapp. Bewahre gültige Inhalte beim Bearbeiten von Dateien.",
      "Contacting {0}…": "Verbinde mit {0}…",
      "Request from {0}": "Anfrage an {0}",
      "Tool round {0}": "Werkzeugrunde {0}",
      "Analyze instructions": "Anweisungen analysieren",
      "Claude API error ({0}): {1}": "Claude API-Fehler ({0}): {1}",
      "Ask user: {0}": "Nutzer fragen: {0}",
      "Using tool: {0}…": "Werkzeug aktiv: {0}…",
      "Tool round limit reached": "Maximale Zahl der Werkzeugrunden erreicht",
      "Set the {0} API key in Astronote settings.": "API-Schlüssel für {0} in den Astronote-Einstellungen eintragen.",
      "Use ask_user_question to present interactive choices when the user needs to decide.": "Bei Entscheidungen oder Rückfragen mit ask_user_question Auswahlmöglichkeiten anbieten.",
      "API error ({0}): {1}": "API-Fehler ({0}): {1}",
      "The provider returned an empty response": "Der Anbieter hat eine leere Antwort gesendet",
      "Astronote settings": "Astronote-Einstellungen",
      "Codex executable path": "Pfad zur Codex-Programmdatei",
      "On Windows, leave blank to try the npm-installed codex.exe, the VS Code extension, then codex.cmd or the system PATH.": "Unter Windows leer lassen, um nacheinander die npm-Version von codex.exe, die VS-Code-Erweiterung, codex.cmd und den Systempfad zu prüfen.",
      "Detect Codex CLI automatically": "Codex CLI automatisch erkennen",
      "Connection": "Verbindung",
      "Local claude CLI": "Lokale claude-CLI",
      "Model (e.g. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)": "Modell (z. B. claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2)",
      "claude executable path (CLI mode)": "Pfad zur claude-Programmdatei (CLI-Modus)",
      "Gemini API (OpenAI compatible)": "Gemini-API (OpenAI-kompatibel)",
      "Local agy CLI": "Lokale agy-CLI",
      "Model (e.g. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)": "Modell (z. B. gemini-4-neon / gemini-4-carbon / gemini-3.8-flash)",
      "agy executable path (CLI mode)": "Pfad zur agy-Programmdatei (CLI-Modus)",
      "Local kimi CLI": "Lokale kimi-CLI",
      "Model (e.g. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)": "Modell (z. B. kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3)",
      "kimi executable path (CLI mode)": "Pfad zur kimi-Programmdatei (CLI-Modus)",
      "5. DeepSeek": "5. DeepSeek",
      "Model (e.g. deepseek-v4-pro / deepseek-flash)": "Modell (z. B. deepseek-v4-pro / deepseek-flash)",
      "6. GLM (Z.ai)": "6. GLM (Z.ai)",
      "Z.ai API key": "Z.ai-API-Schlüssel",
      "Model (e.g. glm-5.4 / glm-5.3 / glm-5)": "Modell (z. B. glm-5.4 / glm-5.3 / glm-5)",
      "7. MiniMax": "7. MiniMax",
      "Model (e.g. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)": "Modell (z. B. MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3)",
      "8. Qwen (Alibaba Cloud)": "8. Qwen (Alibaba Cloud)",
      "Model (e.g. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)": "Modell (z. B. qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash)",
      "9. Doubao (ByteDance)": "9. Doubao (ByteDance)",
      "Volcengine Ark API key": "Volcengine Ark-API-Schlüssel",
      "Model (e.g. doubao-seed-evolving / doubao-seed-2-1-pro-260915)": "Modell (z. B. doubao-seed-evolving / doubao-seed-2-1-pro-260915)",
      "Model (e.g. grok-4.7 / grok-4.6 / grok-4-fast)": "Modell (z. B. grok-4.7 / grok-4.6 / grok-4-fast)",
      "11. OpenRouter": "11. OpenRouter",
      "Model (e.g. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)": "Modell (z. B. openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra)",
      "12. Ollama (local)": "12. Ollama (lokal)",
      "API key (optional for local use)": "API-Schlüssel (lokal optional)",
      "Model (e.g. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)": "Modell (z. B. qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b)",
      "No local key required (default http://127.0.0.1:11434/v1)": "Lokal kein Schlüssel nötig (Standard http://127.0.0.1:11434/v1)",
      "Using a legacy key. Selecting a saved secret removes the old key from plugin settings.": "Ein alter Schlüssel ist aktiv. Die Auswahl eines gespeicherten Schlüssels entfernt den alten aus den Plugin-Einstellungen.",
      "Choose a secret saved in Obsidian. Astronote stores only its name.": "In Obsidian gespeicherten Schlüssel wählen. Astronote speichert nur den Namen.",
      "Could not read that secret. Previous settings retained.": "Schlüssel nicht lesbar. Bisherige Einstellungen bleiben erhalten.",
      "Use a version of Obsidian with secret storage to read this key.": "Zum Lesen dieses Schlüssels ist eine Obsidian-Version mit Schlüsselspeicher nötig.",
      "This version lacks secret storage. Your key will be saved in the plugin's data.json.": "Diese Version hat keinen Schlüsselspeicher. Der Schlüssel wird in der data.json des Plugins gespeichert.",
      "Enter your API key": "API-Schlüssel eingeben",
      "Model name": "Modellname",
      "Open Astronote": "Astronote öffnen",
      "Open Astronote sidebar": "Astronote-Seitenleiste öffnen",
      "Quote selection in Astronote": "Auswahl in Astronote zitieren",
      "Select text in a note or an Astronote conversation first": "Zuerst Text in einer Notiz oder einem Astronote-Chat markieren",
      "Capture a region and ask AI": "Bereich aufnehmen und KI fragen",
      "Ask AI about selection": "KI zur Auswahl fragen",
      "Quote in sidebar": "In Seitenleiste zitieren",
      "Astronote chat": "Astronote-Chat",
      "Ask AI": "KI fragen",
      "Quote": "Zitieren",
      "Ask about the selected text…": "Frage zum markierten Text…",
      "Send question": "Frage senden",
      "Drag to select an image, equation, PDF, or note · Esc to cancel": "Bild, Formel, PDF oder Notiz durch Ziehen auswählen · Esc zum Abbrechen",
      "Capture-{0}x{1}.png": "Aufnahme-{0}x{1}.png",
      "Screenshot added to the chat input": "Bildschirmfoto zum Chat hinzugefügt",
      "Selected text added to the chat input": "Markierter Text zum Chat hinzugefügt",
      "No text or screenshot available. Select text directly or paste a screenshot with Ctrl+V.": "Kein Text oder Bild verfügbar. Text markieren oder Bildschirmfoto mit Strg+V einfügen.",
      "en-US": "de-DE",
      "Show earlier messages ({0} remaining)": "Ältere Nachrichten anzeigen (noch {0})",
      " ({0})": " ({0})",
      "Interface language": "Sprache der Oberfläche",
      "After changing this setting, finish active tasks and reload Astronote or restart Obsidian.": "Nach der Änderung laufende Aufgaben abschließen und Astronote erneut aktivieren oder Obsidian neu starten.",
      "Follow Obsidian": "Wie Obsidian",
      "Reload Astronote to apply the new language.": "Astronote erneut aktivieren, um die Sprache anzuwenden.",
      "Base URL": "Basis-URL",
      "{0} API key": "{0}-API-Schlüssel",
      "Access to configuration and Git folders is blocked": "Kein Zugriff auf Konfigurations- und Git-Ordner",
      "Create or update a workspace file outside configuration and Git folders.": "Datei außerhalb von Konfigurations- und Git-Ordnern erstellen oder ändern.",
      "The target changed. Review it again.": "Das Ziel hat sich geändert. Bitte erneut prüfen.",
      "Previous page": "Vorherige Seite",
      "Next page": "Nächste Seite",
      "Review changes": "Änderungen prüfen",
      "Keep selection and insert below": "Auswahl behalten und darunter einfügen",
      "Replace selection": "Auswahl ersetzen",
      "Apply changes": "Änderungen übernehmen",
      "Only UTF-8 text can be edited.": "Nur UTF-8-Text kann bearbeitet werden.",
      "Nothing to undo": "Keine Änderungen zum Rückgängigmachen",
      "Source unavailable": "Quelle nicht verfügbar",
      "Change undone": "Änderung rückgängig gemacht",
      "Source text changed or is ambiguous. Opened the file.": "Text geändert oder mehrfach vorhanden. Datei geöffnet.",
      "Sources for this turn · {0}": "Quellen dieser Antwort · {0}",
      "Related sources": "Verwandte Quellen",
      "Questions": "Fragen",
      "Save research note": "Forschungsnotiz speichern",
      "No replies to save": "Keine Antworten zum Speichern",
      "Note title": "Notiztitel",
      "Markdown preview": "Markdown-Vorschau",
      "Create note": "Notiz erstellen",
      "Include replies · {0}/{1}": "Antworten einfügen · {0}/{1}",
      "Edited draft · selection locked": "Entwurf bearbeitet · Auswahl gesperrt",
      "Focus chat input": "Eingabefeld fokussieren",
      "Preview inserting the latest reply": "Einfügen der letzten Antwort in der Vorschau anzeigen",
      "No completed reply to preview": "Keine vollständige Antwort für die Vorschau vorhanden",
      "Stop current generation": "Aktuelle Generierung stoppen",
      "No generation in this chat": "In diesem Chat wird gerade keine Antwort generiert",
      "Session library": "Sitzungsbibliothek",
      "Search projects, titles and saved messages": "Projekte, Titel und gespeicherte Nachrichten durchsuchen",
      "Favorites": "Favoriten",
      "Remove favorite": "Aus Favoriten entfernen",
      "Add favorite": "Zu Favoriten hinzufügen",
      "Chats · {0}": "Chats · {0}",
      "Resume session": "Sitzung fortsetzen",
      "Switch {0} to CLI mode": "{0} in den CLI-Modus wechseln",
      "Undo file creation?": "Dateierstellung rückgängig machen?",
      "Undo last Astronote change": "Letzte Astronote-Änderung rückgängig machen",
      "Move the unchanged file to trash.": "Unveränderte Datei in den Papierkorb verschieben.",
      "Undo": "Rückgängig",
      "Image exceeds 10 MiB": "Bild größer als 10 MiB",
      "Save this reply": "Diese Antwort speichern"
    },
    "zh-Hant": {
      "批处理参数不安全，请选择 CLI 可执行文件。": "批次檔參數不安全，請選擇 CLI 執行檔。",
      "复制失败，请选中回复后手动复制。": "複製失敗，請選取回覆後手動複製。",
      "限定搜索范围的相对目录（可选）。": "限定搜尋範圍的相對目錄（選填）。",
      "赞助 Astronote": "贊助 Astronote",
      "Astronote 免费开源，赞助完全自愿。": "Astronote 免費且開放原始碼，贊助完全自願。",
      "\n\n[附件本地图片路径，请按需查看分析]\n{0}": "\n\n[附件本地圖片路徑，請按需檢視分析]\n{0}",
      "\n\n[附件本地图片路径，请按需读取分析]\n{0}": "\n\n[附件本地圖片路徑，請按需讀取分析]\n{0}",
      "\n\n[随消息附带的笔记]\n路径: {0}\n内容:\n```markdown\n{1}\n```": "\n\n[隨訊息附帶的筆記]\n路徑: {0}\n內容:\n```markdown\n{1}\n```",
      "\n提示：若当前绑定会话正在桌面端运行，侧栏会自动实时同步桌面端写入内容；如需在侧栏独立发问，请点右上角「+」新建会话。": "\n提示：若目前連結工作階段正在桌面端執行，側邊欄會自動即時同步桌面端寫入內容；如需在側邊欄獨立發問，請點右上角「+」新建工作階段。",
      "$dlg.Description = '选择工作空间文件夹';": "$dlg.Description = '選擇工作區資料夾';",
      "(Antigravity 未返回文本)": "(Antigravity 未返回文字)",
      "(Codex 未返回文本)": "(Codex 未返回文字)",
      "(Kimi 未返回文本)": "(Kimi 未返回文字)",
      "(无文本输出)": "(無文字輸出)",
      "**执行失败**：{0}": "**執行失敗**：{0}",
      "*（本轮执行已由新插入的指令打断接管）*": "*（本輪執行已由新插入的指令打斷接管）*",
      "+{0} 附件": "+{0} 附件",
      "- 图片 {0}: {1}": "- 圖片 {0}: {1}",
      "0 步 · 0.0s": "0 步 · 0.0s",
      "1024K 多模态与代码 Agent · 思考开关": "1024K 多模態與程式碼 Agent · 思考開關",
      "11. OpenRouter (聚合网关)": "11. OpenRouter (聚合閘道器)",
      "12. Ollama (本机离线)": "12. Ollama (本機離線)",
      "1M 多模态 · 关闭/自适应/开启": "1M 多模態 · 關閉/自適應/開啟",
      "2 到 6 个可点击候选项": "2 到 6 個可點選候選項",
      "2.74T 旗舰 · Off–Max": "2.74T 旗艦 · Off–Max",
      "2.8T 旗舰 · 1M 上下文": "2.8T 旗艦 · 1M 上下文",
      "2M 超长上下文 · Off–High": "2M 超長上下文 · Off–High",
      "2–3× 极速版 (highspeed)": "2–3× 極速版 (highspeed)",
      "3T 旗舰 · 1M 上下文 · 思考开关": "3T 旗艦 · 1M 上下文 · 思考開關",
      "5. DeepSeek (深度求索)": "5. DeepSeek (深度求索)",
      "6. GLM (智谱 AI)": "6. GLM (智譜 AI)",
      "7. MiniMax (稀宇科技)": "7. MiniMax (稀宇科技)",
      "8. Qwen (阿里云)": "8. Qwen (阿里雲)",
      "9. 豆包 (字节跳动)": "9. 豆包 (位元組跳動)",
      "API Key（本机运行可留空）": "API Key（本機執行可留空）",
      "API 错误 ({0}): {1}": "API 錯誤 ({0}): {1}",
      "Agent 正在实时写入…": "Agent 正在即時寫入…",
      "Agent 正在本机写入会话 ({0})，点击立即刷新": "Agent 正在本機寫入工作階段 ({0})，點選立即重新整理",
      "Agent 正在本机执行，已开启实时同步": "Agent 正在本機執行，已開啟即時同步",
      "Antigravity CLI 已连接": "Antigravity CLI 已連線",
      "Antigravity CLI 退出码 {0}（若未登录请先在终端运行 agy 完成登录）": "Antigravity CLI 退出碼 {0}（若未登入請先在終端執行 agy 完成登入）",
      "Antigravity 执行状态: {0}{1}{2}": "Antigravity 執行狀態: {0}{1}{2}",
      "Astronote 对话": "Astronote 對話",
      "Astronote 设置": "Astronote 設定",
      "Claude API 错误 ({0}): {1}": "Claude API 錯誤 ({0}): {1}",
      "Codex 会话已连接": "Codex 工作階段已連線",
      "Codex 命令路径": "Codex 命令路徑",
      "Codex 最近目录": "Codex 最近目錄",
      "Codex 本轮执行失败": "Codex 本輪執行失敗",
      "Codex 正在处理中…": "Codex 正在處理中…",
      "Codex 正在思考与规划…": "Codex 正在思考與規劃…",
      "Codex 正在输出回复…": "Codex 正在輸出回覆…",
      "Codex 退出码 {0}": "Codex 退出碼 {0}",
      "DeepSeek (深度求索)": "DeepSeek (深度求索)",
      "DeepSeek R1 14B (本地)": "DeepSeek R1 14B (本地)",
      "GLM (智谱 AI)": "GLM (智譜 AI)",
      "Gemini API (OpenAI 兼容接口)": "Gemini API (OpenAI 相容介面)",
      "Gemini CLI 已连接，正在规划…": "Gemini CLI 已連線，正在規劃…",
      "Gemini 正在{0}…": "Gemini 正在{0}…",
      "Gemini 正在思考并处理…": "Gemini 正在思考並處理…",
      "Gemini 正在深度思考…": "Gemini 正在深度思考…",
      "Gemini 正在生成回复…": "Gemini 正在生成回覆…",
      "Gemma 3 27B (本地)": "Gemma 3 27B (本地)",
      "K3.1 Pro 2–3× 极速版": "K3.1 Pro 2–3× 極速版",
      "Kimi CLI 退出码 {0}": "Kimi CLI 退出碼 {0}",
      "Kimi Code CLI 已连接": "Kimi Code CLI 已連線",
      "Kimi Code CLI 正在分析任务…": "Kimi Code CLI 正在分析任務…",
      "Kimi Code CLI 需要登录认证，请先在终端运行 \"{0} login\"，或在设置中将 Kimi 切换为 API 模式。": "Kimi Code CLI 需要登入認證，請先在終端執行 \"{0} login\"，或在設定中將 Kimi 切換為 API 模式。",
      "Kimi 正在处理中…": "Kimi 正在處理中…",
      "Kimi 正在深度思考…": "Kimi 正在深度思考…",
      "Kimi 正在输出回复…": "Kimi 正在輸出回覆…",
      "Kimi 调用工具：{0}": "Kimi 呼叫工具：{0}",
      "Llama 4 Scout (本地)": "Llama 4 Scout (本地)",
      "MiniMax (稀宇科技)": "MiniMax (稀宇科技)",
      "Model（如 MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3）": "Model（如 MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3）",
      "Model（如 claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2）": "Model（如 claude-sonnet-5-5 / claude-opus-5-5 / claude-fable-5-2）",
      "Model（如 deepseek-v4-pro / deepseek-flash）": "Model（如 deepseek-v4-pro / deepseek-flash）",
      "Model（如 doubao-seed-evolving / doubao-seed-2-1-pro-260915）": "Model（如 doubao-seed-evolving / doubao-seed-2-1-pro-260915）",
      "Model（如 gemini-4-neon / gemini-4-carbon / gemini-3.8-flash）": "Model（如 gemini-4-neon / gemini-4-carbon / gemini-3.8-flash）",
      "Model（如 glm-5.4 / glm-5.3 / glm-5）": "Model（如 glm-5.4 / glm-5.3 / glm-5）",
      "Model（如 grok-4.7 / grok-4.6 / grok-4-fast）": "Model（如 grok-4.7 / grok-4.6 / grok-4-fast）",
      "Model（如 kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3）": "Model（如 kimi-k3.1-pro / kimi-k3.1-pro-highspeed / kimi-k3）",
      "Model（如 openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra）": "Model（如 openrouter/auto / anthropic/claude-sonnet-5.5 / openai/gpt-6-astra）",
      "Model（如 qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b）": "Model（如 qwen3:32b / deepseek-r1:14b / llama4:scout / gemma3:27b）",
      "Model（如 qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash）": "Model（如 qwen4-max / qwen3.8-max / qwen3.7-plus / qwen3.8-flash）",
      "Obsidian 仓库": "Obsidian 倉庫",
      "Ollama (本机离线)": "Ollama (本機離線)",
      "OpenRouter (聚合网关)": "OpenRouter (聚合閘道器)",
      "Pro 推理预览 · Low–High": "Pro 推理預覽 · Low–High",
      "Qwen (阿里云)": "Qwen (阿里雲)",
      "Qwen3 32B (本地)": "Qwen3 32B (本地)",
      "V4 旗舰 1M · Off/Low/High/Max": "V4 旗艦 1M · Off/Low/High/Max",
      "V4.1 Flash 1M · 多模态高速": "V4.1 Flash 1M · 多模態高速",
      "Windows 上留空时优先使用 npm 安装的 codex.exe，其次使用 VS Code 扩展内置版本，再尝试 codex.cmd 或系统路径。": "Windows 上留空時優先使用 npm 安裝的 codex.exe，其次使用 VS Code 擴充套件內建版本，再嘗試 codex.cmd 或系統路徑。",
      "[引用内容{0}]\n```\n{1}\n```": "[引用內容{0}]\n```\n{1}\n```",
      "[约束：当前为只读/纯聊天模式，请仅读取分析，不要创建、修改或写入工作区文件]\n\n{0}": "[約束：目前為唯讀/純聊天模式，請僅讀取分析，不要建立、修改或寫入工作區檔案]\n\n{0}",
      "[附加文件：{0}]\n```\n{1}\n```": "[附加檔案：{0}]\n```\n{1}\n```",
      "agy CLI 路径（CLI 模式用）": "agy CLI 路徑（CLI 模式用）",
      "claude CLI 路径（CLI 模式用）": "claude CLI 路徑（CLI 模式用）",
      "kimi CLI 路径（CLI 模式用）": "kimi CLI 路徑（CLI 模式用）",
      "xAI 旗舰多模态推理 · Low–Extra High": "xAI 旗艦多模態推理 · Low–Extra High",
      "zh-CN": "zh-TW",
      "{0}\n\n> *（本轮已由新插入的指令打断接管）*": "{0}\n\n> *（本輪已由新插入的指令打斷接管）*",
      "{0}\n\n{1}当前为非交互 CLI 通道，原生 ask_question / request_user_input 会立即返回空白而非等待用户。存在方案选型或需确认时，严禁假设默认推荐项自行修改文件——请简述分析后输出 ```mais-question JSON 块（单题 {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} 或多题 {\"questions\":[...]}）并立即结束本轮回复，等待用户点选后再续跑。]": "{0}\n\n{1}目前為非互動 CLI 通道，原生 ask_question / request_user_input 會立即返回空白而非等待使用者。存在方案選型或需確認時，嚴禁假設預設推薦項自行修改檔案——請簡述分析後輸出 ```mais-question JSON 塊（單題 {\"question\":\"...\",\"options\":[\"...\"],\"multi_select\":false} 或多題 {\"questions\":[...]}）並立即結束本輪迴復，等待使用者點選後再續跑。]",
      "{0}\n...(已截断)": "{0}\n...(已截斷)",
      "{0} (失败{1})": "{0} (失敗{1})",
      "{0} API 密钥": "{0} API 金鑰",
      "{0} CLI 正在输出…": "{0} CLI 正在輸出…",
      "{0} Claude 模型": "{0} Claude 模型",
      "{0} Codex 模型": "{0} Codex 模型",
      "{0} DeepSeek 模型": "{0} DeepSeek 模型",
      "{0} GLM 模型 · 思考开关": "{0} GLM 模型 · 思考開關",
      "{0} Gemini 模型": "{0} Gemini 模型",
      "{0} MiniMax 模型": "{0} MiniMax 模型",
      "{0} OpenRouter 模型": "{0} OpenRouter 模型",
      "{0} Qwen 模型 · 思考开关": "{0} Qwen 模型 · 思考開關",
      "{0} xAI 模型": "{0} xAI 模型",
      "{0} · {1} 条消息": "{0} · {1} 條訊息",
      "{0} · 发送路径和前 6,000 字符": "{0} · 傳送路徑和前 6,000 字元",
      "{0} 推理模型": "{0} 推理模型",
      "{0} 智谱推理模型": "{0} 智譜推理模型",
      "{0} 本地 Ollama 模型": "{0} 本地 Ollama 模型",
      "{0} 本地推理模型": "{0} 本地推理模型",
      "{0} 本地模型 · 思考开关": "{0} 本地模型 · 思考開關",
      "{0} 条消息": "{0} 條訊息",
      "{0} 步 · {1}s": "{0} 步 · {1}s",
      "{0} 等 {1} 个文件": "{0} 等 {1} 個檔案",
      "{0} 豆包模型 · 思考开关": "{0} 豆包模型 · 思考開關",
      "{0}模型 · 支持思考开关": "{0}模型 · 支援思考開關",
      "上下文: {0} / {1} ({2}%)\n输入速度: {3} · 输出速度: {4}": "上下文: {0} / {1} ({2}%)\n輸入速度: {3} · 輸出速度: {4}",
      "上下文占用{0}: {1} / {2} ({3}%)": "上下文佔用{0}: {1} / {2} ({3}%)",
      "上传图片/文件或附带当前笔记": "上傳圖片/檔案或附帶目前筆記",
      "上传图片或文件…": "上傳圖片或檔案…",
      "上移": "上移",
      "上移一位": "上移一位",
      "不读写工作空间文件": "不讀寫工作區檔案",
      "主目录": "主目錄",
      "主页.md": "主頁.md",
      "云端 API 模式": "雲端 API 模式",
      "交互确认": "互動確認",
      "交互选项卡片": "互動選項卡片",
      "仅 API 支持。CLI 无法保证不读文件": "僅 API 支援。CLI 無法保證不讀檔案",
      "仅允许本轮": "僅允許這一輪",
      "仅当前工作空间": "僅目前工作區",
      "今天想处理什么？": "今天想處理什麼？",
      "从队列第一条继续执行": "從佇列第一條繼續執行",
      "仓库": "倉庫",
      "任务已停止": "任務已停止",
      "任务执行中：Enter 加入队列 · Ctrl+Enter 立即插入执行…": "任務執行中：Enter 加入佇列 · Ctrl+Enter 立即插入執行…",
      "会话实时同步状态（点击立即刷新）": "工作階段即時同步狀態（點選立即重新整理）",
      "会话文件在读取期间已发生变化": "工作階段檔案在讀取期間已發生變化",
      "你是工作在用户本地工作空间中的研究与工程助手。": "你是工作在使用者本地工作區中的研究與工程助手。",
      "使用 CLI 原生计划模式，实际限制由 CLI 执行": "使用 CLI 原生規劃模式，實際限制由 CLI 執行",
      "使用 CLI 的编辑模式，执行范围由 CLI 自身控制": "使用 CLI 的編輯模式，執行範圍由 CLI 自身控制",
      "使用此模型": "使用此模型",
      "例如 gpt-6.2-astra / deepseek-reasoner / glm-4.7": "例如 gpt-6.2-astra / deepseek-reasoner / glm-4.7",
      "修改后请等待当前任务结束，再重新启用 Astronote 或重启 Obsidian。": "修改後請等待目前任務結束，再重新啟用 Astronote 或重啟 Obsidian。",
      "修改文件": "修改檔案",
      "修改文件：{0}": "修改檔案：{0}",
      "停止当前任务": "停止目前任務",
      "允许写入": "允許寫入",
      "允许本轮 CLI 运行？": "允許 CLI 執行這一輪嗎？",
      "允许读取与检索，禁止修改": "允許讀取與檢索，禁止修改",
      "全局 / 未绑定目录": "全域性 / 未連結目錄",
      "共 {0} 项": "共 {0} 項",
      "写入文件": "寫入檔案",
      "写入文件或改笔记前弹窗确认": "寫入檔案或改筆記前彈窗確認",
      "写前确认": "寫前確認",
      "分析任务与规划步骤": "分析任務與規劃步驟",
      "分析指令": "分析指令",
      "分级": "分級",
      "切到当前目录 · {0}": "切到目前目錄 · {0}",
      "切换 AI 厂商": "切換 AI 供應商",
      "切换工作空间目录": "切換工作區目錄",
      "切换或搜索历史对话": "切換或搜尋歷史對話",
      "切换模型、思考强度与快速模式": "切換模型、思考強度與快速模式",
      "切换读写与审批权限": "切換讀寫與核准權限",
      "列出当前工作空间指定目录下的文件与子目录（默认列出根目录）": "列出目前工作區指定目錄下的檔案與子目錄（預設列出根目錄）",
      "删除对话": "刪除對話",
      "刷新": "重新整理",
      "刷新本机历史": "重新整理本機歷史",
      "加入待执行队列": "加入待執行佇列",
      "加入待执行队列（Enter）": "加入待執行佇列（Enter）",
      "发送": "傳送",
      "发送时指定的工作空间已不可用，请重新选择后发送。": "傳送時指定的工作區已不可用，請重新選擇後傳送。",
      "发送询问": "傳送詢問",
      "取消": "取消",
      "取消运行": "取消執行",
      "只允许当前工作空间内的相对路径，禁止绝对路径": "只允許目前工作區內的相對路徑，禁止絕對路徑",
      "只读": "唯讀",
      "只读模式": "唯讀模式",
      "可在当前工作空间自动读写": "可在目前工作區自動讀寫",
      "可多选 · 点确认提交": "可多選 · 點確認提交",
      "同步": "同步",
      "同步本机 Ollama 模型": "同步本機 Ollama 模型",
      "同步账号模型列表": "同步帳號模型列表",
      "后台并行 {0}": "後臺並行 {0}",
      "向 AI 询问选中内容": "向 AI 詢問選取內容",
      "向用户确认": "向使用者確認",
      "向用户询问：{0}": "向使用者詢問：{0}",
      "回答保持清晰、准确、简洁；修改文件时保留既有有效内容。": "回答保持清晰、準確、簡潔；修改檔案時保留既有有效內容。",
      "图片": "圖片",
      "图片 {0} 超过 10 MB 上限": "圖片 {0} 超過 10 MB 上限",
      "均衡工程与检索 · Low–Extra High": "均衡工程與檢索 · Low–Extra High",
      "填入官方 API Key": "填入官方 API Key",
      "复制": "複製",
      "复制回复内容": "複製回覆內容",
      "复杂推理与工程编码 · 思考开关": "複雜推理與工程編碼 · 思考開關",
      "多选": "多選",
      "多选确认": "多選確認",
      "字节旗舰多模态推理 · 思考开关": "位元組旗艦多模態推理 · 思考開關",
      "完全访问": "完整存取",
      "完整文件内容": "完整檔案內容",
      "官方账号": "官方帳號",
      "实时同步中": "即時同步中",
      "尚未配置 Claude 的 API Key，请点右上角齿轮设置填写。": "尚未設定 Claude 的 API Key，請點右上角齒輪設定填寫。",
      "尚未配置 {0} 的 API Key，请点右上角齿轮设置填写。": "尚未設定 {0} 的 API Key，請點右上角齒輪設定填寫。",
      "尚未配置当前厂家 API Key。": "尚未設定目前供應商 API Key。",
      "工作区读写": "工作區讀寫",
      "工作空间内相对文件路径，如 主页.md": "工作區內相對檔案路徑，如 主頁.md",
      "工作空间内相对目录路径，空字符串表示根目录": "工作區內相對目錄路徑，空字串表示根目錄",
      "工作空间操作 · {0} 步": "工作區操作 · {0} 步",
      "工作空间目录未配置": "工作區目錄未設定",
      "工作空间：{0}": "工作區：{0}",
      "工具": "工具",
      "工具调用超过最大轮次上限": "工具呼叫超過最大輪次上限",
      "工程与 Agent · 思考开关": "工程與 Agent · 思考開關",
      "已中止运行": "已中止執行",
      "已关联本机会话 {0}，自动实时同步中（点击立即刷新）": "已關聯本機工作階段 {0}，自動即時同步中（點選立即重新整理）",
      "已切换工作空间：{0}": "已切換工作區：{0}",
      "已取消本轮 CLI 运行。": "已取消本輪 CLI 執行。",
      "已同步": "已同步",
      "已同步 {0} 个{1}模型": "已同步 {0} 個{1}模型",
      "已同步最新对话 ({0} 条)": "已同步最新對話 ({0} 條)",
      "已复制到剪贴板": "已複製到剪貼簿",
      "已完成 {0} 项确认": "已完成 {0} 項確認",
      "已完成文件修改…": "已完成檔案修改…",
      "已开启推理链路": "已開啟推理鏈路",
      "已思考": "已思考",
      "已截取框选区域到对话输入框": "已將擷取的圖片加入對話輸入欄",
      "已手动停止": "已手動停止",
      "已提取框选区域文本到对话输入框": "已將選取的文字加入對話輸入欄",
      "已插入到当前笔记光标处": "已插入到目前筆記游標處",
      "已确认": "已確認",
      "已答 {0} / {1} 题": "已答 {0} / {1} 題",
      "已跳过": "已跳過",
      "已选 {0} 项": "已選 {0} 項",
      "平衡日常任务 · 思考开关": "平衡日常任務 · 思考開關",
      "开关": "開關",
      "开启快速模式 ({0})": "開啟快速模式 ({0})",
      "引用": "引用",
      "引用到 AI 侧栏": "引用到 AI 側邊欄",
      "引用选中内容到 Astronote": "引用選取內容到 Astronote",
      "引用：{0}": "引用：{0}",
      "当前 · {0}": "目前 · {0}",
      "当前为只读模式，禁止写入文件": "目前為唯讀模式，禁止寫入檔案",
      "当前为纯聊天模式，工作空间文件工具已关闭": "目前為純聊天模式，工作區檔案工具已關閉",
      "当前仓库": "目前倉庫",
      "当前会话": "目前工作階段",
      "当前侧栏": "目前側邊欄",
      "当前已是最新记录": "目前已是最新記錄",
      "当前文件权限模式：{0}": "目前檔案權限模式：{0}",
      "当前无打开的笔记": "目前無開啟的筆記",
      "当前版本不支持密钥管理，密钥将保存在插件 data.json 中。": "目前版本不支援金鑰管理，金鑰將儲存在外掛 data.json 中。",
      "当前目录": "目前目錄",
      "当前目录下没有子文件夹（可直接点击右下角“选择此文件夹”）": "目前目錄下沒有子資料夾（可直接點選右下角“選擇此資料夾”）",
      "当前选定的工作空间目录：{0}": "目前選定的工作區目錄：{0}",
      "当前选定：{0}": "目前選定：{0}",
      "当存在方案分支、偏好取舍或信息不足时，向用户展示可点击的交互式选项卡片获取回答。": "當存在方案分支、偏好取捨或資訊不足時，向使用者展示可點選的互動式選項卡片獲取回答。",
      "当存在方案分支或需要向用户确认选项时，可调用 ask_user_question 工具生成交互式选项卡片。": "當存在方案分支或需要向使用者確認選項時，可呼叫 ask_user_question 工具生成互動式選項卡片。",
      "当存在方案分支或需要用户明确选择时，可调用 ask_user_question 工具生成交互式选项卡片。": "當存在方案分支或需要使用者明確選擇時，可呼叫 ask_user_question 工具生成互動式選項卡片。",
      "待命": "待命",
      "待执行队列 · {0}": "待執行佇列 · {0}",
      "快速模式": "快速模式",
      "快速模式已开启 ({0})": "快速模式已開啟 ({0})",
      "思考中：{0}": "思考中：{0}",
      "思考过程": "思考過程",
      "总结当前笔记要点": "總結目前筆記要點",
      "恢复当前厂家默认配置": "恢復目前供應商預設設定",
      "截图.png": "螢幕擷取.png",
      "打开 Astronote": "開啟 Astronote",
      "打开 Astronote 指挥台": "開啟 Astronote 側邊欄",
      "打开 Windows 原生文件夹选择对话框": "開啟 Windows 原生資料夾選擇對話方塊",
      "打开设置": "開啟設定",
      "打断当前并立即插入执行": "打斷目前並立即插入執行",
      "打断当前并立即插入执行（Ctrl+Enter）": "打斷目前並立即插入執行（Ctrl+Enter）",
      "执行命令": "執行命令",
      "执行命令: {0}": "執行命令: {0}",
      "执行命令：{0}": "執行命令：{0}",
      "执行步骤": "執行步驟",
      "执行：{0}": "執行：{0}",
      "拉取本机 Ollama 模型失败 (HTTP {0})": "拉取本機 Ollama 模型失敗 (HTTP {0})",
      "拉取模型失败 (HTTP {0})": "拉取模型失敗 (HTTP {0})",
      "拉取模型失败：{0}": "拉取模型失敗：{0}",
      "拒绝写入": "拒絕寫入",
      "拖动框选任意区域（图片 / 公式 / PDF / 笔记）· Esc 取消": "拖動框選任意區域（圖片 / 公式 / PDF / 筆記）· Esc 取消",
      "拖动框选图表、公式或 PDF 区域": "拖動框選圖表、公式或 PDF 區域",
      "按关键词搜索当前工作空间中的所有文本/Markdown 文件路径与内容": "按關鍵詞搜尋目前工作區中的所有文字/Markdown 檔案路徑與內容",
      "接入模式": "接入模式",
      "接口未返回可用模型列表": "介面未返回可用模型列表",
      "接口返回内容为空": "介面返回內容為空",
      "推理": "推理",
      "推荐": "推薦",
      "插入到当前笔记光标处": "插入到目前筆記游標處",
      "插入笔记": "插入筆記",
      "搜索 {0} 对话…": "搜尋 {0} 對話…",
      "搜索关键词": "搜尋關鍵詞",
      "搜索关键词不能为空": "搜尋關鍵詞不能為空",
      "搜索已停止": "搜尋已停止",
      "撤回输入框修改": "撤回輸入欄修改",
      "支持直接 Ctrl+V 粘贴或拖拽": "支援直接 Ctrl+V 貼上或拖放",
      "文件 {0} 超过 512 KB 文本直传上限": "檔案 {0} 超過 512 KB 文字直傳上限",
      "文件不存在：{0}": "檔案不存在：{0}",
      "文件修改: {0}": "檔案修改: {0}",
      "文档": "文件",
      "新对话": "新對話",
      "新对话 {0}": "新對話 {0}",
      "新建对话": "新建對話",
      "方案决策": "選擇方案",
      "方案决策 · {0} 题": "選擇方案 · {0} 題",
      "旗舰 1M · Low–XHigh": "旗艦 1M · Low–XHigh",
      "旗舰推理 · Low/High/Max": "旗艦推理 · Low/High/Max",
      "旗舰编程与长程 Agent · 1M": "旗艦程式設計與長程 Agent · 1M",
      "无效的图片数据": "無效的圖片資料",
      "无法按文本读取 {0}": "無法按文字讀取 {0}",
      "无法读取所选密钥，已保留原设置。": "無法讀取所選金鑰，已保留原設定。",
      "无法读取该目录：{0}": "無法讀取該目錄：{0}",
      "时间": "時間",
      "是否允许多选，默认 false": "是否允許多選，預設 false",
      "智能聚合路由 · Off–High": "智慧聚合路由 · Off–High",
      "智谱 API Key": "智譜 API Key",
      "更新工作区文件": "更新工作區檔案",
      "更新步骤": "更新步驟",
      "更新状态": "更新狀態",
      "最近耗时: {0}s": "最近耗時: {0}s",
      "服务地址": "服務地址",
      "未从框选区域检测到文本或截图接口不可用，可尝试划词或 Ctrl+V 粘贴截图": "無法擷取畫面或文字。請直接選取文字，或按 Ctrl+V 貼上螢幕截圖。",
      "未命名会话 ({0})": "未命名工作階段 ({0})",
      "未在本机 Ollama 发现已下载模型": "未在本機 Ollama 發現已下載模型",
      "未找到本机命令 \"{0}\" ({1})。请先安装官方 CLI，或在设置中切换为 API 模式。": "未找到本機命令 \"{0}\" ({1})。請先安裝官方 CLI，或在設定中切換為 API 模式。",
      "未检测到本机 CLI \"{0}\"。请安装官方 CLI，或在「设置 → Astronote」将 {1} 切换为 API 模式。": "未檢測到本機 CLI \"{0}\"。請安裝官方 CLI，或在「設定 → Astronote」將 {1} 切換為 API 模式。",
      "未知工具：{0}": "未知工具：{0}",
      "本地": "本地",
      "本地会话刷新失败，已保留原有列表。": "本地工作階段重新整理失敗，已保留原有列表。",
      "本地常开深度推理": "本地常開深度推理",
      "本地轻量化通用模型": "本地輕量化通用模型",
      "本地长上下文主力": "本地長上下文主力",
      "本地隐私推理 · 思考开关": "本地隱私推理 · 思考開關",
      "本机 CLI 无法保证不读取文件。请切换为 API 纯聊天或明确选择其他权限。": "本機 CLI 無法保證不讀取檔案。請切換為 API 純聊天或明確選擇其他權限。",
      "本机 CLI 无法逐文件审批。允许后本轮可修改文件并执行命令，实际范围取决于 CLI 自身。\n\n": "本次授權涵蓋整輪 CLI 操作，包括修改檔案和執行指令。實際範圍由 CLI 控制，無法逐一核准檔案寫入。\n\n",
      "本机 CLI 模式": "本機 CLI 模式",
      "本机 CLI：{0}": "本機 CLI：{0}",
      "本机 Codex 历史": "本機 Codex 歷史",
      "本机 Gemini 历史": "本機 Gemini 歷史",
      "本机 Claude Code 历史": "本機 Claude Code 歷史",
      "本机 Kimi 历史": "本機 Kimi 歷史",
      "本机 Ollama ": "本機 Ollama ",
      "本机 agy CLI": "本機 agy CLI",
      "本机 claude CLI": "本機 claude CLI",
      "本机 kimi CLI": "本機 kimi CLI",
      "本机无需填写 Key（默认 http://127.0.0.1:11434/v1）": "本機無需填寫 Key（預設 http://127.0.0.1:11434/v1）",
      "本轮不附带当前笔记": "本輪不附帶目前筆記",
      "本轮确认": "每輪確認",
      "权限不足": "權限不足",
      "权限已更改或任务已停止，已取消写入": "權限已更改或任務已停止，已取消寫入",
      "权限已更改，已取消运行。": "權限已更改，已取消執行。",
      "松开添加到对话（支持图片 / 笔记 / 代码文件）": "鬆開新增到對話（支援圖片 / 筆記 / 程式碼檔案）",
      "极速推理 · Low/High/Max": "極速推理 · Low/High/Max",
      "极速版 · Off–Max": "極速版 · Off–Max",
      "极速轻量响应 · 思考开关": "極速輕量響應 · 思考開關",
      "极速输出": "極速輸出",
      "查看更早的消息（还有 {0} 条）": "檢視更早的訊息（還有 {0} 條）",
      "标准": "標準",
      "标准快速响应": "標準快速響應",
      "框选主栏区域截图询问": "框選主視窗中的區域並提問",
      "框选区域-{0}x{1}.png": "框選區域-{0}x{1}.png",
      "框选区域截图": "擷取畫面區域",
      "框选区域截图并询问 AI": "擷取畫面區域並詢問 AI",
      "框选区域截图询问": "就選取的區域提問",
      "桌面": "桌面",
      "桌面端实时同步": "桌面端即時同步",
      "检索工作空间": "檢索工作區",
      "模型名称": "模型名稱",
      "正在使用旧配置。选择已保存的密钥后，将从插件配置移除旧值。": "正在使用舊設定。選擇已儲存的金鑰後，將從外掛設定移除舊值。",
      "正在思考并处理…": "正在思考並處理…",
      "正在根据你的选择继续处理…": "正在根據你的選擇繼續處理…",
      "正在深度推理…": "正在深度推理…",
      "正在请求 {0}…": "正在請求 {0}…",
      "正在运行 {0} CLI…": "正在執行 {0} CLI…",
      "每轮启动 CLI 前确认，无法逐文件审批": "每輪啟動 CLI 前確認一次，無法逐一核准檔案寫入",
      "没有匹配的子文件夹": "沒有匹配的子資料夾",
      "没有匹配的对话": "沒有匹配的對話",
      "浏览工作空间目录": "瀏覽工作區目錄",
      "浏览目录": "瀏覽目錄",
      "润色并检查结构": "潤色並檢查結構",
      "深度思考": "深度思考",
      "深度推理 · High/Max": "深度推理 · High/Max",
      "深度科研与数学推理 · 1M": "深度科研與數學推理 · 1M",
      "添加附件": "新增附件",
      "清空": "清空",
      "清空待执行队列": "清空待執行佇列",
      "火山方舟 Ark API Key": "火山方舟 Ark API Key",
      "点击立即与本机 Agent 会话日志同步": "點選立即與本機 Agent 工作階段日誌同步",
      "点选即可提交": "點選即可提交",
      "生成中": "生成中",
      "生成中 · 队列 {0}": "生成中 · 佇列 {0}",
      "用户拒绝写入文件：{0}": "使用者拒絕寫入檔案：{0}",
      "界面语言": "介面語言",
      "目录不存在：{0}": "目錄不存在：{0}",
      "目标文件：{0}": "目標檔案：{0}",
      "目标相对路径，如 30-知识库/新笔记.md": "目標相對路徑，如 30-知識庫/新筆記.md",
      "目标路径超出当前工作空间边界": "目標路徑超出目前工作區邊界",
      "确定": "確定",
      "确认写入文件": "確認寫入檔案",
      "确认提交": "確認提交",
      "禁止使用 .. 或 . 越界路径": "禁止使用 .. 或 . 越界路徑",
      "移出队列": "移出佇列",
      "移除": "移除",
      "移除图片": "移除圖片",
      "移除当前笔记": "移除目前筆記",
      "移除附件": "移除附件",
      "稳定多模态 · Minimal–High": "穩定多模態 · Minimal–High",
      "立即优先执行此条": "立即優先執行此條",
      "立即插入执行": "立即插入執行",
      "第 {0} 轮工具推理": "第 {0} 輪工具推理",
      "等待你在上方选项卡片中确认…": "等待你在上方選項卡片中確認…",
      "等待你在下方选项卡片中确认…": "等待你在下方選項卡片中確認…",
      "等待你在交互卡片中确认…": "等待你在互動卡片中確認…",
      "等待你的选择": "等待你的選擇",
      "筛选当前目录下的子文件夹…": "篩選目前目錄下的子資料夾…",
      "粘贴图片-{0}.png": "貼上圖片-{0}.png",
      "系统选择框": "系統選擇框",
      "纯聊天": "純聊天",
      "纯聊天 (无文件)": "純聊天 (無檔案)",
      "经典兼容 · 思考开关": "經典相容 · 思考開關",
      "经典编程 · 可开关思考": "經典程式設計 · 可開關思考",
      "继续": "繼續",
      "缓存命中: {0} tokens": "快取命中: {0} tokens",
      "编辑": "編輯",
      "缺少文件内容，已取消写入": "缺少檔案內容，已取消寫入",
      "网页检索": "網頁檢索",
      "聚合直连 Anthropic": "聚合直連 Anthropic",
      "聚合直连 Google": "聚合直連 Google",
      "聚合直连 OpenAI": "聚合直連 OpenAI",
      "聚合直连 xAI": "聚合直連 xAI",
      "自动检测本机 Codex CLI": "自動檢測本機 Codex CLI",
      "自定义": "自定義",
      "自定义 {0} 模型": "自定義 {0} 模型",
      "自定义模型 ID…": "自定義模型 ID…",
      "补充说明（可选）": "補充說明（可選）",
      "要向用户确认的问题": "要向使用者確認的問題",
      "计划模式": "規劃模式",
      "询问 AI": "詢問 AI",
      "请先在主栏或 Astronote 对话中选中一段文本": "請先在主欄或 Astronote 對話中選取一段文字",
      "请先在设置中填写 {0} 的 API Key": "請先在設定中填寫 {0} 的 API Key",
      "请先打开一篇 Markdown 笔记": "請先開啟一篇 Markdown 筆記",
      "请在下方交互卡片中选择：": "請在下方互動卡片中選擇：",
      "请在下方选项卡片中确认：": "請在下方選項卡片中確認：",
      "请求 {0}": "請求 {0}",
      "请用支持密钥管理的 Obsidian 版本读取此密钥。": "請用支援金鑰管理的 Obsidian 版本讀取此金鑰。",
      "请结合附带的图片或内容进行分析与回答。": "請結合附帶的圖片或內容進行分析與回答。",
      "请解释或分析上述引用内容。": "請解釋或分析上述引用內容。",
      "请选择一项以继续：": "請選擇一項以繼續：",
      "读写 · 写前确认": "讀寫 · 寫前確認",
      "读取 {0} 字符": "讀取 {0} 字元",
      "读取图片失败：{0}": "讀取圖片失敗：{0}",
      "读取当前工作空间中指定 Markdown 或文本文件的内容": "讀取目前工作區中指定 Markdown 或文字檔案的內容",
      "读取文件": "讀取檔案",
      "读取文件失败": "讀取檔案失敗",
      "读取文本失败": "讀取文字失敗",
      "调用 MCP 工具": "呼叫 MCP 工具",
      "调用子智能体": "呼叫子代理",
      "调用工具: {0}": "呼叫工具: {0}",
      "调用工具：{0}…": "呼叫工具：{0}…",
      "豆包": "豆包",
      "豆包 (字节跳动)": "豆包 (位元組跳動)",
      "超快低延迟 · 1M": "超快低延遲 · 1M",
      "超快低成本 · Minimal–High": "超快低成本 · Minimal–High",
      "跟随 Obsidian": "跟隨 Obsidian",
      "路径…": "路徑…",
      "路径不能为空": "路徑不能為空",
      "跳过": "跳過",
      "输入/预处理吞吐速度": "輸入/預處理吞吐速度",
      "输入吞吐: {0} · 输出速度: {1}": "輸入吞吐: {0} · 輸出速度: {1}",
      "输入指令，或直接粘贴图片 / 拖拽文件（Enter 发送）…": "輸入問題、貼上圖片或拖放檔案…",
      "输入模型 ID，保存后将加入当前厂家模型列表。": "輸入模型 ID，儲存後將加入目前供應商模型列表。",
      "输入自定义补充或其它想法（Enter 提交）…": "輸入自定義補充或其它想法（Enter 提交）…",
      "输出生成速度": "輸出生成速度",
      "运行 {0} CLI": "執行 {0} CLI",
      "运行中": "執行中",
      "运行中 · 队列 {0}": "執行中 · 佇列 {0}",
      "运行前确认": "執行前確認",
      "返回上一级": "返回上一級",
      "返回上一级目录": "返回上一級目錄",
      "返回滑块": "返回滑桿",
      "进入": "進入",
      "进程退出码 {0}": "程序退出碼 {0}",
      "退出码 {0}": "退出碼 {0}",
      "选择 Obsidian 保存的密钥。插件只保存名称。": "選擇 Obsidian 儲存的金鑰。外掛只儲存名稱。",
      "选择其他本地目录…": "選擇其他本地目錄…",
      "选择工作空间文件夹": "選擇工作區資料夾",
      "选择此文件夹": "選擇此資料夾",
      "选项 {0}": "選項 {0}",
      "选项短标题": "選項短標題",
      "选项确认": "選項確認",
      "逐题选择 · 点确认提交": "逐題選擇 · 點確認提交",
      "通用旗舰 · 可开关思考": "通用旗艦 · 可開關思考",
      "速度与智能最佳均衡 · 1M": "速度與智慧最佳均衡 · 1M",
      "重新启用 Astronote 后界面语言生效。": "請重新啟用 Astronote 以套用新的語言。",
      "针对「{0}」，我的选择是：{1}": "針對「{0}」，我的選擇是：{1}",
      "针对以上 {0} 个问题，我的选择如下：\n{1}": "針對以上 {0} 個問題，我的選擇如下：\n{1}",
      "针对这段选定内容提问…": "針對這段選定內容提問…",
      "错误: {0}": "錯誤: {0}",
      "长程 Flash · Minimal–High": "長程 Flash · Minimal–High",
      "问题 {0}": "問題 {0}",
      "队列 {0}": "佇列 {0}",
      "队列已暂停 · {0}": "佇列已暫停 · {0}",
      "阿里旗舰通用大模型 · 思考开关": "阿里旗艦通用大模型 · 思考開關",
      "附件": "附件",
      "附件分析": "附件分析",
      "附带当前笔记": "附帶目前筆記",
      "随消息附带笔记：{0}": "隨訊息附帶筆記：{0}",
      "项目": "專案",
      "高并发轻量化推理 · 思考开关": "高併發輕量化推理 · 思考開關",
      "高性价比长文本 · 思考开关": "高價效比長文字 · 思考開關",
      "高智能高效 · Low–XHigh": "高智慧高效 · Low–XHigh",
      "高权限模式，允许完整命令与写入": "允許寫入檔案。使用 CLI 時可能不限制指令執行範圍",
      "高速低成本主力 · 思考开关": "高速低成本主力 · 思考開關",
      "高速轻量 · Low–XHigh": "高速輕量 · Low–XHigh",
      "默认": "預設",
      "默认 (config.toml)": "預設 (config.toml)",
      "默认模型": "預設模型",
      "（{0}）": "（{0}）",
      "（估算）": "（估算）",
      "（来源：{0}{1}）": "（來源：{0}{1}）",
      "禁止访问配置目录和 Git 目录": "禁止存取設定目錄及 Git 目錄",
      "在工作空间中创建或更新文件，配置目录和 Git 目录除外。": "在工作區建立或更新檔案，設定目錄及 Git 目錄除外。",
      "目标已更改，请重新预览。": "目標已變更，請重新預覽。",
      "上一页": "上一頁",
      "下一页": "下一頁",
      "预览修改": "預覽修改",
      "保留选区并在下方插入": "保留選取內容並在下方插入",
      "替换选区": "取代選取內容",
      "应用修改": "套用修改",
      "仅可编辑 UTF-8 文本。": "僅可編輯 UTF-8 文字。",
      "没有可撤销的修改": "沒有可復原的修改",
      "来源不可用": "來源無法使用",
      "已撤销修改": "已復原修改",
      "原文已变化或存在多处匹配，已打开文件。": "原文已變更或有多處符合，已開啟檔案。",
      "本轮材料 · {0}": "本輪資料 · {0}",
      "相关来源": "相關來源",
      "问题索引": "問題索引",
      "整理为研究笔记": "整理為研究筆記",
      "暂无可保存的回复": "尚無可儲存的回覆",
      "笔记标题": "筆記標題",
      "Markdown 预览": "Markdown 預覽",
      "创建笔记": "建立筆記",
      "选入笔记 · {0}/{1}": "選入筆記 · {0}/{1}",
      "草稿已编辑，选入范围已锁定": "草稿已編輯，選取範圍已鎖定",
      "聚焦对话输入框": "聚焦對話輸入框",
      "预览插入最新回复": "預覽插入最新回覆",
      "暂无已完成的回复可预览": "尚無已完成的回覆可供預覽",
      "停止当前生成": "停止目前的生成",
      "当前对话没有正在生成的回复": "目前沒有正在產生的回覆",
      "会话库": "工作階段庫",
      "搜索项目、标题和已保存的消息": "搜尋專案、標題與已儲存的訊息",
      "收藏": "收藏",
      "取消收藏": "取消收藏",
      "收藏会话": "加入收藏",
      "会话 · {0}": "對話 · {0}",
      "继续会话": "繼續工作階段",
      "将 {0} 切换为 CLI 模式": "將 {0} 切換為 CLI 模式",
      "撤销新建文件？": "復原新建檔案？",
      "撤销上次 Astronote 修改": "復原上次 Astronote 修改",
      "将未改变的文件移入回收站。": "將未變更的檔案移到資源回收筒。",
      "撤销": "復原",
      "图片超过 10 MiB": "圖片超過 10 MiB",
      "保存此回复": "儲存此回覆"
    }
  };
}
})();
