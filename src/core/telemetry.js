"use strict";

const { resolveModelContextWindow } = require("./models/profiles.js");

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

module.exports = { buildTurnTelemetry, estimateTokensFromText, formatCompactCount, formatTokenSpeed };
