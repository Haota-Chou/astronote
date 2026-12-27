"use strict";

const { tr } = require("../../i18n/index.js");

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

module.exports = { FALLBACK_CODEX_MODELS, STATIC_VENDOR_MODELS };
