"use strict";

const { tr } = require("../../i18n/index.js");
const { FALLBACK_CODEX_MODELS, STATIC_VENDOR_MODELS } = require("./catalog.js");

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

function getVendorMeta(vendorId) {
  return VENDORS.find((v) => v.id === vendorId) || VENDORS[0];
}

module.exports = {
  EFFORT_META,
  MODEL_PRESETS,
  PERMISSION_MODES,
  REASONING_EFFORTS,
  VENDORS,
  getVendorMeta,
};
