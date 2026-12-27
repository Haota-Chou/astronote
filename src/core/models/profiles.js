"use strict";

const { tr } = require("../../i18n/index.js");
const { formatCodexDisplayName } = require("./labels.js");
const { FALLBACK_CODEX_MODELS, STATIC_VENDOR_MODELS } = require("./catalog.js");
const { EFFORT_META } = require("./vendors.js");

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

module.exports = { getVendorCatalog, resolveActiveModelProfile, resolveModelContextWindow };
