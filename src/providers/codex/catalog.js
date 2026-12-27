"use strict";

const path = require("path");
const os = require("os");
const fs = require("fs");
const { EFFORT_META } = require("../../core/models/vendors.js");
const { formatCodexDisplayName } = require("../../core/models/labels.js");
const { FALLBACK_CODEX_MODELS } = require("../../core/models/catalog.js");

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

module.exports = { readCodexConfigDefaults, readCodexModelsCatalog };
