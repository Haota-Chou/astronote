"use strict";


function getVendorKey(app, cfg) {
  if (!cfg.apiKeySecret) return (cfg.apiKey || "").trim();
  try {
    return (app.secretStorage.getSecret(cfg.apiKeySecret) || "").trim();
  } catch (_) {
    return "";
  }
}

module.exports = { getVendorKey };
